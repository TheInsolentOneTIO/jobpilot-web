import asyncio
import logging
import os
import re
import secrets
import socket
import sqlite3
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated, Any
from urllib.parse import urlsplit

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, Header, HTTPException, Path as ApiPath, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from .source_cache import SourcePageCache
from . import local_vacancies
from .network_diagnostic import run_diagnostic
from .resume_ai import router as resume_router
from .search_filters import AdditionalFilters, Education, Employment, Experience, Schedule, format_matches

load_dotenv(Path(__file__).resolve().parents[1] / ".env")
@asynccontextmanager
async def lifespan(app: FastAPI):
    if vacancy_mode() == "sqlite":
        storage = os.getenv("VACANCY_SQLITE_STORAGE", "local").strip().lower()
        if storage == "local":
            yield
            return
        if storage != "s3":
            raise ValueError("VACANCY_SQLITE_STORAGE must be local or s3")
        from .snapshot_store import SnapshotStore
        store = SnapshotStore()
        app.state.snapshot_store = store
        await asyncio.to_thread(store.restore)
        delay = 0
        if not store.ready:
            ok = await asyncio.to_thread(store.refresh)
            # One early recovery attempt on a cold start, then normal backoff.
            delay = store.interval if ok else 5
        stop = asyncio.Event()
        task = asyncio.create_task(store.monitor(stop, delay))
        try:
            yield
        finally:
            stop.set()
            await task
            del app.state.snapshot_store
        return
    async with source_client() as client:
        app.state.source = client
        app.state.source_pages = SourcePageCache()
        try:
            yield
        finally:
            await app.state.source_pages.close()
            del app.state.source
            del app.state.source_pages


app = FastAPI(title="Prefora Job API", lifespan=lifespan)
app.include_router(resume_router)
TRUDVSEM_URL = "https://opendata.trudvsem.ru/api/v1/vacancies"
TRUDVSEM_HOST = urlsplit(TRUDVSEM_URL).hostname or "unknown"
TRUDVSEM_TIMEOUT = httpx.Timeout(connect=5.0, read=30.0, write=5.0, pool=5.0)
SOURCE_DEADLINE_SECONDS = 35
RETRYABLE_SOURCE_STATUSES = {408, 500, 502, 503, 504}
MAX_SOURCE_ATTEMPTS = 2
diagnostic_lock = asyncio.Lock()
diagnostic_last_started = 0.0
logger = logging.getLogger("uvicorn.error")
LOCAL_CORS_ORIGINS = ("http://localhost:5173", "http://127.0.0.1:5173")
PROFESSION_VARIANTS = {
    "python": ("python", "питон", "backend", "бэкенд", "django", "fastapi"),
    "javascript": ("javascript", "frontend", "фронтенд", "react", "vue", "angular"),
    "java": ("java", "spring"),
    "аналитик": ("аналитик", "analyst", "data scientist", "data analyst"),
    "дизайнер": ("дизайнер", "designer", "ux", "ui"),
}


def cors_origins() -> list[str]:
    """Return local origins plus explicitly configured public frontend origins."""
    configured = [
        origin.strip().rstrip("/")
        for origin in os.getenv("CORS_ORIGINS", "").split(",")
        if origin.strip() and origin.strip() != "*"
    ]
    return list(dict.fromkeys([*LOCAL_CORS_ORIGINS, *configured]))


app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins(),
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["X-Test-Token", "X-Fictional-Consent"],
)


@app.get("/api/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/api/internal/source-diagnostic", include_in_schema=False)
async def source_diagnostic(response: Response, x_diagnostic_secret: str = Header(default="")) -> dict[str, Any]:
    global diagnostic_last_started
    configured_secret = os.getenv("SOURCE_DIAGNOSTIC_SECRET", "")
    if vacancy_mode() == "sqlite" or not configured_secret or not secrets.compare_digest(x_diagnostic_secret.encode("utf-8"), configured_secret.encode("utf-8")):
        raise HTTPException(status_code=404, detail="Not found")
    if diagnostic_lock.locked():
        raise HTTPException(status_code=429, detail="Diagnostic already running")
    async with diagnostic_lock:
        now = time.monotonic()
        if diagnostic_last_started and now - diagnostic_last_started < 300:
            raise HTTPException(status_code=429, detail="Try again later")
        diagnostic_last_started = now
        response.headers["Cache-Control"] = "no-store"
        return await run_diagnostic()


def source_error(source: str, status: int, detail: str) -> dict[str, str | int]:
    return {"source": source, "status": status, "detail": detail}


def request_failure_kind(error: httpx.RequestError) -> str:
    """Classify transport errors without including request data in logs."""
    if isinstance(error, httpx.ReadTimeout):
        return "read_timeout"
    if isinstance(error, httpx.ConnectTimeout):
        return "connect_timeout"
    if isinstance(error, httpx.PoolTimeout):
        return "pool_timeout"

    current: BaseException | None = error
    while current is not None:
        if isinstance(current, socket.gaierror):
            return "dns_error"
        current = current.__cause__ or current.__context__
    return "connect_error" if isinstance(error, httpx.ConnectError) else "request_error"


def log_source_result(event: str, *, attempt: int, duration_ms: int, status: int | None = None, failure: str | None = None) -> None:
    """Log only source diagnostics, never query parameters or response content."""
    logger.info(
        "trudvsem event=%s host=%s attempt=%s duration_ms=%s http_status=%s failure=%s",
        event,
        TRUDVSEM_HOST,
        attempt,
        duration_ms,
        status,
        failure,
    )


def normalize(value: Any) -> str:
    return " ".join(str(value or "").lower().replace("ё", "е").split())


def profession_matches(vacancy: dict[str, Any], profession: str) -> bool:
    query = normalize(profession)
    if not query:
        return True
    title = normalize(vacancy.get("job-name"))
    for keyword, variants in PROFESSION_VARIANTS.items():
        if keyword in query and any(variant in title for variant in variants):
            return True
    meaningful_words = [word for word in query.split() if word not in {"разработчик", "developer", "инженер", "специалист"}]
    return bool(meaningful_words) and all(word in title for word in meaningful_words)


def work_locations(vacancy: dict[str, Any]) -> list[str]:
    addresses = vacancy.get("addresses")
    if not isinstance(addresses, dict):
        return []
    entries = addresses.get("address")
    if isinstance(entries, dict):
        entries = [entries]
    if not isinstance(entries, list):
        return []
    locations = []
    for entry in entries:
        if not isinstance(entry, dict) or not isinstance(entry.get("location"), str) or not entry["location"].strip():
            return []
        locations.append(entry["location"])
    return locations


def location_cities(parts: list[str]) -> list[str]:
    found = []
    for part in parts:
        match = re.fullmatch(r"(?:город\s+|г(?:\.\s*|\s+))(.+)", part) or re.fullmatch(r"(.+)\s+город", part)
        if match:
            found.append(match.group(1).strip())
    if not found and parts and parts[0] in {"москва", "санкт-петербург"}:
        return [parts[0]]
    return found


def location_parts(location: str) -> list[str]:
    return [normalize(part) for part in re.split(r"[,;]", location) if part.strip()]


def address_cities(vacancy: dict[str, Any]) -> list[str]:
    """Extract city names from the source's structured work addresses."""
    cities = []
    for location in work_locations(vacancy):
        found = location_cities(location_parts(location))
        if not found:
            return []
        cities.extend(found)
    return cities


NEARBY_REGIONS = {"москва": ("московская область", "50"), "санкт-петербург": ("ленинградская область", "47")}


def city_matches(vacancy: dict[str, Any], city: str, include_region: bool = False) -> bool:
    requested = normalize(city)
    if not requested:
        return True
    requested = re.sub(r"^(?:город\s+|г(?:\.\s*|\s+))", "", requested)
    region_data = vacancy.get("region")
    region = normalize(region_data.get("name")) if isinstance(region_data, dict) else ""
    region_code = str(region_data.get("region_code") or "").strip() if isinstance(region_data, dict) else ""
    if include_region and requested in NEARBY_REGIONS:
        oblast_name, oblast_code = NEARBY_REGIONS[requested]
        if region == oblast_name and (not region_code or region_code.startswith(oblast_code)):
            locations = work_locations(vacancy)
            # Two independent signals: the vacancy region and every listed workplace.
            for location in locations:
                parts = location_parts(location)
                if not parts or parts[0] != oblast_name:
                    return False
                cities = location_cities(parts)
                if not cities or any(name in NEARBY_REGIONS for name in cities):
                    return False
            return bool(locations)
    cities = address_cities(vacancy)
    if not cities or any(actual != requested for actual in cities):
        return False
    if requested in {"москва", "санкт-петербург"}:
        aliases = {requested, f"город {requested}", f"г. {requested}", f"г {requested}"}
        expected_code = "77" if requested == "москва" else "78"
        if region not in aliases or (region_code and not region_code.startswith(expected_code)):
            return False
    return True


def salary_matches(vacancy: dict[str, Any], salary_min: int | None) -> bool:
    if salary_min is None:
        return True
    lower = vacancy.get("salary_min") or 0
    upper = vacancy.get("salary_max") or 0
    if not lower and not upper:
        return False
    if upper and upper < salary_min:
        return False
    return lower >= salary_min or upper >= salary_min


def matches_profile(vacancy: dict[str, Any], profession: str, city: str, salary_min: int | None, work_format: str,
                    filters: AdditionalFilters = AdditionalFilters()) -> bool:
    return (
        profession_matches(vacancy, profession)
        and format_matches(vacancy, work_format)
        and city_matches(vacancy, city, filters.include_region)
        and salary_matches(vacancy, salary_min)
        and filters.matches(vacancy)
    )


def to_item(vacancy: dict[str, Any]) -> dict[str, Any]:
    cities = address_cities(vacancy)
    addresses = vacancy.get("addresses")
    entries = addresses.get("address") if isinstance(addresses, dict) else None
    if isinstance(entries, dict):
        entries = [entries]
    work_address = entries[0].get("location") if isinstance(entries, list) and len(entries) == 1 and isinstance(entries[0], dict) and isinstance(entries[0].get("location"), str) else None
    work_addresses = list(dict.fromkeys(
        entry["location"].strip() for entry in (entries if isinstance(entries, list) else [])
        if isinstance(entry, dict) and isinstance(entry.get("location"), str) and entry["location"].strip()
    ))
    # Keep the original six fields intact: saved group identities depend on them.
    conditions = {key: vacancy.get(key) for key in ("duty", "requirements", "schedule", "employment", "experience", "education")}
    shift = vacancy.get("shift")
    if isinstance(shift, list):
        conditions["shift"] = [label.strip() for label in shift if isinstance(label, str) and label.strip()]
    requirement = vacancy.get("requirement")
    requirement = requirement if isinstance(requirement, dict) else {}
    term = vacancy.get("term")
    for key, value in {
        "qualification": requirement.get("qualification") or vacancy.get("qualification"),
        "required_education": requirement.get("education"),
        "experience_years": requirement.get("experience"),
        "conditions": vacancy.get("conditions"),
        "description": vacancy.get("description"),
        "terms": term.get("text") if isinstance(term, dict) else None,
    }.items():
        if (isinstance(value, str) and value.strip()) or (key == "experience_years" and type(value) is int and value >= 0):
            conditions[key] = value
    return {
        "id": f"trudvsem-{vacancy['id']}", "title": vacancy.get("job-name") or "Без названия",
        "company": (vacancy.get("company") or {}).get("name"),
        "salary_from": vacancy.get("salary_min"), "salary_to": vacancy.get("salary_max"), "currency": vacancy.get("currency"),
        "city": cities[0].title() if cities and len(set(cities)) == 1 else None, "work_address": work_address,
        "work_addresses": work_addresses,
        "work_conditions": conditions, "url": vacancy.get("vac_url"), "source": "Работа России",
    }


def filter_vacancies(records: list[Any], profession: str, city: str, salary_min: int | None, work_format: str,
                     filters: AdditionalFilters = AdditionalFilters(), check_limit: int | None = None
                     ) -> tuple[list[dict[str, Any]], int]:
    items = []
    checked = 0
    for entry in records:
        data = entry.get("vacancy") if isinstance(entry, dict) else None
        if not isinstance(data, dict) or not data.get("id"):
            continue
        checked += 1
        if matches_profile(data, profession, city, salary_min, work_format, filters):
            items.append(to_item(data))
        if checked == check_limit:
            break
    return items, checked


async def get_source_response(client: httpx.AsyncClient, url: str, *, params: dict[str, str | int] | None = None, retry: bool = False) -> httpx.Response:
    started = time.perf_counter()
    attempts = MAX_SOURCE_ATTEMPTS if retry else 1
    attempt = 1
    try:
        # A read timeout bounds an idle read. This deadline also bounds redirects,
        # slow streaming bodies, backoff and all attempts combined.
        async with asyncio.timeout(SOURCE_DEADLINE_SECONDS):
            while True:
                attempt_started = time.perf_counter()
                try:
                    response = await client.get(url, params=params)
                except httpx.RequestError as error:
                    elapsed = round((time.perf_counter() - attempt_started) * 1000)
                    log_source_result("transport_error", attempt=attempt, duration_ms=elapsed, failure=request_failure_kind(error))
                    if attempt == attempts or not isinstance(error, (httpx.ConnectError, httpx.ConnectTimeout)):
                        raise
                else:
                    elapsed = round((time.perf_counter() - attempt_started) * 1000)
                    log_source_result("response", attempt=attempt, duration_ms=elapsed, status=response.status_code)
                    if attempt == attempts or response.status_code not in RETRYABLE_SOURCE_STATUSES:
                        return response
                await asyncio.sleep(0.2)
                attempt += 1
    except TimeoutError:
        elapsed = round((time.perf_counter() - started) * 1000)
        log_source_result("transport_error", attempt=attempt, duration_ms=elapsed, failure="total_timeout")
        raise


async def load_source_page(client: httpx.AsyncClient, text: str, limit: int, offset: int):
    def failed(status: int, message: str):
        return None, source_error("Работа России", status, message)

    try:
        response = await get_source_response(client, TRUDVSEM_URL, params={"text": text, "limit": limit, "offset": offset}, retry=True)
    except (TimeoutError, httpx.TimeoutException):
        return failed(504, "Work Russia API request timed out")
    except httpx.RequestError:
        return failed(502, "Work Russia API is unavailable")
    if response.is_error:
        return failed(response.status_code, f"Work Russia API returned {response.status_code}")
    try:
        payload = response.json()
        meta = payload.get("meta") or {}
        total = meta.get("total")
        total = total if type(total) is int and total >= 0 else None
        stride = meta.get("limit")
        stride = stride if type(stride) is int and 0 < stride <= limit else limit
        records = (payload.get("results") or {}).get("vacancies")
        if records is None and total == 0:
            records = []
        if not isinstance(records, list):
            raise ValueError("Missing vacancy list")
    except (ValueError, AttributeError):
        return failed(502, "Work Russia API returned invalid vacancy data")
    return (records, total, stride), None


async def fetch_trudvsem(client: httpx.AsyncClient, text: str, limit: int, offset: int, profession: str, city: str,
                         salary_min: int | None, work_format: str, filters: AdditionalFilters = AdditionalFilters(),
                         check_limit: int | None = None, cache: SourcePageCache | None = None) -> dict[str, Any]:
    async def load():
        return await load_source_page(client, text, limit, offset)

    if cache is None:
        payload, error = await load()
        stamp, origin = (time.time(), "fresh") if payload is not None else (None, None)
    else:
        payload, error, stamp, origin = await cache.get((text, limit, offset), load)
    if payload is None:
        return {"items": [], "source_total": 0, "checked_total": 0, "matched_total": 0,
                "available_total": None, "has_more": None, "source_errors": [error]}
    records, total, stride = payload
    items, checked = filter_vacancies(records, profession, city, salary_min, work_format, filters, check_limit)
    # offset is the page index. A short page alone does not establish exhaustion.
    has_more = None if total is None else offset * stride + len(records) < total
    return {"items": items, "source_total": len(records), "checked_total": checked, "matched_total": len(items),
            "available_total": total, "has_more": has_more, "source_errors": [error] if error else [],
            "data_origin": origin, "updated_at": round(stamp * 1000)}


def source_client() -> httpx.AsyncClient:
    return httpx.AsyncClient(proxy=os.getenv("HTTP_PROXY") or None, timeout=TRUDVSEM_TIMEOUT, follow_redirects=True)


def vacancy_mode():
    mode = os.getenv("VACANCY_SOURCE", "api").strip().lower()
    if mode not in {"sqlite", "api"}:
        raise HTTPException(503, "Unknown vacancy source")
    return mode


async def local_read(request, fn, *args):
    store = getattr(request.app.state, "snapshot_store", None) if request else None
    if os.getenv("VACANCY_SQLITE_STORAGE", "local").strip().lower() != "local" and store is None:
        raise HTTPException(503, "Локальная база вакансий недоступна")
    try:
        return await asyncio.to_thread(fn, *args, store=store)
    except (sqlite3.Error, OSError, KeyError):
        raise HTTPException(503, "Локальная база вакансий недоступна")


@app.get("/api/vacancy-source")
async def vacancy_source(request: Request):
    return await local_read(request, local_vacancies.source_info) if vacancy_mode() == "sqlite" else {"mode": "api"}


@asynccontextmanager
async def active_source(request: Request | None):
    # Direct calls and ASGI clients without lifespan still get a scoped client.
    client = getattr(request.app.state, "source", None) if request is not None else None
    if client is not None:
        yield client
    else:
        async with source_client() as scoped:
            yield scoped


SourceId = Annotated[str, ApiPath(pattern=r"^[a-zA-Z0-9_-]{1,64}$")]


@app.get("/api/vacancies/{company_code}/{vacancy_id}")
async def vacancy_details(company_code: SourceId, vacancy_id: SourceId, request: Request) -> dict[str, Any]:
    if vacancy_mode() == "sqlite":
        row = await local_read(request, local_vacancies.details, company_code, vacancy_id)
        if row is None:
            raise HTTPException(404, "Vacancy not found")
        return to_item(row)
    async with active_source(request) as client:
        try:
            response = await get_source_response(client, f"{TRUDVSEM_URL}/vacancy/{company_code}/{vacancy_id}")
            response.raise_for_status()
            rows = response.json()["results"]["vacancies"]
        except (TimeoutError, httpx.TimeoutException):
            raise HTTPException(504, "Work Russia API request timed out")
        except httpx.HTTPStatusError as error:
            status = error.response.status_code
            raise HTTPException(status if status in {404, 429, 504} else 502, "Vacancy unavailable")
        except (httpx.RequestError, KeyError, ValueError, TypeError):
            raise HTTPException(502, "Work Russia API is unavailable")
    if not isinstance(rows, list):
        raise HTTPException(502, "Invalid vacancy response from Work Russia API")
    for row in rows:
        vacancy = row.get("vacancy") if isinstance(row, dict) else None
        if isinstance(vacancy, dict) and vacancy.get("id") == vacancy_id:
            return to_item(vacancy)
    raise HTTPException(404, "Vacancy not found")


@app.get("/api/vacancies")
async def vacancies(
    profession: str = Query(default="", max_length=150),
    skills: str = Query(default="", max_length=200),
    city: str = Query(default="", max_length=100),
    salary_min: int | None = Query(default=None, ge=0),
    work_format: str = Query(default="", max_length=30),
    page: int = Query(default=0, ge=0),
    per_page: int = Query(default=20, ge=1, le=100),
    source_limit: Annotated[int, Query(ge=1, le=100)] = 100,
    check_limit: Annotated[int | None, Query(ge=1, le=100)] = None,
    experience: Experience = "any",
    education: Education = "any",
    employment: Employment = "any",
    schedule: Schedule = "any",
    include_region: bool = False,
    request: Request = None,
) -> dict[str, Any]:
    text = profession or skills
    filters = AdditionalFilters(experience=experience, education=education, employment=employment,
                                schedule=schedule, include_region=include_region)
    if vacancy_mode() == "sqlite":
        rows, total, info = await local_read(request, local_vacancies.page, profession, skills, source_limit, page, profession_matches)
        items, checked = filter_vacancies(rows, profession, city, salary_min, work_format, filters, check_limit)
        return {"items": items[:per_page], "source_total": len(rows), "checked_total": checked,
                "matched_total": len(items), "available_total": total, "has_more": (page + 1) * source_limit < total,
                "data_origin": "sqlite", "updated_at": info["updated_at"], "snapshot": info, "source_errors": []}
    cache = getattr(request.app.state, "source_pages", None) if request is not None else None
    async with active_source(request) as client:
        result = await fetch_trudvsem(client, text, source_limit, page, profession, city, salary_min, work_format, filters, check_limit, cache)
    return {**result, "items": result["items"][:per_page]}
