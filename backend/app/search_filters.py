"""Strict filters on structured fields from the Work Russia vacancy list."""

import math
import re
from dataclasses import dataclass
from typing import Any, Literal

Experience = Literal["any", "no_experience", "under_1", "1_3", "3_5", "over_5"]
Education = Literal["any", "none", "secondary", "vocational", "higher"]
Employment = Literal["any", "full", "part", "temporary", "internship"]
Schedule = Literal["any", "full_day", "shift", "flexible", "rotation"]


def label(value: Any) -> str:
    if not isinstance(value, str):
        return ""
    return " ".join(value.casefold().replace("ё", "е").split())


EDUCATION = {
    # The source also publishes this exact label with a Latin initial T.
    "none": {"не требуется", "образование не требуется", "без требований к образованию",
             "требования не предъявляются", "tребования не предъявляются"},
    "secondary": {"среднее", "среднее общее", "среднее общее образование", "среднее (полное) общее"},
    "vocational": {"среднее профессиональное", "среднее профессиональное образование",
                   "среднее профессиональное образование - подготовка квалифицированных рабочих, служащих",
                   "среднее профессиональное образование - подготовка специалистов среднего звена"},
    "higher": {"высшее", "высшее образование", "высшее образование - бакалавриат",
               "высшее образование - специалитет", "высшее образование - магистратура",
               "высшее образование - специалитет, магистратура",
               "высшее образование - подготовка кадров высшей квалификации"},
}
EMPLOYMENT = {
    "full": {"полная", "полная занятость"},
    "part": {"частичная", "частичная занятость"},
    "temporary": {"временная", "временная работа", "временная занятость", "проектная/временная работа"},
    "internship": {"стажировка"},
}
SCHEDULE = {
    "full_day": {"полный день", "полный рабочий день"},
    "shift": {"сменная работа", "сменный график", "сменный график работы"},
    "flexible": {"гибкий график", "гибкий график работы", "режим гибкого рабочего времени"},
    "rotation": {"вахтовый метод", "вахтовый метод работы", "работа вахтовым методом"},
}
WORK_FORMAT = {
    "удаленно": {"удаленная", "удаленная работа", "дистанционная работа",
                 "дистанционная (удаленная) работа", "дистанционная (удаленная работа)"},
    "офис": {"офис", "в офисе", "работа в офисе"},
    "гибрид": {"гибрид", "гибридный формат", "гибридная работа"},
}


def format_matches(vacancy: dict[str, Any], work_format: str) -> bool:
    requested = label(work_format)
    if requested in {"", "any", "любой"}:
        return True
    markers = WORK_FORMAT.get(requested, set())
    return label(vacancy.get("schedule")) in markers or label(vacancy.get("employment")) in markers


NUMBER = r"\d+(?:[.,]\d+)?"
YEARS = r"(?:год|года|лет)"
MONTHS = r"(?:месяц|месяца|месяцев)"
DURATION_RANGE = re.compile(rf"(?:от\s+)?({NUMBER})\s*({YEARS}|{MONTHS})?\s*(?:[-–—]|до)\s*({NUMBER})\s*({YEARS}|{MONTHS})?")
DURATION = re.compile(rf"(?:(от|до|более)\s+)?({NUMBER})\s*({YEARS}|{MONTHS})?")


def years(number: str, unit: str | None) -> float:
    return float(number.replace(",", ".")) / (12 if unit and unit.startswith("месяц") else 1)


def experience_range(value: Any) -> tuple[float, float] | None:
    """Read years or an explicit interval only from requirement.experience."""
    if type(value) in (int, float):
        return (value, value) if value >= 0 and (type(value) is int or math.isfinite(value)) else None
    text = label(value)
    if text in {"без опыта", "опыт не требуется", "не требуется"}:
        return (0, 0)
    interval = DURATION_RANGE.fullmatch(text)
    if interval:
        lower, lower_unit, upper, upper_unit = interval.groups()
        low, high = years(lower, lower_unit or upper_unit), years(upper, upper_unit or lower_unit)
        return (low, high) if math.isfinite(high) and low <= high else None
    point = DURATION.fullmatch(text)
    if not point:
        return None
    qualifier, number, unit = point.groups()
    required = years(number, unit)
    if not math.isfinite(required):
        return None
    if qualifier == "до":
        return (0, required)
    if qualifier == "от":
        return (required, math.inf)
    if qualifier == "более":
        return (math.nextafter(required, math.inf), math.inf)
    return (required, required)


def experience_matches(value: Any, requested: Experience) -> bool:
    if requested == "any":
        return True
    bounds = experience_range(value)
    if bounds is None:
        return False
    minimum, maximum = bounds
    if requested == "no_experience":
        return minimum == 0
    if requested == "under_1":
        return minimum <= 1
    if requested == "1_3":
        return minimum <= 3 and maximum >= 1
    if requested == "3_5":
        return minimum <= 5 and maximum >= 3
    return requested == "over_5" and maximum > 5


@dataclass(frozen=True)
class AdditionalFilters:
    experience: Experience = "any"
    education: Education = "any"
    employment: Employment = "any"
    schedule: Schedule = "any"
    include_region: bool = False

    def matches(self, vacancy: dict[str, Any]) -> bool:
        requirement = vacancy.get("requirement")
        requirement = requirement if isinstance(requirement, dict) else {}
        education = label(requirement.get("education")).replace("—", "-").replace("–", "-")
        return (
            experience_matches(requirement.get("experience"), self.experience)
            and (self.education == "any" or education in EDUCATION[self.education])
            and (self.employment == "any" or label(vacancy.get("employment")) in EMPLOYMENT[self.employment])
            and (self.schedule == "any" or label(vacancy.get("schedule")) in SCHEDULE[self.schedule])
        )
