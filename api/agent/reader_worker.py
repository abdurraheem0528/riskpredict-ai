"""Reads the text out of one attached file, in a process of its own (``api/agent/files.py`` starts it).

    python -I -B reader_worker.py '{"path": [...], "name": "invoice.pdf", "seconds": 15}' < file > JSON

An attached file is untrusted, so it is never parsed inside the API: here memory, processor time and open files
are limited, nothing secret is in the environment, nothing can be written, and the process ends with the file. It
gets the parent's ``sys.path`` as an argument, because isolated mode (``-I``) ignores where Vercel keeps the packages.
It imports nothing from ``api``. Macros, formulas and links are never run or followed.

A picture is not read here: it is re-drawn as a plain JPEG (no metadata) in ``image``, a data URL, for the model
that reads it (files.py). Prints ``{"kind", "parts": [{"at", "text"}], "partial", "note"}`` or ``{"error": <a code files.py has words for>}``.
"""

from __future__ import annotations

import base64
import csv
import io
import json
import re
import sys
import time
import zipfile
from collections import OrderedDict
from datetime import date, datetime
from datetime import time as clock

ENDINGS = frozenset(("", "pdf", "docx", "xlsx", "pptx", "csv", "tsv", "txt", "md", "png", "jpg", "jpeg", "webp"))
MAX_PIXELS = 40_000_000
MAX_SIDE = 2000  # enough to read a page of small print
PART_CHARS = 1500
MAX_CHARS = 120_000
MAX_PAGES = 60
MAX_UNZIPPED = 80 * 1024 * 1024
MAX_XML = 40 * 1024 * 1024  # one Word or PowerPoint part, which is read whole
MAX_ENTRIES = 5000
MAX_CELL = 600
MAX_COLUMNS = 60
WIDE_HEADER = 400  # a longer header is repeated per value instead of per part
MEMORY = 1024 * 1024 * 1024
CONTROL = re.compile(r"[\x00-\x08\x0e-\x1b\x7f\u00ad\u200b\ufeff]")  # never text; a soft hyphen splits words
LIGATURES = str.maketrans({"\ufb00": "ff", "\ufb01": "fi", "\ufb02": "fl", "\ufb03": "ffi", "\ufb04": "ffl"})


class Refused(Exception):
    """The file cannot be read; the argument is a code."""


def clean(value: object) -> str:
    """One line of text: no control characters, single spaces."""
    return " ".join(CONTROL.sub("", str(value)).translate(LIGATURES).split())


class Parts:
    """Text in parts of up to ``PART_CHARS``, each with a place a person can find, ``MAX_CHARS`` in all."""

    def __init__(self, seconds: float):
        self.items: list[dict] = []
        self.chars = 0
        self.partial = False
        self.notes: list[str] = []
        self.deadline = time.monotonic() + seconds

    def late(self) -> bool:
        return time.monotonic() > self.deadline

    def full(self) -> bool:
        return self.chars >= MAX_CHARS or self.late()

    def add(self, at: str, text: str) -> bool:
        """Keep ``text`` (split when it is long). False when no more fits."""
        for piece in split(text):
            if self.full():
                self.partial = True
                return False
            piece = piece[: MAX_CHARS - self.chars]
            self.items.append({"at": clean(at)[:120], "text": piece})
            self.chars += len(piece)
        return True


def split(text: str) -> list[str]:
    """Pieces of up to ``PART_CHARS``, cut at a line end, else a sentence end, else a space."""
    out, text = [], text.strip()
    while len(text) > PART_CHARS:
        window = text[:PART_CHARS]
        cut = max(window.rfind("\n"), window.rfind(". ") + 1)
        if cut < PART_CHARS // 2:
            cut = window.rfind(" ")
        if cut < PART_CHARS // 2:
            cut = PART_CHARS
        out.append(text[:cut].strip())
        text = text[cut:].strip()
    return [*out, text] if text else out


# --- tables (Excel, CSV, and tables in Word and PowerPoint) ----------------------------------------------

NUMBER = re.compile(r"-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?")
MONEY_WORDS = re.compile(r"[$€£¥₹₨]|\b(?:usd|eur|gbp|pkr|inr|cny|rmb|jpy|aud|cad|chf|aed|sar|rs)\b\.?", re.I)
NOT_SUMMED = re.compile(
    r"\b(ids?|codes?|no|numbers?|nr|lat|latitude|lon|lng|longitude|years?|months?|weeks?|days?|date|"
    r"time|zip|postcode|phone|tel|rate|share|scores?|percent|percentage|price|unit|age|rank|priority|"
    r"version|average|likelihood|impact)\b|%|#",
    re.I,
)
TOTAL_ROW = re.compile(r"^\W*(grand |sub[- ]?|net |overall )?(total|sum)s?\b", re.I)


def as_number(text: str) -> float | None:
    """A cell that is a plain number, money or a bracketed negative; None for anything else."""
    t = MONEY_WORDS.sub("", text).replace("\u2212", "-").strip()
    negative = t.startswith("(") and t.endswith(")")
    t = t[1:-1].strip() if negative else t
    if not NUMBER.fullmatch(t):
        return None
    value = float(t.replace(",", ""))
    return -value if negative else value


def header_at(rows: list[tuple[int, list[str]]]) -> int | None:
    """Which of the first rows names the columns: the first with (nearly) every column filled, all in words
    (a year may name a column too)."""
    filled = [sum(1 for c in cells if c) for _, cells in rows]
    widest = max(filled, default=0)
    if widest < 2 or len(rows) < 2:
        return None

    def names_it(c: str) -> bool:
        return len(c) <= 120 and (as_number(c) is None or re.fullmatch(r"(19|20)\d\d", c) is not None)

    for i, (_, cells) in enumerate(rows[:-1]):
        if filled[i] >= max(2, 0.6 * widest):
            words = [c for c in cells if c]
            return i if all(map(names_it, words)) and any(as_number(c) is None for c in words) else None
    return None


class Totals:
    """Each number column added up over every row, also the rows that are not kept: a question about a total can
    then be answered from arithmetic done here, not by a language model."""

    def __init__(self, header: list[str]):
        names = [h.casefold() for h in header]
        self.header = header
        self.currency = next((i for i, h in enumerate(names) if re.search(r"\bcurrency\b|\bccy\b", h)), None)
        self.columns = [i for i, h in enumerate(names) if h and i != self.currency and not NOT_SUMMED.search(h)]
        self.sums: dict[int, OrderedDict[str, float]] = {i: OrderedDict() for i in self.columns}
        self.filled = dict.fromkeys(self.columns, 0)
        self.numbers = dict.fromkeys(self.columns, 0)
        self.unclear = dict.fromkeys(self.columns, False)  # "1.200": 1.2, or 1200 as written in much of Europe
        self.decimals = dict.fromkeys(self.columns, False)  # "1.25": the point is certainly a decimal point
        self.rows = 0

    def add(self, cells: list[str]) -> None:
        if TOTAL_ROW.match(next((c for c in cells if c), "")):
            return  # already a sum: adding it would count everything twice
        self.rows += 1
        unit = cells[self.currency] if self.currency is not None and self.currency < len(cells) else ""
        for i in self.columns:
            text = cells[i] if i < len(cells) else ""
            if not text:
                continue
            self.filled[i] += 1
            value = as_number(text)
            if value is None or "%" in text:
                continue
            self.numbers[i] += 1
            point = re.search(r"\.(\d+)\D*$", text)
            if point and len(point[1]) == 3 and "," not in text:
                self.unclear[i] = True
            elif point:
                self.decimals[i] = True
            sign = MONEY_WORDS.search(text)
            key = unit or (sign[0].strip() if sign else "")
            if len(self.sums[i]) < 8 or key in self.sums[i]:
                self.sums[i][key] = self.sums[i].get(key, 0.0) + value

    def text(self, complete: bool) -> str:
        lines = []
        for i in self.columns:
            if self.numbers[i] < 2 or self.numbers[i] < 0.8 * self.filled[i] or len(self.sums[i]) >= 8:
                continue
            if self.unclear[i] and not self.decimals[i]:
                continue  # no total is better than a wrong one
            lines.append(f"{self.header[i]}: " + "; ".join(f"{k} {tidy(v)}".strip() for k, v in self.sums[i].items()))
        if not lines or self.rows < 2:
            return ""
        which = f"all {self.rows:,} rows" if complete else f"the first {self.rows:,} rows"
        return f"Added up from {which} (rows that are totals themselves are left out).\n" + "\n".join(lines[:12])


def tidy(value: float) -> str:
    text = f"{round(value, 2):,.2f}"
    return text.removesuffix(".00")


def table(parts: Parts, rows, name: str, *, totals: bool = False) -> None:
    """Rows as ``a | b | c`` lines with the header at the top of every part, so any part makes sense on its own.
    ``rows``: ``(row number, cells)``."""
    rows = iter(rows)
    first: list[tuple[int, list[str]]] = []
    for row in rows:
        if any(row[1]):
            first.append(row)
        if len(first) >= 20:
            break
    if not first:
        return
    h = header_at(first)
    header = first[h][1] if h is not None else []
    head = " | ".join(header)
    wide = len(head) > WIDE_HEADER
    for n, cells in first[: h or 0]:  # a title above the table
        parts.add(f"{name}row {n}", " | ".join(c for c in cells if c))
    sums = Totals(header) if totals and header else None

    lines: list[str] = []
    size, start, last = 0, 0, 0

    def flush() -> bool:
        nonlocal lines, size
        if not lines:
            return True
        at = f"{name}row {start}" if start == last else f"{name}rows {start} to {last}"
        body = "\n".join([head, *lines] if head and not wide else lines)
        lines, size = [], 0
        return parts.add(at, body)

    def every():
        yield from first[(h + 1) if h is not None else 0 :]
        yield from rows

    keeping, complete = True, True
    for n, cells in every():
        if not any(cells):
            continue
        if sums is not None:
            sums.add(cells)
        if keeping:
            if wide:
                line = "; ".join(
                    f"{k}: {v}" if k else v for k, v in zip(header + [""] * len(cells), cells, strict=False) if v
                )
            else:
                line = " | ".join(cells)
            if lines and size + len(line) + (0 if wide else len(head)) > PART_CHARS:
                keeping = flush()
            if keeping:
                start = start if lines else n
                last = n
                lines.append(line)
                size += len(line) + 1
        if parts.late():
            complete = False
            parts.partial = True
            break
        if not keeping and sums is None:
            break
    if keeping:
        flush()
    if sums is not None and (text := sums.text(complete)):
        # Beyond MAX_CHARS on purpose: it is short, and it is what a question about a long sheet needs.
        parts.items.append({"at": f"{name}totals", "text": text[:PART_CHARS]})


# --- the kinds of file ------------------------------------------------------------------------------------


def read_csv(data: bytes, parts: Parts) -> None:
    text = decode(data)
    try:
        dialect = csv.Sniffer().sniff(text[:16_384], delimiters=",;\t|")
    except csv.Error:
        dialect = csv.excel
    csv.field_size_limit(1_000_000)

    def rows():
        for n, row in enumerate(csv.reader(io.StringIO(text, newline=""), dialect), 1):
            yield n, trimmed([clean(c)[:MAX_CELL] for c in row[:MAX_COLUMNS]])

    try:
        table(parts, rows(), "", totals=True)
    except csv.Error:
        raise Refused("damaged") from None
    for p in parts.items:
        p["at"] = p["at"][:1].upper() + p["at"][1:]


def trimmed(cells: list[str]) -> list[str]:
    while cells and not cells[-1]:
        cells.pop()
    return cells


def decode(data: bytes) -> str:
    if data[:2] in (b"\xff\xfe", b"\xfe\xff"):
        text = data.decode("utf-16", errors="replace")
    else:
        try:
            text = data.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = data.decode("cp1252", errors="replace")
    if "\x00" in text[:4096] or sum(1 for ch in text[:4096] if ch < " " and ch not in "\t\r\n\f") > 20:
        raise Refused("type")
    return text


def read_text(data: bytes, parts: Parts) -> None:
    lines, size, start = [], 0, 1
    n = 0
    for n, line in enumerate(decode(data).splitlines(), 1):
        line = CONTROL.sub("", line).rstrip()
        if lines and size + len(line) > PART_CHARS:
            if not parts.add(f"Lines {start} to {n - 1}", "\n".join(lines)):
                return
            lines, size, start = [], 0, n
        lines.append(line)
        size += len(line) + 1
    parts.add(f"Lines {start} to {n}" if n > start else f"Line {start}", "\n".join(lines))


def read_pdf(data: bytes, parts: Parts) -> None:
    from pypdf import PdfReader
    from pypdf.errors import PyPdfError

    try:
        doc = PdfReader(io.BytesIO(data), strict=False)
        # Many files are locked against editing only and open without a password: those are read.
        if doc.is_encrypted and not doc.decrypt(""):
            raise Refused("password")
        count = len(doc.pages)
    except (PyPdfError, NotImplementedError, ValueError, KeyError, TypeError, AttributeError, RecursionError):
        raise Refused("damaged") from None
    blank: list[int] = []
    reached = 0
    for n in range(1, min(count, MAX_PAGES) + 1):
        if parts.full():
            parts.partial = True
            break
        text = page_text(doc, n - 1)
        reached = n
        if text:
            parts.add(f"Page {n}", text)
        else:
            blank.append(n)
    if count > MAX_PAGES or parts.partial:
        parts.partial = True
        parts.notes.append(f"This PDF has {count} pages. I read it up to page {reached}.")
    try:
        fields = [(clean(k), clean(v)) for k, v in (doc.get_form_text_fields() or {}).items() if v]
    except Exception:  # noqa: BLE001  a broken form does not stop the pages from being read
        fields = []
    if fields:
        parts.add("Form fields", "\n".join(f"{k}: {v}" for k, v in fields[:300]))
    if not parts.items:
        raise Refused("scan")
    if blank:
        parts.notes.append(
            f"{pages(blank)} {'has' if len(blank) == 1 else 'have'} no text I can read"
            f" ({'it' if len(blank) == 1 else 'they'} may be pictures)."
        )


def page_text(doc, index: int) -> str:
    """A page's text with its tables kept in rows. The layout mode keeps rows together but loses text in some
    fonts, so it is used only when it found as much as the plain mode."""
    found = []
    for options in ({"extraction_mode": "layout", "layout_mode_space_vertically": False}, {}):
        try:
            found.append(doc.pages[index].extract_text(**options) or "")
        except Exception:  # noqa: BLE001  one unreadable page does not stop the others
            found.append("")
    letters = [sum(1 for ch in t if ch.isalnum()) for t in found]
    text = found[0] if letters[0] >= 0.95 * letters[1] else found[1]
    lines = [clean(re.sub(r"[ \t]{3,}", " | ", CONTROL.sub("", ln).strip())) for ln in text.splitlines()]
    return "\n".join(ln for ln in lines if ln)


def pages(numbers: list[int]) -> str:
    """``[3, 4, 5, 9]`` -> "Pages 3 to 5 and 9"."""
    runs: list[list[int]] = []
    for n in numbers:
        if runs and n == runs[-1][1] + 1:
            runs[-1][1] = n
        else:
            runs.append([n, n])
    words = [str(a) if a == b else f"{a} to {b}" for a, b in runs]
    if len(words) > 6:
        return f"{len(numbers)} pages"
    text = words[0] if len(words) == 1 else ", ".join(words[:-1]) + " and " + words[-1]
    return ("Page " if len(numbers) == 1 else "Pages ") + text


# Word: read from the document's XML, because the text of tracked insertions and content controls (forms and
# templates) is not in python-docx's paragraphs.
W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
MC = "{http://schemas.openxmlformats.org/markup-compatibility/2006}"


def xml(book: zipfile.ZipFile, name: str):
    from defusedxml.ElementTree import fromstring

    info = book.getinfo(name)
    if info.file_size > MAX_XML:
        raise Refused("heavy")
    return fromstring(book.read(info))


def run_text(el) -> str:
    out: list[str] = []
    for child in el:
        if child.tag == W + "t":
            out.append(child.text or "")
        elif child.tag in (W + "tab", W + "br", W + "cr"):
            out.append(" ")
        elif child.tag in (W + "del", W + "moveFrom", W + "instrText", MC + "Fallback", W + "tbl"):
            continue  # deleted text, field codes, and the second copy of a text box
        else:
            out.append(run_text(child))
    return "".join(out)


def blocks(el):
    """Paragraphs and tables in order, also inside content controls."""
    for child in el:
        if child.tag in (W + "p", W + "tbl"):
            yield child
        elif child.tag in (W + "sdt", W + "sdtContent", W + "ins", W + "moveTo", W + "customXml"):
            yield from blocks(child)


def read_docx(book: zipfile.ZipFile, parts: Parts) -> None:
    names = set(book.namelist())
    headings: dict[str, bool] = {}
    if "word/styles.xml" in names:
        for style in xml(book, "word/styles.xml").iter(W + "style"):
            name = style.find(W + "name")
            title = (name.get(W + "val") or "").casefold() if name is not None else ""
            headings[style.get(W + "styleId") or ""] = title.startswith(("heading", "title"))
    for name in sorted(n for n in names if re.fullmatch(r"word/header\d*\.xml", n))[:3]:
        text = "\n".join(t for p in xml(book, name).iter(W + "p") if (t := clean(run_text(p))))
        if text and not any(i["text"] == text for i in parts.items):
            parts.add("Page header", text)
    lines: list[str] = []
    place, start, last, para, tables = "", 1, 1, 0, 0

    def flush() -> bool:
        nonlocal lines
        if not lines:
            return True
        at = f"Under “{place}”" if place else f"Paragraphs {start} to {last}" if last > start else f"Paragraph {start}"
        body, lines = "\n".join(lines), []
        return parts.add(at, body)

    body = xml(book, "word/document.xml").find(W + "body")
    for block in blocks(body) if body is not None else ():
        if parts.full():
            parts.partial = True
            break
        if block.tag == W + "tbl":
            flush()
            tables += 1
            rows = []
            for n, tr in enumerate(block.iter(W + "tr"), 1):
                cells = [clean(" ".join(run_text(p) for p in tc.iter(W + "p")))[:MAX_CELL] for tc in tr.iter(W + "tc")]
                rows.append((n, trimmed(cells[:MAX_COLUMNS])))
            table(parts, rows, f"Table {tables}, ")
            start = para + 1
            continue
        text = clean(run_text(block))
        if not text:
            continue
        para += 1
        props = block.find(W + "pPr")
        style = props.find(W + "pStyle") if props is not None else None
        if style is not None and headings.get(style.get(W + "val") or ""):
            flush()
            place, start = text[:80], para
        elif props is not None and props.find(W + "numPr") is not None:
            text = "- " + text
        if lines and sum(len(x) + 1 for x in lines) + len(text) > PART_CHARS:
            flush()
            start = para
        lines.append(text)
        last = para
    flush()


def read_xlsx(data: bytes, book: zipfile.ZipFile, parts: Parts) -> None:
    from openpyxl import load_workbook

    def load(values: bool):
        try:
            return load_workbook(io.BytesIO(data), read_only=True, data_only=values, keep_links=False)
        except (KeyError, ValueError, TypeError, AttributeError, IndexError, SyntaxError, zipfile.BadZipFile):
            raise Refused("damaged") from None

    values = load(True)
    # A formula saved without its result (common in exports) reads as empty; the second copy tells the two apart.
    formulas = (
        load(False)
        if any(b"<f" in book.read(n) for n in book.namelist() if n.startswith("xl/worksheets/sheet"))
        else None
    )
    uncalculated = 0
    sheets = sorted(values.worksheets, key=lambda s: s.sheet_state != "visible")
    for sheet in sheets:
        if parts.full():
            parts.partial = True
            break
        sheet.reset_dimensions()  # exports often state a wrong size, which would cut the rows short
        other = None
        if formulas is not None:
            other = formulas[sheet.title]
            other.reset_dimensions()

        def rows(sheet=sheet, other=other):
            nonlocal uncalculated
            pairs = (
                zip(sheet.iter_rows(), other.iter_rows(), strict=False)
                if other is not None
                else ((r, ()) for r in sheet.iter_rows())
            )
            for n, (cells, raw) in enumerate(pairs, 1):
                out = [cell_text(c) for c in cells[:MAX_COLUMNS]]
                for i, c in enumerate(raw[: len(out)]):
                    if not out[i] and getattr(c, "data_type", None) == "f":
                        out[i] = "(formula, no saved result)"
                        uncalculated += 1
                yield n, trimmed(out)

        name = clean(sheet.title) + ("" if sheet.sheet_state == "visible" else " (hidden sheet)")
        table(parts, rows(), f"{name}, ", totals=True)
    if uncalculated:
        parts.notes.append(
            "Some cells hold formulas with no saved result. Open it in Excel, save it and attach it again to read them."
        )


def cell_text(cell) -> str:
    v = cell.value
    if v is None:
        return ""
    if isinstance(v, bool):
        return "TRUE" if v else "FALSE"
    if isinstance(v, datetime):
        return v.date().isoformat() if v.time() == clock(0) else v.strftime("%Y-%m-%d %H:%M")
    if isinstance(v, date | clock):
        return v.isoformat()
    if isinstance(v, int | float):
        return shown_number(v, getattr(cell, "number_format", "") or "")
    return clean(v)[:MAX_CELL]


FORMAT_WORD = re.compile(r'\[\$([^\]\-]{1,6})[^\]]*\]|"([^"]{1,8})"|([$€£¥₹₨])')


def shown_number(value: float, fmt: str) -> str:
    """A number much as the sheet shows it: percentages, thousands separators, the currency or unit of its format."""
    if value != value or value in (float("inf"), float("-inf")):
        return ""
    first = re.sub(r"_.|\\|\*.", "", fmt.split(";")[0])
    bare = FORMAT_WORD.sub("", first)
    percent = "%" in bare
    n = value * 100 if percent else value
    if float(n).is_integer() and abs(n) < 1e15:
        text = f"{int(n):,}" if "," in bare else str(int(n))
    else:
        text = f"{round(n, 6):,.10g}" if "," in bare and abs(n) < 1e9 else f"{n:.12g}"
    if percent:
        text += "%"
    unit = FORMAT_WORD.search(first)
    word = clean(next((g for g in unit.groups() if g), "")) if unit else ""
    if word and any(ch.isalpha() or ch in "$€£¥₹₨" for ch in word):
        digit = re.search(r"[0#?]", first)
        before = digit is None or unit.start() < digit.start()
        text = (word + (" " if word.isalpha() and len(word) > 1 else "") + text) if before else f"{text} {word}"
    return text


def read_pptx(data: bytes, parts: Parts) -> None:
    from pptx import Presentation
    from pptx.exc import PythonPptxError

    try:
        slides = list(Presentation(io.BytesIO(data)).slides)
    except (PythonPptxError, KeyError, ValueError, AttributeError, SyntaxError):
        raise Refused("damaged") from None
    for n, slide in enumerate(slides, 1):
        if parts.full():
            parts.partial = True
            break
        at = f"Slide {n}" + (" (hidden)" if slide.element.get("show") == "0" else "")
        title = slide.shapes.title
        lines = [clean(title.text_frame.text)] if title is not None and title.has_text_frame else []
        for shape in sorted(flat(slide.shapes), key=lambda s: ((s.top or 0) // 200_000, s.left or 0)):
            if title is not None and shape.shape_id == title.shape_id:
                continue
            if getattr(shape, "has_table", False):
                lines += [" | ".join(clean(c.text)[:MAX_CELL] for c in row.cells) for row in shape.table.rows]
            elif getattr(shape, "has_chart", False):
                lines += chart_lines(shape.chart)
            elif shape.has_text_frame:
                lines += [clean(p.text) for p in shape.text_frame.paragraphs]
        if slide.has_notes_slide and slide.notes_slide.notes_text_frame is not None:
            notes = clean(slide.notes_slide.notes_text_frame.text)
            lines += [f"Speaker notes: {notes}"] if notes else []
        text = "\n".join(x for x in lines if x)
        if text and not parts.add(at, text):
            break


def flat(shapes):
    for shape in shapes:
        if hasattr(shape, "shapes"):
            yield from flat(shape.shapes)
        else:
            yield shape


def chart_lines(chart) -> list[str]:
    try:
        out = []
        for plot in chart.plots:
            names = [clean(c) for c in plot.categories]
            for series in plot.series:
                pairs = [f"{k} {v:g}" for k, v in zip(names, series.values, strict=False) if v is not None][:60]
                out.append(f"Chart, {clean(series.name) or 'values'}: " + "; ".join(pairs))
        return out
    except Exception:  # noqa: BLE001  a chart that cannot be read does not stop the slide
        return []


# --- pictures ------------------------------------------------------------------------------------------------


def seen(data: bytes) -> str:
    """The picture as a JPEG data URL: upright, on white, at most ``MAX_SIDE`` across, nothing but the pixels."""
    from PIL import Image, ImageOps

    Image.MAX_IMAGE_PIXELS = MAX_PIXELS
    try:
        with Image.open(io.BytesIO(data), formats=("PNG", "JPEG", "WEBP")) as opened_image:
            if opened_image.width * opened_image.height > MAX_PIXELS:
                raise Refused("heavy")
            opened_image.draft("RGB", (MAX_SIDE, MAX_SIDE))
            picture = ImageOps.exif_transpose(opened_image).convert("RGBA")
    except Image.DecompressionBombError:
        raise Refused("heavy") from None
    except (OSError, ValueError, SyntaxError):
        raise Refused("damaged") from None
    picture.thumbnail((MAX_SIDE, MAX_SIDE))
    flat_white = Image.new("RGB", picture.size, "white")
    flat_white.paste(picture, mask=picture.getchannel("A"))
    out = io.BytesIO()
    flat_white.save(out, "JPEG", quality=85)
    return "data:image/jpeg;base64," + base64.b64encode(out.getvalue()).decode("ascii")


# --- which kind, and is it safe -----------------------------------------------------------------------------

OLD_OFFICE = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"
PICTURES = (b"\x89PNG", b"\xff\xd8\xff", b"GIF8", b"II*\x00", b"MM\x00*")


def opened(data: bytes) -> zipfile.ZipFile:
    """The Office file's zip, after the checks that make it safe to read."""
    try:
        book = zipfile.ZipFile(io.BytesIO(data))
        entries = book.infolist()
    except (zipfile.BadZipFile, ValueError, NotImplementedError):
        raise Refused("damaged") from None
    size = sum(e.file_size for e in entries)
    if len(entries) > MAX_ENTRIES or size > MAX_UNZIPPED or size > 200 * max(len(data), 50_000):
        raise Refused("bomb")
    if any(e.flag_bits & 1 for e in entries):
        raise Refused("password")
    names = [e.filename for e in entries]
    if len(set(names)) != len(names) or any(n.startswith("/") or ".." in n.split("/") for n in names):
        raise Refused("damaged")
    if any(n.casefold().endswith("vbaproject.bin") for n in names):
        raise Refused("macros")
    return book


def ending(name: str) -> str:
    """The name's ending, lower case, or "" without one ("Notes v1.2 final" has none)."""
    found = re.search(r"\.((?=[^.\s]*[^\W\d])[^.\s]+)$", name.rstrip(". "))
    return found[1].casefold() if found else ""


def read(name: str, data: bytes, seconds: float) -> dict:
    """By content, but only under a name we read: content that has words of its own (a picture, macros, an old
    Office file) says them first."""
    parts, lower = Parts(seconds), name.casefold()
    pdf = b"%PDF-" in data[:1024]
    if not pdf and (data[:8] == b"\x89PNG\r\n\x1a\n" or data[:3] == b"\xff\xd8\xff" or data[8:12] == b"WEBP"):
        return {"kind": "image", "parts": [], "partial": False, "note": None, "image": seen(data)}
    if not pdf and data[:8] == OLD_OFFICE:
        # A password turns a .docx or .xlsx into this older container too.
        raise Refused("password" if lower.endswith(("x", "m")) else "old")
    if not pdf and (data[:4].startswith(PICTURES) or data[8:12] in (b"WEBP", b"heic", b"mif1")):
        raise Refused("picture")
    book = opened(data) if not pdf and data[:4] == b"PK\x03\x04" else None
    if ending(name) not in ENDINGS:
        raise Refused("type")
    if pdf:
        kind = "pdf"
        read_pdf(data, parts)
    elif book:
        names = set(book.namelist())
        if "word/document.xml" in names:
            kind = "docx"
            read_docx(book, parts)
        elif "xl/workbook.xml" in names:
            kind = "xlsx"
            read_xlsx(data, book, parts)
        elif "ppt/presentation.xml" in names:
            kind = "pptx"
            read_pptx(data, parts)
        else:
            raise Refused("type")
    elif lower.endswith((".csv", ".tsv")):
        kind = "csv"
        read_csv(data, parts)
    else:
        kind = "txt"
        read_text(data, parts)
    if not parts.items:
        raise Refused("no_text")
    if parts.partial and kind != "pdf":
        places = [p["at"] for p in parts.items if not p["at"].casefold().endswith("totals")]
        parts.notes.insert(
            0, f"This is a long file. I read it up to {end_of(places[-1], kind)}." if places else "This is a long file."
        )
    return {"kind": kind, "parts": parts.items, "partial": parts.partial, "note": " ".join(parts.notes) or None}


def end_of(place: str, kind: str) -> str:
    """ "Orders, rows 1832 to 1853" -> "Orders, row 1853"; "Slide 40" -> "slide 40"."""
    place = re.sub(r"(row|line|paragraph)s \d+ to (\d+)$", r"\1 \2", place, flags=re.I)
    return place if kind == "xlsx" else place[:1].lower() + place[1:]


def limit(seconds: float) -> None:
    try:
        import resource
    except ImportError:  # Windows
        return
    for what, value in (
        (resource.RLIMIT_AS, MEMORY),
        (resource.RLIMIT_CPU, int(seconds) + 5),
        (resource.RLIMIT_FSIZE, 0),
        (resource.RLIMIT_NOFILE, 64),
        (resource.RLIMIT_CORE, 0),
    ):
        try:
            resource.setrlimit(what, (value, value))
        except (ValueError, OSError):  # macOS refuses some of them
            pass


def main() -> None:
    job = json.loads(sys.argv[1])
    sys.path[:] = job["path"]
    limit(job["seconds"])
    try:
        out = read(job["name"], sys.stdin.buffer.read(), job["seconds"])
    except Refused as exc:
        out = {"error": str(exc)}
    except (MemoryError, RecursionError):
        out = {"error": "heavy"}
    except Exception:  # noqa: BLE001  whatever a hostile or broken file causes is "damaged"
        out = {"error": "damaged"}
    sys.stdout.buffer.write(json.dumps(out, ensure_ascii=False).encode("utf-8", "replace"))


if __name__ == "__main__":
    main()
