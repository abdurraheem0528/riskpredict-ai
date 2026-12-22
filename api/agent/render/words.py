"""What the documents say, the same in every format: the takeaway, the figures, the actions, the small print.

Every sentence is put together here from the snapshot by rule. A figure that is not known is said to be
not set, never guessed.
"""

from __future__ import annotations

import base64
import re
from datetime import date
from typing import NamedTuple

from api.agent import naming
from api.agent.naming import money, plural, score_text
from api.agent.snapshot import KINDS
from api.assistant.names import LEVEL_NAMES, join_words, level

INK, GREY, HAIR, PALE = "#1D1D1F", "#6E6E73", "#D2D2D7", "#F5F5F7"
# Colour is for severity only, as a mark or a tint, and always with the word beside it.
MARK = {"critical": "#FF4245", "high": "#FF9230", "medium": "#FFD600", "low": "#8E8E93"}
TINT = {"critical": "#FFE0E1", "high": "#FFEBDB", "medium": "#FFF8D1", "low": "#F2F2F4"}
LEVELS = ("critical", "high", "medium", "low")
RANGES = {"critical": "80 to 100", "high": "60 to 79", "medium": "40 to 59", "low": "under 40"}


# --- the company's look ------------------------------------------------------------------------------


def accent(snap: dict) -> str:
    """The company's colour for rules, plain chart bars and the cover; "" without one."""
    return (snap.get("look") or {}).get("accent") or ""


def logo(snap: dict, width: float, tall: float) -> tuple[bytes, float, float] | None:
    """The company's logo as PNG, sized to fit inside ``width`` by ``tall``; None without one."""
    look = snap.get("look") or {}
    if not look.get("logo"):
        return None
    w, h = look["logo_w"], look["logo_h"]
    scale = min(width / w, tall / h)
    return base64.b64decode(look["logo"]), w * scale, h * scale


class Figure(NamedTuple):
    value: str
    label: str
    note: str = ""
    level: str | None = None


# --- dates and small pieces ---------------------------------------------------------------------------


def day(iso: str | None) -> str:
    """"22 December 2026"."""
    return naming.long_date(date.fromisoformat(iso)) if iso else ""


def table_day(iso: str | None) -> str:
    """"22 Dec 2026", where a column is narrow."""
    return f"{naming.short_date(date.fromisoformat(iso))} {iso[:4]}" if iso else ""


def level_name(level: str | None) -> str:
    return LEVEL_NAMES.get(level or "", "")


def byline(snap: dict) -> str:
    return " · ".join(x for x in (snap["company"], day(snap["date"]), prepared(snap)) if x)


def prepared(snap: dict) -> str:
    return f"Prepared by {snap['prepared_by']}" if snap["prepared_by"] else ""


def lines(text: str) -> list[str]:
    """A person's note as its paragraphs."""
    return [" ".join(part.split()) for part in (text or "").splitlines() if part.strip()]


def capital(text: str) -> str:
    return text[:1].upper() + text[1:]


_STARTS = {"shipping", "conflict", "trade", "sanctions", "labour", "a", "cyber", "natural", "geopolitical", "hazards", "financial",
           "other", *(name.split()[0].lower() for name in naming.HAZARDS.values())}  # fmt: skip


def inside(name: str) -> str:
    """A risk's name inside a sentence: "shipping through the Taiwan Strait"; a company keeps its capital."""
    first = name.split(" ", 1)[0]
    return name[:1].lower() + name[1:] if first.lower() in _STARTS else name


_NUMBERS = ("No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine")


def number(n: int) -> str:
    return _NUMBERS[n] if n < len(_NUMBERS) else f"{n:,}"


def cut(text: str, limit: int) -> str:
    """At most ``limit`` characters, ending at a word."""
    if len(text) <= limit:
        return text
    head = text[: limit - 1]
    space = head.rfind(" ")
    return head[: space if space > limit * 0.6 else limit - 1].rstrip(" ,;:.-") + "…"


# --- where we stand -----------------------------------------------------------------------------------


def takeaway(snap: dict) -> str:
    """The one thing to know, for a title: "All 17 open risks are low, led by shipping through the Taiwan Strait"."""
    totals = snap["totals"]
    if not totals["risks"]:
        return "No open risks today"
    top = inside(cut(snap["risks"][0]["name"], 90))
    if totals["risks"] == 1:
        return f"One open risk, and it is {totals['level']}: {top}"
    if totals["level"] == "low":
        return f"All {totals['risks']:,} open risks are low, led by {top}"
    n = totals[totals["level"]]
    word = totals["level"]
    if n == 1:
        return f"One of {totals['risks']:,} open risks is {word}: {top}"
    return f"{number(n)} of {totals['risks']:,} open risks are {word}, led by {top}"


def because(snap: dict) -> str:
    """The sentence after the takeaway: why the highest risk matters, or why there is none."""
    if snap["totals"]["risks"]:
        return snap["risks"][0]["why"] or snap["risks"][0]["what"]
    if snap["supplier_totals"]["suppliers"]:
        return "No public report matches your suppliers, places or routes today."
    return "Add your suppliers, and RiskPredict will show which risks reach them."


def map_takeaway(snap: dict) -> str:
    """What the grid shows: how many risks sit at 4 or 5 on each side."""
    total, grid = snap["totals"]["risks"], snap["grid"]  # grid[impact - 1][likelihood - 1]
    hurt = sum(sum(row) for row in grid[3:])
    both = sum(sum(row[3:]) for row in grid[3:])
    if both:
        if total == 1:
            return "The one open risk is very likely and would hurt badly"
        return f"{number(both)} of {total:,} open risks {'is' if both == 1 else 'are'} both very likely and badly damaging"
    if not hurt:
        return "No open risk would hurt badly, scored 4 or 5 for impact"
    if total == 1:
        return "The one open risk would hurt badly, but is not very likely"
    whom = f"All {total:,}" if hurt == total else f"{number(hurt)} of {total:,}"
    return f"{whom} open risks would hurt badly, but none of them is very likely"


def steps_title(count: int, risks: int) -> str:
    if count == 1:
        return "One step to take now"
    return f"{number(count)} steps to take now" + (", highest risks first" if risks > 1 else "")


def figures(snap: dict) -> list[Figure]:
    """The four numbers: open risks, the highest score, suppliers reached, and the spend with them."""
    totals, s, moved = snap["totals"], snap["supplier_totals"], snap.get("changes")
    fresh = moved["counts"]["new"] if moved else 0
    out = [Figure(f"{totals['risks']:,}", "open risk" if totals["risks"] == 1 else "open risks",
                  f"{fresh:,} new {moved['when']}" if fresh else f"None new {moved['when']}" if moved else "")]  # fmt: skip
    out.append(Figure(score_text(totals["highest"]) if totals["risks"] else "None", "highest score, out of 100", level=totals["level"]))
    if s["suppliers"]:
        n = s["sole_exposed"]
        sole = "" if not n else "It is your only source" if s["exposed"] == 1 else f"{plural(n, 'is', 'are')} your only source"
        out.append(Figure(f"{s['exposed']:,} of {s['suppliers']:,}", "supplier exposed" if s["suppliers"] == 1 else "suppliers exposed", sole))
    else:
        out.append(Figure("None", "suppliers added yet"))
    out.append(_spend(s))
    return out


def _spend(s: dict) -> Figure:
    """Money is added up only within one currency."""
    rows = s["spend"]
    if not rows:
        return Figure("Not set", "yearly spend", "No supplier has a yearly spend yet" if s["suppliers"] else "")
    if not s["exposed"]:
        if len(rows) > 2:
            return Figure(money(rows[0]["total"], rows[0]["currency"]), "yearly spend with suppliers",
                          f"in {rows[0]['currency']}, plus {len(rows) - 1:,} other currencies")  # fmt: skip
        return Figure(_sum(rows, "total"), "yearly spend with suppliers")
    label = "yearly spend with it" if s["exposed"] == 1 else "yearly spend with them"
    everything = all(r["exposed"] == r["total"] for r in rows)
    if len(rows) > 2:  # one currency in figures, the rest counted: the list would not fit
        return Figure(money(rows[0]["exposed"], rows[0]["currency"]), label, f"in {rows[0]['currency']}, plus {len(rows) - 1:,} other currencies")
    note = "all of your supplier spend" if everything else f"of {_sum(rows, 'total')}"
    return Figure(_sum(rows, "exposed"), label, note)


def _sum(rows: list[dict], key: str) -> str:
    """"$11.8M + €1.3M"; of three or more currencies, the first and how many others."""
    if len(rows) > 2:
        return f"{money(rows[0][key], rows[0]['currency'])} and {len(rows) - 1:,} other currencies"
    return " + ".join(money(r[key], r["currency"]) for r in rows)


def level_counts(snap: dict) -> list[tuple[str, int]]:
    return [(level, snap["totals"][level]) for level in LEVELS]


def left_out(snap: dict) -> str:
    """What the document does not cover; "" when it covers everything."""
    scope = snap["scope"]
    if scope["all"]:
        return ""
    if not scope["categories"]:
        return f"{snap['company']} follows no kinds of risk, so none are covered here."
    text = f"Covers the kinds of risk {snap['company']} follows: {join_words(scope['categories'])}."
    n = scope["left_out"]
    return text + (f" {plural(n, 'open risk')} of other kinds {'is' if n == 1 else 'are'} left out." if n else "")


# --- what to do, and what changed ---------------------------------------------------------------------------


def actions(snap: dict, limit: int = 5) -> list[tuple[str, dict]]:
    """What to do, each step once and tied to its risk: the first step for each of the highest risks, and
    their next steps too when there are fewer risks than ``limit``. ``[(step, risk)]``, by risk."""
    out: list[tuple[str, dict]] = []
    for turn in range(max((len(r["steps"]) for r in snap["risks"]), default=0)):
        for risk in snap["risks"]:
            step = risk["steps"][turn] if turn < len(risk["steps"]) else None
            if step and len(out) < limit and step not in [s for s, _ in out]:
                out.append((step, risk))
    return sorted(out, key=lambda pair: pair[1]["rank"])


def concise(step: str) -> str:
    """A step said in one breath: its first sentence, ended at a natural pause when it is still long."""
    first = re.split(r"(?<=[.!?])\s+(?=[A-Z])", step.strip(), maxsplit=1)[0]
    if len(first) > 70:
        for mark in ("; ", ", ", " so that ", " before ", " until "):
            at = first.find(mark, 24)
            if 0 < at <= 90:
                return first[:at].rstrip(" ,;:.") + "."
    return first


def report_line(item: dict) -> str:
    """Who published a report and when, under its headline."""
    return " · ".join(x for x in (item.get("by"), day(item.get("day"))) if x)


def more_reports(rest: int) -> str:
    return f"and {plural(rest, 'more report')}" if rest else ""


DATA_ONLY = "Based on movements in rates and trade data, not on a news report."


def spend_takeaway(spend: dict) -> str:
    n = spend["suppliers"]
    return f"{money(spend['total'], spend['currency'])} of yearly spend is with {plural(n, 'supplier')} an open risk reaches"


def spend_notes(spend: dict) -> list[str]:
    """What the spend figures leave out."""
    out = []
    if spend["both"]:
        out.append("A supplier reached by two kinds of risk counts in both.")
    if n := spend["unknown"]:
        out.append(f"{plural(n, 'exposed supplier has', 'exposed suppliers have')} no yearly spend set, so is not counted." if n == 1 else
                   f"{n:,} exposed suppliers have no yearly spend set, so are not counted.")  # fmt: skip
    if n := spend["other"]:
        out.append(f"{plural(n, 'supplier')} paid in other currencies {'is' if n == 1 else 'are'} not counted: currencies are never added together.")
    return out


class Change(NamedTuple):
    what: str
    name: str
    entity: str
    before: float | None
    after: float | None
    level: str


def change_rows(snap: dict, limit: int = 8) -> list[Change]:
    """What moved, new risks first; an equal share of ``limit`` for each kind of change that has any."""
    moved = snap.get("changes")
    if not moved:
        return []
    kinds = [(word, list(moved[key])) for word, key in (("New", "new"), ("Up", "up"), ("Down", "down"), ("Closed", "closed"))]
    room, take = limit, {word: 0 for word, _ in kinds}
    while room and any(take[word] < len(items) for word, items in kinds):
        for word, items in kinds:
            if room and take[word] < len(items):
                take[word] += 1
                room -= 1
    return [Change(word, c["name"], c["entity"], c["before"], c["after"], c["level"])
            for word, items in kinds for c in items[: take[word]]]  # fmt: skip


def changed_title(snap: dict) -> str:
    return snap["changes"]["text"]


def move(change: Change) -> str:
    """"27 → 37", "24", "was 31"."""
    if change.what == "New":
        return score_text(change.after)
    if change.what == "Closed":
        return f"was {score_text(change.before)}"
    return f"{score_text(change.before)} → {score_text(change.after)}"


# --- suppliers ---------------------------------------------------------------------------------------------------


def supplier_takeaway(snap: dict) -> str:
    """"Open risks reach 10 of 12 suppliers and $18.8M of yearly spend"."""
    s = snap["supplier_totals"]
    if not s["suppliers"]:
        return "No suppliers have been added yet"
    if not s["exposed"]:
        return f"No open risk reaches any of your {plural(s['suppliers'], 'supplier')}" if s["suppliers"] > 1 else (
            "No open risk reaches your one supplier")  # fmt: skip
    whom = "your one supplier" if s["suppliers"] == 1 else (
        f"all {s['suppliers']:,} suppliers" if s["exposed"] == s["suppliers"] else f"{s['exposed']:,} of {s['suppliers']:,} suppliers")  # fmt: skip
    rows = s["spend"]
    spend = f" and {money(rows[0]['exposed'], rows[0]['currency'])} of yearly spend" if len(rows) == 1 and rows[0]["exposed"] else ""
    return f"{'One open risk reaches' if snap['totals']['risks'] == 1 else 'Open risks reach'} {whom}{spend}"


def supplier_facts(snap: dict) -> list[str]:
    """The few facts that matter about the suppliers an open risk reaches."""
    s, out = snap["supplier_totals"], []
    one = s["exposed"] == 1
    if n := s["sole_exposed"]:
        out.append("It is your only source of what it makes." if one else "One of them is your only source of what it makes." if n == 1 else
                   f"{n:,} of them are your only source of what they make.")  # fmt: skip
    if top := s["largest"]:
        name, spend = cut(top["name"], 60), money(top["spend"], top["currency"])
        share = f"{100 * top['spend'] / s['spend'][0]['total']:.0f}% of your spend"
        out.append(f"{name} is the largest: {spend} a year, {share}." if not one else
                   f"You spend {spend} a year with {name}" + (f", {share}." if s["suppliers"] > 1 else "."))  # fmt: skip
    if due := s["next_delivery"]:
        worth = f"{money(due['due_value'], due['due_currency'])} " if due["due_value"] else ""
        out.append(f"Next delivery due: {worth}from {cut(due['name'], 60)} on {day(due['due'])}.")
    if late := s["late_deliveries"]:
        out.append("One delivery was due before today. Check that it has arrived." if late == 1 else
                   f"{late:,} deliveries were due before today. Check that they have arrived.")  # fmt: skip
    return out


def delivery_note(supplier: dict, today: str) -> str:
    """Under a delivery date: "$380K", or "$240K, date passed"."""
    if not supplier["due"]:
        return ""
    worth = money(supplier["due_value"], supplier["due_currency"]) if supplier["due_value"] else ""
    return capital(", ".join(x for x in (worth, "date passed" if supplier["due"] < today else "") if x))


def yes_no(value: bool | None) -> str:
    return "Yes" if value else "No" if value is False else "Not set"


# --- the small print -------------------------------------------------------------------------------------------


def method(snap: dict) -> list[str]:
    """How a score works, in three sentences for people who have not seen one."""
    inputs = "spend, importance, whether a supplier is your only source, and deliveries due"
    out = ["A score is how likely a risk is times how much it would hurt, out of 100.",
           f"Likelihood comes from public reports matched to your suppliers, places and routes. Impact comes from what you entered: {inputs}."]
    if any(r["steps"] for r in snap.get("risks", [])):
        out.append("Suggested steps are worded by AI from those facts and never change a score."
                   if any(r["ai_worded"] for r in snap["risks"]) else "Suggested steps come from a standard list for each kind of risk.")  # fmt: skip
    return out


def level_line() -> str:
    return "Levels: " + ", ".join(f"{level_name(x)} {RANGES[x]}" for x in reversed(LEVELS)) + "."


def data_lines(snap: dict) -> list[str]:
    """Where the figures come from: the public reports, then the company's own data."""
    src, out = snap["sources"], []
    if src["reports"]:
        out.append("Public reports: " + join_words([f"{r['reports']:,} from {r['name']}" + (f" ({r['about']})" if r["about"] else "")
                                                    for r in src["reports"]]) + ".")  # fmt: skip
    if src["own"]:
        out.append("Your data: " + "; ".join(f"{cut(r['name'], 60)}, {plural(r['rows'], 'row')}"
                                             + (f", updated {day(r['updated'])}" if r["updated"] else "") for r in src["own"][:4]) + ".")  # fmt: skip
    return out


def small_print(snap: dict) -> str:
    """One line for the foot of a page or sheet."""
    parts = ["Scores are likelihood times impact, out of 100.", left_out(snap)]
    if snap["sources"]["scored"]:
        parts.append(f"Last scored {day(snap['sources']['scored'])}.")
    return " ".join(p for p in parts if p)


# --- scenarios ------------------------------------------------------------------------------------------------------

INDEX_NOTE = "The risk index is the average exposure of everything you track, weighted by importance, out of 100."


def level_of(score: float | None) -> str | None:
    return None if score is None else level(score)


def scenario_line(s: dict) -> str:
    """"Suez Canal closes for a month: the risk index would go from 26 to 52"."""
    before, after = score_text(s["index"][0]), score_text(s["index"][1])
    move = f"would stay at {after}" if before == after else f"would go from {before} to {after}"
    return f"{cut(s['name'], 90).rstrip('.')}: the risk index {move}"


def scenario_takeaway(snap: dict) -> str:
    items = snap["scenarios"]["items"]
    if not items:
        return "No scenarios have been run yet"
    worst = max(items, key=lambda s: (s["index"][1] or 0) - (s["index"][0] or 0))
    if round((worst["index"][1] or 0) - (worst["index"][0] or 0)) <= 0:
        return "None of the scenarios would raise the risk index"
    if len(items) == 1:
        return scenario_line(worst)
    return f"“{cut(worst['name'], 80)}” would hurt the most: the risk index would go from {score_text(worst['index'][0])} to {score_text(worst['index'][1])}"


def then_now(pair) -> str:
    """"26 → 52", or the one number when it does not move."""
    before, after = score_text(pair[0]), score_text(pair[1])
    return after if before == after else f"{before} → {after}"


# --- compliance ----------------------------------------------------------------------------------------------------

COMPLIANCE_NOTE = ("The compliance index is the average over the regulations you track: compliant counts 100, in review 75, at risk 50"
                   " and not compliant 15.")  # fmt: skip


def compliance_takeaway(snap: dict) -> str:
    c = snap["compliance"]
    if not c["regulations"]:
        return "No regulations are tracked yet"
    n, gaps = len(c["regulations"]), len(c["gaps"])
    if not gaps:
        return "The one regulation you track is compliant" if n == 1 else f"All {n:,} regulations you track are compliant"
    worst = next((g for g in c["gaps"] if g["gap"] in ("critical", "high")), None)
    tail = f", and one is rated {worst['gap']}: {cut(worst['code'], 60)}" if worst and gaps > 1 else (
        f", rated {worst['gap']}: {cut(worst['code'], 60)}" if worst else "")  # fmt: skip
    return f"{number(gaps)} of {plural(n, 'regulation')} {'has' if gaps == 1 else 'have'} an open gap{tail}"


def compliance_figures(snap: dict) -> list[Figure]:
    c = snap["compliance"]
    index = "None" if c["index"] is None else str(c["index"])
    return [Figure(index, "compliance index", "out of 100" if c["regulations"] else ""), Figure(f"{len(c['regulations']):,}", "regulations tracked"),
            Figure(f"{len(c['gaps']):,}", "open gaps"), Figure(f"{c['open_tasks']:,}", "open tasks", f"{c['late_tasks']:,} late")]  # fmt: skip


def kind_name(snap: dict) -> str:
    return KINDS[snap["kind"]].name
