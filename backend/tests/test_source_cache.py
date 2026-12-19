import asyncio
import unittest
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from app.main import app
from app.source_cache import SourcePageCache


class SourceCacheTests(unittest.IsolatedAsyncioTestCase):
    async def test_single_flight_fresh_stale_and_expired(self):
        cache = SourcePageCache()
        calls = 0
        failure = {"status": 504}

        async def load():
            nonlocal calls
            calls += 1
            await asyncio.sleep(0)
            return ([{"vacancy": {"id": "one"}}], 1, 50), None

        async def fail():
            return None, failure

        with patch("app.source_cache.time.time", return_value=1000) as clock:
            responses = await asyncio.gather(*(cache.get(("python", 50, 0), load) for _ in range(5)))
            self.assertEqual(calls, 1)
            self.assertTrue(all(row == responses[0] for row in responses))
            self.assertEqual(responses[0][3], "fresh")
            clock.return_value = 1899
            self.assertEqual((await cache.get(("python", 50, 0), fail))[1:], (None, 1000, "cache"))
            clock.return_value = 1900
            stale = await cache.get(("python", 50, 0), fail)
            self.assertEqual(stale[1:], (failure, 1000, "cache"))
            clock.return_value = 1000 + 86400
            self.assertEqual(await cache.get(("python", 50, 0), fail), (None, failure, None, None))
            self.assertFalse(cache.entries)
            self.assertEqual(cache.size, 0)

    async def test_limits(self):
        cache = SourcePageCache()

        async def load():
            return {"page": "a" * 20}, None

        with patch("app.source_cache.MAX_ENTRIES", 2), patch("app.source_cache.MAX_BYTES", 65):
            for key in range(4):
                await cache.get(key, load)
            self.assertEqual(list(cache.entries), [2, 3])
            self.assertLessEqual(cache.size, 65)

    @patch.dict("os.environ", VACANCY_SOURCE="api")
    def test_lifespan_reuses_client_and_caches_raw_page_across_local_filters(self):
        requests = []

        def source(request):
            requests.append(request.url)
            return httpx.Response(200, json={"results": {"vacancies": [
                {"vacancy": {"id": "abc", "job-name": "Python", "salary_min": 100000}},
            ]}})

        client = httpx.AsyncClient(transport=httpx.MockTransport(source))
        with patch("app.main.source_client", return_value=client) as factory:
            with TestClient(app) as http:
                first = http.get("/api/vacancies?profession=Python").json()
                second = http.get("/api/vacancies?profession=Python&salary_min=200000").json()
                self.assertEqual([first["data_origin"], second["data_origin"]], ["fresh", "cache"])
                self.assertEqual(first["updated_at"], second["updated_at"])
                self.assertEqual((first["matched_total"], second["matched_total"]), (1, 0))
                self.assertEqual(len(requests), 1)
            self.assertTrue(client.is_closed)
            factory.assert_called_once()
