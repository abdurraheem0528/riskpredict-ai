"""Inter for the PDFs, and text it can draw.

``fonts/`` holds three static fonts made from the variable Inter the web app uses
(@fontsource-variable/inter 5, SIL Open Font License: fonts/OFL.txt). Regular and SemiBold have figures of
one width, so columns of numbers line up; Bold is cut for display sizes. They cover Latin, Vietnamese,
Greek and Cyrillic, and five marks added for these files: ● ■ → ▲ ▼. Office files use Arial instead.
Two fonts made from Noto Sans Arabic (@fontsource/noto-sans-arabic 5, fonts/OFL-NotoSansArabic.txt) set
Arabic, Urdu and Persian (``arabic.py``).

A character outside the fonts never becomes an empty box: Chinese, Japanese and Korean are set in the
fonts every PDF reader brings for them, another script is spelled in Latin letters, and a symbol with no
equivalent is left out.
"""

from __future__ import annotations

import functools
import re
import unicodedata
from pathlib import Path
from xml.sax.saxutils import escape

from api.agent.render import arabic

REGULAR, SEMIBOLD, BOLD = "Inter", "Inter-SemiBold", "Inter-Bold"
_FILES = {REGULAR: "Inter-Regular.ttf", SEMIBOLD: "Inter-SemiBold.ttf", BOLD: "Inter-Bold.ttf"}
_CJK = re.compile("[\u1100-\u11ff\u2e80-\u9fff\ua960-\ua97f\uac00-\ud7ff\uf900-\ufaff\ufe30-\ufe4f\U00020000-\U0003ffff]+")
_OTHER = re.compile(f"({_CJK.pattern}|{arabic.RUN.pattern})")  # what Inter does not set
_ARABIC = {False: ("NotoSansArabic", "NotoSansArabic-Regular.ttf"), True: ("NotoSansArabic-SemiBold", "NotoSansArabic-SemiBold.ttf")}


@functools.lru_cache(maxsize=1)
def characters() -> frozenset[int]:
    """Registers the fonts with reportlab, once, and returns the characters they can draw."""
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont

    folder = Path(__file__).parent / "fonts"
    for name, file in _FILES.items():
        pdfmetrics.registerFont(TTFont(name, str(folder / file)))
    pdfmetrics.registerFontFamily(REGULAR, normal=REGULAR, bold=SEMIBOLD, italic=REGULAR, boldItalic=SEMIBOLD)
    pdfmetrics.registerFontFamily(SEMIBOLD, normal=SEMIBOLD, bold=SEMIBOLD, italic=SEMIBOLD, boldItalic=SEMIBOLD)
    pdfmetrics.registerFontFamily(BOLD, normal=BOLD, bold=BOLD, italic=BOLD, boldItalic=BOLD)
    return frozenset(pdfmetrics.getFont(REGULAR).face.charToGlyph)


@functools.lru_cache(maxsize=4)
def _cjk_font(name: str) -> str:
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.cidfonts import UnicodeCIDFont

    pdfmetrics.registerFont(UnicodeCIDFont(name))
    return name


@functools.lru_cache(maxsize=2)
def _arabic_font(bold: bool) -> tuple[str, frozenset[int]]:
    """Registers an Arabic font, once, when a text first needs it: its name and the characters it draws."""
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont

    name, file = _ARABIC[bold]
    pdfmetrics.registerFont(TTFont(name, str(Path(__file__).parent / "fonts" / file)))
    pdfmetrics.registerFontFamily(name, normal=name, bold=name, italic=name, boldItalic=name)
    return name, frozenset(pdfmetrics.getFont(name).face.charToGlyph)


def markup(text: str, *, bold: bool = False) -> str:
    """``text`` for a reportlab ``Paragraph``: escaped, and with a font for every character. A run may
    begin or end with a space, which is kept. Arabic comes out joined: ``arabic.paragraph_class`` draws it."""
    out, text = [], drawable(text)
    for part in _OTHER.split(text):
        if part and arabic.RUN.fullmatch(part):
            out.append(f'<font name="{_arabic_font(bold)[0]}">{escape(arabic.shape(part))}</font>')
        elif part and _CJK.fullmatch(part):
            japanese, korean = re.search("[\u3040-\u30ff]", text), re.search("[\u1100-\u11ff\uac00-\ud7ff]", text)
            face = "HeiseiKakuGo-W5" if japanese else "HYGothic-Medium" if korean else "STSong-Light"
            out.append(f'<font name="{_cjk_font(face)}">{escape(part)}</font>')
        else:
            out.append(escape(part))
    return "".join(out)


def width(text: str, font: str, size: float) -> float:
    from reportlab.pdfbase.pdfmetrics import stringWidth

    characters()
    total = 0.0
    for part in _OTHER.split(clean(text)):
        if part and _CJK.fullmatch(part):
            total += size * len(part)
        elif part and arabic.RUN.fullmatch(part):
            total += stringWidth(arabic.shape(part), _arabic_font(font != REGULAR)[0], size)
        elif part:
            total += stringWidth(part, font, size)
    return total


def clean(text: str) -> str:
    """The text with only characters that can be drawn, trimmed and on one line."""
    return drawable(text).strip()


def drawable(text: str) -> str:
    known, out = characters(), []
    for ch in unicodedata.normalize("NFC", str(text or "")):
        kind = unicodedata.category(ch)
        if kind == "Cf":  # joiners, direction marks, soft hyphens
            if ch == arabic.NON_JOINER and out and arabic.PRESENT.match(out[-1]):
                out.append(ch)
            continue
        if arabic.PRESENT.match(ch):
            # A name typed in joined forms goes back to plain letters, to be joined and ordered like any other.
            plain = unicodedata.normalize("NFKC", ch) if ch >= "\ufb50" else ch
            plain = plain.translate(arabic.AS_WRITTEN)
            if all(ord(c) in _arabic_font(False)[1] for c in plain):
                out.append(plain)
                continue
        if ord(ch) in known or _CJK.match(ch):
            out.append(ch)
        elif kind in ("Zs", "Zl", "Zp", "Cc"):
            out.append(" ")
        else:
            plain = unicodedata.normalize("NFKC", ch)
            if any(ord(c) not in known for c in plain):
                plain = "".join(c for c in unicodedata.normalize("NFKD", ch) if ord(c) in known)
            if plain:
                out.append(plain)
            else:
                _spell(ch, out)
    return re.sub(" {2,}", " ", "".join(out))


def arial(text: str) -> str:
    """The text in letters Helvetica's metrics know (Arial has the same widths): for measuring only."""
    out = []
    for ch in drawable(text):
        if unicodedata.category(ch) in ("Mn", "Cf"):  # marks and joiners take no width
            continue
        if not ch.encode("cp1252", "ignore"):
            base = unicodedata.normalize("NFKD", ch)[:1]
            ch = "\u2014" if _CJK.match(ch) else base if base.encode("cp1252", "ignore") else "n"
        out.append(ch)
    return "".join(out)


# --- other scripts, spelled roughly as they sound -----------------------------------------------------------

_SOUNDS = {
    "ALEF": "a", "TEH": "t", "THEH": "th", "KHAH": "kh", "THAL": "dh", "SHEEN": "sh", "GHAIN": "gh", "AIN": "a", "AYIN": "a",
    "TCHEH": "ch", "JEH": "zh", "HAMZA": "", "WAW": "w", "VAV": "v", "TSADI": "ts", "SHIN": "sh", "KEHEH": "k", "QOF": "k",
    "FARSI": "y", "TEH MARBUTA": "a", "YEH BARREE": "e", "KHEI": "kh", "SHEI": "sh",
}  # fmt: skip
_SPELLED = re.compile(r"(?:LETTER|SYLLABLE|CHARACTER)(?: (?:SMALL|FINAL|CAPITAL|MEDIAL|INITIAL|ISOLATED))* ([A-Z -]+)")


def _spell(ch: str, out: list[str]) -> None:
    """Adds a letter the font lacks, spelled from its Unicode name ("ARABIC LETTER MEEM" -> "m",
    "DEVANAGARI LETTER KA" -> "ka"). A mark that changes the vowel changes the letter before it."""
    name = unicodedata.name(ch, "")
    digit = unicodedata.digit(ch, None)
    if digit is not None:
        out.append(str(digit))
    elif "VOWEL SIGN " in name:
        if out and out[-1].endswith("a"):
            out[-1] = out[-1][:-1]
        out.append(name.split("VOWEL SIGN ")[1].split()[-1].lower())
    elif name.endswith(("VIRAMA", "SIGN NUKTA")):
        if out and len(out[-1]) > 1 and out[-1].endswith("a") and name.endswith("VIRAMA"):
            out[-1] = out[-1][:-1]
    elif found := _SPELLED.search(name):
        letter, script = found[1], name.split()[0]
        first = letter.split()[0]
        if letter in _SOUNDS or first in _SOUNDS:
            out.append(_SOUNDS.get(letter, _SOUNDS.get(first, "")))
        elif script in ("ARABIC", "HEBREW", "SYRIAC", "THAANA", "THAI", "LAO", "ARMENIAN", "GEORGIAN", "COPTIC"):
            out.append(letter.split()[1][:1].lower() if first == "SARA" and " " in letter else first[:1].lower())
        else:
            out.append(first.lower())
