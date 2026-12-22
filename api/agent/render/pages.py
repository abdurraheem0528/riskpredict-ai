"""What the page documents hold (brief, register, supplier report, plan, compliance, scenarios), as blocks.

``pdf.py`` and ``word.py`` draw the same blocks, so a report reads the same in both. Widths are in points
on an A4 page. Which sections, in what order, is the document's list of parts (``api/agent/shape.py``): each part
type is one function in ``SECTIONS``.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import NamedTuple

from api.agent import shape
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


class Picture(NamedTuple):
    """The company's logo."""

    png: bytes
    width: float
    height: float
    about: str


class Box(NamedTuple):
    """An empty box to tick, in a table's cell."""

    size: float = 9


class Rule(NamedTuple):
    """A line in the company's colour."""

    colour: str
    after: float


Block = Text | Heading | Figures | Table | Together | Picture | Rule


def wide(snap: dict) -> bool:
    return snap["kind"] == "risk_register"


class Ending(NamedTuple):
    """A section's last table, held back so the small print can be kept with it."""

    table: Table
    heading: str = ""
    note: tuple = ()


class Section(NamedTuple):
    blocks: list
    ending: Ending | None = None


def sections(snap: dict, *, tight: bool = False, evidence: int = 5) -> list[tuple[dict, Section]]:
    """Each part that has something to show, with what it shows."""
    snap = shape.view(snap)
    out = []
    for part in shape.active(snap, "pages"):
        found = SECTIONS[part["type"]](snap, part, tight=tight, evidence=evidence)
        if found is None or not (found.blocks or found.ending):
            continue
        if part.get("title") and part["type"] != "text":
            found = _headed(found, part["title"])
        out.append((part, found))
    return out


def _headed(found: Section, title: str) -> Section:
    """The section under the person's own heading."""
    blocks, ending = list(found.blocks), found.ending
    if blocks and isinstance(blocks[0], Heading):
        blocks[0] = Heading(title)
    elif blocks and isinstance(blocks[0], Together) and blocks[0].blocks and isinstance(blocks[0].blocks[0], Heading):
        blocks[0] = Together([Heading(title), *blocks[0].blocks[1:]])
    elif not blocks and ending and ending.heading:
        ending = ending._replace(heading=title)
    else:
        blocks.insert(0, Heading(title))
    return Section(blocks, ending)


def heading_of(snap: dict, part: dict, found: Section) -> str:
    """What a section is headed with, or else what it is."""
    first = found.blocks[0] if found.blocks else None
    if isinstance(first, Together) and first.blocks:
        first = first.blocks[0]
    if isinstance(first, Heading):
        return first.text
    if isinstance(first, Text) and first.pars and first.pars[0].size >= 15:  # the takeaway that leads a report
        return "".join(r.text for r in first.pars[0].runs)
    return (found.ending.heading if found.ending else "") or shape.name_of(snap["kind"], part)


def blocks(snap: dict, *, tight: bool = False, evidence: int = 5) -> list[Block]:
    """``tight`` sets the brief closer, for one that only just runs over a page; ``evidence`` is how many reports
    each risk lists at most."""
    brief = snap["kind"] == "executive_brief"
    out: list[Block] = _top(snap, (12 if tight else 18) if brief else 18)
    found = sections(snap, tight=tight, evidence=evidence)
    held: Ending | None = None
    for i, (_, section) in enumerate(found):
        out += section.blocks
        ending = section.ending
        if ending is None:
            held = None
            continue
        follows = found[i + 1][0]["type"] if i + 1 < len(found) else None
        small_print = follows == "about" and not brief and snap["kind"] != "compliance_report"
        if small_print:
            held = ending
            found[i + 1] = (found[i + 1][0], Section(closing(snap, held.table, heading=held.heading, note=held.note,
                                                             title=found[i + 1][0].get("title") or "")))  # fmt: skip
        else:
            out += ([Heading(ending.heading)] if ending.heading else []) + [ending.table, *ending.note]
    return out


def _top(snap: dict, after: float) -> list[Block]:
    note = [par(line, 10.5, after=4) for line in words.lines(snap["note"])]
    head = [par(snap["title"], 26, weight="bold", after=6), par(words.byline(snap), 10.5, colour=GREY)]
    mark, accent = words.logo(snap, 150, 40), words.accent(snap)
    return [*([Picture(*mark, f"{snap['company']} logo")] if mark else []),
            Text(head, 8 if accent else after), *([Rule(accent, after)] if accent else []),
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


def about(snap: dict, title: str = "") -> list[Block]:
    """The small print at the end: what is covered, how a score is made, and where the data comes from."""
    lines = small(words.left_out(snap), *words.method(snap), words.level_line(), *words.data_lines(snap))
    return [Together([Heading(title or "About these figures"), lines])]


def closing(snap: dict, table: Table, *, heading: str = "", note: Sequence[Block] = (), title: str = "") -> list[Block]:
    """The last table and the small print, so that no page holds the small print alone: a short table
    goes with it whole, a long one gives it its last two rows."""
    top = [Heading(heading)] if heading else []
    end = [*note, *about(snap, title)[0].blocks]
    first = 1 if table.head else 0
    if len(table.rows) - first <= 8:
        return [Together([*top, table, *end])]
    return [*top, table._replace(rows=table.rows[:-2], after=0), Together([table._replace(rows=table.rows[-2:], head=False), *end])]


def reaches(risk: dict, limit: int = 2) -> str:
    """"Formosa Microcircuits, Kaohsiung Power Supplies and 3 more"."""
    everyone = [risk["entity"], *risk["also"]]
    shown, rest = everyone[:limit], len(everyone) - limit
    return words.join_words([*shown, *([f"{rest:,} more"] if rest > 0 else [])])


# --- where we stand ------------------------------------------------------------------------------------------------


def _standing(snap: dict, after: float = 16) -> Text:
    return lead(words.takeaway(snap), words.because(snap), after)


def _stand(snap: dict, part: dict, *, tight: bool, **_) -> Section | None:
    kind = snap["kind"]
    if kind == "compliance_report":
        c = snap["compliance"]
        figures = [Figures(words.compliance_figures(snap))] if c["regulations"] or c["tasks"] else []
        return Section([lead(words.compliance_takeaway(snap)), *figures])
    if kind == "scenario_report":
        return _scenario_overview(snap)
    if kind == "supplier_report":
        totals = snap["supplier_totals"]
        out: list[Block] = [lead(words.supplier_takeaway(snap), " ".join(words.supplier_facts(snap)))]
        if snap["suppliers"]:
            out.append(Figures([Figure(f"{totals['suppliers']:,}", "supplier" if totals["suppliers"] == 1 else "suppliers"),
                                Figure(f"{totals['exposed']:,}", "exposed to an open risk"),
                                Figure(f"{totals['sole']:,}", "your only source", f"{totals['sole_exposed']:,} exposed"),
                                words.figures(snap)[3]]))  # fmt: skip
        return Section(out)
    if "totals" not in snap:
        return None
    if kind == "executive_brief":
        return Section([_standing(snap, 10 if tight else 16), Figures(words.figures(snap))])
    if kind == "risk_register":
        figures = [Figures([Figure(f"{n:,}", "", level=name) for name, n in words.level_counts(snap)])] if snap["risks"] else []
        return Section([_standing(snap), *figures])
    total = snap["totals"]["risks"]
    if kind == "mitigation_plan" and total:
        going = [t for r in snap["risks"] for t in r["tasks"] if not t["done"]]
        count = f"{plural(len(going), 'task is', 'tasks are')} under way" if going else "No task is under way yet"
        late = sum(1 for t in going if t["late"])
        return Section([lead(f"{plural(total, 'open risk')}, with a first step for each", f"{count}{f', {late:,} of them late' if late else ''}."
                             " The steps are suggestions. Give each one you take an owner and a date.")])  # fmt: skip
    return Section([_standing(snap), Figures(words.figures(snap))] if kind == "board_deck" else [_standing(snap)])


# --- risks ---------------------------------------------------------------------------------------------------------


def _top_risks(snap: dict, part: dict, *, tight: bool, **_) -> Section | None:
    if snap["kind"] == "risk_register":
        return _register(snap, part)
    size, pad = (9.0, 3.5) if tight else (9.5, 5.5)
    detail = part.get("detail")
    listed = shape.risk_list(snap, part.get("rows") or (5 if detail == "short" else 10 if detail == "full" else 5))
    if not listed:
        return None
    total = snap["totals"]["risks"]
    out: list[Block] = [Heading(f"The top {len(listed)} of {total:,} open risks" if total > len(listed) else "Open risks")]
    rows = []
    for r in listed:
        text = [] if detail == "short" else [par(r["why"] or r["what"], size, after=2)]
        steps = r["steps"] if detail == "full" else r["steps"][:1]
        for i, step in enumerate(steps):
            text.append(par((Run("First step: " if not i else "Then: ", "semibold"), Run(step)), size))
        title = par((Run(r["name"], "semibold"), Run(f"{SP * 3}{r['reach']}", colour=GREY)), size + 1)
        rows += item(r["rank"], title, score(r["score"], r["level"], size + 1), text or [par("", 1)])
    out.append(Table(ITEM, rows, head=False, after=8 if tight else 10, pad=pad))
    return Section(out)


def _register(snap: dict, part: dict) -> Section | None:
    if not snap["risks"]:
        return None
    listed = shape.risk_list(snap, part["rows"]) if part.get("rows") else snap["risks"]
    rows = [head("", "Risk", "Reaches", "Score", "Status", "Why it matters", "First step")]
    for r in listed:
        rows.append([cell(str(r["rank"]), colour=GREY, size=9), cell(r["name"], weight="semibold", size=9, under=r["category"]),
                     cell(reaches(r), size=9), [score(r["score"], r["level"], 9)],
                     cell(r["status"], size=9, under=f"since {words.table_day(r['first_seen'])}"),
                     cell(r["why"] or r["what"], size=9), cell(r["steps"][0] if r["steps"] else "None yet", size=9)])  # fmt: skip
    note = []
    if snap["totals"]["risks"] > len(listed):
        note.append(small(f"Lists the {len(listed):,} highest of {snap['totals']['risks']:,} open risks."))
    return Section([], Ending(Table([26, 130, 110, 72, 90, 172, 146], rows, after=12), note=tuple(note)))


def _actions(snap: dict, part: dict, **_) -> Section | None:
    """The steps for each risk (a plan), or the few to take now."""
    detail = part.get("detail")
    if snap["kind"] != "mitigation_plan":
        most = part.get("rows") or 5
        chosen = words.actions({**snap, "risks": shape.risk_list(snap, max(most, 5))}, most)
        if not chosen:
            return None
        rows = []
        for i, (step, risk) in enumerate(chosen, 1):
            said = words.concise(step) if detail == "short" else step
            body = [par(said, 10, after=2), par(f"{risk['name']}, {risk['entity']}", 8.5, colour=GREY)]
            rows.append([cell(str(i), colour=GREY), body, [score(risk["score"], risk["level"])]])
        return Section([Heading("What to do"), Table(ITEM, rows, head=False, after=10, pad=5)])
    listed = shape.risk_list(snap, part["rows"]) if part.get("rows") else snap["risks"]
    if not listed:
        return None
    rows = []
    for r in listed:
        short = detail == "short"
        body = [par(reaches(r, 4), 9, colour=GREY, after=5), *([] if short else [par(r["why"] or r["what"], 10, after=5)])]
        steps = [words.concise(x) for x in r["steps"][:1]] if short else r["steps"]
        body += [par(step, 10, after=3, bullet=f"{i}.") for i, step in enumerate(steps, 1)] or [par("No step suggested yet.", 10, colour=GREY)]
        rows += item(r["rank"], par(r["name"], 11.5, weight="semibold"), score(r["score"], r["level"], 11), body)
    total = snap["totals"]["risks"]
    note = [small(f"Covers the {len(listed):,} highest of {total:,} open risks.")] if total > len(listed) else []
    return Section([Heading("Steps for each risk, highest score first")],
                   Ending(Table(ITEM, rows, head=False, after=12, pad=9), note=tuple(note)))  # fmt: skip


def _tasks(snap: dict, part: dict, **_) -> Section | None:
    if snap["kind"] == "mitigation_plan" and not part.get("added"):
        every = [{**t, "risk": r["name"]} for r in snap["risks"] for t in r["tasks"]]
    else:
        every = shape.task_list(snap)
    if not every:
        return None
    most = part.get("rows") or (5 if part.get("detail") == "short" else 500)
    rows = [head("Task", "Risk", "Who", "Due", "Status")]
    for t in every[:most]:
        rows.append([cell(t["title"], weight="semibold"), cell(t["risk"]), cell(t["who"] or "Nobody yet", colour=INK if t["who"] else GREY),
                     cell(words.table_day(t["due"]) or "No date", colour=INK if t["due"] else GREY),
                     cell(t["status"], under="Late" if t["late"] else f"{t['progress']}% done" if 0 < t["progress"] < 100 else "")])  # fmt: skip
    title = "Tasks" if snap["kind"] == "mitigation_plan" and not part.get("added") else "What is under way"
    return Section([Heading(title), Table([155, 116, 72, 74, 70], rows, after=12)])


def _changes(snap: dict, part: dict, *, tight: bool, **_) -> Section | None:
    snap = {**snap, "changes": shape.change_data(snap)}
    if not snap["changes"]:
        return None
    size, pad = (9.0, 3.5) if tight else (9.5, 5.5)
    most = part.get("rows") or (3 if part.get("detail") == "short" else 5)
    rows = [[cell(c.what, weight="semibold", size=size), cell(c.name, size=size), cell(c.entity, colour=GREY, size=size),
             [par((Run(words.move(c), "semibold"), Run(SP * 2), *level(c.level).runs), size)]]
            for c in words.change_rows(snap, most)]  # fmt: skip
    out: list[Block] = [Heading(words.changed_title(snap))]
    if rows:
        out.append(Table([52, 185, 145, 105], rows, head=False, after=4 if tight else 8, pad=pad - 1.5))
    return Section(out)


# --- suppliers -----------------------------------------------------------------------------------------------------------


def _suppliers(snap: dict, part: dict, **_) -> Section | None:
    totals = snap["supplier_totals"]
    most = part.get("rows")
    if part.get("added") and snap["kind"] != "supplier_report":
        listed = shape.supplier_list(snap)[: most or 10]
    else:
        listed = shape.supplier_list(snap)[:most] if most else snap["suppliers"]
    if not listed:
        return None
    rows = [head("Supplier", "Makes", "Yearly spend", "Only source", "Next delivery", "Highest score")]
    for s in listed:
        rows.append([cell(s["name"], weight="semibold", under=s["place"] or ""), cell(s["makes"] or "Not set", colour=INK if s["makes"] else GREY),
                     cell(money(s["spend"], s["currency"]) if s["spend"] else "Not set", colour=INK if s["spend"] else GREY),
                     cell(words.yes_no(s["sole"]), colour=GREY if s["sole"] is None else INK),
                     cell(words.table_day(s["due"]) or "Not set", colour=INK if s["due"] else GREY,
                          under=words.delivery_note(s, snap["date"])),
                     [score(s["score"], s["level"])] if s["risks"] else cell("No open risk", colour=GREY)])  # fmt: skip
    out: list[Block] = [Heading("Suppliers, the most exposed first"), Table([142, 88, 60, 50, 76, 71], rows, after=12)]
    if totals["suppliers"] > len(listed):
        out.append(small(f"Lists the {len(listed):,} most exposed of {totals['suppliers']:,} suppliers."))
    return Section(out)


def _reaches(snap: dict, part: dict, **_) -> Section | None:
    reached = [s for s in snap["suppliers"] if s["risks"]]
    if not reached:
        return None
    rows = [head("Supplier", "Open risks that reach it, with their scores")]
    for s in reached:
        names = "; ".join(f"{r['name']} {score_text(r['score'])}" for r in s["risks"][:8])
        more = f"; and {len(s['risks']) - 8:,} more" if len(s["risks"]) > 8 else ""
        rows.append([cell(s["name"], weight="semibold"), cell(names + more)])
    return Section([], Ending(Table([142, 345], rows, after=12), heading=part.get("title") or "What reaches them"))


# --- compliance --------------------------------------------------------------------------------------------------------------------


def _gaps(snap: dict, part: dict, **_) -> Section | None:
    c = snap["compliance"]
    if not c["regulations"]:
        return None
    out: list[Block] = [Heading("Open gaps")]
    if c["gaps"]:
        rows = [head("Regulation", "Where", "Status", "Gap", "Notes")]
        for g in c["gaps"]:
            gap = [level(g["gap"])] if g["gap"] else cell("Not rated", colour=GREY)
            rows.append([cell(g["code"], weight="semibold", under=g["title"]), cell(g["jurisdiction"]), cell(g["status"]), gap,
                         cell(g["notes"] or "No notes", colour=INK if g["notes"] else GREY)])  # fmt: skip
        out.append(Table([150, 58, 72, 62, 145], rows, after=12))
    else:
        out.append(Text([par("Every regulation you track is compliant.", 10.5)], 14))
    return Section(out)


def _compliance_tasks(snap: dict, part: dict, **_) -> Section | None:
    c = snap["compliance"]
    if not c["regulations"] and not c["tasks"]:
        return None
    out: list[Block] = [Heading("Tasks")]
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
    return Section(out)


def _regulations(snap: dict, part: dict, **_) -> Section | None:
    c = snap["compliance"]
    if not c["regulations"]:
        return None
    rows = [head("Regulation", "Title", "Where", "Kind", "Status")]
    rows += [[cell(r["code"], weight="semibold"), cell(r["title"]), cell(r["jurisdiction"]), cell(r["category"]), cell(r["status"])]
             for r in c["regulations"]]  # fmt: skip
    return Section([Heading("All regulations"), Table([105, 170, 62, 75, 75], rows, after=12)])


# --- scenarios -------------------------------------------------------------------------------------------------------------------------


def _overview(items: list[dict]) -> Table:
    rows = [head("Scenario", "Risk index", "Highest score", "Hit harder", "Run on")]
    rows += [[cell(s["name"], weight="semibold"), [moved(s["index"])], [moved(s["highest"])], cell(f"{s['reached']:,}"),
              cell(words.table_day(s["ran"]))] for s in items]  # fmt: skip
    return Table([197, 78, 78, 60, 74], rows, after=6)


def _scenario_overview(snap: dict) -> Section:
    items = snap["scenarios"]["items"]
    out: list[Block] = [lead(words.scenario_takeaway(snap))]
    if len(items) > 1:
        out.append(_overview(items))
        if snap["scenarios"]["total"] > len(items):
            out.append(small(f"The {len(items)} most recent of {snap['scenarios']['total']:,} scenarios."))
    return Section(out)


def _scenarios(snap: dict, part: dict, **_) -> Section | None:
    out: list[Block] = []
    for s in snap["scenarios"]["items"]:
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
    return Section(out)


def _whatifs(snap: dict, part: dict, **_) -> Section | None:
    items = shape.scenario_items(snap)[: part.get("rows") or 6]
    if not items:
        return None
    return Section([Heading("What-ifs"), _overview(items), small(words.INDEX_NOTE)])


# --- the parts a person adds ------------------------------------------------------------------------------------------------


def _compare(snap: dict, part: dict, **_) -> Section | None:
    every = shape.supplier_list(snap)
    if len(every) < 2:
        return None
    listed = sorted(every, key=lambda s: (-(s["score"] or 0), -(s["spend"] or 0), s["name"]))[: part.get("rows") or 8]
    paid = [s for s in listed if s["spend"]]
    currencies = [s["currency"] for s in paid]
    currency = max(currencies, key=currencies.count) if paid else None
    largest = max((s["spend"] for s in paid if s["currency"] == currency), default=0)
    rows = [head("Supplier", "Yearly spend", "", "Highest open risk", "")]
    for s in listed:
        spend = money(s["spend"], s["currency"]) if s["spend"] else "Not set"
        share = s["spend"] / largest if s["spend"] and s["currency"] == currency and largest else 0
        rows.append([cell(s["name"], weight="semibold"), cell(spend, colour=INK if s["spend"] else GREY), [_bar(share, words.accent(snap) or INK, 10)],
                     [score(s["score"], s["level"])] if s["risks"] else cell("No open risk", colour=GREY),
                     [_bar((s["score"] or 0) / 100, MARK[s["level"]] if s["level"] else GREY, 10)]])  # fmt: skip
    return Section([Heading("Suppliers side by side"), Table([147, 70, 80, 110, 80], rows, after=12)])


def _bar(share: float, colour: str, most: int = 14) -> Par:
    """A bar as long as its share of the column, drawn with blocks so that PDF and Word draw it alike."""
    blocks = round(max(0.0, min(share, 1.0)) * most)
    return par((Run("■" * max(blocks, 1 if share > 0 else 0), colour=colour),), 8)


def _spend(snap: dict, part: dict, **_) -> Section | None:
    spend = shape.spend_at_risk(snap)
    if not spend:
        return None
    most = part.get("rows") or 6
    out: list[Block] = [Heading("Spend at risk"), Text([par(words.spend_takeaway(spend) + ".", 10.5)], 8)]
    for what, found in (("The supplier's country", spend["by_country"]), ("Kind of risk", spend["by_kind"])):
        rows = [head(what, "Yearly spend", "")]
        rows += [[cell(name, weight="semibold"), cell(money(amount, spend["currency"])), [_bar(amount / found[0][1], words.accent(snap) or INK)]]
                 for name, amount in found[:most]]  # fmt: skip
        out.append(Table([220, 110, 157], rows, after=10))
    return Section([*out, small(*words.spend_notes(spend))])


def _evidence(snap: dict, part: dict, *, tight: bool, evidence: int, **_) -> Section | None:
    """The reports behind each risk shown, under its number."""
    found, detail = shape.evidence_for(snap), part.get("detail")
    most = part.get("rows") or (5 if snap["kind"] in ("executive_brief", "continuity_plan") else len(snap.get("risks") or []) or 10)
    per = min(1 if detail == "short" else 5, evidence)
    risks = shape.risk_list(snap, most)
    if not any(found.get(r["id"], {}).get("items") for r in risks):
        return None
    size = 8.0 if snap["kind"] == "executive_brief" else 9.0
    rows = []
    for r in risks:
        got = found.get(r["id"])
        if not got:
            continue
        lines = [par(r["name"], size + 0.5, weight="semibold", after=1)]
        for entry in got["items"][:per]:
            lines.append(par((Run(entry["title"], url=entry["url"] or ""), Run(f"{SP * 2}{words.report_line(entry)}", colour=GREY)), size, after=1))
        rest = got["total"] - len(got["items"][:per])
        if not got["items"]:
            lines.append(par(words.DATA_ONLY, size, colour=GREY))
        elif rest:
            lines.append(par(words.more_reports(rest), size, colour=GREY))
        rows.append([cell(str(r["rank"]), colour=GREY, size=size + 0.5), lines])
    return Section([Heading("Evidence"), Table([24.0, 463.0], rows, head=False, after=8, pad=2 if tight else 3.5)])


def _own_words(snap: dict, part: dict, **_) -> Section | None:
    lines = words.lines(part.get("text", ""))
    return Section([Heading(part.get("title") or "Note"), Text([par(line, 10.5, after=6) for line in lines], 8)]) if lines else None


def _about(snap: dict, part: dict, **_) -> Section | None:
    title, kind = part.get("title") or "", snap["kind"]
    if kind == "executive_brief":
        return Section([small(words.small_print(snap))])
    if kind == "compliance_report":
        c = snap["compliance"]
        empty = not c["regulations"] and not c["tasks"]
        return Section([small("Add regulations and tasks under Compliance, then refresh this report." if empty else words.COMPLIANCE_NOTE)])
    if kind == "scenario_report":
        if not snap["scenarios"]["items"]:
            return Section([small("Run one in Scenarios, or ask the Agent “what if the Suez Canal closes?”")])
        return Section([small(words.INDEX_NOTE, "“Hit harder” counts the suppliers, routes and sites with a higher score in the scenario.")])
    if kind == "supplier_report" and not snap["suppliers"]:
        return Section([small("Add suppliers under Sources, then refresh this report.")])
    return Section(about(snap, title))


SECTIONS = {
    "stand": _stand, "top_risks": _top_risks, "actions": _actions, "tasks": _tasks, "changes": _changes, "suppliers": _suppliers,
    "reaches": _reaches, "gaps": _gaps, "compliance_tasks": _compliance_tasks, "regulations": _regulations, "scenarios": _scenarios,
    "whatifs": _whatifs, "compare": _compare, "spend": _spend, "evidence": _evidence, "text": _own_words, "about": _about,
}  # fmt: skip


def moved(pair: Sequence[float | None]) -> Par:
    return par((Run(f"{score_text(pair[0])} → ", colour=GREY), Run(score_text(pair[1]), "semibold")), 9.5)


from api.agent.render import plans as _plans  # noqa: E402,F401  (its sections add themselves)
from api.agent.render import research as _research  # noqa: E402,F401
