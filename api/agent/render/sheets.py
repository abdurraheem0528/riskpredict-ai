"""The same documents as Excel workbooks, and the register as CSV.

Every column is typed (numbers, dates, money, percentages), the header stays in view and filters, and a
level is a word on a tint. Text that starts like a formula is kept as text, in both formats: a supplier
called "=1+1" is a name, not a sum.
"""

from __future__ import annotations

import csv as csvlib
import io
from collections.abc import Sequence
from datetime import date, datetime
from typing import NamedTuple

from api.agent.render import words
from api.agent.render.paint import office, par, set_height
from api.agent.render.words import GREY, HAIR, INK, PALE, TINT, level_name


class Column(NamedTuple):
    name: str
    width: float
    kind: str = "text"  # text, long (wraps), whole, score, level, percent, money, date, link


class Link(NamedTuple):
    text: str
    url: str | None


NUMBERS, WRAPS = ("whole", "score", "percent", "money"), ("long", "link")
FORMATS = {"whole": "#,##0", "score": "0", "percent": "0%", "money": "#,##0", "date": "d mmm yyyy"}


# --- what each sheet holds ------------------------------------------------------------------------------------

RISKS = [
    Column("Rank", 8, "whole"), Column("Risk", 34, "long"), Column("Kind", 15), Column("Score", 9, "score"), Column("Level", 12, "level"),
    Column("Status", 15), Column("Reaches", 28, "long"), Column("Why it matters", 52, "long"), Column("Suggested steps", 58, "long"),
    Column("First seen", 14, "date"), Column("Also reaches", 30, "long"), Column("Place", 24, "long"), Column("What happened", 50, "long"),
    Column("Likelihood", 13, "percent"), Column("Impact", 11, "percent"), Column("Reports", 11, "whole"), Column("Latest report", 48, "link"),
    Column("Reported by", 15), Column("Reported on", 14, "date"),
]  # fmt: skip
PRINTED = 10  # the register's columns that fit on paper; the rest are for the screen


def _risk(r: dict) -> list:
    return [r["rank"], r["name"], r["category"], r["score"], r["level"], r["status"], r["entity"], r["why"], "\n".join(r["steps"]) or None,
            _date(r["first_seen"]), ", ".join(r["also"]) or None, r["place"], r["what"], r["likelihood"], r["impact"], r["reports"],
            Link(r["headline"], r["url"]) if r["headline"] else None, r["reported_by"], _date(r["reported_on"])]  # fmt: skip


SUPPLIERS = [
    Column("Supplier", 32, "long"), Column("Place", 26, "long"), Column("Makes", 26, "long"), Column("Yearly spend", 14, "money"),
    Column("Currency", 10), Column("Only source", 12), Column("Importance", 18), Column("Next delivery", 14, "date"),
    Column("Delivery value", 14, "money"), Column("Delivery currency", 17), Column("Ships through", 40, "long"), Column("Open risks", 11, "whole"),
    Column("Highest score", 14, "score"), Column("Level", 11, "level"),
]  # fmt: skip


def _supplier(s: dict) -> list:
    importance = f"{s['importance']} (suggested by AI)" if s["importance"] and s["importance_by_ai"] else s["importance"]
    return [s["name"], s["place"], s["makes"], s["spend"], s["currency"] if s["spend"] else None, words.yes_no(s["sole"]), importance or "Not set",
            _date(s["due"]), s["due_value"], s["due_currency"] if s["due_value"] else None, ", ".join(s["via"]) or None, len(s["risks"]),
            s["score"], s["level"]]  # fmt: skip


def _changes(snap: dict) -> tuple[list[Column], list[list]]:
    columns = [Column("Change", 12), Column("Risk", 38, "long"), Column("Reaches", 32, "long"), Column("Score then", 12, "score"),
               Column("Score now", 12, "score"), Column("Level", 11, "level")]  # fmt: skip
    return columns, [[c.what, c.name, c.entity, c.before, c.after, c.level] for c in words.change_rows(snap, 40)]


def _tasks(snap: dict) -> tuple[list[Column], list[list]]:
    columns = [Column("Task", 44, "long"), Column("Risk", 34, "long"), Column("Who", 22), Column("Due", 13, "date"), Column("Status", 14),
               Column("Done", 9, "percent"), Column("Late", 8)]  # fmt: skip
    return columns, [[t["title"], r["name"], t["who"], _date(t["due"]), t["status"], 1.0 if t["done"] else t["progress"] / 100,
                      "Yes" if t["late"] else None] for r in snap["risks"] for t in r["tasks"]]  # fmt: skip


def xlsx(snap: dict) -> bytes:
    from openpyxl import Workbook

    book = Workbook()
    book.remove(book.active)
    {"risk_register": _register, "supplier_report": _supplier_book, "mitigation_plan": _plan, "executive_brief": _brief,
     "compliance_report": _compliance, "scenario_report": _scenarios}[snap["kind"]](book, snap)  # fmt: skip
    props, when = book.properties, datetime.fromisoformat(snap["as_of"]).replace(tzinfo=None)
    props.title, props.subject = office(snap["title"]), words.kind_name(snap)
    props.creator = props.lastModifiedBy = office(snap["prepared_by"] or snap["company"])
    props.created = props.modified = when
    for sheet in book.worksheets:
        _printing(sheet, snap)
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


def _register(book, snap: dict) -> None:
    risks = _table(book, "Risks", RISKS, [_risk(r) for r in snap["risks"]], "No open risks today.", keep=2)
    risks.print_area = f"A1:{chr(64 + PRINTED)}{max(risks.max_row, 2)}"
    _table(book, "Suppliers", SUPPLIERS, [_supplier(s) for s in snap["suppliers"]], "No suppliers have been added yet.")
    _about(book, snap)


def _supplier_book(book, snap: dict) -> None:
    _table(book, "Suppliers", SUPPLIERS, [_supplier(s) for s in snap["suppliers"]], "No suppliers have been added yet.")
    rows = [[s["name"], r["name"], r["score"], words.level_of(r["score"])] for s in snap["suppliers"] for r in s["risks"]]
    _table(book, "Risks by supplier", [Column("Supplier", 34, "long"), Column("Open risk", 44, "long"), Column("Score", 8, "score"),
                                       Column("Level", 11, "level")], rows, "No open risk reaches a supplier today.")  # fmt: skip
    _about(book, snap)


def _plan(book, snap: dict) -> None:
    columns = [Column("Rank", 7, "whole"), Column("Risk", 34, "long"), Column("Score", 8, "score"), Column("Level", 11, "level"), Column("Status", 14),
               Column("Reaches", 28, "long"), Column("Why it matters", 52, "long"), Column("Step", 7, "whole"), Column("What to do", 60, "long")]  # fmt: skip
    rows = [[r["rank"], r["name"], r["score"], r["level"], r["status"], r["entity"], r["why"] or r["what"], i if step else None, step]
            for r in snap["risks"] for i, step in enumerate(r["steps"] or [None], 1)]  # fmt: skip
    _table(book, "Plan", columns, rows, "No open risks today.", keep=2)
    _table(book, "Tasks", *_tasks(snap), "No tasks have been added yet.")
    _about(book, snap)


def _brief(book, snap: dict) -> None:
    totals, s = snap["totals"], snap["supplier_totals"]
    facts: list[tuple[str, object, str]] = [("Open risks", totals["risks"], "whole")]
    facts += [(f"{level_name(level)} risks", n, "whole") for level, n in words.level_counts(snap)]
    facts += [("Highest score, out of 100", totals["highest"], "score"), ("Suppliers", s["suppliers"], "whole"),
              ("Suppliers exposed", s["exposed"], "whole"), ("Exposed suppliers that are your only source", s["sole_exposed"], "whole")]  # fmt: skip
    for row in s["spend"]:
        facts += [(f"Yearly spend, {row['currency']}", row["total"], "money"),
                  (f"Yearly spend with exposed suppliers, {row['currency']}", row["exposed"], "money")]  # fmt: skip
    _summary(book, snap, f"{words.takeaway(snap)}.", words.because(snap), facts)
    columns = [Column("Rank", 7, "whole"), Column("Risk", 34, "long"), Column("Score", 8, "score"), Column("Level", 11, "level"),
               Column("Reaches", 28, "long"), Column("Why it matters", 56, "long"), Column("First step", 56, "long")]  # fmt: skip
    rows = [[r["rank"], r["name"], r["score"], r["level"], r["entity"], r["why"] or r["what"], r["steps"][0] if r["steps"] else None]
            for r in snap["risks"]]  # fmt: skip
    _table(book, "Top risks", columns, rows, "No open risks today.", keep=2)
    if snap["changes"]:
        _table(book, "What changed", *_changes(snap), f"{words.changed_title(snap)}.")
    _about(book, snap)


def _compliance(book, snap: dict) -> None:
    c = snap["compliance"]
    facts = [("Compliance index, out of 100", c["index"], "whole"), ("Regulations tracked", len(c["regulations"]), "whole"),
             ("Open gaps", len(c["gaps"]), "whole"), ("Open tasks", c["open_tasks"], "whole"), ("Late tasks", c["late_tasks"], "whole")]  # fmt: skip
    _summary(book, snap, f"{words.compliance_takeaway(snap)}.", words.COMPLIANCE_NOTE, facts)
    _table(book, "Open gaps", [Column("Regulation", 24, "long"), Column("Title", 40, "long"), Column("Where", 16), Column("Kind", 16), Column("Status", 14),
                               Column("Gap", 11, "level"), Column("Notes", 60, "long")],
           [[g["code"], g["title"], g["jurisdiction"], g["category"], g["status"], g["gap"], g["notes"]] for g in c["gaps"]],
           "No open gaps." if c["regulations"] else "No regulations are tracked yet.")  # fmt: skip
    _table(book, "Tasks", [Column("Task", 44, "long"), Column("Regulation", 24, "long"), Column("Who", 22), Column("Due", 13, "date"),
                           Column("Priority", 11), Column("Status", 14), Column("Late", 8)],
           [[t["title"], t["regulation"], t["who"], _date(t["due"]), t["priority"], t["status"], "Yes" if t["late"] else None] for t in c["tasks"]],
           "No compliance tasks have been added yet.")  # fmt: skip
    _table(book, "Regulations", [Column("Regulation", 24, "long"), Column("Title", 44, "long"), Column("Where", 16), Column("Kind", 16),
                                 Column("Status", 14), Column("In force from", 14, "date"), Column("Last updated", 14, "date"), Column("Notes", 60, "long")],
           [[r["code"], r["title"], r["jurisdiction"], r["category"], r["status"], _date(r["effective"]), _date(r["updated"]), r["notes"]]
            for r in c["regulations"]], "No regulations are tracked yet.")  # fmt: skip


def _scenarios(book, snap: dict) -> None:
    items = snap["scenarios"]["items"]
    columns = [Column("Scenario", 40, "long"), Column("Risk index now", 15, "score"), Column("In the scenario", 15, "score"), Column("Highest score now", 18, "score"),
               Column("In the scenario", 15, "score"), Column("Level", 11, "level"), Column("Hit harder", 12, "whole"), Column("We assumed", 60, "long"),
               Column("Run on", 13, "date")]  # fmt: skip
    _table(book, "Scenarios", columns, [[s["name"], *s["index"], *s["highest"], words.level_of(s["highest"][1]), s["reached"], "\n".join(s["assumes"]) or None,
                                         _date(s["ran"])] for s in items], "No scenarios have been run yet.")  # fmt: skip
    columns = [Column("Scenario", 40, "long"), Column("Reaches", 32, "long"), Column("Kind of risk", 16), Column("Score now", 12, "score"),
               Column("In the scenario", 15, "score"), Column("Change", 10, "score"), Column("Level", 11, "level")]  # fmt: skip
    _table(book, "Score changes", columns, [[s["name"], c["entity"], c["category"], c["before"], c["after"], c["delta"], words.level_of(c["after"])]
                                            for s in items for c in s["changes"]], "No score would change.")  # fmt: skip
    _lines(book, "About", snap, [words.INDEX_NOTE, "“Hit harder” counts the suppliers, routes and sites with a higher score in the scenario."])


def _about(book, snap: dict) -> None:
    listed, total = len(snap["risks"]), snap["totals"]["risks"]
    more = [f"Lists the {listed:,} highest of {total:,} open risks."] if 0 < listed < total else []
    _lines(book, "About", snap, [x for x in (words.left_out(snap), *more, *words.method(snap), words.level_line(), *words.data_lines(snap)) if x])


# --- drawing a sheet ----------------------------------------------------------------------------------------------


def _date(iso: str | None) -> date | None:
    return date.fromisoformat(iso) if iso else None


def _font(**more):
    from openpyxl.styles import Font

    return Font(**{"name": "Arial", "size": 10, "color": _argb(INK), **more})


def _argb(colour: str) -> str:
    return "FF" + colour.lstrip("#")


def _fill(colour: str):
    from openpyxl.styles import PatternFill

    return PatternFill("solid", start_color=_argb(colour), end_color=_argb(colour))


def _write(cell, value, kind: str) -> None:
    from openpyxl.styles import Alignment

    url = value.url if isinstance(value, Link) else None
    value = value.text if isinstance(value, Link) else level_name(value) if kind == "level" else value
    if isinstance(value, str):
        value = "\n".join(office(line) for line in value.split("\n"))
    cell.value = value
    if isinstance(value, str):
        cell.data_type = "s"  # never a formula, whatever it starts with
        cell.quotePrefix = value[:1] in "=+-@"
    cell.font = _font(underline="single") if url else _font()
    cell.alignment = Alignment(vertical="center", wrap_text=kind in WRAPS, horizontal="right" if kind in NUMBERS else "left", indent=1)
    if kind in FORMATS:
        cell.number_format = FORMATS[kind]
    if url:
        cell.hyperlink = url


def _table(book, name: str, columns: Sequence[Column], rows: Sequence[Sequence], empty: str, *, keep: int = 1):
    """A sheet with one table: a header that stays in view and filters, then a row each."""
    from openpyxl.styles import Alignment, Border, Side
    from openpyxl.utils import get_column_letter

    sheet, rule = book.create_sheet(name), Border(bottom=Side(style="thin", color=_argb(HAIR)))
    sheet.sheet_view.showGridLines = False
    for j, column in enumerate(columns, 1):
        cell = sheet.cell(1, j, column.name)
        cell.font, cell.fill = _font(bold=True), _fill(PALE)
        cell.alignment = Alignment(vertical="center", horizontal="right" if column.kind in NUMBERS else "left", indent=1)
        cell.border = Border(bottom=Side(style="thin", color=_argb(GREY)))
        sheet.column_dimensions[get_column_letter(j)].width = column.width
    sheet.row_dimensions[1].height = 24
    if not rows:
        _write(sheet.cell(2, 1), empty, "text")
        return sheet
    for i, row in enumerate(rows, 2):
        for j, (value, column) in enumerate(zip(row, columns, strict=False), 1):
            cell = sheet.cell(i, j)
            _write(cell, value, column.kind)
            cell.border = rule
            if column.kind == "level" and value:
                cell.fill = _fill(TINT[value])
        sheet.row_dimensions[i].height = min(12.8 * max(map(_lines_in, row, columns)) + 9, 400)
    sheet.freeze_panes = f"{get_column_letter(keep + 1)}2"
    sheet.auto_filter.ref = f"A1:{get_column_letter(len(columns))}{len(rows) + 1}"
    return sheet


def _lines_in(value, column: Column) -> int:
    """How many lines a cell's text takes: a file cannot ask Excel to fit a row to it."""
    text = value.text if isinstance(value, Link) else value
    if column.kind not in WRAPS or not isinstance(text, str) or len(text) < column.width * 0.8 and "\n" not in text:
        return 1
    room = (column.width * 7 - 14) * 0.75 * 0.96  # a column's width is in characters of 7 pixels; in points, less the indent
    return sum(round(set_height([par(line, 10)], room, arial=True) / par("", 10).leading) for line in text.split("\n"))


def _summary(book, snap: dict, headline: str, more: str, facts: Sequence[tuple[str, object, str]]) -> None:
    """The first sheet: the takeaway, then each figure with its name."""
    from openpyxl.styles import Border, Side

    sheet = _sheet_of_lines(book, "Summary", snap)
    for text, size, bold in ((headline, 12, True), (more, 10, False)):
        row = sheet.max_row + 1
        _write(sheet.cell(row, 1), text, "text")
        sheet.cell(row, 1).font = _font(size=size, bold=bold)
    row = sheet.max_row + 2
    for label, value, kind in facts:
        _write(sheet.cell(row, 1), label, "text")
        _write(sheet.cell(row, 2), "None" if value is None else value, kind)
        for j in (1, 2):
            sheet.cell(row, j).border = Border(bottom=Side(style="thin", color=_argb(HAIR)))
        sheet.cell(row, 2).font = _font(bold=True)
        sheet.row_dimensions[row].height = 20
        row += 1
    for line in words.lines(snap["note"]):
        row += 1
        _write(sheet.cell(row, 1), line, "text")


def _lines(book, name: str, snap: dict, lines: Sequence[str]) -> None:
    sheet = _sheet_of_lines(book, name, snap)
    row = sheet.max_row + 1
    for line in [*words.lines(snap["note"] if name == "About" else ""), *lines]:
        row += 1
        _write(sheet.cell(row, 1), line, "long")
        sheet.merge_cells(start_row=row, start_column=1, end_row=row, end_column=2)
        sheet.row_dimensions[row].height = 13 * _lines_in(line, Column("", 98, "long")) + 5


def _sheet_of_lines(book, name: str, snap: dict):
    sheet = book.create_sheet(name)
    sheet.sheet_view.showGridLines = False
    sheet.column_dimensions["A"].width, sheet.column_dimensions["B"].width = 52, 46
    _write(sheet["A1"], snap["title"], "text")
    sheet["A1"].font = _font(size=16, bold=True)
    sheet.row_dimensions[1].height = 24
    _write(sheet["A2"], words.byline(snap), "text")
    sheet["A2"].font = _font(color=_argb(GREY))
    _write(sheet["A3"], None, "text")
    return sheet


def _printing(sheet, snap: dict) -> None:
    """A4 on its side, one page wide, the header repeated, "Page 1 of 3" at the foot."""
    sheet.page_setup.orientation, sheet.page_setup.paperSize = "landscape", 9
    sheet.page_setup.fitToWidth, sheet.page_setup.fitToHeight = 1, 0
    sheet.sheet_properties.pageSetUpPr = sheet.sheet_properties.pageSetUpPr or _fit()
    sheet.sheet_properties.pageSetUpPr.fitToPage = True
    if sheet.freeze_panes:
        sheet.print_title_rows = "1:1"
    sheet.oddFooter.left.text = f"{words.cut(snap['company'], 60)} · {words.cut(snap['title'], 60)}".replace("&", "&&")
    sheet.oddFooter.right.text = "Page &P of &N"


def _fit():
    from openpyxl.worksheet.properties import PageSetupProperties

    return PageSetupProperties(fitToPage=True)


# --- CSV ------------------------------------------------------------------------------------------------------------


def csv(snap: dict) -> bytes:
    """The register's risks, one row each. Starts with a byte order mark, so Excel reads it as UTF-8."""
    columns = [c for c in RISKS if c.kind != "link"]
    out = io.StringIO()
    writer = csvlib.writer(out)
    writer.writerow([*(c.name for c in columns), "Latest report", "Link"])
    for r in snap["risks"]:
        cells = [_plain(v, c.kind) for v, c in zip(_risk(r), RISKS, strict=False) if c.kind != "link"]
        writer.writerow([*cells, guard(r["headline"] or ""), r["url"] or ""])
    return ("\ufeff" + out.getvalue()).encode()


def _plain(value, kind: str) -> str:
    if value is None:
        return ""
    if kind == "level":
        return level_name(value)
    if kind == "percent":
        return f"{value:.0%}"
    if isinstance(value, date):
        return words.table_day(value.isoformat())
    if isinstance(value, (int, float)):
        return f"{value:g}"
    return guard(" ".join(office(value).split()))


def guard(text: str) -> str:
    """Text a spreadsheet would run as a formula gets an apostrophe in front, which makes it text."""
    text = office(text)
    return "'" + text if text.lstrip()[:1] in tuple("=+-@＝＋－＠") else text
