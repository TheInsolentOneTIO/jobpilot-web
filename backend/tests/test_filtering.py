import asyncio
import os
import socket
import unittest
from unittest.mock import patch

import httpx

from app.main import app, city_matches, cors_origins, fetch_trudvsem, filter_vacancies, matches_profile, normalize, request_failure_kind, to_item, vacancies
from fastapi.testclient import TestClient


def vacancy(*, vacancy_id="1", title="Python developer", region="Москва", salary_min=180000, salary_max=250000,
            duty="Удалённая работа", schedule="Дистанционная работа"):
    return {
        "id": vacancy_id,
        "job-name": title,
        "region": {"name": region},
        "addresses": {"address": [{"location": "г Москва, улица Тестовая, 1" if region == "Москва" else "Брянская область, г Брянск, улица Тестовая, 1"}]},
        "salary_min": salary_min,
        "salary_max": salary_max,
        "duty": duty,
        "requirements": "",
        "schedule": schedule,
    }


@patch.dict("os.environ", VACANCY_SOURCE="api")
class ProfileFilteringTests(unittest.TestCase):
    def test_page_metadata_is_independent_of_strict_filters_and_local_check_limit(self):
        valid = {**vacancy(), "requirement": {"experience": 2, "education": "Высшее"}}
        other = {**valid, "requirement": {"experience": 0, "education": "Высшее"}}
        rows = [None, {"vacancy": other}, {"vacancy": valid}, {"vacancy": valid}]
        client = TestClient(app)
        for offset, total, more in [(0, 70, True), (1, 54, False)]:
            def source(request):
                self.assertEqual(dict(request.url.params), {"limit": "50", "offset": str(offset), "text": "Python"})
                return httpx.Response(200, json={"meta": {"limit": 50, "total": total}, "results": {"vacancies": rows}})
            with patch("app.main.source_client", return_value=httpx.AsyncClient(transport=httpx.MockTransport(source))):
                page = client.get("/api/vacancies", params={"profession": "Python", "city": "Москва", "salary_min": 100000,
                    "experience": "1_3", "education": "higher", "source_limit": 50, "page": offset, "check_limit": 2}).json()
            self.assertEqual((page["source_total"], page["checked_total"], page["matched_total"],
                              page["available_total"], page["has_more"]), (4, 2, 1, total, more))
            self.assertEqual(len(page["items"]), 1)

    def test_abakan_teacher_list_includes_source_details_without_a_card_request(self):
        # Field layout from the source list. Only the public fields relevant to this regression.
        raw = {
            "id": "18efd295-d1fc-11f1-95a3-65cdd4930749",
            "job-name": "Преподаватель английского языка", "company": {"name": "Языковая школа Окей"},
            "vac_url": "https://trudvsem.ru/vacancy/card/1027700404797/18efd295-d1fc-11f1-95a3-65cdd4930749",
            "duty": "Проведение уроков английского языка в школе и онлайн",
            "requirements": "Уровень английского не ниже В2",
            "requirement": {"qualification": "Условия: Работа в школе и онлайн", "education": "Не указано", "experience": 0},
            "schedule": "Полный рабочий день",
            "addresses": {"address": [{"location": "Хакасия республика, г Абакан, Пушкина улица, 123"}]},
        }
        calls = []
        def source(request):
            calls.append((request.url.path, dict(request.url.params)))
            return httpx.Response(200, json={"status": "200", "results": {"vacancies": [{"vacancy": raw}]}})
        with patch("app.main.source_client", return_value=httpx.AsyncClient(transport=httpx.MockTransport(source))):
            r = TestClient(app).get("/api/vacancies", params={"city": "Абакан", "work_format": "any", "source_limit": 50})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(calls, [("/api/v1/vacancies", {"text": "", "limit": "50", "offset": "0"})])
        item, = r.json()["items"]
        self.assertEqual(item["url"], raw["vac_url"])
        self.assertEqual(item["work_addresses"], [raw["addresses"]["address"][0]["location"]])
        fields = item["work_conditions"]
        for name in ("duty", "requirements", "schedule"):
            self.assertEqual(fields[name], raw[name])
        self.assertEqual(fields["qualification"], raw["requirement"]["qualification"])
        self.assertEqual(fields["experience_years"], 0)

    def test_full_vacancy_by_id_returns_duties_and_all_workplaces(self):
        item = vacancy(duty="<ul><li>Вести закупки</li></ul>")
        item["shift"] = ["По графику сменности", "Только дневная смена"]
        item["addresses"]["address"].append({"location": "г Москва, улица Другая, 2"})
        def handler(request):
            self.assertEqual(str(request.url), "https://opendata.trudvsem.ru/api/v1/vacancies/vacancy/123/1")
            return httpx.Response(200, json={"results": {"vacancies": [
                {"vacancy": vacancy(vacancy_id="unrelated")}, {"vacancy": item},
            ]}})
        with patch("app.main.source_client", return_value=httpx.AsyncClient(transport=httpx.MockTransport(handler))):
            response = TestClient(app).get("/api/vacancies/123/1")
        self.assertEqual(response.status_code, 200)
        details = response.json()
        self.assertEqual(details["work_conditions"]["duty"], item["duty"])
        self.assertEqual(details["work_conditions"]["shift"], item["shift"])
        self.assertIsNone(details["work_address"])
        self.assertEqual(details["work_addresses"], [a["location"] for a in item["addresses"]["address"]])

    def test_full_vacancy_timeout_and_missing_record(self):
        def timeout(request):
            raise httpx.ReadTimeout("timed out")
        for handler, status in [
            (timeout, 504), (lambda _: httpx.Response(504), 504),
            (lambda _: httpx.Response(200, json={"results": {"vacancies": None}}), 502),
            (lambda _: httpx.Response(200, json={"results": {"vacancies": []}}), 404),
        ]:
            with patch("app.main.source_client", return_value=httpx.AsyncClient(transport=httpx.MockTransport(handler))):
                self.assertEqual(TestClient(app).get("/api/vacancies/123/1").status_code, status)

    def test_details_include_nested_source_fields_without_changing_group_identity(self):
        row = vacancy()
        row.update(requirement={"experience": 0, "education": "Среднее", "qualification": "Допуск"},
                   conditions="Вахта", term={"text": "Оплата проезда"})
        conditions = to_item(row)["work_conditions"]
        self.assertEqual(conditions["experience_years"], 0)
        self.assertEqual(conditions["required_education"], "Среднее")
        self.assertEqual(conditions["qualification"], "Допуск")
        self.assertEqual(conditions["conditions"], "Вахта")
        self.assertEqual(conditions["terms"], "Оплата проезда")
        self.assertEqual(conditions["requirements"], "")
        self.assertIsNone(conditions["experience"])

    def test_missing_or_malformed_source_details_remain_absent(self):
        for value in (None, [], {}, {"experience": False, "qualification": "  "}):
            conditions = to_item({**vacancy(), "requirement": value, "term": []})["work_conditions"]
            self.assertNotIn("experience_years", conditions)
            self.assertNotIn("qualification", conditions)
            self.assertNotIn("terms", conditions)

    def test_grouping_data_preserves_single_address_and_conditions(self):
        item = vacancy()
        item['requirements'] = 'Опыт'
        result = to_item(item)
        self.assertEqual(result['work_address'], 'г Москва, улица Тестовая, 1')
        self.assertEqual(result['work_conditions']['requirements'], 'Опыт')
        item['addresses']['address'].append({'location': 'г Москва, улица Другая, 2'})
        self.assertIsNone(to_item(item)['work_address'])

    def test_cors_includes_configured_public_origin_and_keeps_local_origins(self):
        with patch.dict(os.environ, {"CORS_ORIGINS": "https://jobpilot.example.com/, https://staging.example.com"}, clear=False):
            origins = cors_origins()
        self.assertIn("https://jobpilot.example.com", origins)
        self.assertIn("https://staging.example.com", origins)
        self.assertIn("http://127.0.0.1:5173", origins)

    def test_moscow_rejects_other_region_when_vacancy_is_not_remote(self):
        self.assertFalse(matches_profile(vacancy(region="Брянская область", duty="Работа в офисе"), "Python-разработчик", "Москва", 180000, "Офис"))

    def test_remote_vacancy_in_another_city_is_rejected(self):
        self.assertFalse(matches_profile(vacancy(region="Брянская область"), "Python-разработчик", "Москва", 180000, "Удалённо"))

    def test_city_matches_structured_work_address_exactly(self):
        cases = [
            ("город Москва", "г Москва, улица Тестовая", "Москва", True),
            ("Московская область", "Московская область, г Химки, Московская улица", "Москва", False),
            ("Московская область", "Московская область, г Мытищи, Москва улица", "Москва", False),
            ("Московская область", "Московская область, г Химки, улица Тестовая", "Химки", True),
            ("Московская область", "Московская область, г Мытищи, улица Тестовая", "Мытищи", True),
            ("город Санкт-Петербург", "г Санкт-Петербург, улица Тестовая", "Санкт-Петербург", True),
            ("город Санкт-Петербург", "г Санкт-Петербург, улица Тестовая", "Москва", False),
            ("Московская область", "Московская область, г Москва, улица Тестовая", "Москва", False),
            ("Москва", "улица Тестовая, 1", "Москва", False),
            ("Москва", "улица Тестовая, 1", "", True),
        ]
        for region, location, query, expected in cases:
            with self.subTest(location=location, query=query):
                item = vacancy(region=region)
                item["addresses"] = {"address": [{"location": location}]}
                self.assertEqual(city_matches(item, query), expected)

    def test_unknown_or_mixed_addresses_do_not_match_a_city(self):
        item = vacancy()
        item.pop("addresses")
        self.assertFalse(city_matches(item, "Москва"))
        self.assertTrue(city_matches(item, ""))
        item["addresses"] = {"address": [{"location": "г Москва, улица Тестовая"}, {"location": "г Химки, улица Тестовая"}]}
        self.assertFalse(city_matches(item, "Москва"))

    def test_moscow_rejects_missing_or_conflicting_region_even_for_remote(self):
        for region in (None, {}, {"name": "Москва", "region_code": "7900000000000"}):
            with self.subTest(region=region):
                item = vacancy()
                item["region"] = region
                self.assertFalse(matches_profile(item, "", "Москва", None, "Удалённо"))
        item = vacancy()
        item["region"] = {"name": "Москва", "region_code": "7700000000000"}
        self.assertTrue(matches_profile(item, "", "Москва", None, "Удалённо"))

    def test_lifter_birobidzhan_moscow_text_is_excluded_from_api(self):
        item = vacancy(vacancy_id="6d7c4aa0-a1b5-11f0-bb7b-5dad8918ad3a", title="Лифтер", region="Еврейская автономная область")
        item["company"] = {"name": "ВНИИИНСТРУМЕНТ"}
        item["region"]["region_code"] = "7900000000000"
        item["addresses"] = {"address": [{"location": "Еврейская автономная область, г Биробиджан, СОТ Радуга территория, Большая улица, 49, Москва, Большая Семёновская улица, 49"}]}
        # The old implementation searched the string representation of the whole address list.
        self.assertIn("москва", normalize(item["addresses"]["address"]))
        self.assertFalse(city_matches(item, "Москва"))
        self.assertFalse(matches_profile(item, "", "Москва", None, "Удалённо"))

        async def handler(request):
            return httpx.Response(200, json={"results": {"vacancies": [{"vacancy": item}]}})
        real_client = httpx.AsyncClient
        with patch("app.main.httpx.AsyncClient", side_effect=lambda **kwargs: real_client(transport=httpx.MockTransport(handler))):
            response = TestClient(app).get("/api/vacancies", params={"city": "Москва", "work_format": "any", "per_page": 20})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["source_total"], 1)
        self.assertEqual(response.json()["items"], [])

    def test_city_filter_runs_on_each_source_page_before_result_limit(self):
        async def run():
            async def handler(request):
                offset = request.url.params["offset"]
                other = vacancy(vacancy_id=f"other-{offset}", region="Брянская область")
                other["addresses"] = {"address": [{"location": "Московская область, г Химки, Московская улица"}]}
                moscow = vacancy(vacancy_id=f"moscow-{offset}")
                return httpx.Response(200, json={"results": {"vacancies": [{"vacancy": other}, {"vacancy": moscow}]}})
            transport = httpx.MockTransport(handler)
            real_client = httpx.AsyncClient
            with patch("app.main.httpx.AsyncClient", side_effect=lambda **kwargs: real_client(transport=transport)):
                return [await vacancies(profession="", skills="", city="Москва", salary_min=None, work_format="any", page=page, per_page=1) for page in (0, 1)]
        pages = asyncio.run(run())
        self.assertEqual([[item["id"] for item in page["items"]] for page in pages], [["trudvsem-moscow-0"], ["trudvsem-moscow-1"]])
        self.assertTrue(all(page["matched_total"] == 1 and page["source_total"] == 2 for page in pages))

    def test_unknown_format_is_not_a_match(self):
        self.assertFalse(matches_profile(vacancy(duty="Удалённая работа", schedule="Полный рабочий день"), "Python-разработчик", "Москва", 180000, "Удалённо"))

    def test_any_format_accepts_known_and_unknown_format(self):
        self.assertTrue(matches_profile(vacancy(duty="Полный рабочий день"), "Python-разработчик", "Москва", 180000, "Любой"))

    def test_empty_profile_with_any_format_keeps_all_valid_vacancies(self):
        records = [
            {"vacancy": vacancy(vacancy_id="no-salary", salary_min=0, salary_max=0, duty="")},
            {"vacancy": vacancy(vacancy_id="other-city", region="Брянская область", duty="")},
        ]
        items, checked = filter_vacancies(records, "", "", None, "any")
        self.assertEqual(checked, 2)
        self.assertEqual({item["id"] for item in items}, {"trudvsem-no-salary", "trudvsem-other-city"})

    def test_known_maximum_below_required_salary_is_rejected(self):
        self.assertFalse(matches_profile(vacancy(salary_min=100000, salary_max=170000), "Python-разработчик", "Москва", 180000, "Удалённо"))

    def test_unknown_salary_is_not_a_match(self):
        self.assertFalse(matches_profile(vacancy(salary_min=0, salary_max=0), "Python-разработчик", "Москва", 180000, "Удалённо"))

    def test_relevant_backend_variant_matches_python_profile(self):
        self.assertTrue(matches_profile(vacancy(title="Backend-разработчик", duty="Удалённая работа"), "Python developer", "Москва", 180000, "Удалённо"))

    def test_filter_reports_only_matching_vacancies(self):
        records = [
            {"vacancy": vacancy(vacancy_id="matching")},
            {"vacancy": vacancy(vacancy_id="salary", salary_max=170000)},
            {"vacancy": vacancy(vacancy_id="city", region="Брянская область", duty="Работа в офисе")},
        ]
        items, checked = filter_vacancies(records, "Python-разработчик", "Москва", 180000, "Удалённо")
        self.assertEqual(checked, 3)
        self.assertEqual([item["id"] for item in items], ["trudvsem-matching"])

    def test_source_pagination_offset_and_count_are_preserved(self):
        async def run():
            async def handler(request):
                self.assertEqual(request.url.params["offset"], "1")
                return httpx.Response(200, json={"results": {"vacancies": [{"vacancy": vacancy()}]}})

            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
                return await fetch_trudvsem(client, "Python", 100, 1, "Python-разработчик", "Москва", 180000, "Удалённо")

        page = asyncio.run(run())
        self.assertEqual(page["source_total"], 1)
        self.assertEqual(len(page["items"]), 1)
        self.assertFalse(page["source_errors"])

    def test_read_timeout_is_not_retried_and_is_logged_without_query_data(self):
        async def run():
            calls = 0

            async def handler(request):
                nonlocal calls
                calls += 1
                raise httpx.ReadTimeout("read timed out", request=request)

            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
                with self.assertLogs("uvicorn.error", level="INFO") as logs:
                    result = await fetch_trudvsem(client, "private search", 100, 0, "", "", None, "any")
            return calls, result, logs.output

        calls, page, logs = asyncio.run(run())
        self.assertEqual(calls, 1)
        self.assertEqual(page["source_errors"][0]["status"], 504)
        self.assertTrue(any("host=opendata.trudvsem.ru" in line and "failure=read_timeout" in line for line in logs))
        self.assertFalse(any("private search" in line for line in logs))

    def test_feed_page_passes_source_limit_and_retries_same_offset(self):
        requests = []

        async def handler(request):
            self.assertEqual(request.extensions["timeout"], {"connect": 5, "read": 30, "write": 5, "pool": 5})
            requests.append((request.url.params["limit"], request.url.params["offset"]))
            if len(requests) == 1:
                raise httpx.ConnectError("connection interrupted", request=request)
            return httpx.Response(200, json={"results": {"vacancies": [{"vacancy": vacancy()}]}})

        real_client = httpx.AsyncClient
        transport = httpx.MockTransport(handler)
        with patch("app.main.httpx.AsyncClient", side_effect=lambda **kwargs: real_client(transport=transport, timeout=kwargs["timeout"])), self.assertLogs("uvicorn.error", level="INFO") as logs:
            response = TestClient(app).get(
                "/api/vacancies",
                params={"page": 2, "per_page": 50, "source_limit": 50, "city": "Москва", "work_format": "any"},
            )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(requests, [("50", "2"), ("50", "2")])
        self.assertEqual([item["id"] for item in response.json()["items"]], ["trudvsem-1"])
        self.assertEqual(response.json()["source_errors"], [])
        self.assertRegex(logs.output[-1], r"attempt=2 duration_ms=\d+ http_status=200")

    def test_total_deadline_includes_retry_backoff(self):
        calls = []
        async def handler(request):
            calls.append(request.url)
            return httpx.Response(503)
        async def run():
            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
                return await fetch_trudvsem(client, "", 50, 0, "", "", None, "any")
        with patch("app.main.SOURCE_DEADLINE_SECONDS", 0.03), self.assertLogs("uvicorn.error", level="INFO") as logs:
            page = asyncio.run(run())
        self.assertEqual((page["items"], page["checked_total"], page["source_errors"][0]["status"]), ([], 0, 504))
        self.assertEqual(len(calls), 1)
        self.assertIn("failure=total_timeout", logs.output[-1])

    def test_temporary_server_error_is_retried_once(self):
        async def run():
            calls = 0

            async def handler(request):
                nonlocal calls
                calls += 1
                if calls == 1:
                    return httpx.Response(503, request=request)
                return httpx.Response(200, json={"results": {"vacancies": [{"vacancy": vacancy()}]}}, request=request)

            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
                result = await fetch_trudvsem(client, "", 100, 0, "", "", None, "any")
            return calls, result

        calls, page = asyncio.run(run())
        self.assertEqual(calls, 2)
        self.assertEqual(len(page["items"]), 1)
        self.assertFalse(page["source_errors"])

    def test_forbidden_response_is_not_retried(self):
        async def run():
            calls = 0

            async def handler(request):
                nonlocal calls
                calls += 1
                return httpx.Response(403, request=request)

            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
                result = await fetch_trudvsem(client, "", 100, 0, "", "", None, "any")
            return calls, result

        calls, page = asyncio.run(run())
        self.assertEqual(calls, 1)
        self.assertEqual(page["source_errors"][0]["status"], 403)

    def test_dns_error_is_classified_for_diagnostics(self):
        request = httpx.Request("GET", "https://opendata.trudvsem.ru")
        error = httpx.ConnectError("dns failed", request=request)
        error.__cause__ = socket.gaierror("name not known")
        self.assertEqual(request_failure_kind(error), "dns_error")
