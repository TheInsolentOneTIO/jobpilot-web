import io
import json
import os
import unittest
from unittest.mock import patch
from zipfile import ZipFile

import httpx
from fastapi.testclient import TestClient
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from app import resume_ai as ai
from app.main import app
from app.resume_text import DOCX, MAX_BYTES, PDF, TXT, extract


def result():
    return {"profile": dict.fromkeys(ai.Profile.model_fields), "filters": dict.fromkeys(ai.Filters.model_fields)}


def pdf(with_text):
    writer = PdfWriter()
    page = writer.add_blank_page(300, 300)
    if with_text:
        font = DictionaryObject({NameObject(k): NameObject(v) for k, v in
                                 {"/Type": "/Font", "/Subtype": "/Type1", "/BaseFont": "/Helvetica"}.items()})
        page[NameObject("/Resources")] = DictionaryObject({NameObject("/Font"): DictionaryObject({NameObject("/F"): font})})
        stream = DecodedStreamObject()
        stream.set_data(b"BT /F 14 Tf 20 200 Td (Fictional Resume) Tj ET")
        page[NameObject("/Contents")] = writer._add_object(stream)
    output = io.BytesIO()
    writer.write(output)
    return output.getvalue()


class ResumeTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        self.token = "x" * 32
        self.headers = {"X-Test-Token": self.token, "X-Fictional-Consent": "yes", "Content-Type": TXT}
        self.enterContext(patch.dict(os.environ, JOBPILOT_AI_MODE="test", JOBPILOT_AI_TEST_TOKEN=self.token, ZAI_API_KEY="test"))
        ai.starts.clear()

    def post(self, action, data, headers=None):
        return self.client.post("/api/resume/" + action, content=data, headers=self.headers if headers is None else headers)

    def test_extract_pdf_docx_txt(self):
        self.assertIn("Fictional Resume", extract(pdf(True), PDF))
        doc = io.BytesIO()
        with ZipFile(doc, "w") as archive:
            archive.writestr("word/document.xml", '<document xmlns="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><p><r><t>Тестовый</t></r><r><t> профиль</t></r></p></document>')
        self.assertEqual(extract(doc.getvalue(), DOCX), "Тестовый профиль")
        response = self.post("extract", "Тестовый профиль\nТелефон: +7 000 000-00-00".encode("utf-16"))
        self.assertEqual(response.json(), {"text": "Тестовый профиль"})
        self.assertEqual(response.headers["cache-control"], "no-store")

    def test_unreadable_documents_and_limits(self):
        for data, mime in [(pdf(False), PDF), (b"invalid", DOCX), (b"\xff\xff", TXT)]:
            res = self.post("extract", data, {**self.headers, "Content-Type": mime})
            self.assertEqual(res.status_code, 422)
            self.assertIn("вручную", res.json()["detail"])
        self.assertEqual(self.post("extract", b"x" * (MAX_BYTES + 1)).status_code, 413)
        self.assertEqual(self.post("analyze", b"x" * 16001).status_code, 413)

    def test_gate_consent_and_global_limits(self):
        self.assertEqual(self.post("analyze", b"text", {}).status_code, 403)
        self.assertEqual(self.post("analyze", b"text", {"X-Test-Token": self.token}).status_code, 400)
        with patch.dict(os.environ, JOBPILOT_AI_MODE="off"):
            self.assertEqual(self.post("extract", b"text").status_code, 503)
        with patch.object(ai, "busy", True):
            self.assertEqual(self.post("analyze", b"text").status_code, 429)
        ai.starts.extend([ai.time.monotonic()] * 6)
        self.assertEqual(self.post("extract", b"text").status_code, 429)
        ai.starts.clear()
        ai.starts.extend([ai.time.monotonic() - 120] * 30)
        self.assertEqual(self.post("analyze", b"fictional resume").status_code, 429)
        self.assertEqual(self.client.get("/api/health").status_code, 200)

    def test_browser_preflight_and_missing_provider_key(self):
        preflight = self.client.options("/api/resume/analyze", headers={
            "Origin": "http://127.0.0.1:5173", "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "x-test-token,x-fictional-consent,content-type"})
        self.assertEqual(preflight.status_code, 200)
        self.assertEqual(preflight.headers["access-control-allow-origin"], "http://127.0.0.1:5173")
        with patch.dict(os.environ, ZAI_API_KEY=""):
            res = self.post("analyze", b"fictional resume")
            self.assertEqual(res.status_code, 503)

    def test_strict_schema_and_grounding(self):
        data = result()
        source = "Мне 28 лет. Живу в Омске. Работал поваром.\nЖелаемая должность: аналитик\nЖелаемая зарплата: 80 000 ₽"
        data["profile"]["age"] = 39
        data["profile"]["name"] = "Выдуманное имя"
        data["profile"]["experience"] = "Работал поваром"
        for k, v, evidence in [("city","Омск","Живу в Омске"), ("profession","повар","Желаемая должность: аналитик"),
                               ("salary",80000,"Желаемая зарплата: 80 000 ₽"), ("education","higher","другая цитата")]:
            data["filters"][k] = {"value":v,"evidence":evidence}
        checked = ai.parse_analysis(json.dumps(data), source)
        self.assertIsNone(checked.profile.age)
        self.assertIsNone(checked.profile.name)
        self.assertEqual(checked.profile.experience, "Работал поваром")
        self.assertIsNone(checked.filters.city)
        self.assertEqual(checked.filters.profession.value, "аналитик")
        self.assertIsNone(checked.filters.education)
        self.assertEqual(checked.filters.salary.value, 80000)
        data["profile"]["age"] = 28
        data["filters"]["profession"]["value"] = "аналитик"
        checked = ai.parse_analysis(json.dumps(data), source)
        self.assertEqual(checked.filters.profession.value, "аналитик")
        self.assertEqual(checked.profile.age, 28)
        data["filters"]["format"] = {"value":"Гибрид","evidence":"Работал поваром"}
        with self.assertRaises(ValueError):
            ai.parse_analysis(json.dumps(data), source)

    def provider(self, handler):
        actual = httpx.AsyncClient
        return patch("app.resume_ai.httpx.AsyncClient", side_effect=lambda **kw: actual(transport=httpx.MockTransport(handler), **kw))

    def test_search_preferences_from_short_quotes_or_missing_suggestions(self):
        source = ("Желаемая должность: Python-разработчик\nГород работы: Москва\n"
                  "Минимальная зарплата: 100 000 рублей\nОбщий опыт работы: 2 года\n"
                  "Образование: высшее, направление подготовки: Информационные технологии\n"
                  "Навыки: Python, SQL, Git")
        data = result()
        data["profile"].update(education="высшее", skills="Python, SQL, Git")
        for key, value, evidence in [("profession", "Python-разработчик", "Python-разработчик"),
                                     ("city", "Москва", "Москва"), ("salary", 100000, "100 000 рублей"),
                                     ("experience", "under_1", "2 года"), ("skills", "Python, SQL, Git", "Навыки: Python, SQL, Git")]:
            data["filters"][key] = {"value": value, "evidence": evidence}

        def provider(req):
            self.assertEqual(json.loads(req.content)["messages"][-1]["content"], source)
            return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": json.dumps(data)}}]})

        for missing in [False, True]:
            with self.subTest(missing=missing), self.provider(provider):
                if missing:
                    data["filters"] = result()["filters"]
                response = self.post("analyze", source.encode())
                self.assertEqual(response.status_code, 200)
                output = response.json()
                self.assertEqual(output["profile"]["specialty"], "Информационные технологии")
                self.assertEqual(output["profile"]["education"], "высшее")
                self.assertEqual(output["profile"]["skills"], "Python, SQL, Git")
                actual = {k: v["value"] for k, v in output["filters"].items() if v}
                self.assertEqual(actual, {"profession": "Python-разработчик", "salary": 100000,
                                          "city": "Москва", "experience": "1_3"})

    def test_other_grounded_recommendations_are_preserved(self):
        source = ("Ищу работу. Высшее образование. Полная занятость. Гибкий график. "
                  "Удалённая работа. Рассматриваю предложения по направлению «Продажи».")
        data = result()
        for key, value, quote in [("education", "higher", "Высшее образование"), ("employment", "full", "Полная занятость"),
                                  ("schedule", "flexible", "Гибкий график"), ("format", "Удалённо", "Удалённая работа")]:
            data["filters"][key] = {"value": value, "evidence": quote}
        parsed = ai.parse_analysis(json.dumps(data), source)
        self.assertEqual(parsed.filters.model_dump(), data["filters"])
        self.assertIsNone(parsed.profile.specialty)

    def test_experience_boundaries_and_ranges(self):
        for duration, expected in [("без опыта", "no_experience"), ("9 месяцев", "under_1"),
                                   ("1 год", "under_1"), ("1 год 2 месяца", "1_3"), ("24 месяца", "1_3"),
                                   ("1–3 года", "1_3"), ("3 года", "1_3"), ("4 года", "3_5"),
                                   ("5 лет", "3_5"), ("более 5 лет", "over_5"), ("2–4 года", None)]:
            with self.subTest(duration=duration):
                source = "Опыт работы: " + duration
                data = result()
                data["filters"]["experience"] = {"value": "under_1", "evidence": duration}
                value = ai.parse_analysis(json.dumps(data), source).filters.experience
                self.assertEqual(value.value if value else None, expected)

    def test_total_work_tenure_overrides_raw_glm_filter_for_shorter_position(self):
        for heading in ("Общий стаж работы: 2 года", "Мой суммарный стаж работы составляет 24 месяца",
                        "Общий профессиональный опыт: 2 года коммерческой разработки"):
            source = heading + "\nОпыт: 8 месяцев"
            for raw in (None, {"value": "under_1", "evidence": "8 месяцев"}):
                with self.subTest(source=source, raw=raw):
                    data = result()
                    data["filters"]["experience"] = raw
                    with self.provider(lambda _: httpx.Response(200, json={"choices": [
                        {"finish_reason": "stop", "message": {"content": json.dumps(data)}}]})):
                        response = self.post("analyze", source.encode())
                    self.assertEqual(response.status_code, 200)
                    checked = response.json()["filters"]["experience"]
                    self.assertEqual(checked["value"], "1_3")
                    self.assertIn(checked["evidence"], source)

    def test_numeric_tenure_with_description_is_not_lost(self):
        for duration in ("2 года коммерческой разработки", "24 месяца работы", "1 год, 6 месяцев"):
            with self.subTest(duration=duration):
                checked = ai.parse_analysis(json.dumps(result()), "Опыт работы: " + duration)
                self.assertEqual(checked.filters.experience.value, "1_3")

    def test_past_roles_residence_studies_and_salary_ceiling_are_not_minimums(self):
        source = ("Живу в Омске. Работал поваром. Учился 4 года.\n"
                  "Желаемая зарплата: до 90 тыс. рублей\nОбразование: высшее")
        data = result()
        for key, value, quote in [("city", "Омск", "Живу в Омске"), ("profession", "повар", "Работал поваром"),
                                  ("experience", "3_5", "Учился 4 года"), ("salary", 90000, "Желаемая зарплата: до 90 тыс. рублей")]:
            data["filters"][key] = {"value": value, "evidence": quote}
        parsed = ai.parse_analysis(json.dumps(data), source)
        self.assertEqual(parsed.filters.model_dump(), result()["filters"])
        self.assertIsNone(parsed.profile.specialty)

    def test_search_section_and_separate_past_positions(self):
        source = ("Пожелания к работе:\nДолжность: Инженер по качеству\nГород: Томск\n"
                  "Зарплатные ожидания:\nот 85 тыс. рублей\nКлючевые слова для поиска: ISO\n"
                  "Опыт работы:\nДолжность: Лаборант\nГород: Омск\n"
                  "Образование: бакалавриат по направлению «Управление качеством»")
        checked = ai.parse_analysis(json.dumps(result()), source)
        self.assertEqual(checked.profile.specialty, "Управление качеством")
        self.assertEqual(checked.filters.profession.value, "Инженер по качеству")
        self.assertEqual(checked.filters.city.value, "Томск")
        self.assertEqual(checked.filters.salary.value, 85000)
        self.assertEqual(checked.filters.skills.value, "ISO")

    def test_short_model_quote_from_prose_and_ambiguous_cities(self):
        source = "Живу в Перми. Ищу работу в Москве. У меня 24 месяца опыта работы."
        data = result()
        data["filters"]["city"] = {"value": "Москва", "evidence": "Москве"}
        data["filters"]["experience"] = {"value": "under_1", "evidence": "24 месяца"}
        checked = ai.parse_analysis(json.dumps(data), source)
        self.assertEqual(checked.filters.city.value, "Москва")
        self.assertEqual(checked.filters.experience.value, "1_3")
        data["filters"]["city"]["evidence"] = "Москва"
        checked = ai.parse_analysis(json.dumps(data), "Желаемый город: Москва или Казань")
        self.assertIsNone(checked.filters.city)

    def test_preferences_in_prose_do_not_require_nominative_case_in_evidence(self):
        source = ("Ищу вакансию Python-разработчика в Москве с зарплатой от 100 тыс. рублей. "
                  "У меня два года опыта работы. На прошлой работе получал 70 тысяч рублей.")
        data = result()
        for key, value, quote in [("profession", "Python-разработчик", "Python-разработчика"),
                                  ("city", "Москва", "в Москве"), ("salary", 100000, "100 тыс. рублей"),
                                  ("experience", "under_1", "два года опыта работы")]:
            data["filters"][key] = {"value": value, "evidence": quote}
        parsed = ai.parse_analysis(json.dumps(data), source)
        self.assertEqual({k: v["value"] for k, v in parsed.filters.model_dump().items() if v},
                         {"profession": "Python-разработчик", "city": "Москва", "salary": 100000, "experience": "1_3"})

    def test_total_experience_precedes_job_tenure_and_previous_office_city(self):
        source = ("Общий опыт работы: 2 года\nОпыт работы:\nДолжность: Дизайнер\n"
                  "Опыт: 8 месяцев\nГород работы: Самара")
        data = result()
        data["filters"]["city"] = {"value": "Самара", "evidence": "Город работы: Самара"}
        parsed = ai.parse_analysis(json.dumps(data), source)
        self.assertIsNone(parsed.filters.city)
        self.assertEqual(parsed.filters.experience.value, "1_3")

    def test_provider_payload_redacted_and_fenced_json(self):
        def handler(req):
            self.assertEqual(str(req.url), ai.URL)
            payload = json.loads(req.content)
            self.assertEqual(req.headers["Authorization"], "Bearer test")
            self.assertEqual(payload["model"], "glm-4.5-flash")
            sent = payload["messages"][-1]["content"]
            for contact in ["fictional@example.org", "900", "@fixture", "https://"]:
                self.assertNotIn(contact, sent)
            return httpx.Response(200, json={"choices":[{"finish_reason":"stop","message":{"content":chr(96)*3+"json\n"+json.dumps(result())+"\n"+chr(96)*3}}]})
        with self.provider(handler):
            res = self.post("analyze", "Вымышленный тест. fictional@example.org @fixture +7 (900) 123-45-67 https://example.org".encode())
            self.assertEqual(res.json(), result())

    def test_provider_failures(self):
        def timeout(req):
            raise httpx.ReadTimeout("timeout")
        for status, expected in [(401,502),(429,429),(503,502),(200,502),(0,504)]:
            with self.subTest(status=status), self.provider((lambda _: httpx.Response(status, text="invalid")) if status else timeout):
                res = self.post("analyze", b"fictional resume")
                self.assertEqual(res.status_code, expected)
                self.assertNotIn("Bearer", res.text)
                self.assertFalse(ai.busy)
