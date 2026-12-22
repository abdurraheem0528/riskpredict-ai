"""A workbook's first sheets as rows of text, for the preview of a document that has no PDF."""

from __future__ import annotations

import re
from datetime import date

from api.agent import shape
from api.agent.render import sheets as xl
from api.agent.render import words

MOST_SHEETS, MOST_ROWS, MOST_COLUMNS = 3, 40, 12


def _said(cell) -> str:
    """A cell as Excel would show it, for the few number formats the workbooks use."""
    value, form = cell.value, cell.number_format or "General"
    if value is None:
        return ""
    if isinstance(value, str):
        return "Calculated in Excel" if cell.data_type == "f" else value
    suffix = (re.search(r'"([^"]*)"$', form) or ["", ""])[1]
    if isinstance(value, date):
        return words.table_day(value.isoformat()[:10]) + suffix
    if "%" in form:
        return f"{value:.0%}{suffix}"
    if "#,##0" in form:
        return f"{value:,.0f}{suffix}"
    return f"{value:.0f}{suffix}" if form.startswith("0") else f"{value:g}{suffix}"


def preview(snap: dict) -> dict:
    """``AgentSheetPreview``."""
    book, snap = xl._book(), shape.view(snap)
    for _ in xl._sheets(book, snap):
        pass
    out = []
    for sheet in book.worksheets[:MOST_SHEETS]:
        rows = []
        for cells in sheet.iter_rows(max_col=min(sheet.max_column, MOST_COLUMNS)):
            row = [_said(c) for c in cells]
            while row and not row[-1]:
                row.pop()
            if row:
                rows.append(row)
        out.append({"name": sheet.title, "rows": rows[:MOST_ROWS], "more_rows": max(0, len(rows) - MOST_ROWS)})
    return {"sheets": out, "more_sheets": [w.title for w in book.worksheets[MOST_SHEETS:]]}
