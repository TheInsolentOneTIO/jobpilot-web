import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from app.main import app


class SnapshotTests(unittest.TestCase):
    def setUp(self):
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.path = folder / "test.sqlite"
        self.enterContext(patch.dict("os.environ", VACANCY_SOURCE="sqlite", VACANCY_SQLITE_STORAGE="local", VACANCY_SQLITE_PATH=str(self.path)))
        self.enterContext(patch("app.main.source_client", side_effect=AssertionError("Network source used")))
        cols = """id title url company region region_name source_region_code address salary_from salary_to currency
                  employment schedule experience education duty description requirements position_requirements
                  additional_requirements qualification qualifications conditions benefit benefit_details other_benefit
                  schedule_comment skills""".split()
        db = sqlite3.connect(self.path)
        db.execute("CREATE TABLE vacancies (" + ",".join(cols) + ")")
        for i in range(3):
            row = dict(id=f"trudvsem-{i}", title="Backend developer", region="77", region_name="Город Москва",
                       source_region_code="7700000000000", address="Город Москва, улица Тестовая",
                       url=f"https://trudvsem.ru/vacancy/card/co/{i}", schedule="Полный рабочий день",
                       experience=2, education="Высшее", employment="Дистанционная работа",
                       skills='["PostgreSQL"]', duty="Разработка", salary_to=120000)
            if i == 1:
                row.update(region="50",region_name="Московская область",source_region_code="5000000000000",
                           address="Московская область, город Химки",employment="Полная занятость")
            if i == 2:
                row.update(experience=0, salary_to=None, address=None, skills=None)
            db.execute("INSERT INTO vacancies VALUES (" + ",".join("?" for _ in cols) + ")",
                       [row.get(k) for k in cols])
        db.commit()
        db.close()
        self.client = self.enterContext(TestClient(app))

    def page(self, **params):
        res = self.client.get("/api/vacancies", params=params)
        self.assertEqual(res.status_code, 200)
        return res.json()

    def test_page_detail_identity_and_no_fallback(self):
        first = self.page(profession="Python", source_limit=2, check_limit=1, city="Москва", salary_min=100000,
                          experience="1_3", education="higher", schedule="full_day", work_format="Удалённо")
        self.assertEqual([first[k] for k in ("source_total","checked_total","matched_total","available_total","has_more")],
                         [2,1,1,3,True])
        item, = first["items"]
        self.assertEqual(item["id"], "trudvsem-0")
        self.assertIsNone(item["currency"])
        self.assertEqual(item, self.client.get("/api/vacancies/co/0").json())
        self.assertEqual(self.client.get("/api/vacancies/other/0").status_code,404)
        last = self.page(source_limit=2, page=1)
        self.assertFalse(last["has_more"])
        self.assertEqual(last["items"][0]["work_conditions"]["experience_years"],0)
        self.assertEqual(self.page(salary_min=120001)["items"],[])
        self.assertEqual(self.page(skills="postgresql",city="Москва",include_region=True)["matched_total"],2)
        self.assertEqual(self.page(employment="full",city="Химки")["matched_total"],1)
        self.assertEqual(self.page(skills="Rust")["items"],[])

    def test_shift_is_optional_and_distinct_from_schedule(self):
        self.assertNotIn("shift", self.page()["items"][0]["work_conditions"])
        shifts = ["Только дневная смена", "По графику сменности"]
        db = sqlite3.connect(self.path)
        with db:
            db.execute("ALTER TABLE vacancies ADD COLUMN shift TEXT")
            db.executemany("UPDATE vacancies SET shift=? WHERE id=?", [
                (json.dumps(shifts), "trudvsem-0"), ("[]", "trudvsem-1"), ("invalid", "trudvsem-2")])
        db.close()
        first, second, third = self.page()["items"]
        self.assertEqual(first, self.client.get("/api/vacancies/co/0").json())
        self.assertEqual(first["work_conditions"]["shift"], shifts)
        self.assertEqual(first["work_conditions"]["schedule"], "Полный рабочий день")
        self.assertEqual(second["work_conditions"]["shift"], [])
        self.assertNotIn("shift", third["work_conditions"])

    def test_snapshot_metadata_and_missing_database(self):
        self.assertIsNone(self.page()["updated_at"])
        self.path.with_name("measurements.json").write_text(json.dumps({"download":{"last_modified_utc":"2026-12-18T14:31:01Z"}}))
        info = self.client.get("/api/vacancy-source").json()
        self.assertEqual(info, self.page()["snapshot"])
        self.assertEqual(info["regions"],["Москва","Московская область"])
        self.assertIsInstance(info["updated_at"],int)
        self.path.unlink()
        for route in ("/api/vacancies","/api/vacancies/co/0","/api/vacancy-source"):
            self.assertEqual(self.client.get(route).status_code,503)
        self.assertFalse(self.path.exists())
