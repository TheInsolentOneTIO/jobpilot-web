import asyncio
import io
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from botocore.response import StreamingBody
from botocore.stub import Stubber
from fastapi.testclient import TestClient
from concurrent.futures import ThreadPoolExecutor
from threading import Event

from app.main import app
from app.snapshot_store import REQUIRED, SnapshotStore


class S3SnapshotTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.dict("os.environ", VACANCY_SOURCE="sqlite", VACANCY_SQLITE_STORAGE="s3",
                                     VACANCY_S3_CACHE_DIR=str(self.folder), VACANCY_S3_ENDPOINT="https://s3.example.test",
                                     AWS_ACCESS_KEY_ID="unit-test", AWS_SECRET_ACCESS_KEY="unit-test"))
        self.store = SnapshotStore()
        self.s3 = self.store.client()
        self.addCleanup(self.s3.close)
        self.stub = self.enterContext(Stubber(self.s3))
        self.enterContext(patch.object(SnapshotStore, "client", return_value=self.s3))
        self.enterContext(patch("app.main.source_client", side_effect=AssertionError("Unexpected Work Russia call")))
        self.args = {"Bucket":self.store.bucket, "Key":self.store.key}

    def database(self, title, columns=REQUIRED):
        path = self.folder / (title + ".sqlite")
        with sqlite3.connect(path) as db:
            db.execute("CREATE TABLE vacancies (" + ",".join(sorted(columns)) + ")")
            db.execute("INSERT INTO vacancies(id,title,region,url) VALUES(?,?,?,?)",
                       ("trudvsem-one", title, "77", "https://trudvsem.ru/vacancy/card/company/one"))
            if "shift" in columns:
                db.execute("UPDATE vacancies SET shift=?", ('["Только дневная смена"]',))
        db.close()
        return path.read_bytes()

    def remote(self, data, tag, *, size=None, unchanged=False, body=None):
        size = len(data) if size is None else size
        head = {"ETag":tag,"ContentLength":size}
        self.stub.add_response("head_object", head, self.args)
        if not unchanged:
            self.stub.add_response("get_object", {**head, "Body":body or StreamingBody(io.BytesIO(data), len(data))},
                                   {**self.args, "IfMatch":tag})

    def test_lifespan_download_once_and_hot_swap_with_open_reader(self):
        first = self.database("first")
        self.remote(first, '"one"')
        with TestClient(app) as client:
            store = app.state.snapshot_store
            with store.open() as (old, old_info):
                self.remote(first, '"one"', unchanged=True)
                self.assertTrue(store.refresh())
                self.assertEqual(client.get("/api/vacancies").json()["items"][0]["title"],"first")
                self.remote(self.database("second", REQUIRED | {"shift"}), '"two"')
                self.assertTrue(store.refresh())
                self.assertEqual(old.execute("SELECT title FROM vacancies").fetchone()[0],"first")
                info = client.get("/api/vacancy-source").json()
                self.assertNotEqual(info["version"],old_info["version"])
                self.assertIsNone(info["updated_at"])
                for _ in range(2):
                    item = client.get("/api/vacancies").json()["items"][0]
                    self.assertEqual(item["title"],"second")
                    self.assertEqual(item["work_conditions"]["shift"], ["Только дневная смена"])
                    self.assertEqual(client.get("/api/vacancies/company/one").json(),item)
        self.stub.assert_no_pending_responses()

    def test_feed_can_start_a_new_read_during_download(self):
        self.remote(self.database("first"), '"one"')
        with TestClient(app) as client, ThreadPoolExecutor(1) as pool:
            paused, resume = Event(), Event()
            data = self.database("second")
            class SlowBody(io.BytesIO):
                def read(self, size=-1):
                    paused.set()
                    if not resume.wait(3):
                        raise TimeoutError()
                    return super().read(size)
            self.remote(data, '"two"', body=StreamingBody(SlowBody(data),len(data)))
            update = pool.submit(app.state.snapshot_store.refresh)
            try:
                self.assertTrue(paused.wait(2))
                self.assertEqual(client.get("/api/vacancies").json()["items"][0]["title"],"first")
            finally:
                resume.set()
            self.assertTrue(update.result())
            self.assertEqual(client.get("/api/vacancies").json()["items"][0]["title"],"second")

    def test_bad_downloads_and_outage_keep_valid_disk_version(self):
        good = self.database("good")
        self.remote(good, '"good"')
        self.assertTrue(self.store.refresh())
        for data, size in [(good[:1024],len(good)), (b"x"*8192,8192),
                           (self.database("missing", REQUIRED-{"currency"}),None)]:
            self.remote(data,'"bad"',size=size)
            self.assertFalse(self.store.refresh())
            self.assertEqual(len(list(self.store.folder.glob("snapshot-*.sqlite"))),1)
        other = SnapshotStore()
        other.restore()
        self.stub.add_client_error("head_object",service_error_code="AccessDenied",http_status_code=403)
        self.assertFalse(other.refresh())
        with other.open() as (db, _):
            self.assertEqual(db.execute("SELECT title FROM vacancies").fetchone()[0],"good")

    def test_first_start_offline_returns_503_without_local_or_network_fallback(self):
        self.stub.add_client_error("head_object",service_error_code="NoSuchKey",http_status_code=404)
        with TestClient(app) as client:
            for url in ("/api/vacancy-source","/api/vacancies","/api/vacancies/company/one"):
                self.assertEqual(client.get(url).status_code,503)
            self.assertEqual(client.get("/api/health").status_code,200)
            self.assertEqual(client.post("/api/internal/source-diagnostic").status_code,404)

    def test_cold_start_recovers_from_transient_s3_error_without_restart(self):
        self.stub.add_client_error("head_object", service_error_code="ServiceUnavailable", http_status_code=503)
        self.remote(self.database("recovered"), '"recovered"')
        recovered = Event()
        original = SnapshotStore.refresh

        def refresh(store):
            ok = original(store)
            if ok:
                recovered.set()
            return ok

        with patch.object(SnapshotStore, "refresh", refresh), TestClient(app) as client:
            self.assertEqual(client.get("/api/vacancies").status_code, 503)
            self.assertTrue(recovered.wait(10))
            page = client.get("/api/vacancies").json()
            self.assertEqual(page["data_origin"], "sqlite")
            self.assertEqual(page["items"][0]["title"], "recovered")
        self.stub.assert_no_pending_responses()

    def test_worker_checks_in_background_and_stops(self):
        async def exercise():
            stop = asyncio.Event()
            loop = asyncio.get_running_loop()
            def refresh():
                loop.call_soon_threadsafe(stop.set)
                return True
            with patch.object(self.store,"refresh",side_effect=refresh) as run:
                await asyncio.wait_for(self.store.monitor(stop, 0),timeout=2)
                run.assert_called_once()
        asyncio.run(exercise())

    def test_client_requires_both_env_keys_and_https(self):
        self.assertEqual(self.s3.meta.config.signature_version,"s3v4")
        self.assertEqual(self.s3.meta.config.s3["addressing_style"],"path")
        with patch.dict("os.environ", VACANCY_S3_ENDPOINT="http://s3.example.test"):
            with self.assertRaises(ValueError):
                SnapshotStore()
        with patch.dict("os.environ", AWS_SECRET_ACCESS_KEY=""), patch("app.snapshot_store.boto3.client",new=Mock()) as sdk:
            # Call the real factory rather than the stub installed by setUp.
            with self.assertRaises(ValueError):
                real_client(self.store)
            sdk.assert_not_called()


real_client = SnapshotStore.client
