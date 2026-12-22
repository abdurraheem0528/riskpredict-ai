"""A conversation as a file to keep: PDF, Word or plain text (``api/agent/chats.copy_of``)."""

from __future__ import annotations

import io
from datetime import datetime
from zoneinfo import ZoneInfo

from api.agent.render import arabic, fonts
from api.agent.render.paint import office
from api.agent.render.word import rtl

MIME = {"pdf": "application/pdf", "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "txt": "text/plain; charset=utf-8"}  # fmt: skip


def _when(ts: str, timezone: str) -> str:
    at = datetime.fromisoformat(ts).astimezone(ZoneInfo(timezone))
    return f"{at.day} {at:%B %Y}, {at:%H:%M}"


def _lines(copy: dict, timezone: str):
    """``(style, text)`` for every line of the file."""
    yield "title", copy["title"]
    yield "quiet", f"{copy['by']} with RiskPredict. Saved {_when(copy['at'], timezone)}."
    for m in copy["messages"]:
        yield "who", f"{m['who']}, {_when(m['at'], timezone)}"
        for line in m["text"].split("\n"):
            if line.strip():
                yield "text", line
        for note in m["notes"]:
            yield "note", note
        if m["sources"]:
            yield "note", "Sources:"
            for s in m["sources"]:
                yield "note", f"{s['title']}: {s['url']}"


def draw(copy: dict, fmt: str, timezone: str = "UTC") -> bytes:
    return {"pdf": _pdf, "docx": _docx, "txt": _txt}[fmt](copy, timezone)


def _txt(copy: dict, timezone: str) -> bytes:
    lead = {"title": "", "quiet": "", "who": "\n", "text": "", "note": "  "}
    return ("\n".join(lead[s] + t for s, t in _lines(copy, timezone)) + "\n").encode("utf-8")


def _pdf(copy: dict, timezone: str) -> bytes:
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.platypus import SimpleDocTemplate

    fonts.characters()
    Paragraph = arabic.paragraph_class()

    def style(name, font, size, **more):
        return ParagraphStyle(name, fontName=font, fontSize=size, leading=size * 1.4, **more)

    styles = {
        "title": style("title", fonts.BOLD, 18, spaceAfter=4),
        "quiet": style("quiet", fonts.REGULAR, 9, textColor="#6b6b6b"),
        "who": style("who", fonts.SEMIBOLD, 10, spaceBefore=14, spaceAfter=3, keepWithNext=1),
        "text": style("text", fonts.REGULAR, 10.5, spaceAfter=3),
        "note": style("note", fonts.REGULAR, 9, textColor="#4a4a4a", leftIndent=12, spaceAfter=2),
    }
    out = io.BytesIO()
    doc = SimpleDocTemplate(out, pagesize=A4, title=copy["title"], author=copy["by"], creator="RiskPredict AI", lang="en-GB")
    doc.build([Paragraph(fonts.markup(t, bold=s in ("title", "who")), styles[s]) for s, t in _lines(copy, timezone)])
    return out.getvalue()


def _docx(copy: dict, timezone: str) -> bytes:
    from docx import Document
    from docx.shared import Pt, RGBColor

    doc = Document()
    doc.styles["Normal"].font.name, doc.styles["Normal"].font.size = "Arial", Pt(10.5)
    doc.core_properties.title, doc.core_properties.author = copy["title"][:250], copy["by"][:250]
    for s, t in _lines(copy, timezone):
        if s == "title":
            rtl(doc.add_heading(office(t), 0))
            continue
        p = doc.add_paragraph()
        run = p.add_run(office(t))
        if s == "who":
            run.bold, p.paragraph_format.space_before = True, Pt(12)
        if s in ("quiet", "note"):
            run.font.size, run.font.color.rgb = Pt(9), RGBColor(0x55, 0x55, 0x55)
        if s == "note":
            p.paragraph_format.left_indent = Pt(12)
        rtl(p)
    out = io.BytesIO()
    doc.save(out)
    return out.getvalue()
