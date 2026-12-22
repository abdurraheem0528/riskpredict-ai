"""What the page documents hold (brief, register, supplier report, plan, compliance, scenarios), as blocks.

``pdf.py`` and ``word.py`` draw the same blocks, so a report reads the same in both. Widths are in points
on an A4 page.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import NamedTuple

from api.agent.naming import money, plural, score_text
from api.agent.render import words
from api.agent.render.paint import Par, Run, par
from api.agent.render.words import GREY, INK, MARK, Figure

PORTRAIT, LANDSCAPE = 487.0, 746.0  # the width of the text
SP = "\u00a0"


class Text(NamedTuple):
    pars: list[Par]
    after: float = 10


class Heading(NamedTuple):
    text: str


class Figures(NamedTuple):
    figures: list[Figure]


class Table(NamedTuple):
    """A row with fewer cells than ``widths`` carries on the row above it: its last cell runs to the edge."""

    widths: list[float]
    rows: list[list[list[Par]]]
    head: bool = True
    after: float = 10
    pad: float = 6


class Together(NamedTuple):
    """Blocks that stay on one page."""

    blocks: list


Block = Text | Heading | Figures | Table | Together


def wide(snap: dict) -> bool:
    return snap["kind"] == "risk_register"


def blocks(snap: dict, *, tight: bool = False) -> list[Block]:
    """``tight`` sets the brief closer, for one that only just runs over a page."""
    if snap["kind"] == "executive_brief":
        return [*_top(snap, 12 if tight else 18), *_brief(snap, tight)]
    body = {"risk_register": _register, "supplier_report": _suppliers, "mitigation_plan": _plan,
            "compliance_report": _compliance, "scenario_report": _scenarios}[snap["kind"]]  # fmt: skip
    return [*_top(snap, 18), *body(snap)]


def _top(snap: dict, after: float) -> list[Block]:
    note = [par(line, 10.5, after=4) for line in words.lines(snap["note"])]
    return [Text([par(snap["title"], 26, weight="bold", after=6), par(words.byline(snap), 10.5, colour=GREY)], after),
            *([Text(note, after - 4)] if note else [])]  # fmt: skip


# --- pieces -------------------------------------------------------------------------------------------------


def lead(text: str, more: str = "", after: float = 16) -> Text:
    line = par(text + ("" if text.endswith(("?", ".")) else "."), 15, weight="semibold", after=6)
    return Text([line, *([par(more, 10.5)] if more else [])], after)


def head(*names: str) -> list[list[Par]]:
    return [[par(n, 8.5, colour=GREY)] for n in names]


def cell(text: str, *, weight: str = "regular", colour: str = INK, size: float = 9.5, under: str = "") -> list[Par]:
    return [par(text, size, weight=weight, colour=colour, after=1), *([par(under, 8.5, colour=GREY)] if under else [])]


def score(value: float | None, name: str | None, size: float = 9.5) -> Par:
    if value is None or not name:
        return par("No risk", size, colour=GREY)
    return par((Run(score_text(value), "semibold"), Run(SP * 2), *level(name).runs), size)


def level(name: str, size: float = 9.5) -> Par:
    return par((Run("●" + SP, "regular", MARK[name]), Run(words.level_name(name))), size)


def item(rank: int, title: Par, value: Par, body: list[Par]) -> list[list[list[Par]]]:
    """A numbered risk in two rows: its name and score, then the text under them."""
    return [[cell(str(rank), colour=GREY, size=title.size), [title], [value]], [[par("", 1)], body]]


ITEM = [24.0, 383.0, 80.0]


def small(*texts: str) -> Text:
    return Text([par(t, 8.5, colour=GREY, after=3) for t in texts if t], 0)


def about(snap: dict) -> list[Block]:
    """The small print at the end: what is covered, how a score is made, and where the data comes from."""
    lines = small(words.left_out(snap), *words.method(snap), words.level_line(), *words.data_lines(snap))
    return [Together([Heading("About these figures"), lines])]


def closing(snap: dict, table: Table, *, heading: str = "", note: Sequence[Block] = ()) -> list[Block]:
    """The last table and the small print, so that no page holds the small print alone: a short table
    goes with it whole, a long one gives it its last two rows."""
    top = [Heading(heading)] if heading else []
    end = [*note, *about(snap)[0].blocks]
    first = 1 if table.head else 0
    if len(table.rows) - first <= 8:
        return [Together([*top, table, *end])]
    return [*top, table._replace(rows=table.rows[:-2], after=0), Together([table._replace(rows=table.rows[-2:], head=False), *end])]


def reaches(risk: dict, limit: int = 2) -> str:
    """"Formosa Microcircuits, Kaohsiung Power Supplies and 3 more"."""
    everyone = [risk["entity"], *risk["also"]]
    shown, rest = everyone[:limit], len(everyone) - limit
    return words.join_words([*shown, *([f"{rest:,} more"] if rest > 0 else [])])


# --- the executive brief -----------------------------------------------------------------------------------------


def _brief(snap: dict, tight: bool) -> list[Block]:
    size, pad = (9.0, 3.5) if tight else (9.5, 5.5)
    out: list[Block] = [_standing(snap, 10 if tight else 16), Figures(words.figures(snap))]
    if snap["changes"]:
        rows = [[cell(c.what, weight="semibold", size=size), cell(c.name, size=size), cell(c.entity, colour=GREY, size=size),
                 [par((Run(words.move(c), "semibold"), Run(SP * 2), *level(c.level).runs), size)]]
                for c in words.change_rows(snap, 5)]  # fmt: skip
        out.append(Heading(words.changed_title(snap)))
        if rows:
            out.append(Table([52, 185, 145, 105], rows, head=False, after=4 if tight else 8, pad=pad - 1.5))
    if snap["risks"]:
        total, listed = snap["totals"]["risks"], snap["risks"]
        out.append(Heading(f"The top {len(listed)} of {total:,} open risks" if total > len(listed) else "Open risks"))
        rows = []
        for r in listed:
            text = [par(r["why"] or r["what"], size, after=2)]
            if r["steps"]:
                text.append(par((Run("First step: ", "semibold"), Run(r["steps"][0])), size))
            title = par((Run(r["name"], "semibold"), Run(f"{SP * 3}{r['reach']}", colour=GREY)), size + 1)
            rows += item(r["rank"], title, score(r["score"], r["level"], size + 1), text)
        out.append(Table(ITEM, rows, head=False, after=8 if tight else 10, pad=pad))
    return [*out, small(words.small_print(snap))]


def _standing(snap: dict, after: float = 16) -> Text:
    return lead(words.takeaway(snap), words.because(snap), after)


# --- the register ------------------------------------------------------------------------------------------------------


def _register(snap: dict) -> list[Block]:
    out: list[Block] = [_standing(snap)]
    if snap["risks"]:
        out.append(Figures([Figure(f"{n:,}", "", level=name) for name, n in words.level_counts(snap)]))
        rows = [head("", "Risk", "Reaches", "Score", "Status", "Why it matters", "First step")]
        for r in snap["risks"]:
            rows.append([cell(str(r["rank"]), colour=GREY, size=9), cell(r["name"], weight="semibold", size=9, under=r["category"]),
                         cell(reaches(r), size=9), [score(r["score"], r["level"], 9)],
                         cell(r["status"], size=9, under=f"since {words.table_day(r['first_seen'])}"),
                         cell(r["why"] or r["what"], size=9), cell(r["steps"][0] if r["steps"] else "None yet", size=9)])  # fmt: skip
        note = []
        if snap["totals"]["risks"] > len(snap["risks"]):
            note.append(small(f"Lists the {len(snap['risks']):,} highest of {snap['totals']['risks']:,} open risks."))
        return [*out, *closing(snap, Table([26, 130, 110, 72, 90, 172, 146], rows, after=12), note=note)]
    return [*out, *about(snap)]


# --- suppliers -----------------------------------------------------------------------------------------------------------


def _suppliers(snap: dict) -> list[Block]:
    totals, listed = snap["supplier_totals"], snap["suppliers"]
    out: list[Block] = [lead(words.supplier_takeaway(snap), " ".join(words.supplier_facts(snap)))]
    if not listed:
        return [*out, small("Add suppliers under Sources, then refresh this report.")]
    out.append(Figures([Figure(f"{totals['suppliers']:,}", "supplier" if totals["suppliers"] == 1 else "suppliers"),
                        Figure(f"{totals['exposed']:,}", "exposed to an open risk"),
                        Figure(f"{totals['sole']:,}", "your only source", f"{totals['sole_exposed']:,} exposed"),
                        words.figures(snap)[3]]))  # fmt: skip
    rows = [head("Supplier", "Makes", "Yearly spend", "Only source", "Next delivery", "Highest score")]
    for s in listed:
        rows.append([cell(s["name"], weight="semibold", under=s["place"] or ""), cell(s["makes"] or "Not set", colour=INK if s["makes"] else GREY),
                     cell(money(s["spend"], s["currency"]) if s["spend"] else "Not set", colour=INK if s["spend"] else GREY),
                     cell(words.yes_no(s["sole"]), colour=GREY if s["sole"] is None else INK),
                     cell(words.table_day(s["due"]) or "Not set", colour=INK if s["due"] else GREY,
                          under=words.delivery_note(s, snap["date"])),
                     [score(s["score"], s["level"])] if s["risks"] else cell("No open risk", colour=GREY)])  # fmt: skip
    out += [Heading("Suppliers, the most exposed first"), Table([142, 88, 60, 50, 76, 71], rows, after=12)]
    if totals["suppliers"] > len(listed):
        out.append(small(f"Lists the {len(listed):,} most exposed of {totals['suppliers']:,} suppliers."))
    reached = [s for s in listed if s["risks"]]
    if reached:
        rows = [head("Supplier", "Open risks that reach it, with their scores")]
        for s in reached:
            names = "; ".join(f"{r['name']} {score_text(r['score'])}" for r in s["risks"][:8])
            more = f"; and {len(s['risks']) - 8:,} more" if len(s["risks"]) > 8 else ""
            rows.append([cell(s["name"], weight="semibold"), cell(names + more)])
        return [*out, *closing(snap, Table([142, 345], rows, after=12), heading="What reaches them")]
    return [*out, *about(snap)]


# --- the mitigation plan ----------------------------------------------------------------------------------------------------


def _plan(snap: dict) -> list[Block]:
    tasks = [(t, r) for r in snap["risks"] for t in r["tasks"]]
    going = [(t, r) for t, r in tasks if not t["done"]]
    total = snap["totals"]["risks"]
    if not total:
        return [_standing(snap), *about(snap)]
    count = f"{plural(len(going), 'task is', 'tasks are')} under way" if going else "No task is under way yet"
    late = sum(1 for t, _ in going if t["late"])
    out: list[Block] = [lead(f"{plural(total, 'open risk')}, with a first step for each", f"{count}{f', {late:,} of them late' if late else ''}."
                             " The steps are suggestions. Give each one you take an owner and a date.")]  # fmt: skip
    if tasks:
        rows = [head("Task", "Risk", "Who", "Due", "Status")]
        for t, r in tasks:
            rows.append([cell(t["title"], weight="semibold"), cell(r["name"]), cell(t["who"] or "Nobody yet", colour=INK if t["who"] else GREY),
                         cell(words.table_day(t["due"]) or "No date", colour=INK if t["due"] else GREY),
                         cell(t["status"], under="Late" if t["late"] else f"{t['progress']}% done" if 0 < t["progress"] < 100 else "")])  # fmt: skip
        out += [Heading("Tasks"), Table([155, 116, 72, 74, 70], rows, after=12)]
    out.append(Heading("Steps for each risk, highest score first"))
    rows = []
    for r in snap["risks"]:
        body = [par(reaches(r, 4), 9, colour=GREY, after=5), par(r["why"] or r["what"], 10, after=5)]
        body += [par(step, 10, after=3, bullet=f"{i}.") for i, step in enumerate(r["steps"], 1)] or [par("No step suggested yet.", 10, colour=GREY)]
        rows += item(r["rank"], par(r["name"], 11.5, weight="semibold"), score(r["score"], r["level"], 11), body)
    note = [small(f"Covers the {len(snap['risks']):,} highest of {total:,} open risks.")] if total > len(snap["risks"]) else []
    return [*out, *closing(snap, Table(ITEM, rows, head=False, after=12, pad=9), note=note)]


# --- compliance --------------------------------------------------------------------------------------------------------------------


def _compliance(snap: dict) -> list[Block]:
    c = snap["compliance"]
    out: list[Block] = [lead(words.compliance_takeaway(snap))]
    if not c["regulations"] and not c["tasks"]:
        return [*out, small("Add regulations and tasks under Compliance, then refresh this report.")]
    out.append(Figures(words.compliance_figures(snap)))
    if c["regulations"]:
        out.append(Heading("Open gaps"))
        if c["gaps"]:
            rows = [head("Regulation", "Where", "Status", "Gap", "Notes")]
            for g in c["gaps"]:
                gap = [level(g["gap"])] if g["gap"] else cell("Not rated", colour=GREY)
                rows.append([cell(g["code"], weight="semibold", under=g["title"]), cell(g["jurisdiction"]), cell(g["status"]), gap,
                             cell(g["notes"] or "No notes", colour=INK if g["notes"] else GREY)])  # fmt: skip
            out.append(Table([150, 58, 72, 62, 145], rows, after=12))
        else:
            out.append(Text([par("Every regulation you track is compliant.", 10.5)], 14))
    out.append(Heading("Tasks"))
    if c["tasks"]:
        rows = [head("Task", "Regulation", "Who", "Due", "Priority", "Status")]
        for t in c["tasks"]:
            rows.append([cell(t["title"], weight="semibold"), cell(t["regulation"] or "Not linked", colour=INK if t["regulation"] else GREY),
                         cell(t["who"] or "Nobody yet", colour=INK if t["who"] else GREY),
                         cell(words.table_day(t["due"]) or "No date", colour=INK if t["due"] else GREY, under="Late" if t["late"] else ""),
                         cell(t["priority"]), cell(t["status"])])  # fmt: skip
        out.append(Table([138, 78, 72, 74, 52, 73], rows, after=12))
    else:
        out.append(Text([par("No compliance tasks have been added yet.", 10.5)], 14))
    if c["regulations"]:
        rows = [head("Regulation", "Title", "Where", "Kind", "Status")]
        rows += [[cell(r["code"], weight="semibold"), cell(r["title"]), cell(r["jurisdiction"]), cell(r["category"]), cell(r["status"])]
                 for r in c["regulations"]]  # fmt: skip
        out += [Heading("All regulations"), Table([105, 170, 62, 75, 75], rows, after=12)]
    return [*out, small(words.COMPLIANCE_NOTE)]


# --- scenarios -------------------------------------------------------------------------------------------------------------------------


def _scenarios(snap: dict) -> list[Block]:
    items = snap["scenarios"]["items"]
    out: list[Block] = [lead(words.scenario_takeaway(snap))]
    if not items:
        return [*out, small("Run one in Scenarios, or ask the Agent “what if the Suez Canal closes?”")]
    if len(items) > 1:
        rows = [head("Scenario", "Risk index", "Highest score", "Hit harder", "Run on")]
        rows += [[cell(s["name"], weight="semibold"), [moved(s["index"])], [moved(s["highest"])], cell(f"{s['reached']:,}"),
                  cell(words.table_day(s["ran"]))] for s in items]  # fmt: skip
        out.append(Table([197, 78, 78, 60, 74], rows, after=6))
        if snap["scenarios"]["total"] > len(items):
            out.append(small(f"The {len(items)} most recent of {snap['scenarios']['total']:,} scenarios."))
    for s in items:
        text = [par(s["about"], 10.5, after=4)] if s["about"] else []
        text += [par((Run("We assumed: ", colour=GREY), Run("; ".join(s["assumes"]) + ".")), 10.5)] if s["assumes"] else []
        out.append(Together([Heading(s["name"]), *([Text(text, 14)] if text else []), Figures([
            Figure(words.then_now(s["index"]), "risk index, out of 100"),
            Figure(words.then_now(s["highest"]), "highest score", level=words.level_of(s["highest"][1])),
            Figure(words.then_now(s["risks"]), "open risks"), Figure(f"{s['reached']:,}", "hit harder")])]))  # fmt: skip
        if s["changes"]:
            rows = [head("Reaches", "Kind of risk", "Score now", "In this scenario")]
            rows += [[cell(c["entity"], weight="semibold"), cell(c["category"]), [score(c["before"], words.level_of(c["before"]))],
                      [score(c["after"], words.level_of(c["after"]))]] for c in s["changes"]]  # fmt: skip
            out.append(Table([217, 90, 90, 90], rows, after=4))
            more = s["changed"] - len(s["changes"])
            out.append(small(f"{plural(more, 'more score')} would change." if more > 0 else ""))
        else:
            out.append(Text([par("No score would change.", 10.5)], 8))
        out.append(Text([par("", 6)], 0))
    return [*out, small(words.INDEX_NOTE, "“Hit harder” counts the suppliers, routes and sites with a higher score in the scenario.")]


def moved(pair: Sequence[float | None]) -> Par:
    return par((Run(f"{score_text(pair[0])} → ", colour=GREY), Run(score_text(pair[1]), "semibold")), 9.5)
