"""One drawing surface for slides, twice: native PowerPoint shapes, and the same page as a PDF.

Slides (``deck.py``) are laid out once, in points on a 960 x 540 page. ``Slides`` turns the calls into
editable text boxes, tables and charts in Arial; ``Pages`` draws them with reportlab in Inter. Text is
measured in both, so a line that fits in one fits in the other.
"""

from __future__ import annotations

import io
import re
from collections.abc import Sequence
from typing import NamedTuple
from xml.sax.saxutils import escape, quoteattr

from api.agent.render import arabic, fonts
from api.agent.render.words import GREY, HAIR, INK

W, H = 960, 540
FACES = {"regular": fonts.REGULAR, "semibold": fonts.SEMIBOLD, "bold": fonts.BOLD}


class Run(NamedTuple):
    text: str
    weight: str = "regular"
    colour: str = INK
    url: str = ""  # an https address: the text is a link to it


class Par(NamedTuple):
    runs: tuple[Run, ...]
    size: float = 12
    after: float = 0  # space below
    align: str = "left"
    bullet: str = ""  # hangs to the left of the lines: "1."

    @property
    def leading(self) -> float:
        return round(self.size * (1.16 if self.size >= 24 else 1.28 if self.size >= 16 else 1.38), 1)


INDENT = 15  # of a line with a bullet


def par(text: str | Sequence[Run], size: float = 12, *, weight: str = "regular", colour: str = INK, after: float = 0,
        align: str = "left", bullet: str = "") -> Par:  # fmt: skip
    return Par((Run(text, weight, colour),) if isinstance(text, str) else tuple(text), size, after, align, bullet)


class Bar(NamedTuple):
    label: str
    value: float
    text: str
    colour: str


# --- measuring -----------------------------------------------------------------------------------------


def paragraph(p: Par, *, arial: bool = False):
    """The reportlab paragraph of a ``Par``, in Inter; with ``arial``, one as wide as Arial sets it."""
    from reportlab.lib.styles import ParagraphStyle

    Paragraph = arabic.paragraph_class()

    fonts.characters()
    style = ParagraphStyle("p", fontName=fonts.REGULAR, fontSize=p.size, leading=p.leading, spaceAfter=p.after,
                           alignment={"left": 0, "center": 1, "right": 2}[p.align], leftIndent=INDENT if p.bullet else 0,
                           bulletFontName=fonts.REGULAR, bulletFontSize=p.size)  # fmt: skip
    text = ""
    for r in p.runs:
        face = ("Helvetica" if r.weight == "regular" else "Helvetica-Bold") if arial else FACES[r.weight]
        piece = f'<font name="{face}" color="{r.colour}">{escape(fonts.arial(r.text)) if arial else fonts.markup(r.text, bold=r.weight != "regular")}</font>'
        text += f"<a href={quoteattr(r.url)}><u>{piece}</u></a>" if r.url and not arial else piece
    return Paragraph(text if any(r.text for r in p.runs) else "&nbsp;", style, bulletText=p.bullet or None)


def set_height(pars: Sequence[Par], width: float, *, arial: bool = False) -> float:
    return sum(paragraph(p, arial=arial).wrap(width, 1e5)[1] + p.after for p in pars) - (pars[-1].after if pars else 0)


def height(pars: Sequence[Par], width: float) -> float:
    """How tall the text is in Inter or in Arial, whichever is taller: a slide is laid out once for both."""
    return max(set_height(pars, width), set_height(pars, width, arial=True))


def fit(text: str, width: float, size: float, *, rows: int = 1, weight: str = "regular") -> str:
    """The text cut with "…" to at most ``rows`` lines of ``width``. It keeps its own script: only the
    PDF spells letters its font lacks."""
    text = " ".join(str(text or "").split())

    def fits(t: str) -> bool:
        return height([par(t, size, weight=weight)], width) <= par(t, size).leading * rows + 0.1

    if fits(text):
        return text
    low, high = 0, len(text)
    while low < high:
        mid = (low + high + 1) // 2
        low, high = (mid, high) if fits(text[:mid].rstrip(" ,;:.-") + "…") else (low, mid - 1)
    space = text.rfind(" ", 0, low + 1)
    return text[: space if space > low * 0.6 else low].rstrip(" ,;:.-") + "…"


def shrink(text: str, width: float, sizes: Sequence[float], *, rows: int, weight: str = "bold") -> tuple[str, float]:
    """The text in as few lines as one of ``sizes`` allows, up to ``rows``, at the largest size that does;
    cut when even the smallest is too long."""
    text = " ".join(str(text or "").split())
    for lines in range(1, rows + 1):
        for size in sizes:
            if height([par(text, size, weight=weight)], width) <= par("", size).leading * lines + 0.1:
                return text, size
    return fit(text, width, sizes[-1], rows=rows, weight=weight), sizes[-1]


PAD, GAP = 7.0, 14.0  # inside a table: above and below a cell's text, and between columns


def inner(widths: Sequence[float]) -> list[float]:
    """The width of the text in each column: a gap after every column but the last."""
    return [w - GAP for w in widths[:-1]] + [widths[-1]]


def row_height(cells: Sequence[Sequence[Par]], widths: Sequence[float], pad: float = PAD) -> float:
    return max(height(c, w) for c, w in zip(cells, inner(widths), strict=False)) + 2 * pad


def bar_thickness(step: float) -> float:
    return min(step * 0.62, 28.0)


# --- PDF -----------------------------------------------------------------------------------------------------


class Pages:
    """The slides as a PDF, one page each."""

    rule, heading = GREY, ""  # under a table's head; a slide title the person wrote

    def __init__(self, title: str, author: str, subject: str) -> None:
        from reportlab.pdfgen.canvas import Canvas

        fonts.characters()
        self._out = io.BytesIO()
        self._c = Canvas(self._out, pagesize=(W, H), pageCompression=1, lang="en-GB")
        self._c.setTitle(title), self._c.setAuthor(author), self._c.setSubject(subject), self._c.setCreator("RiskPredict AI")
        self._n = 0

    def page(self, title: str) -> None:
        if self._n:
            self._c.showPage()
        self._n += 1
        self._c.bookmarkPage(f"p{self._n}")
        self._c.addOutlineEntry(fonts.clean(title), f"p{self._n}")

    def text(self, x: float, y: float, w: float, h: float, pars: Sequence[Par], *, anchor: str = "top", turn: bool = False,
             title: bool = False) -> None:  # fmt: skip
        self._c.saveState()
        self._c.translate(x, H - y)
        if turn:  # reads upwards: a quarter turn to the left about the box's lower left corner
            self._c.translate(0, -h)
            self._c.rotate(90)
            w, h = h, w
        used = set_height(pars, w)
        top = {"top": 0.0, "middle": (h - used) / 2, "bottom": h - used}[anchor]
        for p in pars:
            drawn = paragraph(p)
            _, tall = drawn.wrap(w, 1e5)
            drawn.drawOn(self._c, 0, -top - tall)
            top += tall + p.after
        self._c.restoreState()

    def rect(self, x: float, y: float, w: float, h: float, fill: str, *, radius: float = 0) -> None:
        self._c.setFillColor(fill)
        self._c.roundRect(x, H - y - h, w, h, min(radius, w / 2, h / 2), stroke=0, fill=1)

    def oval(self, x: float, y: float, d: float, fill: str, text: str = "", size: float = 10) -> None:
        self._c.setFillColor(fill)
        self._c.circle(x + d / 2, H - y - d / 2, d / 2, stroke=0, fill=1)
        if text:
            self._c.setFillColor(INK)
            self._c.setFont(fonts.SEMIBOLD, size)
            self._c.drawCentredString(x + d / 2, H - y - d / 2 - size * 0.36, text)

    def line(self, x1: float, y1: float, x2: float, y2: float, colour: str = HAIR, weight: float = 0.75) -> None:
        self._c.setStrokeColor(colour)
        self._c.setLineWidth(weight)
        self._c.line(x1, H - y1, x2, H - y2)

    def table(self, x: float, y: float, widths: Sequence[float], rows: Sequence[Sequence[Sequence[Par]]], about: str,
              pad: float = PAD, *, head: bool = True) -> float:  # fmt: skip
        for i, cells in enumerate(rows):
            tall, left = row_height(cells, widths, pad), x
            for pars, w, room in zip(cells, widths, inner(widths), strict=False):
                self.text(left, y + pad, room, tall, pars)
                left += w
            y += tall
            self.line(x, y, x + sum(widths), y, self.rule if head and i == 0 else HAIR)
        return y

    def image(self, x: float, y: float, w: float, h: float, png: bytes, about: str) -> None:
        from reportlab.lib.utils import ImageReader

        self._c.drawImage(ImageReader(io.BytesIO(png)), x, H - y - h, w, h, mask="auto")

    def bars(self, x: float, y: float, w: float, h: float, bars: Sequence[Bar], money_format: str, series: str, about: str,
             most: float | None = None) -> None:  # fmt: skip
        label, step = w * LABELS, h / len(bars)
        room, most = w * PLOT, most or max(b.value for b in bars) or 1
        for i, b in enumerate(bars):
            mid, thick = y + step * (i + 0.5), bar_thickness(step)
            self.text(x, mid - 10, label - 10, 20, [par(fit(b.label, label - 10, 11), 11, align="right")], anchor="middle")
            long = max(room * b.value / (most * HEADROOM), 0.5)
            self.rect(x + label, mid - thick / 2, long, thick, b.colour)
            self.text(x + label + long + 6, mid - 10, 90, 20, [par(b.text, 11, weight="semibold")], anchor="middle")

    def number(self, x: float, y: float, w: float, h: float, size: float) -> None:
        self.text(x, y, w, h, [par(str(self._n), size, colour=GREY, align="right")])

    def save(self) -> bytes:
        self._c.save()
        return self._out.getvalue()


class Tally:
    """Draws nothing: it keeps the title of each slide, to count them as a person would."""

    rule, heading = GREY, ""

    def __init__(self) -> None:
        self.titles: list[str] = []

    def page(self, title: str) -> None:
        self.titles.append(title)

    def table(self, x: float, y: float, widths: Sequence[float], rows, about: str, pad: float = PAD, *, head: bool = True) -> float:
        return y + sum(row_height(cells, widths, pad) for cells in rows)

    def save(self) -> bytes:
        return b""

    def __getattr__(self, name: str):
        if name in ("text", "rect", "oval", "line", "bars", "number", "image"):
            return lambda *a, **k: None
        raise AttributeError(name)


# --- PowerPoint -------------------------------------------------------------------------------------------------

LABELS, PLOT, HEADROOM = 0.36, 0.62, 1.22  # a bar chart's label column and plot, and the space kept for the figures
_NO_STYLE = "{2D5ABB26-0587-4C30-8999-92F81FD0307C}"  # PowerPoint's "No Style, No Grid"


class Slides:
    """The slides as an editable PowerPoint file: text boxes, tables and charts, in Arial."""

    rule, heading = GREY, ""

    def __init__(self, title: str, author: str, subject: str, when) -> None:
        from pptx import Presentation
        from pptx.util import Pt

        self._deck = Presentation()
        wider = Pt(W) / self._deck.slide_width
        self._deck.slide_width, self._deck.slide_height = Pt(W), Pt(H)
        master = self._deck.slide_masters[0]
        for holder in (master, *self._deck.slide_layouts):  # the built-in layouts are 4:3
            for shape in holder.placeholders:
                shape.left, shape.top, shape.width, shape.height = round(shape.left * wider), shape.top, round(shape.width * wider), shape.height
        for rel in master.part.rels.values():
            if rel.reltype.endswith("/theme"):
                rel.target_part._blob = rel.target_part.blob.replace(b'<a:latin typeface="Calibri"/>', b'<a:latin typeface="Arial"/>')
        props = self._deck.core_properties
        props.title, props.author, props.last_modified_by, props.subject = title, author, author, subject
        props.keywords = props.comments = props.category = ""
        props.created = props.modified = when.replace(tzinfo=None)
        self._slide = None

    def page(self, title: str) -> None:
        self._slide = self._deck.slides.add_slide(self._deck.slide_layouts[5])  # "Title Only"
        self._title = self._slide.shapes.title

    def text(self, x: float, y: float, w: float, h: float, pars: Sequence[Par], *, anchor: str = "top", turn: bool = False,
             title: bool = False) -> None:  # fmt: skip
        from pptx.enum.text import MSO_ANCHOR, MSO_AUTO_SIZE
        from pptx.util import Pt

        box = self._title if title else self._slide.shapes.add_textbox(Pt(x), Pt(y), Pt(w), Pt(h))
        if title:
            box.left, box.top, box.width, box.height = Pt(x), Pt(y), Pt(w), Pt(h)
        frame = box.text_frame
        if turn:
            frame._txBody.bodyPr.set("vert", "vert270")
        frame.word_wrap, frame.auto_size = True, MSO_AUTO_SIZE.NONE
        frame.margin_left = frame.margin_right = frame.margin_top = frame.margin_bottom = 0
        frame.vertical_anchor = {"top": MSO_ANCHOR.TOP, "middle": MSO_ANCHOR.MIDDLE, "bottom": MSO_ANCHOR.BOTTOM}[anchor]
        _write(frame, pars)

    def rect(self, x: float, y: float, w: float, h: float, fill: str, *, radius: float = 0) -> None:
        from pptx.enum.shapes import MSO_SHAPE

        shape = self._shape(MSO_SHAPE.ROUNDED_RECTANGLE if radius else MSO_SHAPE.RECTANGLE, x, y, w, h, fill)
        if radius:
            shape.adjustments[0] = min(radius / min(w, h), 0.5)

    def oval(self, x: float, y: float, d: float, fill: str, text: str = "", size: float = 10) -> None:
        from pptx.enum.shapes import MSO_SHAPE
        from pptx.enum.text import MSO_ANCHOR

        shape = self._shape(MSO_SHAPE.OVAL, x, y, d, d, fill)
        if text:
            frame = shape.text_frame
            frame.margin_left = frame.margin_right = frame.margin_top = frame.margin_bottom = 0
            frame.vertical_anchor, frame.word_wrap = MSO_ANCHOR.MIDDLE, False
            _write(frame, [par(text, size, weight="semibold", align="center")])

    def _shape(self, kind, x: float, y: float, w: float, h: float, fill: str):
        from pptx.util import Pt

        shape = self._slide.shapes.add_shape(kind, Pt(x), Pt(y), Pt(w), Pt(h))
        shape.fill.solid()
        shape.fill.fore_color.rgb = _rgb(fill)
        shape.line.fill.background()
        _plain(shape)
        return shape

    def line(self, x1: float, y1: float, x2: float, y2: float, colour: str = HAIR, weight: float = 0.75) -> None:
        from pptx.enum.shapes import MSO_CONNECTOR
        from pptx.util import Pt

        line = self._slide.shapes.add_connector(MSO_CONNECTOR.STRAIGHT, Pt(x1), Pt(y1), Pt(x2), Pt(y2))
        line.line.color.rgb, line.line.width = _rgb(colour), Pt(weight)
        _plain(line)

    def table(self, x: float, y: float, widths: Sequence[float], rows: Sequence[Sequence[Sequence[Par]]], about: str,
              pad: float = PAD, *, head: bool = True) -> float:  # fmt: skip
        from pptx.oxml.ns import qn
        from pptx.util import Pt

        talls = [row_height(cells, widths, pad) for cells in rows]
        frame = self._slide.shapes.add_table(len(rows), len(widths), Pt(x), Pt(y), Pt(sum(widths)), Pt(sum(talls)))
        frame._element.nvGraphicFramePr.cNvPr.set("descr", about)
        table = frame.table
        props = table._tbl.tblPr
        props.set("firstRow", "1" if head else "0"), props.set("bandRow", "0")
        props.find(qn("a:tableStyleId")).text = _NO_STYLE
        for column, w in zip(table.columns, widths, strict=False):
            column.width = Pt(w)
        for i, (cells, tall) in enumerate(zip(rows, talls, strict=False)):
            table.rows[i].height = Pt(tall)
            for j, pars in enumerate(cells):
                cell = table.cell(i, j)
                cell.margin_left, cell.margin_right = 0, Pt(GAP if j < len(cells) - 1 else 0)
                cell.margin_top = cell.margin_bottom = Pt(pad)
                _write(cell.text_frame, pars)
                _underline(cell, self.rule if head and i == 0 else HAIR)
        return y + sum(talls)

    def image(self, x: float, y: float, w: float, h: float, png: bytes, about: str) -> None:
        from pptx.util import Pt

        picture = self._slide.shapes.add_picture(io.BytesIO(png), Pt(x), Pt(y), Pt(w), Pt(h))
        picture._element.nvPicPr.cNvPr.set("descr", about)

    def bars(self, x: float, y: float, w: float, h: float, bars: Sequence[Bar], money_format: str, series: str, about: str,
             most: float | None = None) -> None:  # fmt: skip
        from pptx.chart.data import CategoryChartData
        from pptx.enum.chart import XL_CHART_TYPE, XL_LABEL_POSITION, XL_TICK_LABEL_POSITION, XL_TICK_MARK
        from pptx.util import Pt

        data = CategoryChartData(number_format=money_format)
        data.categories = [fit(b.label, w * LABELS - 10, 11) for b in bars]
        data.add_series(series, [b.value for b in bars])
        frame = self._slide.shapes.add_chart(XL_CHART_TYPE.BAR_CLUSTERED, Pt(x), Pt(y), Pt(w), Pt(h), data)
        frame._element.nvGraphicFramePr.cNvPr.set("descr", about)
        chart = frame.chart
        chart.has_legend, chart.has_title = False, False
        chart.font.name, chart.font.size, chart.font.color.rgb = "Arial", Pt(11), _rgb(INK)
        labels, amounts = chart.category_axis, chart.value_axis
        labels.reverse_order, labels.has_major_gridlines = True, False
        labels.major_tick_mark, labels.tick_label_position = XL_TICK_MARK.NONE, XL_TICK_LABEL_POSITION.LOW
        labels.format.line.fill.background()
        amounts.visible, amounts.has_major_gridlines = False, False
        amounts.minimum_scale, amounts.maximum_scale = 0, (most or max(b.value for b in bars) or 1) * HEADROOM
        plot = chart.plots[0]
        step = h / len(bars)
        plot.gap_width = round(100 * (step / bar_thickness(step) - 1))
        plot.vary_by_categories, plot.has_data_labels = False, True
        tags = plot.data_labels
        tags.number_format, tags.number_format_is_linked, tags.position = money_format, False, XL_LABEL_POSITION.OUTSIDE_END
        tags.font.bold, tags.font.size, tags.font.name = True, Pt(11), "Arial"
        tags._element.get_or_add_txPr().bodyPr.set("wrap", "none")  # "$4.2M" stays on one line
        for i, b in enumerate(bars):
            fill = plot.series[0].points[i].format.fill
            fill.solid()
            fill.fore_color.rgb = _rgb(b.colour)
            if most:  # the figure is said in words ("81, High"), which a number format cannot write
                said = plot.series[0].points[i].data_label
                said.text_frame.text, said.position = b.text, XL_LABEL_POSITION.OUTSIDE_END
                run = said.text_frame.paragraphs[0].runs[0]
                run.font.bold, run.font.size, run.font.name = True, Pt(11), "Arial"
        _plot_area(chart, LABELS, PLOT)

    def number(self, x: float, y: float, w: float, h: float, size: float) -> None:
        """The slide's own number: it follows when slides are moved."""
        self.text(x, y, w, h, [par("0", size, colour=GREY, align="right")])
        run = self._slide.shapes[-1].text_frame.paragraphs[0].runs[0]._r
        from lxml import etree
        from pptx.oxml.ns import qn

        field = etree.Element(qn("a:fld"), {"id": "{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}", "type": "slidenum"})
        for child in list(run):
            field.append(child)
        field.find(qn("a:t")).text = str(len(self._deck.slides))
        run.getparent().replace(run, field)

    def save(self) -> bytes:
        out = io.BytesIO()
        self._deck.save(out)
        return out.getvalue()


def _plain(shape) -> None:
    """Drops the theme's shape style, which would add a shadow."""
    from pptx.oxml.ns import qn

    style = shape._element.find(qn("p:style"))
    if style is not None:
        shape._element.remove(style)


def _rgb(colour: str):
    from pptx.dml.color import RGBColor

    return RGBColor.from_string(colour.lstrip("#"))


def _write(frame, pars: Sequence[Par]) -> None:
    from pptx.enum.text import PP_ALIGN
    from pptx.util import Pt

    for i, p in enumerate(pars):
        out = frame.paragraphs[0] if i == 0 else frame.add_paragraph()
        out.alignment = {"left": PP_ALIGN.LEFT, "center": PP_ALIGN.CENTER, "right": PP_ALIGN.RIGHT}[p.align]
        out.line_spacing, out.space_after, out.space_before = Pt(p.leading), Pt(p.after), Pt(0)
        if right_to_left("".join(r.text for r in p.runs)):
            out._p.get_or_add_pPr().set("rtl", "1")
        for r in p.runs:
            run = out.add_run()
            run.text = office(r.text)
            run.font.name, run.font.size = "Arial", Pt(p.size)
            run.font.bold, run.font.color.rgb = r.weight != "regular", _rgb(r.colour)
            if r.url:
                run.hyperlink.address = r.url


_RIGHT_TO_LEFT = re.compile("[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]+(?:[ \u200c-\u200f]+[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]+)*")


def right_to_left(text: str) -> bool:
    """A paragraph or a cell that is all Arabic or Hebrew: an Office file sets it right to left. One with Latin
    letters or figures beside the name stays as it is, so the figures keep their place."""
    return bool(_RIGHT_TO_LEFT.search(text)) and not re.search("[A-Za-z0-9\u00c0-\u024f]", text)


def office(text: str) -> str:
    """Text for an Office file: any script, but no control characters (XML does not allow them). A name
    in Arabic or Hebrew is closed with a mark, so the score after it stays on its right."""
    text = "".join(" " if c in "\t\n\r\x0b" else c for c in text if c in "\t\n\r\x0b" or c >= " " and c not in "\ufffe\uffff")
    return _RIGHT_TO_LEFT.sub(lambda m: m[0] + "\u200e", text)


def _underline(cell, colour: str) -> None:
    """A hairline below a table cell, and no other border."""
    from lxml import etree
    from pptx.oxml.ns import qn

    props = cell._tc.get_or_add_tcPr()
    for side in ("a:lnL", "a:lnR", "a:lnT", "a:lnB"):
        line = etree.SubElement(props, qn(side), {"w": "9525" if side == "a:lnB" else "0", "cap": "flat", "cmpd": "sng", "algn": "ctr"})
        if side == "a:lnB":
            etree.SubElement(etree.SubElement(line, qn("a:solidFill")), qn("a:srgbClr"), {"val": colour.lstrip("#")})
        else:
            etree.SubElement(line, qn("a:noFill"))
    etree.SubElement(props, qn("a:noFill"))


def _plot_area(chart, left: float, wide: float) -> None:
    """Fixes the plot inside the chart, so labels get the same column as on the PDF page."""
    from lxml import etree
    from pptx.oxml.ns import qn

    area = chart._chartSpace.chart.plotArea
    layout = area.find(qn("c:layout"))
    if layout is None:
        layout = etree.Element(qn("c:layout"))
        area.insert(0, layout)
    for child in list(layout):
        layout.remove(child)
    manual = etree.SubElement(layout, qn("c:manualLayout"))
    for tag, value in (("layoutTarget", "inner"), ("xMode", "edge"), ("yMode", "edge"), ("x", left), ("y", 0.0), ("w", wide), ("h", 1.0)):
        etree.SubElement(manual, qn(f"c:{tag}"), {"val": str(value)})
