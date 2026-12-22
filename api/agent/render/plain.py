"""A first, plain drawing of every kind: headings and tables. (Replaced format by format.)"""

from __future__ import annotations

import csv as csvlib
import io
from datetime import date
from xml.sax.saxutils import escape

from api.agent import naming
from api.assistant.names import LEVEL_NAMES


def _d(iso: str | None) -> str:
    return naming.long_date(date.fromisoformat(iso)) if iso else ""


def _s(score) -> str:
    return "" if score is None else naming.score_text(score)


def _sections(snap: dict) -> list[tuple[str, str, list[str], list[list[str]]]]:
    """(heading, text, column names, rows)"""
    kind, out = snap["kind"], []
    if kind == "compliance_report":
        c = snap["compliance"]
        out.append(("Regulations", "" if c["regulations"] else "No regulations are tracked yet.",
                    ["Regulation", "Title", "Status", "Gap"],
                    [[r["code"], r["title"], r["status"], LEVEL_NAMES.get(r["gap"] or "", "")] for r in c["regulations"]]))  # fmt: skip
        out.append(("Tasks", "" if c["tasks"] else "No compliance tasks yet.", ["Task", "Who", "Due", "Status"],
                    [[t["title"], t["who"] or "Nobody yet", _d(t["due"]), t["status"]] for t in c["tasks"]]))  # fmt: skip
        return out
    if kind == "scenario_report":
        items = snap["scenarios"]["items"]
        if not items:
            return [("Scenarios", "No scenarios have been run yet.", [], [])]
        for s in items:
            text = f"{'. '.join(s['assumes'])}. The risk index goes from {_s(s['index'][0])} to {_s(s['index'][1])} of 100."
            out.append((s["name"], text, ["Reaches", "Kind", "Now", "In this scenario"],
                        [[c["entity"], c["category"], _s(c["before"]), _s(c["after"])] for c in s["changes"]]))  # fmt: skip
        return out
    if snap.get("changes"):
        out.append(("What changed", snap["changes"]["text"] + ".", [], []))
    if kind != "supplier_report":
        out.append(("Risks", "" if snap["risks"] else "No open risks.", ["Risk", "Score", "Level", "Why it matters", "First step"],
                    [[r["name"], _s(r["score"]), LEVEL_NAMES[r["level"]], r["why"] or r["what"], (r["steps"] or [""])[0]]
                     for r in snap["risks"]]))  # fmt: skip
    if snap["suppliers"]:
        out.append(("Suppliers", "", ["Supplier", "Place", "Yearly spend", "Open risks", "Highest score"],
                    [[s["name"], s["place"] or "", naming.money(s["spend"], s["currency"]) if s["spend"] else "",
                      str(len(s["risks"])), _s(s["score"])] for s in snap["suppliers"]]))  # fmt: skip
    return out


def _byline(snap: dict) -> str:
    who = f", prepared by {snap['prepared_by']}" if snap["prepared_by"] else ""
    return f"{snap['company']}, {_d(snap['date'])}{who}"


def pdf(snap: dict) -> bytes:
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.styles import getSampleStyleSheet
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table

    st, buf = getSampleStyleSheet(), io.BytesIO()
    page = landscape(A4) if snap["kind"] == "board_deck" else A4
    flow = [Paragraph(escape(snap["title"]), st["Title"]), Paragraph(escape(_byline(snap)), st["Normal"])]
    for heading, text, head, rows in _sections(snap):
        flow += [Spacer(1, 14), Paragraph(escape(heading), st["Heading2"])]
        if text:
            flow.append(Paragraph(escape(text), st["Normal"]))
        if rows:
            width = (page[0] - 100) / len(head)
            flow.append(Table([[Paragraph(escape(c), st["Normal"]) for c in r] for r in [head, *rows]],
                              colWidths=[width] * len(head), repeatRows=1))  # fmt: skip
    SimpleDocTemplate(buf, pagesize=page, leftMargin=50, rightMargin=50, title=snap["title"]).build(flow)
    return buf.getvalue()


def docx(snap: dict) -> bytes:
    from docx import Document

    doc, buf = Document(), io.BytesIO()
    doc.add_heading(snap["title"], 0)
    doc.add_paragraph(_byline(snap))
    for heading, text, head, rows in _sections(snap):
        doc.add_heading(heading, 1)
        if text:
            doc.add_paragraph(text)
        if rows:
            table = doc.add_table(rows=0, cols=len(head))
            for r in [head, *rows]:
                for cell, value in zip(table.add_row().cells, r):
                    cell.text = value
    doc.save(buf)
    return buf.getvalue()


def pptx(snap: dict) -> bytes:
    from pptx import Presentation
    from pptx.util import Inches, Pt

    deck, buf = Presentation(), io.BytesIO()
    cover = deck.slides.add_slide(deck.slide_layouts[0])
    cover.shapes.title.text, cover.placeholders[1].text = snap["title"], _byline(snap)
    for heading, text, head, rows in _sections(snap):
        slide = deck.slides.add_slide(deck.slide_layouts[5])
        slide.shapes.title.text = heading
        if text:
            slide.shapes.add_textbox(Inches(0.5), Inches(1.4), Inches(9), Inches(0.6)).text_frame.text = text
        if rows:
            shown = [head, *rows[:8]]
            table = slide.shapes.add_table(len(shown), len(head), Inches(0.5), Inches(2), Inches(9), Inches(4)).table
            for i, r in enumerate(shown):
                for j, value in enumerate(r):
                    table.cell(i, j).text = value
                    table.cell(i, j).text_frame.paragraphs[0].runs and setattr(
                        table.cell(i, j).text_frame.paragraphs[0].runs[0].font, "size", Pt(10))
    deck.save(buf)
    return buf.getvalue()


def _safe(value: str) -> str:
    return "'" + value if value[:1] in ("=", "+", "-", "@", "\t", "\r") else value


def xlsx(snap: dict) -> bytes:
    from openpyxl import Workbook

    book, buf = Workbook(), io.BytesIO()
    book.remove(book.active)
    for heading, text, head, rows in _sections(snap):
        name = "".join(c for c in heading if c not in "[]:*?/\\")[:31]
        sheet = book.create_sheet(name)
        for r in [head, *rows] if rows else [[text]]:
            sheet.append([_safe(v) for v in r])
    book.save(buf)
    return buf.getvalue()


def csv(snap: dict) -> bytes:
    out = io.StringIO()
    writer = csvlib.writer(out)
    for _heading, text, head, rows in _sections(snap)[:1]:
        for r in [head, *rows] if rows else [[text]]:
            writer.writerow([_safe(v) for v in r])
    return ("\ufeff" + out.getvalue()).encode()
