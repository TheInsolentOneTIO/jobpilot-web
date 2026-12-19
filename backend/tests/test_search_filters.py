import unittest
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from app.main import app, city_matches
from app.search_filters import AdditionalFilters, experience_matches, format_matches


def workplace(region, code, *locations):
    return {"region": {"name": region, "region_code": code},
            "addresses": {"address": [{"location": location} for location in locations]}}


@patch.dict("os.environ", VACANCY_SOURCE="api")
class SearchFilterTests(unittest.TestCase):
    def test_numerical_experience_and_interval_boundaries(self):
        cases = [
            (0, {"no_experience", "under_1"}), (1, {"under_1", "1_3"}),
            (2, {"1_3"}), (3, {"1_3", "3_5"}), (5, {"3_5"}), (6, {"over_5"}),
            ("6 месяцев", {"under_1"}), ("от 1 года до 3 лет", {"under_1", "1_3", "3_5"}),
            ("6 месяцев – 2 года", {"under_1", "1_3"}), ("2–4 года", {"1_3", "3_5"}),
            ("более 5 лет", {"over_5"}), ("от 2 лет", {"1_3", "3_5", "over_5"}),
            ("до 2 лет", {"no_experience", "under_1", "1_3"}),
        ]
        options = ("no_experience", "under_1", "1_3", "3_5", "over_5")
        for source, expected in cases:
            with self.subTest(source=source):
                self.assertEqual({key for key in options if experience_matches(source, key)}, expected)
        for unknown in (None, False, -1, "не указано", "1–3 года желательно", "5–2 года", {}):
            self.assertFalse(any(experience_matches(unknown, key) for key in options), unknown)
            self.assertTrue(experience_matches(unknown, "any"))

    def test_education_levels_are_explicit(self):
        cases = {"Не требуется": "none", "Tребования не предъявляются": "none", "Требования не предъявляются": "none",
                 "Среднее общее образование": "secondary",
                 "Среднее профессиональное образование": "vocational", "Высшее образование — бакалавриат": "higher",
                 "Высшее образование — подготовка кадров высшей квалификации": "higher"}
        for source, expected in cases.items():
            for option in ("none", "secondary", "vocational", "higher"):
                self.assertEqual(AdditionalFilters(education=option).matches({"requirement": {"education": source}}),
                                 expected == option)
        for unknown in ("Не указано", "Общее образование", "Неоконченное высшее", None):
            self.assertFalse(AdditionalFilters(education="none").matches({"requirement": {"education": unknown}}))
            self.assertFalse(AdditionalFilters(education="higher").matches({"requirement": {"education": unknown}}))
            self.assertFalse(AdditionalFilters(education="secondary").matches({"requirement": {"education": unknown}}))

    def test_schedule_and_employment_use_independent_structured_fields(self):
        schedules = {"Полный рабочий день": "full_day", "Сменная работа": "shift",
                     "Режим гибкого рабочего времени": "flexible", "Вахтовый метод": "rotation"}
        employment = {"Полная занятость": "full", "Частичная занятость": "part",
                      "Временная работа": "temporary", "Стажировка": "internship"}
        for source, option in schedules.items():
            self.assertTrue(AdditionalFilters(schedule=option).matches({"schedule": source}))
            self.assertFalse(AdditionalFilters(schedule=option).matches({"employment": source, "duty": source}))
        for source, option in employment.items():
            self.assertTrue(AdditionalFilters(employment=option).matches({"employment": source}))
            self.assertFalse(AdditionalFilters(employment=option).matches({"schedule": source, "requirements": source}))

    def test_unknown_excluded_only_by_active_filter(self):
        row = {"requirement": [], "requirements": "Высшее образование, без опыта",
               "duty": "Частичная занятость, удалённая работа, гибридный формат, офис и сменная работа"}
        self.assertTrue(AdditionalFilters().matches(row))
        for selected in ({"education": "higher"}, {"experience": "no_experience"},
                         {"employment": "part"}, {"schedule": "shift"}):
            self.assertFalse(AdditionalFilters(**selected).matches(row), selected)
        for selection in ("Офис", "Удалённо", "Гибрид"):
            self.assertFalse(format_matches(row, selection))
            self.assertFalse(format_matches({"schedule": "Полный рабочий день"}, selection))
        self.assertTrue(format_matches({"schedule": "Удаленная работа"}, "Удалённо"))
        self.assertTrue(format_matches({"employment": "Дистанционная работа"}, "Удалённо"))
        self.assertTrue(format_matches({"schedule": "Дистанционная (удалённая работа)"}, "Удалённо"))
        self.assertTrue(format_matches(row, "any"))

    def test_region_is_opt_in_and_all_addresses_must_agree(self):
        moscow_area = workplace("Московская область", "5000000000000", "Московская область, Наро-Фоминск город")
        self.assertFalse(city_matches(moscow_area, "Москва"))
        self.assertTrue(city_matches(moscow_area, "Москва", True))
        self.assertTrue(city_matches(moscow_area, "Наро-Фоминск"))
        self.assertFalse(city_matches(moscow_area, "Санкт-Петербург", True))
        leningrad = workplace("Ленинградская область", "4700000000000", "Ленинградская область, г Выборг")
        self.assertTrue(city_matches(leningrad, "Санкт-Петербург", True))
        self.assertFalse(city_matches(leningrad, "Москва", True))
        for row in (
            workplace("Московская область", "7900000000000", "Московская область, г Химки"),
            workplace("Московская область", "5000000000000"),
            workplace("Московская область", "5000000000000", "Московская область"),
            workplace("Московская область", "5000000000000", "Московская область, г Химки", "г Биробиджан"),
            workplace("Московская область", "5000000000000", "Московская область, г Москва"),
        ):
            self.assertFalse(city_matches(row, "Москва", True))

    def test_api_combines_filters_on_every_page_before_limiting_and_switches_city(self):
        base = {"schedule": "Сменная работа", "employment": "Полная занятость",
                "requirement": {"education": "Высшее образование — бакалавриат", "experience": 3}}
        moscow = workplace("Москва", "7700000000000", "г Москва, ул Тестовая")
        khimki = workplace("Московская область", "5000000000000", "Московская область, г Химки")
        calls = []

        def transport(request):
            params = dict(request.url.params)
            calls.append(params)
            rows = [{"vacancy": {**base, **city, **overrides, "id": f'{key}-{params["offset"]}'}}
                    for key, city, overrides in (("missing", moscow, {"requirement": {}}),
                                                  ("different", moscow, {"employment": "Временная работа"}),
                                                  ("moscow", moscow, {}), ("khimki", khimki, {}))]
            return httpx.Response(200, json={"results": {"vacancies": rows}})

        selected = dict(experience="3_5", education="higher", schedule="shift", employment="full",
                        city="Москва", work_format="any", per_page=1, source_limit=50)
        with patch("app.main.source_client", side_effect=lambda: httpx.AsyncClient(transport=httpx.MockTransport(transport))):
            client = TestClient(app)
            for page in (0, 1):
                reply = client.get("/api/vacancies", params={**selected, "page": page}).json()
                self.assertEqual((reply["source_total"], reply["matched_total"], reply["source_errors"]), (4, 1, []))
                self.assertEqual([row["id"] for row in reply["items"]], [f"trudvsem-moscow-{page}"])
            city = client.get("/api/vacancies", params={**selected, "city": "Химки"}).json()
            self.assertEqual([row["id"] for row in city["items"]], ["trudvsem-khimki-0"])
            area = client.get("/api/vacancies", params={**selected, "include_region": "true"}).json()
            self.assertEqual(area["matched_total"], 2)
            cleared = client.get("/api/vacancies", params={"work_format": "any"}).json()
            self.assertEqual(cleared["matched_total"], 4)
            self.assertEqual(client.get("/api/vacancies", params={"schedule": "unknown"}).status_code, 422)
        self.assertEqual(len(calls), 5)
        self.assertEqual(calls[:2], [{"text": "", "limit": "50", "offset": str(page)} for page in (0, 1)])
