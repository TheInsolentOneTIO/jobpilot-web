"""Read the regional bulk-export snapshot without modifying it."""
import json
import os
import re
import sqlite3
from contextlib import closing, contextmanager
from datetime import datetime
from pathlib import Path


def database_path():
    path = Path(os.environ["VACANCY_SQLITE_PATH"])
    return (Path(__file__).resolve().parents[1] / path).resolve()


@contextmanager
def connect(store):
    if store is not None:
        with store.open() as snapshot:
            yield snapshot
        return
    db = sqlite3.connect(database_path().as_uri() + "?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    with closing(db):
        yield db, None


def local_timestamp():
    # The trial importer stores the upstream Last-Modified in its sidecar.
    # Never substitute the file copy time for the publication date.
    try:
        with database_path().with_name("measurements.json").open(encoding="utf8") as f:
            stamp = datetime.fromisoformat(json.load(f)["download"]["last_modified_utc"])
        updated = int(stamp.timestamp() * 1000) if stamp.tzinfo else None
    except (OSError, ValueError, KeyError, TypeError):
        updated = None
    return updated


def metadata(db, snapshot):
    names = {"77": "Москва", "50": "Московская область"}
    regions = [names.get(code, code) for code, in db.execute("SELECT DISTINCT region FROM vacancies ORDER BY region DESC")]
    return {"mode": "sqlite", "regions": regions, **(snapshot or {"updated_at": local_timestamp()})}


def source_info(*, store=None):
    with connect(store) as (db, snapshot):
        return metadata(db, snapshot)


def raw(row):
    def lines(*keys):
        return "\n".join(dict.fromkeys(row[k] for k in keys if row[k])) or None

    # The original local and S3 snapshots predate this optional JSON column.
    shift = None
    if "shift" in row.keys() and isinstance(row["shift"], str):
        try:
            shift = json.loads(row["shift"])
        except (ValueError, RecursionError):
            pass

    return {
        "id": row["id"].removeprefix("trudvsem-"), "job-name": row["title"],
        "company": {"name": row["company"]}, "vac_url": row["url"],
        "region": {"name": row["region_name"], "region_code": row["source_region_code"]},
        "addresses": {"address": [{"location": row["address"]}] if row["address"] else []},
        "salary_min": row["salary_from"], "salary_max": row["salary_to"], "currency": row["currency"],
        "employment": row["employment"], "schedule": row["schedule"], "shift": shift,
        "requirement": {"experience": row["experience"], "education": row["education"]},
        "duty": row["duty"], "description": row["description"],
        "requirements": lines("requirements", "position_requirements", "additional_requirements"),
        "qualification": lines("qualification", "qualifications"), "conditions": row["conditions"],
        "term": {"text": lines("benefit", "benefit_details", "other_benefit", "schedule_comment")},
    }


def details(company, vacancy, *, store=None):
    with connect(store) as (db, _):
        row = db.execute("SELECT * FROM vacancies WHERE id=? AND url=?",
                         ("trudvsem-" + vacancy, f"https://trudvsem.ru/vacancy/card/{company}/{vacancy}")).fetchone()
        return raw(row) if row else None


def page(profession, skills, limit, number, profession_matches, *, store=None):
    # Text search defines the candidate set. All other profile checks are
    # applied to the bounded page by the same code as the network source.
    where = ""
    with connect(store) as (db, snapshot):
        if profession.strip():
            db.create_function("title_matches", 1, lambda title: profession_matches({"job-name": title}, profession))
            where = " WHERE title_matches(title)"
        elif skills.strip():
            terms = set(re.findall(r"[\w+#.-]+", skills.casefold().replace("ё", "е")))
            if terms:
                def has_skills(*fields):
                    text = " ".join(x or "" for x in fields).casefold().replace("ё", "е")
                    return all(term in text for term in terms)
                db.create_function("has_skills", 3, has_skills)
                where = " WHERE has_skills(title,skills,requirements)"
        total = db.execute("SELECT count(*) FROM vacancies" + where).fetchone()[0]
        rows = db.execute("SELECT * FROM vacancies" + where + " ORDER BY id LIMIT ? OFFSET ?",
                          (limit, min(number * limit, total)))
        return [{"vacancy": raw(row)} for row in rows], total, metadata(db, snapshot)
