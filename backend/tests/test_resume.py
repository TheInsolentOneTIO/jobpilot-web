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
        self.assertIsNone(checked.filters.profession)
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
