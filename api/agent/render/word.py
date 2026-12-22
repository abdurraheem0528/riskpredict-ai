"""The page documents as Word files: real headings, tables and numbered lists, in Arial."""

from __future__ import annotations

import io
from collections.abc import Sequence
from datetime import datetime

from api.agent.render import pages, pdf, words
from api.agent.render.paint import INDENT, Par, office, par, right_to_left, shrink
from api.agent.render.words import GREY, HAIR, INK

SIDE, TOP, BOTTOM = 54.0, 52.0, 58.0


def draw(snap: dict) -> bytes:
    from docx import Document
    from docx.shared import Mm, Pt

    doc = Document()
    page = doc.sections[0]
    page.page_width, page.page_height = Mm(210), Mm(297)
    page.left_margin = page.right_margin = Pt(SIDE)
    page.top_margin, page.bottom_margin, page.footer_distance = Pt(TOP), Pt(BOTTOM), Pt(28)
    _styles(doc)
    _properties(doc, snap)
    _foot(page, f"{words.cut(snap['company'], 60)} · {words.cut(snap['title'], 60)}")
    tight, evidence = pdf.setting(snap)
    rest = pages.blocks(snap, tight=tight, evidence=evidence)
    if isinstance(rest[0], pages.Picture):
        _block(doc, rest.pop(0))
    top, *rest = rest
    _paragraph(doc.add_paragraph(style="Title"), top.pars[0])
    for p in top.pars[1:]:
        _paragraph(doc.add_paragraph(), p)
    doc.paragraphs[-1].paragraph_format.space_after = Pt(top.after)
    for block in rest:
        _block(doc, block, words.accent(snap))
    out = io.BytesIO()
    doc.save(out)
    return out.getvalue()


def _block(doc, block, accent: str = "") -> None:
    from docx.shared import Pt

    if isinstance(block, pages.Together):
        start = len(doc.element.body) - 1  # before the section settings, which stay last
        for inner in block.blocks:
            _block(doc, inner, accent)
        _hold(doc.element.body[start:-1])
    elif isinstance(block, pages.Heading):
        heading = doc.add_paragraph(style="Heading 1")
        heading.add_run(office(block.text))
        rtl(heading)
    elif isinstance(block, pages.Text):
        for i, p in enumerate(block.pars):
            made = _paragraph(doc.add_paragraph(), p)
            if i == len(block.pars) - 1:
                made.paragraph_format.space_after = Pt(p.after + block.after)
    elif isinstance(block, pages.Figures):
        _figures(doc, block.figures, accent)
    elif isinstance(block, pages.Table):
        _table(doc, block, accent)
    elif isinstance(block, pages.Picture):
        picture = doc.add_picture(io.BytesIO(block.png), width=Pt(block.width), height=Pt(block.height))
        picture._inline.docPr.set("descr", block.about)
        doc.paragraphs[-1].paragraph_format.space_after = Pt(14)
    elif isinstance(block, pages.Rule):
        _rule(doc, block)


def _rule(doc, block) -> None:
    """A line in the company's colour, as the bottom border of an empty paragraph."""
    from docx.enum.text import WD_LINE_SPACING
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    from docx.shared import Pt

    paragraph = doc.add_paragraph()
    form = paragraph.paragraph_format
    form.space_before, form.space_after = Pt(0), Pt(block.after)
    form.line_spacing_rule, form.line_spacing = WD_LINE_SPACING.EXACTLY, Pt(1)
    form.line_spacing_rule = WD_LINE_SPACING.EXACTLY
    borders, edge = OxmlElement("w:pBdr"), OxmlElement("w:bottom")
    for key, value in (("val", "single"), ("sz", "16"), ("space", "0"), ("color", block.colour.lstrip("#"))):
        edge.set(qn(f"w:{key}"), value)
    borders.append(edge)
    paragraph._p.get_or_add_pPr().append(borders)


def _hold(elements) -> None:
    """Keeps these paragraphs and table rows on one page: each but the last goes with what follows it."""
    from docx.oxml.ns import qn
    from docx.text.paragraph import Paragraph

    made = [Paragraph(p, None) for element in elements for p in element.iter(qn("w:p"))]
    for paragraph in made[:-1]:
        paragraph.paragraph_format.keep_with_next = True


def _styles(doc) -> None:
    from docx.enum.text import WD_LINE_SPACING
    from docx.oxml.ns import qn
    from docx.shared import Pt

    for name, size, bold, before, after in (("Normal", 10.5, False, 0, 0), ("Title", 26, True, 0, 6), ("Heading 1", 14, True, 14, 6)):
        style = doc.styles[name]
        style.font.name, style.font.size, style.font.bold, style.font.color.rgb = "Arial", Pt(size), bold, _rgb(INK)
        fonts = style.element.get_or_add_rPr().get_or_add_rFonts()
        for theme in ("asciiTheme", "hAnsiTheme", "eastAsiaTheme", "cstheme"):  # the theme would win over the name
            fonts.attrib.pop(qn(f"w:{theme}"), None)
        fonts.set(qn("w:cs"), "Arial")
        complex_script(style.font)
        style.paragraph_format.space_before, style.paragraph_format.space_after = Pt(before), Pt(after)
        style.paragraph_format.line_spacing_rule = WD_LINE_SPACING.SINGLE
        border = style.element.get_or_add_pPr().find(qn("w:pBdr"))
        if border is not None:  # the built-in title is underlined
            style.element.pPr.remove(border)
    doc.styles["Heading 1"].paragraph_format.keep_with_next = True
    for lang in doc.styles.element.iter(qn("w:lang")):
        lang.set(qn("w:val"), "en-GB")


def _properties(doc, snap: dict) -> None:
    props, when = doc.core_properties, datetime.fromisoformat(snap["as_of"]).replace(tzinfo=None)
    props.title, props.subject = snap["title"], words.kind_name(snap)
    props.author = props.last_modified_by = snap["prepared_by"] or snap["company"]
    props.comments = props.keywords = props.category = ""
    props.created = props.modified = when


def _foot(page, label: str) -> None:
    from docx.enum.text import WD_TAB_ALIGNMENT
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    from docx.shared import Pt

    line = page.footer.paragraphs[0]
    line.style = "Normal"  # the footer style has tab stops of its own
    line.paragraph_format.tab_stops.add_tab_stop(Pt(pages.PORTRAIT), WD_TAB_ALIGNMENT.RIGHT)
    for part in (office(label) + "\tPage ", "PAGE", " of ", "NUMPAGES"):
        if part.isupper():
            field = OxmlElement("w:fldSimple")
            field.set(qn("w:instr"), part)
            run = line.add_run("1")
            line._p.remove(run._r)
            field.append(run._r)
            line._p.append(field)
        else:
            run = line.add_run(part)
        run.font.size, run.font.color.rgb = Pt(8), _rgb(GREY)


def _paragraph(out, p: Par):
    from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_LINE_SPACING
    from docx.shared import Pt

    form = out.paragraph_format
    form.space_before, form.space_after = Pt(0), Pt(p.after)
    form.line_spacing_rule, form.line_spacing = WD_LINE_SPACING.AT_LEAST, Pt(p.leading)
    form.line_spacing_rule = WD_LINE_SPACING.AT_LEAST
    if p.align != "left":
        form.alignment = {"center": WD_ALIGN_PARAGRAPH.CENTER, "right": WD_ALIGN_PARAGRAPH.RIGHT}[p.align]
    for r in p.runs:
        run = out.add_run(office(r.text))
        run.font.size, run.font.bold, run.font.color.rgb = Pt(p.size), r.weight != "regular", _rgb(r.colour)
        if r.url:
            _link(out, run, r.url)
    if p.bullet:
        form.left_indent, form.first_line_indent = Pt(INDENT), Pt(-INDENT)
    rtl(out)
    return out


def rtl(paragraph) -> None:
    """Sets a paragraph that is all Arabic right to left, with the sizes Word keeps for that script."""
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    from docx.text.run import Run

    if not right_to_left(paragraph.text):
        return
    if paragraph.alignment == WD_ALIGN_PARAGRAPH.RIGHT:  # "start" is already the right-hand side
        paragraph.alignment = None
    paragraph._p.get_or_add_pPr().insert_element_before(
        OxmlElement("w:bidi"), "w:adjustRightInd", "w:snapToGrid", "w:spacing", "w:ind", "w:contextualSpacing", "w:jc", "w:rPr",
        "w:sectPr", "w:pPrChange")  # fmt: skip
    for element in paragraph._p.iter(qn("w:r")):
        run = Run(element, paragraph)
        run.font.rtl = True
        complex_script(run.font)


def complex_script(font) -> None:
    """Gives Arabic the size and weight the Latin text has: Word reads them from settings of their own."""
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    if font.bold is not None:
        font.cs_bold = font.bold
    size = font.element.rPr.find(qn("w:sz")) if font.element.rPr is not None else None
    if size is not None and font.element.rPr.find(qn("w:szCs")) is None:
        other = OxmlElement("w:szCs")
        other.set(qn("w:val"), size.get(qn("w:val")))
        size.addnext(other)


def _link(paragraph, run, url: str) -> None:
    """Makes ``run`` a link to ``url``."""
    from docx.opc.constants import RELATIONSHIP_TYPE
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    link = OxmlElement("w:hyperlink")
    link.set(qn("r:id"), paragraph.part.relate_to(url, RELATIONSHIP_TYPE.HYPERLINK, is_external=True))
    run.font.underline = True
    link.append(run._r)
    paragraph._p.append(link)


def _cell(cell, pars: Sequence[Par], numbers) -> None:
    for i, p in enumerate(pars):
        if isinstance(p, pages.Box):
            p = par("\u2610", p.size + 3, colour=GREY)
        out = _paragraph(cell.paragraphs[0] if i == 0 else cell.add_paragraph(), p)
        if p.bullet:
            numbers(out, restart=p.bullet == "1.")


class _Numbers:
    """Word's own numbered lists, each starting at 1."""

    def __init__(self, doc) -> None:
        from docx.oxml.ns import qn

        self._list, self._num = doc.part.numbering_part.element, None
        used = doc.styles["List Number"].element.pPr.numPr.numId.val
        self._abstract = next(n.abstractNumId.val for n in self._list.findall(qn("w:num")) if n.numId == used)

    def __call__(self, paragraph, *, restart: bool) -> None:
        if restart or self._num is None:
            self._num = self._list.add_num(self._abstract)
            self._num.add_lvlOverride(ilvl=0).add_startOverride(1)
        props = paragraph._p.get_or_add_pPr().get_or_add_numPr()
        props.get_or_add_ilvl().val, props.get_or_add_numId().val = 0, self._num.numId


def _table(doc, block: pages.Table, accent: str = "") -> None:
    from docx.oxml.ns import qn

    n, numbers = len(block.widths), _Numbers(doc)
    table = _blank_table(doc, len(block.rows), block.widths, pad=block.pad)
    for i, row in enumerate(block.rows):
        cells = table.rows[i].cells
        carries_on = len(row) < n
        carried = i + 1 < len(block.rows) and len(block.rows[i + 1]) < n
        if carries_on:
            cells[len(row) - 1].merge(cells[-1])
        for j, pars in enumerate(row):
            _cell(cells[j], pars, numbers)
            if carried:
                for p in cells[j].paragraphs:
                    p.paragraph_format.keep_with_next = True
        for cell in dict.fromkeys(table.rows[i].cells):
            _borders(cell, bottom=None if carried else (accent or GREY) if block.head and i == 0 else HAIR,
                     top=HAIR if i == 0 and not block.head else None)
            if carries_on or carried:
                _padding(cell, top=0 if carries_on else None, bottom=3 if carried else None)
        props = table.rows[i]._tr.get_or_add_trPr()
        props.append(props.makeelement(qn("w:cantSplit"), {}))
        if block.head and i == 0:
            props.append(props.makeelement(qn("w:tblHeader"), {}))
    _after(doc, block.after)


def _figures(doc, figures: list, accent: str = "") -> None:
    gap, n = 12.0, len(figures)
    w = (pages.PORTRAIT - gap * (n - 1)) / n
    widths = [x for i in range(n) for x in ([w, gap] if i < n - 1 else [w])]
    table = _blank_table(doc, 1, widths, pad=0)
    size = min(shrink(f.value, w - 2, (20, 17, 15, 13, 11), rows=1)[1] for f in figures)
    for i, f in enumerate(figures):
        cell, pars = table.rows[0].cells[2 * i], [par(f.value, size, weight="bold", after=2)]
        if f.label:
            pars.append(par(words.capital(f.label), 9))
        if f.level:
            pars.append(pages.level(f.level, 9))
        elif f.note:
            pars.append(par(f.note, 9, colour=GREY))
        _cell(cell, pars, None)
        _borders(cell, top=accent or HAIR, bottom=None)
        _padding(cell, top=8, bottom=0, right=0)
    _after(doc, 10)


def _blank_table(doc, rows: int, widths: Sequence[float], *, pad: float):
    from docx.enum.table import WD_TABLE_ALIGNMENT
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    from docx.shared import Pt

    table = doc.add_table(rows=rows, cols=len(widths))
    table.alignment, table.autofit = WD_TABLE_ALIGNMENT.LEFT, False
    props = table._tbl.tblPr
    margins = OxmlElement("w:tblCellMar")
    for side, value in (("top", pad), ("left", 0), ("bottom", pad + 1), ("right", 9)):
        edge = OxmlElement(f"w:{side}")
        edge.set(qn("w:w"), str(round(value * 20)))
        edge.set(qn("w:type"), "dxa")
        margins.append(edge)
    props.append(margins)
    for column, width in zip(table.columns, widths, strict=False):
        column.width = Pt(width)
        for cell in column.cells:
            cell.width = Pt(width)
    return table


def _borders(cell, *, top: str | None, bottom: str | None) -> None:
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    borders = OxmlElement("w:tcBorders")
    for side, colour in (("top", top), ("bottom", bottom)):
        if colour:
            edge = OxmlElement(f"w:{side}")
            for key, value in (("val", "single"), ("sz", "4"), ("space", "0"), ("color", colour.lstrip("#"))):
                edge.set(qn(f"w:{key}"), value)
            borders.append(edge)
    cell._tc.get_or_add_tcPr().append(borders)


def _padding(cell, *, top: float | None, bottom: float | None, right: float | None = None) -> None:
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    margins = OxmlElement("w:tcMar")
    for side, value in (("top", top), ("bottom", bottom), ("right", right)):
        if value is not None:
            edge = OxmlElement(f"w:{side}")
            edge.set(qn("w:w"), str(round(value * 20)))
            edge.set(qn("w:type"), "dxa")
            margins.append(edge)
    cell._tc.get_or_add_tcPr().append(margins)


def _after(doc, space: float) -> None:
    """Room after a table: Word needs a paragraph there anyway."""
    from docx.enum.text import WD_LINE_SPACING
    from docx.shared import Pt

    form = doc.add_paragraph().paragraph_format
    form.space_before = form.space_after = Pt(0)
    form.line_spacing_rule, form.line_spacing = WD_LINE_SPACING.EXACTLY, Pt(max(space, 1))
    form.line_spacing_rule = WD_LINE_SPACING.EXACTLY


def _rgb(colour: str):
    from docx.shared import RGBColor

    return RGBColor.from_string(colour.lstrip("#"))
