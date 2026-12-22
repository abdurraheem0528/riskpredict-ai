"""The supplier comparison and the financial exposure analysis as workbooks, part by part (``render/sheets.py``).

The figures are the snapshot's profiles (``api/agent/plans.py``). Amounts in different currencies are never
added or compared. The only formulas are those of the "What if" sheet, which keeps its own data beside them,
so renaming or removing another sheet cannot break it."""

from __future__ import annotations

from datetime import date, timedelta

from api.agent.render import sheets as xl
from api.agent.render import words
from api.agent.render.words import GREY, HAIR, PALE, TINT

DELIVERY_DAYS = 60
INPUT = "#FFF2CC"  # an input cell of the what-if sheet
_RANK = {"critical": 4, "high": 3, "medium": 2, "low": 1}


def _currencies(snap: dict) -> list[str]:
    """Each currency a yearly spend is in, the one most suppliers are paid in first."""
    return [r["currency"] for r in snap["supplier_totals"]["spend"]]


def _head(sheet, row: int, names: list[str], widths: list[float] | None = None) -> None:
    from openpyxl.styles import Alignment, Border, Side
    from openpyxl.utils import get_column_letter

    for j, name in enumerate(names, 1):
        cell = sheet.cell(row, j)
        xl._write(cell, name, "text")
        cell.font, cell.fill = xl._font(bold=True), xl._fill(PALE)
        cell.alignment = Alignment(vertical="center", wrap_text=True, indent=1)
        cell.border = Border(bottom=Side(style="thin", color=xl._argb(GREY)))
    for j, width in enumerate(widths or [], 1):
        sheet.column_dimensions[get_column_letter(j)].width = width


def _row(sheet, row: int, values: list, kinds: list[str]) -> None:
    from openpyxl.styles import Border, Side

    for j, (value, kind) in enumerate(zip(values, kinds, strict=True), 1):
        cell = sheet.cell(row, j)
        xl._write(cell, value, kind)
        cell.border = Border(bottom=Side(style="thin", color=xl._argb(HAIR)))
        if kind == "level" and value:
            cell.fill = xl._fill(TINT[value])


def _bars(sheet, *, title: str, anchor: str, names_in: int, first: int, last: int, columns: tuple[int, ...], head: int,
          colour: str) -> None:  # fmt: skip
    """A bar chart of ``columns`` over the rows ``first`` to ``last``, one series a column, named by row ``head``."""
    from openpyxl.chart import BarChart, Reference, Series

    chart = BarChart()
    chart.type, chart.title = "bar", title
    for i, column in enumerate(columns):
        series = Series(Reference(sheet, min_col=column, min_row=first, max_row=last), title=str(sheet.cell(head, column).value))
        series.graphicalProperties.solidFill = (colour if i == 0 else GREY if i == 1 else HAIR).lstrip("#")
        chart.series.append(series)
    chart.set_categories(Reference(sheet, min_col=names_in, min_row=first, max_row=last))
    chart.x_axis.scaling.orientation = "maxMin"
    chart.x_axis.delete, chart.y_axis.delete = False, False
    if len(columns) == 1:
        chart.legend = None
    else:
        chart.legend.position = "b"
    chart.width, chart.height = 18, min(12, max(6, 0.55 * (last - first + 1) * len(columns) + 2.5))
    sheet.add_chart(chart, anchor)


# --- the comparison ----------------------------------------------------------------------------------------------


def _one_page(sheet, rows: int) -> None:
    """A short table and its chart print on one page, so the chart is not cut in two."""
    if rows <= 25:
        sheet.one_page = True


def _riskiest(values: list, best=max) -> set[int]:
    """Which columns hold the riskier value: none when there is nothing to tell apart."""
    known = [v for v in values if v is not None]
    if not known or (len(known) == len(values) and len(set(known)) == 1):
        return set()
    top = best(known)
    return {i for i, v in enumerate(values) if v == top}


def side_rows(snap: dict) -> list[tuple[str, str, list, set[int], str]]:
    """``(fact, kind, values, riskier columns, the word that marks them)``."""
    chosen, today = snap["compared"], snap["date"]
    one_currency = len({s["currency"] for s in chosen if s["spend"]}) <= 1
    due_one = len({s["due_currency"] for s in chosen if s["due_value"]}) <= 1
    risky = lambda key, best=max: _riskiest([s[key] for s in chosen], best)  # noqa: E731
    upcoming = [s["due"] if s["due"] and s["due"] >= today else None for s in chosen]
    return [
        ("Highest open risk", "long", [s["risks"][0]["name"] if s["risks"] else "No open risk" for s in chosen], set(), ""),
        ("Score, out of 100", "score", [s["score"] for s in chosen], risky("score"), "highest"),
        ("Level", "level", [s["level"] for s in chosen], set(), ""),
        ("Open risks", "whole", [len(s["risks"]) for s in chosen], _riskiest([len(s["risks"]) for s in chosen]), "most"),
        ("Country", "text", [s["country"] for s in chosen], set(), ""),
        ("City", "text", [s["city"] for s in chosen], set(), ""),
        ("Makes", "long", [s["makes"] for s in chosen], set(), ""),
        ("Yearly spend", "money", [s["spend"] for s in chosen], risky("spend") if one_currency else set(), "largest"),
        ("Currency", "text", [s["currency"] if s["spend"] else None for s in chosen], set(), ""),
        ("Share of your spend in that currency", "percent", [s["share"] for s in chosen], risky("share"), "largest"),
        ("Next delivery", "date", [xl._date(s["due"]) for s in chosen], _riskiest(upcoming, min), "soonest"),
        ("Value of that delivery", "money", [s["due_value"] for s in chosen], risky("due_value") if due_one else set(), "largest"),
        ("Only source", "text", [words.yes_no(s["sole"]) for s in chosen],
         {i for i, s in enumerate(chosen) if s["sole"]} if len({bool(s["sole"]) for s in chosen}) > 1 else set(), "riskier"),
        ("Criticality", "text", [s["importance"] + (" (suggested by AI)" if s["importance_by_ai"] else "") if s["importance"] else None
                                 for s in chosen], _riskiest([_RANK.get(s["rated"] or "") for s in chosen]), "highest"),
    ]  # fmt: skip


def sheet_side(book, snap: dict, part: dict) -> None:
    chosen = snap["compared"]
    if len(chosen) < 2:
        xl._lines(book, "Side by side", snap, ["A comparison takes two suppliers or more. Add suppliers under Sources, then update it."])
        return
    sheet = book.create_sheet("Side by side")
    sheet.sheet_view.showGridLines = False
    _head(sheet, 1, ["Fact", *[s["name"] for s in chosen]], [36.0, *[30.0] * len(chosen)])
    for at, (fact, kind, values, marked, word) in enumerate(side_rows(snap), 2):
        _row(sheet, at, [fact, *[v if v is not None else "Not set" for v in values]],
             ["long", *[kind if v is not None else "text" for v in values]])  # fmt: skip
        sheet.cell(at, 1).font = xl._font(bold=True)
        for i in marked:
            cell = sheet.cell(at, i + 2)
            cell.fill = xl._fill(TINT["high"])
            if isinstance(cell.value, str):
                cell.value = f"{cell.value} ({word})"
            else:  # still a number or a date, with the word shown after it
                cell.number_format = f'{xl.FORMATS.get(kind, "General")}" ({word})"'
        longest = max((len(str(v)) for v in values if isinstance(v, str)), default=0)
        sheet.row_dimensions[at].height = 20 * max(1, min(4, -(-longest // 28)))
    foot = len(side_rows(snap)) + 3
    xl._write(sheet.cell(foot, 1), "A tinted cell with a word in brackets is the riskier value in its row.", "text")
    sheet.cell(foot, 1).font = xl._font(color=xl._argb(GREY))
    sheet.freeze_panes = "B2"


def sheet_by_supplier(book, snap: dict, part: dict) -> None:
    risks = {r["id"]: r for r in snap["risks"]}
    rows = []
    for s in snap["compared"]:
        for r in s["risks"]:
            full = risks.get(r["id"]) or {}
            rows.append([s["name"], r["name"], r["category"], r["score"], words.level_of(r["score"]), full.get("why") or full.get("what"),
                         (full.get("steps") or [None])[0]])  # fmt: skip
        if not s["risks"]:
            rows.append([s["name"], "No open risk", None, None, None, None, None])
    columns = [xl.Column("Supplier", 32, "long"), xl.Column("Open risk", 38, "long"), xl.Column("Kind", 16), xl.Column("Score", 8, "score"),
               xl.Column("Level", 11, "level"), xl.Column("Why it matters", 52, "long"), xl.Column("Suggested first step", 56, "long")]  # fmt: skip
    xl._table(book, "Risks by supplier", columns, rows, "No open risks.")


def missing(snap: dict, suppliers: list[dict]) -> list[list]:
    """Each fact that is not set, for whom, and what to do about it."""
    out = []
    for s in suppliers:
        for fact, absent in (("Yearly spend", not s["spend"]), ("Whether it is your only source", s["sole"] is None),
                             ("What it makes", not s["makes"]), ("Country", not s["country"]), ("City", not s["city"]),
                             ("Next delivery", not s["due"])):  # fmt: skip
            if absent:
                out.append([s["name"], fact, "Add it to this supplier under Sources"])
        if not s["rated"]:
            out.append([s["name"], "Criticality", "Set it on this supplier"])
        elif s["importance_by_ai"]:
            out.append([s["name"], "Criticality (only suggested by AI)", "Confirm or change it on this supplier"])
    return out


def sheet_missing(book, snap: dict, part: dict) -> None:
    xl._table(book, "What is missing", [xl.Column("Supplier", 34, "long"), xl.Column("Not set", 36, "long"), xl.Column("What to do", 44, "long")],
              missing(snap, snap["compared"]), "Nothing is missing for these suppliers.")  # fmt: skip


# --- the exposure analysis -------------------------------------------------------------------------------------------


def by_currency(snap: dict) -> list[dict]:
    """For each currency: the yearly spend, what of it an open risk reaches, and your only sources in it."""
    out = []
    for currency in _currencies(snap):
        mine = [s for s in snap["profiles"] if s["spend"] and s["currency"] == currency]
        total = sum(s["spend"] for s in mine)
        reached = sum(s["spend"] for s in mine if s["risks"])
        out.append({"currency": currency, "total": total, "reached": reached, "share": reached / total if total else 0,
                    "sole": sum(s["spend"] for s in mine if s["sole"]),
                    "sole_reached": sum(s["spend"] for s in mine if s["sole"] and s["risks"])})  # fmt: skip
    return out


def sheet_summary(book, snap: dict, part: dict) -> None:
    from openpyxl.utils import get_column_letter

    totals, rows = snap["supplier_totals"], by_currency(snap)
    sheet = xl._sheet_of_lines(book, "Summary", snap)
    for picture in sheet._images:
        picture.anchor = "E1"  # clear of the date line, which runs over the first columns
    for j, width in enumerate((34, 18, 26, 16, 20, 22), 1):
        sheet.column_dimensions[get_column_letter(j)].width = width
    if not totals["suppliers"]:
        headline = "No suppliers have been added yet. Add them under Sources, then update this analysis."
    elif not rows:
        headline = "No supplier has a yearly spend set, so no exposure can be counted. Add it under Sources."
    else:
        headline = words.supplier_takeaway(snap) + "."
    xl._write(sheet["A4"], headline, "text")
    sheet["A4"].font = xl._font(size=12, bold=True)
    at = 6
    if rows:
        _head(sheet, at, ["Currency", "Yearly spend", "Reached by an open risk", "Share reached", "Your only sources", "Only sources reached"])
        for r in rows:
            at += 1
            _row(sheet, at, [r["currency"], r["total"], r["reached"], r["share"], r["sole"], r["sole_reached"]],
                 ["text", "money", "money", "percent", "money", "money"])  # fmt: skip
    notes = []
    unset = [s["name"] for s in snap["profiles"] if not s["spend"]]
    if unset:
        shown = words.join_words(unset[:8] + ([f"{len(unset) - 8:,} more"] if len(unset) > 8 else []))
        notes.append(f"{len(unset):,} of {totals['suppliers']:,} suppliers have no yearly spend set, so are not counted: {shown}.")
    if len(rows) > 1:
        notes.append("Amounts in different currencies are never added together.")
    for line in [*notes, *words.lines(snap["note"])]:
        at += 2
        xl._write(sheet.cell(at, 1), line, "long")
        sheet.merge_cells(start_row=at, start_column=1, end_row=at, end_column=6)
        sheet.row_dimensions[at].height = 15 * (1 + len(line) // 130)
    for i, r in enumerate(rows[:4]):
        _bars(sheet, title=f"Yearly spend, {r['currency']}", anchor=f"A{at + 3 + i * 14}", names_in=1, first=7 + i, last=7 + i,
              columns=(2, 3, 6), head=6, colour=words.accent(snap) or words.INK)  # fmt: skip


def supplier_rows(snap: dict) -> list[dict]:
    """Suppliers by currency, those reached first, the largest first; those with no spend last."""
    order = {c: i for i, c in enumerate(_currencies(snap))}
    return sorted(snap["profiles"], key=lambda s: (order.get(s["currency"], 99) if s["spend"] else 100, not s["risks"],
                                                   -(s["spend"] or 0), s["name"]))  # fmt: skip


def sheet_supplier(book, snap: dict, part: dict) -> None:
    listed = supplier_rows(snap)
    columns = [xl.Column("Supplier", 34, "long"), xl.Column("Country", 18), xl.Column("Currency", 10), xl.Column("Yearly spend", 16, "money"),
               xl.Column("Share of that currency", 14, "percent"), xl.Column("Reached", 10), xl.Column("Only source", 12),
               xl.Column("Highest open risk", 38, "long"), xl.Column("Score", 8, "score"), xl.Column("Level", 11, "level")]  # fmt: skip
    rows = [[s["name"], s["country"] or "Not set", s["currency"] if s["spend"] else "Not set", s["spend"] or "Not set", s["share"],
             "Yes" if s["risks"] else "No", words.yes_no(s["sole"]), s["risks"][0]["name"] if s["risks"] else None, s["score"], s["level"]]
            for s in listed]  # fmt: skip
    sheet = xl._table(book, "By supplier", columns, rows, "No suppliers have been added yet.")
    anchor = len(rows) + 3
    for i, currency in enumerate(_currencies(snap)[:4]):
        at = [n for n, s in enumerate(listed, 2) if s["spend"] and s["currency"] == currency and s["risks"]]
        if at:
            _bars(sheet, title=f"Yearly spend reached, {currency}", anchor=f"A{anchor}", names_in=1, first=at[0], last=min(at[-1], at[0] + 14),
                  columns=(4,), head=1, colour=words.accent(snap) or words.INK)  # fmt: skip
            anchor += 25 if i < 3 else 0
    if len(_currencies(snap)) == 1:
        _one_page(sheet, len(rows))


def _grouped(snap: dict, keys) -> list[list]:
    """``[currency, name, yearly spend, reached]`` rows for each name ``keys(supplier)`` gives."""
    order = {c: i for i, c in enumerate(_currencies(snap))}
    found: dict[tuple, list] = {}
    for s in snap["profiles"]:
        if not s["spend"]:
            continue
        for name in keys(s):
            row = found.setdefault((s["currency"], name), [s["currency"], name, 0.0, 0.0])
            row[2] += s["spend"]
            row[3] += s["spend"] if s["risks"] else 0.0
    return sorted(found.values(), key=lambda r: (order[r[0]], -r[3], -r[2], r[1]))


def _grouped_sheet(book, snap: dict, name: str, label: str, rows: list[list], *, both: bool) -> None:
    columns = [xl.Column("Currency", 10), xl.Column(label, 34, "long")]
    columns += [xl.Column("Yearly spend", 18, "money")] if both else []
    columns += [xl.Column("Reached by an open risk", 24, "money"), xl.Column("Share of that currency" if not both else "Share reached", 22, "percent")]
    totals = {r["currency"]: r["total"] for r in by_currency(snap)}
    table = [[c, n, total, reached, reached / total if total else 0] if both else [c, n, reached, reached / totals[c]]
             for c, n, total, reached in rows]  # fmt: skip
    sheet = xl._table(book, name, columns, table, "No open risk reaches a supplier with a yearly spend." if not both
                      else "No supplier has a yearly spend yet.", keep=2)  # fmt: skip
    anchor = len(table) + 3
    for currency in _currencies(snap)[:4]:
        at = [n for n, r in enumerate(table, 2) if r[0] == currency]
        if at:
            _bars(sheet, title=f"{name}, {currency}", anchor=f"A{anchor}", names_in=2, first=at[0], last=min(at[-1], at[0] + 14),
                  columns=(3, 4) if both else (3,), head=1, colour=words.accent(snap) or words.INK)  # fmt: skip
            anchor += 25
    if len(_currencies(snap)) == 1:
        _one_page(sheet, len(table))


def sheet_country(book, snap: dict, part: dict) -> None:
    _grouped_sheet(book, snap, "By country", "Country", _grouped(snap, lambda s: [s["country"] or "Country not set"]), both=True)


def sheet_kind(book, snap: dict, part: dict) -> None:
    kinds = lambda s: list(dict.fromkeys(r["category"] for r in s["risks"]))  # noqa: E731
    rows = [r for r in _grouped(snap, kinds) if r[3]]
    _grouped_sheet(book, snap, "By kind of risk", "Kind of risk", rows, both=False)
    sheet = book.worksheets[-1]
    xl._write(sheet.cell(1, 6), None, "text")
    if rows:
        xl._write(sheet.cell(2, 6), "A supplier reached by two kinds of risk counts in both.", "text")
        sheet.column_dimensions["F"].width = 52


def deliveries(snap: dict) -> tuple[list[dict], int]:
    """Deliveries due in the next ``DELIVERY_DAYS`` days, the soonest first, and how many dates have passed."""
    today = date.fromisoformat(snap["date"])
    last = (today + timedelta(days=DELIVERY_DAYS)).isoformat()
    due = sorted((s for s in snap["profiles"] if s["due"] and snap["date"] <= s["due"] <= last), key=lambda s: (s["due"], s["name"]))
    return due, sum(1 for s in snap["profiles"] if s["due"] and s["due"] < snap["date"])


def sheet_deliveries(book, snap: dict, part: dict) -> None:
    due, passed = deliveries(snap)
    columns = [xl.Column("Due", 14, "date"), xl.Column("Supplier", 34, "long"), xl.Column("Value", 14, "money"), xl.Column("Currency", 10),
               xl.Column("Only source", 12), xl.Column("Open risk that reaches it", 40, "long"), xl.Column("Score", 8, "score"),
               xl.Column("Level", 11, "level")]  # fmt: skip
    rows = [[xl._date(s["due"]), s["name"], s["due_value"] or "Not set", s["due_currency"] if s["due_value"] else None, words.yes_no(s["sole"]),
             s["risks"][0]["name"] if s["risks"] else "No open risk", s["score"], s["level"]] for s in due]  # fmt: skip
    sheet = xl._table(book, "Deliveries due", columns, rows, f"No delivery is recorded as due in the next {DELIVERY_DAYS} days.")
    if passed:
        said = f"{passed:,} {'delivery was' if passed == 1 else 'deliveries were'} due before today and {'is' if passed == 1 else 'are'} not listed."
        xl._write(sheet.cell(max(len(rows), 1) + 3, 2), said, "text")


def sheet_whatif(book, snap: dict, part: dict) -> None:
    from openpyxl.worksheet.datavalidation import DataValidation

    currencies = _currencies(snap)
    reached = [s for s in supplier_rows(snap) if s["spend"] and s["risks"]]
    sheet = book.create_sheet("What if")
    sheet.sheet_view.showGridLines = False
    for letter, width in zip("ABCDEF", (46, 16, 18, 22, 22, 14), strict=True):
        sheet.column_dimensions[letter].width = width
    xl._write(sheet["A1"], "What if supply stops", "text")
    sheet["A1"].font = xl._font(size=14, bold=True)
    if not reached:
        xl._write(sheet["A3"], "No open risk reaches a supplier with a yearly spend, so there is nothing to work out.", "text")
        return
    xl._write(sheet["A2"], "Change the yellow cells. They are examples, not forecasts.", "text")
    sheet["A2"].font = xl._font(color=xl._argb(GREY))
    first = next((c for c in currencies if any(s["currency"] == c for s in reached)), currencies[0])
    for at, label, value, kind in ((4, "Currency", first, "text"), (5, "Share of supply lost", 0.5, "percent"),
                                   (6, "Number of months", 3, "whole"), (7, "Extra cost of a second source, on top of the price", 0.15, "percent")):  # fmt: skip
        _row(sheet, at, [label, value], ["text", kind])
        sheet.cell(at, 2).fill = xl._fill(INPUT)
        xl._write(sheet.cell(at, 3), "Change this", "text")
        sheet.cell(at, 3).font = xl._font(color=xl._argb(GREY))
    checks = (("B4", DataValidation(type="list", formula1=f'"{",".join(currencies[:20])}"', allow_blank=False)),
              ("B5", DataValidation(type="decimal", operator="between", formula1="0", formula2="1")),
              ("B6", DataValidation(type="decimal", operator="between", formula1="0", formula2="60")),
              ("B7", DataValidation(type="decimal", operator="between", formula1="0", formula2="5")))  # fmt: skip
    for where, check in checks:
        check.showErrorMessage, check.error = True, "That value does not fit this cell."
        check.add(where)
        sheet.add_data_validation(check)
    start, end = 18, 17 + len(reached)
    spend, currency, sole = (f"$C${start}:$C${end}", f"$B${start}:$B${end}", f"$F${start}:$F${end}")
    results = (
        (9, "Yearly spend with suppliers an open risk reaches", f"=SUMIFS({spend},{currency},$B$4)"),
        (10, "Spend on supply that would not arrive", "=B9*$B$5*$B$6/12"),
        (11, "Extra cost of buying it from a second source", "=B10*$B$7"),
        (12, "What a second source would cost in all", "=B10+B11"),
        (13, "Of the supply lost, from your only sources", f'=SUMIFS({spend},{currency},$B$4,{sole},"Yes")*$B$5*$B$6/12'),
    )
    for at, label, formula in results:
        _row(sheet, at, [label, None], ["text", "money"])
        sheet.cell(at, 2).value = formula
        sheet.cell(at, 2).font = xl._font(bold=True)
    xl._write(sheet["A15"], "Each supplier an open risk reaches. Only those paid in the chosen currency are counted.", "text")
    _head(sheet, 17, ["Supplier", "Currency", "Yearly spend", "Supply that would not arrive", "Extra cost of a second source", "Only source"])
    for at, s in enumerate(reached, start):
        _row(sheet, at, [s["name"], s["currency"], s["spend"], None, None, words.yes_no(s["sole"])],
             ["long", "text", "money", "money", "money", "text"])  # fmt: skip
        sheet.cell(at, 4).value = f"=IF(B{at}=$B$4,C{at}*$B$5*$B$6/12,0)"
        sheet.cell(at, 5).value = f"=D{at}*$B$7"
    sheet.freeze_panes = "A4"


SHEETS = {
    "side": sheet_side, "by_supplier": sheet_by_supplier, "missing": sheet_missing, "x_summary": sheet_summary, "x_supplier": sheet_supplier,
    "x_country": sheet_country, "x_kind": sheet_kind, "x_deliveries": sheet_deliveries, "whatif": sheet_whatif,
}  # fmt: skip
xl.SHEETS.update(SHEETS)
