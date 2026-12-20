"""Per-container S3 snapshot cache. Only the lifespan worker accesses S3."""
import asyncio
import hashlib
import json
import logging
import os
import sqlite3
import tempfile
import time
from contextlib import closing, contextmanager
from datetime import datetime
from pathlib import Path
from urllib.parse import urlsplit

import boto3
from botocore.config import Config

log = logging.getLogger("uvicorn.error")
REQUIRED = set("""id title url company region region_name source_region_code address salary_from salary_to
currency employment schedule experience education duty description requirements position_requirements
additional_requirements qualification qualifications conditions benefit benefit_details other_benefit
schedule_comment skills""".split())


class SnapshotError(ValueError):
    """Safe diagnostic code, never populated from credentials or remote text."""


def validate(path, size):
    if path.stat().st_size != size or size < 100:
        raise SnapshotError("size_mismatch")
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise SnapshotError("integrity_check")
        # pragma_table_list is unavailable on older server SQLite builds.
        # A real table has a root page, unlike a view or virtual table.
        table = db.execute("SELECT type FROM main.sqlite_master WHERE name='vacancies' AND rootpage > 0").fetchone()
        columns = {row[1] for row in db.execute("PRAGMA table_info(vacancies)")}
        if table != ("table",) or not REQUIRED <= columns:
            raise SnapshotError("schema_mismatch")
        invalid = db.execute("""SELECT 1 FROM vacancies WHERE
            id IS NULL OR id NOT GLOB 'trudvsem-?*' OR
            typeof(salary_from) NOT IN ('null','integer','real') OR
            typeof(salary_to) NOT IN ('null','integer','real') LIMIT 1""").fetchone()
        if invalid:
            raise SnapshotError("invalid_fields")


class SnapshotStore:
    def __init__(self):
        self.endpoint = os.getenv("VACANCY_S3_ENDPOINT", "https://s3.regru.cloud")
        endpoint = urlsplit(self.endpoint)
        if endpoint.scheme != "https" or not endpoint.hostname or endpoint.username or endpoint.password or endpoint.query or endpoint.fragment:
            raise ValueError("VACANCY_S3_ENDPOINT must be an HTTPS endpoint")
        self.region = os.getenv("VACANCY_S3_REGION", "us-east-1")
        self.bucket = os.getenv("VACANCY_S3_BUCKET", "prefora-vacancies")
        self.key = os.getenv("VACANCY_S3_KEY", "moscow.sqlite")
        namespace = json.dumps([self.endpoint, self.region, self.bucket, self.key]).encode()
        base = Path(os.getenv("VACANCY_S3_CACHE_DIR") or Path(tempfile.gettempdir()) / "prefora-snapshots")
        self.folder = base.resolve() / hashlib.sha256(namespace).hexdigest()
        self.interval = max(60, int(os.getenv("VACANCY_S3_CHECK_SECONDS", "900")))
        self.ready = False

    def client(self):
        access = os.environ.get("AWS_ACCESS_KEY_ID")
        secret = os.environ.get("AWS_SECRET_ACCESS_KEY")
        if not access or not secret:
            raise SnapshotError("missing_credentials")
        return boto3.client("s3", endpoint_url=self.endpoint, region_name=self.region,
                            aws_access_key_id=access, aws_secret_access_key=secret, verify=True,
                            config=Config(signature_version="s3v4", s3={"addressing_style": "path"},
                                          connect_timeout=5, read_timeout=30,
                                          retries={"mode": "standard", "total_max_attempts": 2}))

    @contextmanager
    def writer(self):
        self.folder.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.folder / "catalog.db", timeout=2)) as catalog, catalog:
            catalog.execute("BEGIN IMMEDIATE")
            catalog.execute("""CREATE TABLE IF NOT EXISTS current
                (slot INTEGER PRIMARY KEY CHECK(slot=1), filename TEXT, version TEXT, size INTEGER, published INTEGER)""")
            yield catalog

    def restore(self):
        try:
            with self.writer() as catalog:
                row = catalog.execute("SELECT filename,size FROM current").fetchone()
                if row:
                    validate(self.folder / row[0], row[1])
                    self.ready = True
                    log.info("snapshot event=ready origin=disk bytes=%d", row[1])
        except (OSError, ValueError, sqlite3.Error) as exc:
            log.warning("snapshot event=restore_failed reason=%s", type(exc).__name__)

    @contextmanager
    def open(self):
        if not self.ready:
            raise FileNotFoundError("No validated snapshot")
        # Pin a read-only file handle before the writer can retire its catalog entry.
        with closing(sqlite3.connect((self.folder / "catalog.db").as_uri() + "?mode=ro", uri=True)) as catalog:
            catalog.execute("BEGIN")
            row = catalog.execute("SELECT filename,version,published FROM current").fetchone()
            if not row:
                raise FileNotFoundError("No active snapshot")
            db = sqlite3.connect((self.folder / row[0]).as_uri() + "?mode=ro&immutable=1", uri=True)
        with closing(db):
            db.row_factory = sqlite3.Row
            yield db, {"version": row[1], "updated_at": row[2]}

    def refresh(self):
        started = time.monotonic()
        path = None
        stage = "storage"
        try:
            with self.writer() as catalog, closing(self.client()) as s3:
                current = catalog.execute("SELECT filename,version FROM current").fetchone()
                for old in self.folder.glob("snapshot-*.sqlite"):
                    if not current or old.name != current[0]:
                        try:
                            old.unlink()
                        except PermissionError:
                            pass  # A reader on Windows still owns its handle.
                args = {"Bucket": self.bucket, "Key": self.key}
                stage = "head"
                head = s3.head_object(**args)
                size, etag = head["ContentLength"], head["ETag"]
                if not 100 <= size <= 4 * 1024**3:
                    raise SnapshotError("invalid_object_size")
                revision = head.get("VersionId")
                publication = head.get("Metadata", {}).get("source-updated-at")
                version = hashlib.sha256(json.dumps([etag, revision, size, publication]).encode()).hexdigest()
                if current and current[1] == version and self.ready and (self.folder / current[0]).is_file():
                    return True
                stage = "download"
                response = s3.get_object(**args, IfMatch=etag, **({"VersionId":revision} if revision else {}))
                with closing(response["Body"]) as body, tempfile.NamedTemporaryFile(
                    dir=self.folder, prefix="snapshot-", suffix=".sqlite", delete=False
                ) as dest:
                    path = Path(dest.name)
                    written = 0
                    download_start = time.monotonic()
                    if response["ETag"] != etag or response["ContentLength"] != size:
                        raise SnapshotError("object_changed")
                    for chunk in body.iter_chunks(chunk_size=1024*1024):
                        written += len(chunk)
                        if written > size or time.monotonic() - download_start > 300:
                            raise SnapshotError("transfer_limit")
                        dest.write(chunk)
                    dest.flush()
                    os.fsync(dest.fileno())
                log.info("snapshot event=download bytes=%d duration_ms=%d", written, (time.monotonic()-download_start)*1000)
                stage = "validation"
                validate(path, size)
                published = None
                if publication:
                    stamp = datetime.fromisoformat(publication)
                    if stamp.tzinfo:
                        published = int(stamp.timestamp()*1000)
                catalog.execute("INSERT OR REPLACE INTO current VALUES(1,?,?,?,?)",
                                (path.name, version, size, published))
            path = None  # The catalog commit made this file active.
            self.ready = True
            log.info("snapshot event=ready origin=s3 bytes=%d duration_ms=%d", size, (time.monotonic()-started)*1000)
            return True
        except Exception as exc:
            # SDK messages can contain signed request details. Only log a category and status.
            status = getattr(exc, "response", {}).get("ResponseMetadata", {}).get("HTTPStatusCode")
            reason = str(exc) if isinstance(exc, SnapshotError) else type(exc).__name__
            log.warning("snapshot event=refresh_failed stage=%s reason=%s http_status=%s ready=%s "
                        "sqlite=%s sqlite_error=%s errno=%s duration_ms=%d",
                        stage, reason, status, self.ready, sqlite3.sqlite_version,
                        getattr(exc, "sqlite_errorname", None), getattr(exc, "errno", None),
                        (time.monotonic()-started)*1000)
            return False
        finally:
            if path is not None:
                try:
                    path.unlink(missing_ok=True)
                except OSError:
                    log.warning("snapshot event=cleanup_deferred")

    async def monitor(self, stop, delay):
        while not stop.is_set():
            try:
                await asyncio.wait_for(stop.wait(), timeout=delay)
                return
            except TimeoutError:
                ok = await asyncio.to_thread(self.refresh)
                delay = self.interval if ok else min(60, self.interval)
