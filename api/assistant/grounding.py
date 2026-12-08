"""The grounding check: every number and id in a reply must come from the data it was given, and
every level word must sit next to a score of that level.

After the model's final text and before anything is saved, ``check(text, sources)`` pulls out
every number in the reply (integers, decimals, percentages, money such as "$4.2M", dates and
times) and every id (a UUID), and looks each one up in ``sources``: the numbers, dates and ids
found anywhere in the turn's inputs (``Sources.of``): the snapshot, this turn's tool
results, the user's own message, and the earlier messages of the same chat (their text, and the
stored cards of earlier replies, so a follow-up may repeat an earlier answer's numbers and ids).
Another chat's messages are never a source.

* Rounding is allowed: a reply number with *d* decimals matches a source within half a unit
  of its last digit (15.22 ↔ 15.2 ↔ 15 ↔ $15.2M; 4,213,000 ↔ $4.2M ↔ $4M). A percentage also
  matches the share (87% ↔ 0.87), and money also matches its mantissa (15.22 ↔ $15.2M).
* Not checked: numbers inside a quoted headline ("…", “…”, ‘…’), CVE and GHSA ids, list
  numbering at the start of a line, and words with letters before digits (COVID-19, G7,
  M6.5: names, not quantities). A unit after a number ("40km", "3x") does not hide it.
  Ordinals ("2nd") may also be a rank in a list of the inputs.
* Always allowed: the score scale and its level bands (0, 40, 60, 80, 100).

Level words (``level_words``): a level word (low, medium, high, critical) that describes risk must
sit in a sentence with a sourced 0-100 number of that level (Low < 40 <= Medium < 60 <= High < 80
<= Critical, ``names.level``), e.g. "Taiwan is at 25.6 (Low)". A level word describes risk when it
is, in any case,

* followed by a risk noun: "high-risk", "high risk", "medium range", "low score", "critical
  band", "high priority" (risk, range, score, band, priority and their plurals, after a hyphen or
  a space; "level" only after a space and not before "of": "low level" counts, "high-level
  talks" and "a high level of demand" don't);

or, written with a capital ("Low", "LOW"),

* in brackets: "(Low)";
* after a linking word: "is Low", "are all Low", "at High", "to Medium", "remains Critical"
  (is, are, was, were, be, been, becomes, became, stays, remains, sits, rated, scored, at, as, to,
  into; then optionally all, both, still, now, only, already or also), unless the next word is
  capitalised too ("at High Street", "the Low Countries": names);
* straight after a number and a comma or colon, with no word after it: "26, Low".

Plain English is not a level word: "low inventory", "high demand", "higher costs", "a
medium-sized supplier", "critical supplier", "inventory is low" (lower case after a linking word).
Quoted headlines are skipped, as for numbers. Sentences end at . ! ? followed by a space, or a line
break. The number must be one the check would accept (``supported``), written as a plain number
(not a percentage, money or a year).

Nothing here logs the text; callers log only the counts (``Check.summary``).
"""

from __future__ import annotations

import bisect
import math
import re
from dataclasses import dataclass, field
from typing import Any, Iterable

UUID_RE = re.compile(r"\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b")
QUOTED = re.compile(r"\"[^\"\n]{1,400}\"|“[^”\n]{1,400}”|‘[^’\n]{1,400}’|«[^»\n]{1,400}»|„[^“”\n]{1,400}[“”]")
IDENTS = re.compile(r"\b(?:CVE-\d{4}-\d{3,}|GHSA(?:-[0-9a-z]{4}){3}|[A-Za-z]{2,}[0-9][\w-]*)\b|\b(?-i:[A-Z]{2,})-\d{1,4}\b", re.I)
LIST_NUMBER = re.compile(r"^(\s*)(?:\d{1,2}[.)]|#\d{1,2})(?=\s)", re.M)

# Month names as written in prose (capitalised, so "3 may be affected" is not a date).
MONTHS = {m: i + 1 for i, m in enumerate(
    ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November",
     "December"])}  # fmt: skip
MONTHS.update({k[:3]: v for k, v in list(MONTHS.items())})
MONTHS["Sept"] = 9
_MON = r"(?P<mon>" + "|".join(sorted(MONTHS, key=len, reverse=True)) + r")\.?"
ISO_DATE = re.compile(r"\b(?P<y>\d{4})-(?P<m>\d{2})-(?P<d>\d{2})(?:[T ](?P<hh>\d{2}):(?P<mm>\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?\b")  # noqa: E501
DAY_MONTH = re.compile(r"\b(?P<d>\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?" + _MON + r"(?:,?\s+(?P<y>\d{4}))?\b")
MONTH_DAY = re.compile(r"\b" + _MON + r"\s+(?P<d>\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(?P<y>\d{4}))?")
MONTH_YEAR = re.compile(r"\b" + _MON + r"\s+(?P<y>\d{4})\b")
TIME = re.compile(r"\b(?P<hh>[01]?\d|2[0-3]):(?P<mm>[0-5]\d)\b")

_NUM = r"(?P<num>\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)"
_END = r"(?!\w)(?!\.\d)"  # not glued to a word; a full stop after the number is fine
_MULT = r"(?P<mult>trillion|billion|million|thousand|tn|bn|mn|[kKmMbB])"
MONEY = re.compile(
    r"(?:(?P<cur>[$€£¥]|\b(?:US\$|USD|EUR|GBP|JPY|CNY|CHF|INR|AUD|CAD)\s?))" + _NUM + r"(?:\s?" + _MULT + r")?" + _END
    + r"|(?<![\w.])" + _NUM.replace("num", "num2") + r"\s?(?P<mult2>trillion|billion|million|thousand|tn|bn|mn|[kKMB])"
    + _END
)  # fmt: skip
PERCENT = re.compile(r"(?<![\w.])" + _NUM + r"\s?(?:%|percent\b|per cent\b)")
ORDINAL = re.compile(r"(?<![\w.])(?P<num>\d{1,3})(?:st|nd|rd|th)\b")
# a number on its own, or glued to a short unit ("40km", "3x", "12h"): the unit does not hide it
PLAIN = re.compile(r"(?<![\w.,])" + _NUM + r"(?:(?=[A-Za-z]{1,5}\b)|" + _END + ")")

MULTIPLIERS = {"k": 1e3, "thousand": 1e3, "m": 1e6, "mn": 1e6, "million": 1e6, "b": 1e9, "bn": 1e9, "billion": 1e9,
               "tn": 1e12, "trillion": 1e12}  # fmt: skip
ALWAYS = (0.0, 40.0, 60.0, 80.0, 100.0)  # the score scale and its level bands

_LV = r"(?P<{}>low|medium|high|critical)"
_NOUNS = r"risks?|ranges?|scores?|bands?|priority|priorities"
# "high-risk", "medium range", "low level" (not "high-level", not "a high level of demand")
LEVEL_NOUN = re.compile(r"\b" + _LV.format("lv") + r"(?:-(?:" + _NOUNS + r")|\s+(?:" + _NOUNS
                        + r"|levels?(?!\s+of\b)))\b", re.I)  # fmt: skip
# "(Low)", "is Low", "are all Low", "at High", "26, Low": checked only when capitalised
LEVEL_FORM = re.compile(
    r"\(\s*" + _LV.format("lv1") + r"\s*\)"
    r"|\b(?:is|are|was|were|be|been|becomes?|became|stays?|stayed|remains?|remained|sits?|sat|rated|scored|at|as"
    r"|to|into)\s+(?:(?:all|both|still|now|only|already|also)\s+)?" + _LV.format("lv2")
    + r"\b(?!-)(?!\s+(?-i:[A-Z]))"
    + r"|\d\s*[,:]\s*" + _LV.format("lv3") + r"\b(?![-\w])(?!\s+\w)",
    re.I,
)  # fmt: skip
SENTENCE_END = re.compile(r"(?<=[.!?])\s+|\n+")


def score_level(score: float) -> str:
    """The level of a 0-100 score: the same bands as ``names.level`` (kept here so the check
    imports nothing from the API)."""
    return "critical" if score >= 80 else "high" if score >= 60 else "medium" if score >= 40 else "low"


@dataclass(frozen=True)
class Number:
    text: str  # as written in the reply (sent back to the model on a retry, never logged)
    value: float
    decimals: int
    kind: str = "plain"  # plain | percent | money | ordinal
    multiplier: float = 1.0


@dataclass(frozen=True)
class Date:
    text: str
    year: int | None
    month: int
    day: int | None


@dataclass
class Sources:
    """The numbers, dates and ids of one turn's inputs."""

    numbers: list[float] = field(default_factory=list)
    days: set[tuple[int, int, int]] = field(default_factory=set)
    years: set[int] = field(default_factory=set)
    times: set[tuple[int, int]] = field(default_factory=set)
    ids: set[str] = field(default_factory=set)
    max_rank: int = 0

    @classmethod
    def of(cls, *inputs: Any) -> "Sources":
        src = cls()
        for item in inputs:
            src.add(item)
        src.numbers.extend(ALWAYS)
        src.numbers = sorted({abs(n) for n in src.numbers if math.isfinite(n)})
        return src

    def add(self, item: Any) -> None:
        if isinstance(item, bool) or item is None:
            return
        if isinstance(item, (int, float)):
            self.numbers.append(float(item))
        elif isinstance(item, str):
            self._text(item)
        elif isinstance(item, dict):
            for v in item.values():
                self.add(v)
        elif isinstance(item, (list, tuple)):
            self.numbers.append(float(len(item)))
            self.max_rank = max(self.max_rank, len(item))
            for v in item:
                self.add(v)

    def _text(self, s: str) -> None:
        self.ids.update(m.lower() for m in UUID_RE.findall(s))
        s = UUID_RE.sub(" ", s)
        for m in ISO_DATE.finditer(s):
            y, mo, d = int(m["y"]), int(m["m"]), int(m["d"])
            self.days.add((y, mo, d))
            self.years.add(y)
            if m["hh"]:
                self.times.add((int(m["hh"]), int(m["mm"])))
        for d in dates(s):
            if d.day is not None:
                self.days.add((d.year or 0, d.month, d.day))
            if d.year:
                self.years.add(d.year)
        for m in TIME.finditer(s):
            self.times.add((int(m["hh"]), int(m["mm"])))
        for n in numbers(ISO_DATE.sub(" ", s), skip_quotes=False):
            self.numbers.append(n.value)
            if n.multiplier != 1.0:
                self.numbers.append(n.value * n.multiplier)
            if n.kind == "percent":
                self.numbers.append(n.value / 100)

    # --- lookups -----------------------------------------------------------------
    def has_number(self, value: float, tol: float) -> bool:
        i = bisect.bisect_left(self.numbers, value - tol)
        return i < len(self.numbers) and self.numbers[i] <= value + tol

    def has_date(self, d: Date) -> bool:
        if d.day is None:
            return d.year is None or d.year in self.years
        if d.year is not None:
            return (d.year, d.month, d.day) in self.days
        return any((m, dd) == (d.month, d.day) for _, m, dd in self.days)


def _value(raw: str) -> tuple[float, int]:
    raw = raw.replace(",", "")
    decimals = len(raw.split(".", 1)[1]) if "." in raw else 0
    return float(raw), decimals


def _blank(text: str, spans: Iterable[tuple[int, int]]) -> str:
    chars = list(text)
    for a, b in spans:
        chars[a:b] = " " * (b - a)
    return "".join(chars)


def dates(text: str) -> list[Date]:
    out: list[Date] = []
    for rx in (DAY_MONTH, MONTH_DAY):
        for m in rx.finditer(text):
            d = int(m["d"])
            if 1 <= d <= 31:
                out.append(Date(m[0], int(m["y"]) if m["y"] else None, MONTHS[m["mon"].rstrip(".")], d))
    return out


def _strip_unchecked(text: str, *, skip_quotes: bool) -> str:
    if skip_quotes:
        text = QUOTED.sub(" ", text)
    text = UUID_RE.sub(" ", text)
    text = IDENTS.sub(" ", text)
    return LIST_NUMBER.sub(r"\1 ", text)


def numbers(text: str, *, skip_quotes: bool = True) -> list[Number]:
    """The numbers in ``text`` that need a source (dates and times excluded; see ``dates``)."""
    text = _strip_unchecked(text, skip_quotes=skip_quotes)
    text = _blank(text, [m.span() for rx in (ISO_DATE, DAY_MONTH, MONTH_DAY, TIME) for m in rx.finditer(text)])
    # a bare year after a month ("December 2026") is a date too
    year_spans = [m.span("y") for m in MONTH_YEAR.finditer(text)]
    years = [Number(text[a:b], float(text[a:b]), 0, "year") for a, b in year_spans]
    text = _blank(text, year_spans)
    out: list[Number] = list(years)
    spans: list[tuple[int, int]] = []
    for m in MONEY.finditer(text):
        raw = m["num"] or m["num2"]
        mult = (m["mult"] or m["mult2"] or "").lower()
        v, d = _value(raw)
        out.append(Number(m[0].strip(), v, d, "money", MULTIPLIERS.get(mult, 1.0)))
        spans.append(m.span())
    text = _blank(text, spans)
    spans = []
    for m in PERCENT.finditer(text):
        v, d = _value(m["num"])
        out.append(Number(m[0].strip(), v, d, "percent"))
        spans.append(m.span())
    for m in ORDINAL.finditer(text):
        out.append(Number(m[0], float(m["num"]), 0, "ordinal"))
        spans.append(m.span())
    text = _blank(text, spans)
    for m in PLAIN.finditer(text):
        v, d = _value(m["num"])
        out.append(Number(m[0], v, d))
    return out


def supported(n: Number, src: Sources) -> bool:
    tol = 0.5 * 10 ** (-n.decimals) + 1e-9
    v = abs(n.value)
    if n.kind == "year":
        return int(v) in src.years or src.has_number(v, 1e-9)
    if n.kind == "ordinal" and 1 <= v <= src.max_rank:
        return True
    if src.has_number(v, tol):
        return True
    if n.kind == "percent":
        return src.has_number(v / 100, tol / 100)
    if n.kind == "money" and n.multiplier != 1.0:
        return src.has_number(v * n.multiplier, tol * n.multiplier)
    return False


def level_words(text: str, src: Sources) -> list[str]:
    """The level words in ``text`` that no sourced score of that level backs up, as written
    (e.g. "medium range"). See the module docstring for what counts as a level word."""
    out: list[str] = []
    for sentence in SENTENCE_END.split(QUOTED.sub(" ", text)):
        found: dict[int, tuple[str, str]] = {}  # start of the level word -> (level, phrase)
        for m in LEVEL_NOUN.finditer(sentence):
            found[m.start("lv")] = (m["lv"].lower(), m[0])
        for m in LEVEL_FORM.finditer(sentence):
            g = next(k for k in ("lv1", "lv2", "lv3") if m[k])
            if m[g][0].isupper() and m.start(g) not in found:
                found[m.start(g)] = (m[g].lower(), m[0].strip())
        if not found:
            continue
        levels = {score_level(n.value) for n in numbers(sentence, skip_quotes=False)
                  if n.kind == "plain" and 0 <= n.value <= 100 and supported(n, src)}  # fmt: skip
        out.extend(phrase for lv, phrase in found.values() if lv not in levels)
    return list(dict.fromkeys(out))


@dataclass
class Check:
    unsupported: list[str] = field(default_factory=list)  # numbers and dates, as written
    unknown_ids: list[str] = field(default_factory=list)
    levels: list[str] = field(default_factory=list)  # level words no score of that level backs up

    @property
    def ok(self) -> bool:
        return not self.unsupported and not self.unknown_ids and not self.levels

    def summary(self) -> str:
        """Counts only: safe to log."""
        return (f"{len(self.unsupported)} unsupported numbers, {len(self.unknown_ids)} unknown ids, "
                f"{len(self.levels)} level words")  # fmt: skip


def check(text: str, src: Sources) -> Check:
    out = Check()
    for m in UUID_RE.findall(text):
        if m.lower() not in src.ids:
            out.unknown_ids.append(m)
    body = _strip_unchecked(text, skip_quotes=True)
    for d in dates(body):
        if not src.has_date(d):
            out.unsupported.append(d.text)
    for m in TIME.finditer(body):
        if (int(m["hh"]), int(m["mm"])) not in src.times:
            out.unsupported.append(m[0])
    for m in ISO_DATE.finditer(body):
        if (int(m["y"]), int(m["m"]), int(m["d"])) not in src.days:
            out.unsupported.append(m[0])
    for n in numbers(text):
        if not supported(n, src):
            out.unsupported.append(n.text)
    out.unsupported = list(dict.fromkeys(out.unsupported))
    out.unknown_ids = list(dict.fromkeys(out.unknown_ids))
    out.levels = level_words(text, src)
    return out
