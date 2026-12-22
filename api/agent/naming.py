"""Names and figures as the app writes them: the server's copy of ``web/src/lib/format.ts``.

``story_name`` is a risk row's first line on the dashboard ("Shipping through the Taiwan Strait",
"Sanctions in China"), so a document, a task and a channel call a risk what the screen calls it.
Nothing here returns a code: a feed is "GDELT", never ``gdelt``.
"""

from __future__ import annotations

import re
from datetime import date, datetime
from decimal import ROUND_HALF_UP, Decimal

# --- categories and levels (format.ts CATEGORIES, LEVELS) --------------------------------------

CATEGORY_LABELS = {
    "geopolitical": "Geopolitical",
    "logistics": "Shipping",
    "natural_hazard": "Hazards",
    "sanctions": "Sanctions",
    "financial": "Financial",
    "cyber": "Cyber",
    "trade_policy": "Trade policy",
    "labour": "Labour",
    "other": "Other",
}
STATUS_LABELS = {"open": "Open", "acknowledged": "Acknowledged", "mitigating": "Mitigating", "resolved": "Resolved",
                 "dismissed": "Dismissed"}  # fmt: skip


def category_label(code: str) -> str:
    return CATEGORY_LABELS.get(code) or humanise(code)


def humanise(code: str | None) -> str:
    """A stored code as words: ``"not_started"`` -> "Not started"."""
    words = re.sub(r"[_\s]+", " ", str(code or "")).strip()
    return words[:1].upper() + words[1:]


# --- places in running text ----------------------------------------------------------------------

# Countries English names with "the", and short forms written out (format.ts PROSE_COUNTRIES).
PROSE_COUNTRIES = {
    "NLD": "the Netherlands", "USA": "the United States", "GBR": "the United Kingdom", "PHL": "the Philippines",
    "ARE": "the United Arab Emirates", "CZE": "the Czech Republic", "DOM": "the Dominican Republic",
    "BHS": "the Bahamas", "GMB": "the Gambia", "MDV": "the Maldives", "MHL": "the Marshall Islands",
    "SLB": "the Solomon Islands", "CAF": "the Central African Republic", "COM": "the Comoros",
    "COD": "the Democratic Republic of the Congo", "SSD": "South Sudan", "BIH": "Bosnia and Herzegovina",
    "GNQ": "Equatorial Guinea", "ESH": "Western Sahara", "ATG": "Antigua and Barbuda",
    "VCT": "Saint Vincent and the Grenadines", "KNA": "Saint Kitts and Nevis",
}  # fmt: skip
# Chokepoints that take "the" in a sentence ("the Suez Canal"); Bab el-Mandeb does not.
THE_CHOKEPOINTS = frozenset({"suez", "panama", "hormuz", "malacca", "singapore", "bosporus", "gibraltar", "dover",
                             "taiwan_strait", "cape_of_good_hope"})  # fmt: skip

HAZARDS = {
    "earthquake": "Earthquake", "tropical_cyclone": "Tropical cyclone", "flood": "Flood", "volcano": "Volcanic activity",
    "drought": "Drought", "wildfire": "Wildfire", "tsunami": "Tsunami", "severe_storm": "Severe storm",
    "landslide": "Landslide", "temperature_extreme": "Extreme temperature",
}  # fmt: skip


def country_words(iso3: str, name: str | None = None) -> str:
    """"NLD" -> "the Netherlands", "TWN" -> "Taiwan". ``name`` is what the caller already calls it."""
    if iso3 in PROSE_COUNTRIES:
        return PROSE_COUNTRIES[iso3]
    if not name:
        from api.core import engine as engine_iface

        name = engine_iface.country_name(iso3)
    return re.sub(r"\bIs\.$", "Islands", name)


def chokepoint_words(chokepoint_id: str, name: str | None = None) -> str:
    """"suez" -> "the Suez Canal", "bab_el_mandeb" -> "Bab el-Mandeb"."""
    if not name:
        from api.core import engine as engine_iface

        name = engine_iface.where_label("chokepoint", chokepoint_id)
    return f"the {name}" if chokepoint_id in THE_CHOKEPOINTS else name


def place_words(where: dict) -> str:
    """The words for where a match is, as running text says it (format.ts ``placeWords``)."""
    match_type, value, label = where["match_type"], str(where["match_value"]), where["label"]
    if match_type == "country" and re.fullmatch(r"[A-Z]{3}", value):
        return country_words(value, re.sub(r"^the ", "", label))
    if match_type == "chokepoint":
        return chokepoint_words(value, label)
    return label


def hazard_name(event_type: str | None) -> str:
    """"hazard.tropical_cyclone" -> "Tropical cyclone"; anything else -> "Natural hazard"."""
    event_type = event_type or ""
    hazard = event_type.removeprefix("hazard.")
    if hazard in HAZARDS:
        return HAZARDS[hazard]
    return humanise(hazard) if event_type.startswith("hazard.") and hazard else "Natural hazard"


def story_name(risk: dict) -> str:
    """What is happening and where, for a ``serialize.risk()`` dict: "Shipping through Bab el-Mandeb",
    "Trade policy in the Netherlands", "Earthquake near Hsinchu" (format.ts ``placePhrase``)."""
    category, where = risk["category"], risk.get("where")
    if not where:
        return risk.get("title") or category_label(category)
    at, label, match = place_words(where), where["label"], where["match_type"]
    if category == "natural_hazard":
        what = hazard_name((risk.get("lead") or {}).get("type"))
        if match == "geo_radius":
            return f"{what} near {(risk.get('entity') or {}).get('city') or label}"
        return f"{what} {'near' if match == 'chokepoint' else 'in'} {at}"
    phrase = {
        ("logistics", "chokepoint"): f"Shipping through {at}",
        ("logistics", "port"): f"Shipping at {at}",
        ("logistics", "country"): f"Shipping in {at}",
        ("geopolitical", "chokepoint"): f"Conflict near {at}",
        ("geopolitical", "country"): f"Conflict in {at}",
        ("trade_policy", "country"): f"Trade policy in {at}",
        ("sanctions", "sanctions_name"): f"{label} on a sanctions list",
        ("sanctions", "country"): f"Sanctions in {at}",
        ("labour", "country"): f"Labour unrest in {at}",
        ("cyber", "software"): f"A flaw in {label}",
        ("cyber", "country"): f"Cyber threats in {at}",
        ("financial", "currency"): f"{str(where['match_value']).split('/')[-1]} swings",
    }.get((category, match))
    if phrase:
        return phrase
    name = category_label(category)
    if match == "company_name":
        return f"{name} news about {label}"
    if match == "commodity":
        return f"{name} news on {label}"
    return f"{name} {'near' if match in ('chokepoint', 'geo_radius') else 'in'} {at}"


# --- feeds ------------------------------------------------------------------------------------------

FEED_NAMES = {
    "gdelt": "GDELT", "newsdata": "NewsData", "cisa_kev": "CISA KEV", "nvd": "NVD", "portwatch": "PortWatch",
    "gdacs": "GDACS", "usgs": "USGS", "fred": "FRED", "ofac": "OFAC", "osv": "OSV", "otx": "OTX", "ecb": "ECB",
    "worldbank": "World Bank", "frankfurter": "Frankfurter", "eonet": "EONET", "comtrade": "UN Comtrade",
    "currents": "Currents", "eia": "EIA", "epss": "EPSS", "tiingo": "Tiingo", "ofac_sdn": "OFAC",
}  # fmt: skip


def feed_name(source: str | None) -> str:
    """A feed as the app names it ("gdelt" -> "GDELT"); an id it does not know, as words."""
    source = str(source or "")
    return FEED_NAMES.get(source) or FEED_NAMES.get(re.split(r"[._:]", source)[0]) or humanise(source)


# What each feed watches, for "Sources" in a document.
FEED_ABOUT = {
    "gdelt": "world news", "newsdata": "world news", "currents": "world news", "cisa_kev": "software flaws in active use by attackers",
    "nvd": "published software flaws", "osv": "flaws in open-source software", "otx": "cyber threats",
    "epss": "how likely a software flaw is to be exploited", "portwatch": "ports and ship traffic", "gdacs": "disaster alerts",
    "usgs": "earthquakes", "eonet": "natural events", "fred": "US economic data", "ecb": "exchange rates",
    "frankfurter": "exchange rates", "ofac": "US sanctions lists", "worldbank": "country indicators",
    "comtrade": "trade between countries", "eia": "energy prices", "tiingo": "market prices",
}  # fmt: skip


def feed_about(source: str | None) -> str:
    """What a feed watches, in words ("usgs" -> "earthquakes"); "" when it is not known."""
    return FEED_ABOUT.get(str(source or "")) or FEED_ABOUT.get(re.split(r"[._:]", str(source or ""))[0]) or ""


# --- money, counts and dates ----------------------------------------------------------------------------

_SYMBOLS = {
    "USD": "$", "EUR": "€", "GBP": "£", "JPY": "¥", "INR": "₹", "CNY": "CN¥", "KRW": "₩", "CAD": "CA$", "AUD": "A$",
    "NZD": "NZ$", "HKD": "HK$", "TWD": "NT$", "BRL": "R$", "MXN": "MX$", "ILS": "₪", "VND": "₫", "PHP": "₱",
}  # fmt: skip
_STEPS = ((Decimal(10) ** 12, "T"), (Decimal(10) ** 9, "B"), (Decimal(10) ** 6, "M"), (Decimal(10) ** 3, "K"))


def money(amount, currency: str | None) -> str:
    """"$15.4M", "€840K", "PKR 1.2M": compact, in its own currency (the web's ``money()``)."""
    value = Decimal(str(amount))
    sign, value = ("-" if value < 0 else ""), abs(value)
    unit, scale = "", Decimal(1)
    for size, letter in reversed(_STEPS):
        # the unit follows the rounded figure, so 999,960 is "$1M", not "$1000K"
        if (value / scale).quantize(Decimal("0.1"), ROUND_HALF_UP) >= 1000:
            unit, scale = letter, size
    figure = f"{(value / scale).quantize(Decimal('0.1'), ROUND_HALF_UP):f}"
    if value < 10**6:
        figure = figure.removesuffix(".0")
    code = (currency or "").upper()
    symbol = _SYMBOLS.get(code) or (f"{code} " if code else "")
    return f"{sign}{symbol}{figure}{unit}"


def plural(n: int, one: str, many: str | None = None) -> str:
    """"1 supplier", "12 suppliers", "1,204 risks"."""
    return f"{n:,} {one if n == 1 else many or one + 's'}"


def score_text(score: float | None) -> str:
    """The whole number the app shows (half up, as JavaScript's ``Math.round``)."""
    return "–" if score is None else str(int(Decimal(str(score)).quantize(Decimal(1), ROUND_HALF_UP)))


def long_date(day: date | datetime) -> str:
    """"22 December 2026"."""
    return f"{day.day} {day:%B %Y}"


def short_date(day: date | datetime) -> str:
    """"22 Dec"."""
    return f"{day.day} {day:%b}"
