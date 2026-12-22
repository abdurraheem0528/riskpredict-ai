"""The page documents as an A4 PDF, set in Inter."""

from __future__ import annotations

import io
from functools import partial

from api.agent.render import fonts, pages, words
from api.agent.render.paint import par, paragraph, shrink
from api.agent.render.words import GREY, HAIR

TOP, FOOT = 52, 54


def draw(snap: dict) -> bytes:
    return _best(snap)[0]


def tight(snap: dict) -> bool:
    """Whether the brief is set closer, to end on the page it starts on."""
    return snap["kind"] == "executive_brief" and _best(snap)[1]


def _best(snap: dict) -> tuple[bytes, bool]:
    data, count = _draw(snap)
    if count > 1:  # a page less is worth closer rows: it is usually the small print alone that runs over
        closer, fewer = _draw(snap, tight=True)
        if fewer < count and (snap["kind"] != "executive_brief" or fewer == 1):
            return closer, True
    return data, False


def _draw(snap: dict, *, tight: bool = False) -> tuple[bytes, int]:
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.platypus import BaseDocTemplate, Frame, PageTemplate

    fonts.characters()
    page = landscape(A4) if pages.wide(snap) else A4
    text = pages.LANDSCAPE if pages.wide(snap) else pages.PORTRAIT
    side = (page[0] - text) / 2
    out = io.BytesIO()
    doc = BaseDocTemplate(out, pagesize=page, title=snap["title"], author=snap["prepared_by"] or snap["company"],
                          subject=words.kind_name(snap), creator="RiskPredict AI", lang="en-GB")  # fmt: skip
    frame = Frame(side, FOOT, text, page[1] - TOP - FOOT, leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
    doc.addPageTemplates([PageTemplate(frames=[frame])])
    label = f"{words.cut(snap['company'], 60)} · {words.cut(snap['title'], 60)}"
    blocks = pages.blocks(snap, tight=tight)
    if tight and snap["kind"] != "executive_brief":  # the brief sets its own rows
        blocks = _closer(blocks)
    doc.build(_flow(blocks, text), canvasmaker=partial(_numbered(), label=label, side=side))
    return out.getvalue(), doc.page


def _closer(blocks: list) -> list:
    out = []
    for block in blocks:
        if isinstance(block, pages.Table):
            block = block._replace(pad=block.pad - 1.5)
        elif isinstance(block, pages.Together):
            block = pages.Together(_closer(block.blocks))
        out.append(block)
    return out


def _numbered():
    """A canvas that writes the foot of every page once it knows how many there are."""
    from reportlab.pdfgen.canvas import Canvas

    class Numbered(Canvas):
        def __init__(self, *args, label: str, side: float, **kwargs) -> None:
            super().__init__(*args, **kwargs)
            self._label, self._side, self._pages = label, side, []

        def showPage(self) -> None:
            self._pages.append(dict(self.__dict__))
            self._startPage()

        def save(self) -> None:
            for i, state in enumerate(self._pages, 1):
                self.__dict__.update(state)
                for text, align, x in ((self._label, "left", self._side), (f"Page {i} of {len(self._pages)}", "right", self._pagesize[0] - self._side - 100)):
                    p = paragraph(par(text, 8, colour=GREY, align=align))
                    p.wrap(self._pagesize[0] - 2 * self._side - 100 if align == "left" else 100, 20)
                    p.drawOn(self, x, 30)
                super().showPage()
            super().save()

    return Numbered


def _flow(blocks: list, width: float) -> list:
    from reportlab.platypus import CondPageBreak, KeepTogether, Spacer

    out = []
    for block in blocks:
        if isinstance(block, pages.Text):
            out += [*map(paragraph, block.pars), Spacer(1, block.after)]
        elif isinstance(block, pages.Heading):
            out += [CondPageBreak(110), Spacer(1, 6), paragraph(par(block.text, 14, weight="semibold")), Spacer(1, 6)]
        elif isinstance(block, pages.Figures):
            out += [_figures(block.figures, width), Spacer(1, 18)]
        elif isinstance(block, pages.Table):
            out += [_table(block), Spacer(1, block.after)]
        elif isinstance(block, pages.Together):  # held together, so no heading asks for a new page inside
            out.append(KeepTogether([f for f in _flow(block.blocks, width) if not isinstance(f, CondPageBreak)]))
    return out


def _table(block: pages.Table):
    from reportlab.platypus import LongTable

    n = len(block.widths)
    rows = [[[paragraph(p) for p in cell] for cell in row] + [""] * (n - len(row)) for row in block.rows]
    rules = [("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-2, -1), 9),
             ("RIGHTPADDING", (-1, 0), (-1, -1), 0), ("TOPPADDING", (0, 0), (-1, -1), block.pad),
             ("BOTTOMPADDING", (0, 0), (-1, -1), block.pad + 1)]  # fmt: skip
    if block.head:
        rules += [("LINEBELOW", (0, 0), (-1, 0), 0.75, GREY), ("BOTTOMPADDING", (0, 0), (-1, 0), 5)]
    else:
        rules.append(("LINEABOVE", (0, 0), (-1, 0), 0.5, HAIR))
    for i, row in enumerate(block.rows):
        carried = i + 1 < len(block.rows) and len(block.rows[i + 1]) < n
        if len(row) < n:  # carries on the row above
            rules += [("SPAN", (len(row) - 1, i), (-1, i)), ("TOPPADDING", (0, i), (-1, i), 0), ("RIGHTPADDING", (0, i), (-1, i), 0)]
        if carried:
            rules += [("BOTTOMPADDING", (0, i), (-1, i), 3), ("NOSPLIT", (0, i), (0, i + 1))]
        elif i or not block.head:
            rules.append(("LINEBELOW", (0, i), (-1, i), 0.5, HAIR))
    table = LongTable(rows, colWidths=block.widths, repeatRows=1 if block.head else 0, hAlign="LEFT", splitByRow=1)
    table.setStyle(rules)
    return table


def _figures(figures: list, width: float):
    """Figures side by side under a hairline, all at the size the longest one needs."""
    from reportlab.platypus import Table

    gap, n = 12, len(figures)
    w = (width - gap * (n - 1)) / n
    size = min(shrink(f.value, w - 2, (22, 19, 16, 14, 12), rows=1)[1] for f in figures)
    cells, widths, rules = [], [], []
    for i, f in enumerate(figures):
        under = [paragraph(par(words.capital(f.label), 9))] if f.label else []
        if f.level:
            under.append(paragraph(pages.level(f.level, 9)))
        elif f.note:
            under.append(paragraph(par(f.note, 9, colour=GREY)))
        cells += [[paragraph(par(f.value, size, weight="bold", after=3)), *under], *([""] if i < n - 1 else [])]
        widths += [w, *([gap] if i < n - 1 else [])]
        rules.append(("LINEABOVE", (2 * i, 0), (2 * i, 0), 0.5, HAIR))
    table = Table([cells], colWidths=widths, hAlign="LEFT")
    table.setStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                    ("TOPPADDING", (0, 0), (-1, -1), 9), ("BOTTOMPADDING", (0, 0), (-1, -1), 0), *rules])  # fmt: skip
    return table
