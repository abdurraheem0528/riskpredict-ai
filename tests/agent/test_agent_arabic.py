"""Arabic, Urdu and Persian in the documents: joined and right to left in the PDFs, right to left in Office files."""

from __future__ import annotations

import io
import unicodedata

import pytest

pytest.importorskip("reportlab")
pytest.importorskip("arabic_reshaper")
pytest.importorskip("bidi")
pypdf = pytest.importorskip("pypdf")
docx = pytest.importorskip("docx")
pptx = pytest.importorskip("pptx")
openpyxl = pytest.importorskip("openpyxl")

from api.agent.render import arabic, fonts, paint, sheets, word  # noqa: E402

NAME = "شركة الخليج للصناعات الإلكترونية المحدودة"


def drawn(line: str, whole: bool = False) -> str:
    return "".join(ch for _, ch in arabic.order(line, whole))


def test_a_name_keeps_its_place_in_an_english_sentence():
    gulf = "شركة الخليج"
    assert drawn(f"Ask {gulf} today.") == f"Ask {gulf[::-1]} today."
    assert drawn(f"{gulf} 81") == f"{gulf[::-1]} 81"  # the score stays after the name
    assert drawn(f"{gulf}, دبي, late") == f"{gulf[::-1]}, {'دبي'[::-1]}, late"  # a list keeps its order
    assert drawn("مؤسسة النور (دبي) ships") == f"({'دبي'[::-1]}) {'مؤسسة النور'[::-1]} ships"
    assert drawn("Branch (جدة) [الرياض].") == f"Branch ({'جدة'[::-1]}) [{'الرياض'[::-1]}]."
    assert drawn("عام ٢٠٢٦") == "٢٠٢٦ " + "عام"[::-1]  # Arabic-Indic figures still read left to right
    assert drawn(f"{gulf}.", whole=True) == f".{gulf[::-1]}"  # all Arabic: the full stop ends it, on the left


def test_letters_are_joined_and_measured_as_drawn():
    made = fonts.markup("Buy from " + NAME, bold=True)
    assert "NotoSansArabic-SemiBold" in made and not arabic.PRESENT.search(made.replace("\n", "").translate(
        {n: None for n in range(0xFB50, 0xFF00)}))  # no unjoined letter is left
    joined = arabic.shape(NAME)
    assert unicodedata.normalize("NFKC", joined) == NAME and joined != NAME
    assert fonts.width(NAME, fonts.REGULAR, 10) == fonts.width(joined, fonts.REGULAR, 10) > 0
    assert fonts.clean("می\u200cشود a\u200cb") == "می\u200cشود ab"  # Persian keeps its non-joiner, Latin text does not
    urdu = "پاکستان کی کمپنی ہے۔ ڑ ٹ ڈ ں ھ ژ گ ۃ"
    assert all(arabic.PRESENT.match(c) or c == " " for c in fonts.clean(urdu))
    assert "?" not in fonts.markup(urdu) and "shr" not in fonts.clean(NAME)


def test_a_long_arabic_paragraph_over_two_pages_is_ordered_once():
    from reportlab.platypus import SimpleDocTemplate

    out = io.BytesIO()
    SimpleDocTemplate(out, pagesize=(300, 200)).build([paint.paragraph(paint.par(" ".join([NAME] * 12), 11))])
    pages = pypdf.PdfReader(io.BytesIO(out.getvalue())).pages
    # What is extracted runs left to right across the page, so each line read backwards is the line as written.
    lines = [line for p in pages for line in p.extract_text().split("\n")]
    text = " ".join(unicodedata.normalize("NFKC", line[::-1]) for line in lines)
    assert len(pages) > 1
    assert " ".join(text.split()) == " ".join([NAME] * 12)


def test_office_files_set_an_arabic_paragraph_right_to_left():
    assert paint.right_to_left(NAME) and paint.right_to_left("שלום.")
    assert not any(map(paint.right_to_left, ("Gulf", f"{NAME} 81", f"Buy from {NAME}", "")))

    made = docx.Document()
    word._styles(made)
    arabic_line = word._paragraph(made.add_paragraph(), paint.par(NAME, 12, weight="bold", align="right"))
    english = word._paragraph(made.add_paragraph(), paint.par(f"Buy from {NAME}", 12))
    assert "w:bidi" in arabic_line._p.xml and "<w:rtl/>" in arabic_line._p.xml and 'w:szCs w:val="24"' in arabic_line._p.xml
    assert arabic_line.alignment is None and "w:bidi" not in english._p.xml

    deck = paint.Slides("t", "a", "s", __import__("datetime").datetime(2026, 1, 1))
    deck.page("Slide")
    deck.text(0, 0, 300, 40, [paint.par(NAME), paint.par("English")])
    first, second = deck._slide.shapes[-1].text_frame.paragraphs
    assert first._p.pPr.get("rtl") == "1" and second._p.pPr.get("rtl") is None

    sheet = openpyxl.Workbook().active
    sheets._write(sheet["A1"], NAME, "text")
    sheets._write(sheet["A2"], "Gulf", "text")
    assert (sheet["A1"].alignment.readingOrder, sheet["A2"].alignment.readingOrder) == (2, 0)
