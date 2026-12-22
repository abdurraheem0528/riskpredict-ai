"""Arabic, Urdu and Persian in the PDFs: joined letters, right to left.

reportlab neither joins Arabic letters nor orders them. So a run is turned into its joined letter forms before
the text is laid out (arabic-reshaper), and each line is put in the order it is read after it is broken, just
before it is drawn (python-bidi). Both packages are imported only when there is Arabic in the text.

The documents are English, so a name stays where the sentence has it: each run of Arabic is ordered by itself.
A paragraph that holds nothing but Arabic is ordered as one, right to left.
"""

from __future__ import annotations

import functools
import re

LETTERS = "\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff\ufb50-\ufdff\ufe70-\ufefc"
PRESENT = re.compile(f"[{LETTERS}]")
RUN = re.compile(f"[{LETTERS}][{LETTERS}\u200c]*(?:[ \u00a0]+[{LETTERS}][{LETTERS}\u200c]*)*")  # what takes the Arabic font
NON_JOINER = "\u200c"  # Persian writes it inside a word: the letters on each side do not join

# Inside one name: spaces, figures, brackets and the like. A comma or a middle dot ends it, so a list keeps its order.
_NAME = re.compile(f"""[{LETTERS}](?:[ \u00a0\\-.()\\[\\]/&'"«»0-9]*[{LETTERS}])*""")
_ONLY = re.compile(f"""[{LETTERS}\\s.,;:!?()\\[\\]'"«»\\-–—/…]*""")
# Urdu letters the reshaper has no joined forms for, written as the letter they are a form of.
AS_WRITTEN = str.maketrans({"\u06c2": "\u06c1", "\u06c3": "\u0629"})


@functools.lru_cache(maxsize=1)
def _reshaper():
    from arabic_reshaper import ArabicReshaper

    return ArabicReshaper({"delete_harakat": True})  # short vowels cannot be placed over letters here


def shape(text: str) -> str:
    """The letters in their joined forms, still in the order they are written."""
    return _reshaper().reshape(text).replace(NON_JOINER, "")


def _reordered(text: str) -> list[tuple[int, str]]:
    """``text`` read right to left: each character as drawn, with where it was written."""
    from bidi import algorithm as bidi

    found = bidi.get_empty_storage()
    found["base_level"], found["base_dir"] = 1, "R"
    bidi.get_embedding_levels(text, found)
    for i, ch in enumerate(found["chars"]):
        ch["at"] = i
    for step in (bidi.explicit_embed_and_overrides, bidi.resolve_weak_types, bidi.resolve_neutral_types,
                 bidi.resolve_implicit_levels, bidi.reorder_resolved_levels, bidi.apply_mirroring):  # fmt: skip
        step(found, False)
    return [(ch["at"], ch["ch"]) for ch in found["chars"]]


def _names(line: str):
    """Where each Arabic name starts and ends. A bracket around a name is the sentence's own, not part of it."""
    at = 0
    while found := _NAME.search(line, at):
        start, end = found.span()
        opened = 0
        for i in range(start, end):
            opened += (line[i] in "([") - (line[i] in ")]")
            if opened < 0:  # this one closes a bracket before the name: the name ends at the letter before it
                end = max(j for j in range(start, i) if PRESENT.match(line[j])) + 1
                break
        at = end
        for left, right in ("()", "[]"):  # a bracket that closes inside the name belongs to it
            if line[start:end].count(left) > line[start:end].count(right) and line[end : end + 1] == right:
                end += 1
        yield start, end


def order(line: str, whole: bool) -> list[tuple[int, str]]:
    """One line in the order it is drawn, left to right. ``whole``: the paragraph is all Arabic."""
    out = list(enumerate(line))
    for start, end in [(0, len(line))] if whole else _names(line):
        out[start:end] = [(start + at, ch) for at, ch in _reordered(line[start:end])]
    return out


def _visual(broken, whole: bool):
    """reportlab's broken lines, each in drawing order. The paragraph keeps the written ones, to split by."""
    lines = []
    if broken.kind == 0:  # one font: each line is (space left, words)
        for line in broken.lines:
            text = " ".join(line[1])
            if PRESENT.search(text):
                line = (line[0], "".join(ch for _, ch in order(text, whole)).split(" "))
            lines.append(line)
    else:  # several fonts: each line is pieces of text, and a name can run over more than one
        for line in broken.lines:
            text = "".join(piece.text for piece in line.words)
            if PRESENT.search(text):
                owner = [i for i, piece in enumerate(line.words) for _ in piece.text]
                runs: list[tuple[int, list[str]]] = []
                for at, ch in order(text, whole):
                    if runs and runs[-1][0] == owner[at]:
                        runs[-1][1].append(ch)
                    else:
                        runs.append((owner[at], [ch]))
                line = line.clone(words=[line.words[i].clone(text="".join(chars)) for i, chars in runs])
            lines.append(line)
    return broken.clone(lines=lines)


@functools.lru_cache(maxsize=1)
def paragraph_class():
    """reportlab's ``Paragraph``, drawing its Arabic right to left."""
    from reportlab.platypus import Paragraph

    class Ordered(Paragraph):
        def drawPara(self, debug=0):
            written = self.getPlainText()
            if not PRESENT.search(written):
                return super().drawPara(debug)
            broken = self.blPara
            self.blPara = _visual(broken, bool(_ONLY.fullmatch(written)))
            try:
                return super().drawPara(debug)
            finally:
                self.blPara = broken

    return Ordered
