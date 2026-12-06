"""Ground resume suggestions in explicit preferences and stated work experience."""
import re

from .search_filters import MONTHS, NUMBER, YEARS, experience_range, label


def normalized(text: str) -> str:
    return label(text).replace("‑", "-").replace("‐", "-")


# A bare "Город" or "Должность" is a search preference only under a search heading.
SEARCH_HEADING = re.compile(r"(?:пожелания к (?:новой )?работе|параметры поиска|желаемая работа|цель поиска|предпочтения по работе)", re.I)
LABELS = {
    "profession": r"(?:желаемая|целевая|предпочтительная) (?:должность|профессия|позиция)",
    "city": r"(?:(?:желаемый|предпочтительный) город(?: (?:работы|поиска))?|город (?:работы|поиска))",
    "salary": r"(?:(?:желаемая|минимальная|ожидаемая) (?:зарплата|заработная плата)|(?:желаемый|минимальный|ожидаемый) (?:доход|оклад)|зарплатные ожидания)",
    "skills": r"(?:ключевые слова (?:для )?поиска|навыки для поиска)",
    "experience": r"(?:(?:общий|суммарный|совокупный) )?(?:(?:профессиональный|коммерческий|трудовой) )?(?:опыт|стаж)(?: работы)?",
    "specialty": r"(?:направление (?:подготовки|обучения)|специальность(?: по диплому)?)",
}
SEARCH_LABELS = {"профессия": "profession", "должность": "profession", "город": "city", "зарплата": "salary"}
LABELED = {key: re.compile(pattern, re.I) for key, pattern in LABELS.items()}
FIELD_LINE = re.compile(r"([^:：—–]{2,50}?)\s*(?:[:：—–]| - )\s*(.+)$")
ACADEMIC_DIRECTION = re.compile(
    r"\b(?:по направлению(?: подготовки| обучения)?|по специальности|направление (?:подготовки|обучения))"
    r"\s*[:—–-]?\s*[«\"]([^»\"\n]{2,150})[»\"]", re.I)
MONEY = re.compile(r"(?:от\s+|не менее\s+|минимум\s+)?(\d+(?:[ \u00a0\u202f]\d{3})*)\s*"
                   r"(тыс(?:\.|яч[аи]?)?)?\s*(?:₽|руб(?:\.|ль|ля|лей)?|rub)(?!\w)", re.I)
WORK_GOAL = re.compile(r"\b(?:ищу|рассматриваю) (?:работу|позицию|должность|ваканси[юи])\b|\bхочу работать\b")
NUM_WORDS = {"один": "1", "два": "2", "три": "3", "четыре": "4", "пять": "5", "шесть": "6"}
COUNT = "(?:" + "|".join([NUMBER, *NUM_WORDS]) + ")"
EXPERIENCE_IN_PROSE = re.compile(
    rf"\b((?:(?:от|до|более) )?{COUNT}(?:\s*(?:{YEARS}|{MONTHS}))?"
    rf"(?:\s*(?:[-–—]|до)\s*{COUNT}\s*(?:{YEARS}|{MONTHS})| (?:и )?{COUNT} {MONTHS})?)"
    r"\s+(?:опыта работы|трудового стажа)\b")


def minimum_rubles(text: str) -> int | None:
    match = MONEY.match(text.strip())
    if not match:
        return None
    digits = "".join(match[1].split())
    if len(digits) > 9 or re.search(r"(?:в|за)\s+(?:час|день|смену|год)\b", text, re.I):
        return None
    amount = int(digits) * (1000 if match[2] else 1)
    return amount if 0 < amount <= 100_000_000 else None


def experience_category(text: str) -> str | None:
    """Contain the whole interval; at a shared endpoint prefer the lower band."""
    text = normalized(text)
    # Optional description after the total, e.g. "2 года в разработке".
    text = re.split(r"\s+в\s+|\s*,\s*(?=[а-я])|\s+(?=(?:коммерческ|профессиональн|разработк|работы\b))", text, maxsplit=1)[0]
    text = re.sub(rf"({YEARS}),\s*(?=\d)", r"\1 ", text)
    text = re.sub(r"\b(?:" + "|".join(NUM_WORDS) + r")\b", lambda m: NUM_WORDS[m[0]], text)
    combined = re.fullmatch(rf"(\d{{1,2}}) {YEARS}(?: и)? (\d{{1,2}}) {MONTHS}", text)
    if combined:
        bounds = experience_range(int(combined[1]) + int(combined[2]) / 12)
    elif text == "без опыта" or re.search(rf"\b(?:{YEARS}|{MONTHS})$", text):
        bounds = experience_range(text)
    else:
        return None
    if not bounds:
        return None
    low, high = bounds
    if high == 0:
        return "no_experience"
    if high <= 1:
        return "under_1"
    if 1 <= low and high <= 3:
        return "1_3"
    if 3 <= low and high <= 5:
        return "3_5"
    if low > 5:
        return "over_5"
    return None


def explicit_values(source: str) -> dict[str, tuple[str | int, str] | None]:
    candidates = {}
    section = None

    def record(key, value, quote):
        options = candidates.setdefault(key, {})
        if value and 2 <= len(quote) <= 400:
            options[normalized(str(value))] = (value, quote)

    pending = ""
    for line in source.splitlines():
        line = line.strip().strip("•").strip()
        if SEARCH_HEADING.fullmatch(line.rstrip(":：")):
            section = "search"
            pending = ""
            continue
        if re.fullmatch(r"(?:опыт работы|предыдущая работа|история трудовой деятельности)[:：]?", line, re.I):
            section = "history"
        if line.endswith((":", "：")):
            pending = line
            if section == "search" and line[:-1].casefold() not in SEARCH_LABELS and not any(
                LABELED[key].fullmatch(line[:-1]) for key in ("profession", "city", "salary", "skills")
            ):
                section = None
            continue
        if pending and line and not FIELD_LINE.match(line):
            line = pending + "\n" + line
        pending = ""
        if section == "search" and (not line or not FIELD_LINE.match(line)):
            section = None
        # Do not let preferences spill into a preceding / following field on the same line.
        for clause in re.split(r";|(?<=\.)\s+(?=[А-ЯЁ])|,\s*(?=[А-Яа-яЁё -]{2,45}[:：—–])", line):
            clause = clause.strip().rstrip(".")
            direction = ACADEMIC_DIRECTION.search(clause)
            if direction and re.search(r"образовани|бакалавр|магистр|диплом|специальност|направлени[ею] (?:подготовки|обучения)",
                                       clause, re.I):
                record("specialty", direction[1], direction[0])
            match = FIELD_LINE.fullmatch(clause)
            if not match:
                # A total in running text takes precedence over the quoted tenure at one job.
                match = re.search(r"\b((?:общий|суммарный|совокупный) " + LABELS["experience"] +
                                  r")\s+(?:составляет\s+)?(.+)$", clause, re.I)
            if not match:
                continue
            name = normalized(match[1])
            field = next((key for key, pattern in LABELED.items() if pattern.fullmatch(name)), None)
            if not field and section == "search":
                field = SEARCH_LABELS.get(name)
            if not field:
                continue
            if section == "history" and name == "город работы":
                candidates.setdefault("city", {})
                continue
            value = match[2].strip().strip("«»\"")
            if field == "salary":
                value = minimum_rubles(value)
            elif field == "experience":
                value = experience_category(value)
                if name.startswith(("общий ", "суммарный ", "совокупный ")):
                    field = "total_experience"
            elif field in {"city", "profession"} and (
                re.search(r"[,;/!?]|\s(?:или|либо)\s|^(?:не |любо|без разницы)", value, re.I)
                or (field == "city" and " и " in value.casefold())
                or len(value.split()) > (4 if field == "city" else 8)
            ):
                value = None
            if isinstance(value, str) and len(value) > {"city": 100, "skills": 200}.get(field, 150):
                value = None
            record(field, value, clause)
    if "total_experience" in candidates:
        candidates["experience"] = candidates.pop("total_experience")
    return {k: next(iter(values.values())) if len(values) == 1 else None for k, values in candidates.items()}


def context_for(evidence: str, source: str):
    quote = normalized(evidence)
    for clause in re.split(r"[\n;]|(?<=[.!?])\s+(?=[А-ЯЁ])", source):
        if quote in normalized(clause):
            yield normalized(clause)


def contextual_value(key, suggestion, source):
    """For prose, accept model suggestions only within a matching statement of intent."""
    for clause in context_for(suggestion.evidence, source):
        if key == "experience":
            match = re.search(r"(?:^|\bмой |\bобщий )" + LABELS[key] + r"\s*[:—–-]?\s*(.+)", clause)
            if not match:
                match = EXPERIENCE_IN_PROSE.search(clause)
            if match:
                category = experience_category(match[1])
                if category:
                    return category
        elif key == "skills":
            if normalized(suggestion.value) in clause and re.search(LABELS[key], clause):
                return suggestion.value
        elif key == "salary":
            if re.search(r"\bне (?:ищу|хочу|рассматриваю)\b", clause):
                continue
            intent = LABELS[key] + r"|(?:хочу|рассматриваю) зарплату"
            if WORK_GOAL.search(clause):
                intent += r"|с (?:зарплатой|заработной платой|окладом)"
            match = re.search(r"(?:^|[ ,])(?:" + intent + r")\s*[:—–-]?\s*(.+)", clause)
            if match and minimum_rubles(match[1]) == suggestion.value:
                return suggestion.value
        else:
            if re.search(r"\bне (?:ищу|хочу|рассматриваю)\b|\b(?:или|либо)\b", clause):
                continue
            goal = WORK_GOAL.search(clause)
            if goal:
                tail = clause[goal.end():].strip().split(",")[0]
            else:
                stated = re.search(r"\b(?:" + LABELS[key] + r")\s*[:—–-]?\s*(.+)", clause)
                if not stated:
                    continue
                tail = stated[1]
            value = normalized(suggestion.value)
            if key == "city":
                variants = (value, value.removesuffix("а") + "е")
                prefix = r"(?:^| )в\s+" if goal else r"^(?:в\s+)?"
            else:
                # Model supplies the nominative; accept common inflections only after an intent marker.
                variants = (value, value + "а", value + "ом")
                prefix = r"^(?:на (?:должность|позицию) )?"
            if any(re.search(prefix + re.escape(v) + r"(?![\w-])", tail) for v in variants):
                return suggestion.value
    return None
