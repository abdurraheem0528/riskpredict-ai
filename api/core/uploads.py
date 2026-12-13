"""Uploaded files (migration 080): spreadsheets read here, invoices and purchase orders read by
a vision model and checked by a person, both kept as a grid of text cells.

* A spreadsheet (CSV or Excel ``.xlsx``) is parsed in the request with the standard library
  (``csv``, ``zipfile`` and ``xml.etree``); the file itself is not kept.
* Documents (PDF pages the browser turned into images, or photos) go to the vision model a
  few pages at a time (``read_documents``). The person sees and can correct what it read, then
  ``documents_grid`` turns the documents into one row per supplier: spend from its invoices,
  its next delivery from its purchase orders. Only that grid is stored.

Nothing here logs a cell, a page or a reply.
"""

from __future__ import annotations

import base64
import binascii
import csv
import io
import logging
import re
import unicodedata
import zipfile
from collections import Counter
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any
from xml.etree import ElementTree

from api.core import groq
from api.core.config import Settings
from api.core.errors import Problem, UpstreamUnavailable
from jobs import codes

log = logging.getLogger("riskpredict.uploads")

MAX_FILE_BYTES = 4 * 1024 * 1024  # Vercel takes request bodies up to 4.5 MB
MAX_ROWS = 10_000
MAX_COLUMNS = 100
MAX_CELL = 1000
MAX_UNZIPPED = 80 * 1024 * 1024  # an .xlsx this large unzipped is not a supplier list
MAX_PAGES_PER_READ = 3  # Groq's limit of images per request
MAX_IMAGE_BYTES = 1_500_000
MAX_DOCUMENTS = 60

DOCUMENT_TYPES = ("invoice", "purchase_order", "other")
DOCUMENT_HEADER = ["Supplier", "Country", "City", "What they make", "Spend", "Spend currency", "Next delivery due",
                   "Next delivery value", "Notes"]  # fmt: skip


def unreadable(detail: str, field: str = "/file") -> Problem:
    return Problem(422, "validation_failed", detail, errors=[{"field": field, "message": detail}])


# --- spreadsheets ---------------------------------------------------------------------------


def read_spreadsheet(data: bytes, file_name: str) -> list[list[str]]:
    """The file's first sheet with data, as rows of text cells (trailing blank rows and columns
    dropped). Raises a 422 ``Problem`` that says what to do when the file cannot be read."""
    if not data:
        raise unreadable("The file is empty.")
    if len(data) > MAX_FILE_BYTES:
        raise unreadable("The file is over 4 MB. Save the rows you need as a smaller file.")
    lower = file_name.casefold()
    if data[:4] == b"PK\x03\x04":
        grid = _xlsx(data)
    elif data[:8] == b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" or lower.endswith(".xls"):
        raise unreadable("This is an older Excel file (.xls). Save it as .xlsx or .csv and upload it again.")
    elif lower.endswith((".numbers", ".ods", ".pdf", ".png", ".jpg", ".jpeg")):
        raise unreadable("Upload a .csv or .xlsx file here. Invoices and purchase orders go under Documents.")
    else:
        grid = _csv(data)
    grid = _trim(grid)
    if len(grid) < 2:
        raise unreadable("The file has no rows under its header.")
    return grid


def _decode(data: bytes) -> str:
    if data[:3] == b"\xef\xbb\xbf":
        return data[3:].decode("utf-8", errors="replace")
    if data[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return data.decode("utf-16", errors="replace")
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return data.decode("cp1252", errors="replace")


def _csv(data: bytes) -> list[list[str]]:
    text = _decode(data)
    if "\x00" in text:
        raise unreadable("This file is not a spreadsheet. Upload a .csv or .xlsx file.")
    sample = text[:16_384]
    try:
        dialect: Any = csv.Sniffer().sniff(sample, delimiters=",;\t|")
    except csv.Error:
        dialect = csv.excel
    rows: list[list[str]] = []
    try:
        for row in csv.reader(io.StringIO(text, newline=""), dialect):
            rows.append([_clip(c) for c in row[:MAX_COLUMNS]])
            if len(rows) > MAX_ROWS:
                break
    except csv.Error:
        raise unreadable("The file could not be read as CSV. Open it and save it as .csv (comma separated).") from None
    return rows


def _clip(value: str) -> str:
    return value.strip()[:MAX_CELL]


def _trim(grid: list[list[str]]) -> list[list[str]]:
    while grid and not any(c.strip() for c in grid[-1]):
        grid.pop()
    width = 0
    for r in grid:
        for i in range(len(r) - 1, -1, -1):
            if r[i].strip():
                width = max(width, i + 1)
                break
    return [r[:width] + [""] * (width - len(r[:width])) for r in grid]


# Excel (.xlsx) without a library: the workbook is a zip of XML parts.
_DATE_FORMATS = {14, 15, 16, 17, 22, 27, 30, 36, 45, 46, 47, 50, 57}
_EPOCH_1900 = datetime(1899, 12, 30)
_EPOCH_1904 = datetime(1904, 1, 1)


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _xml(zf: zipfile.ZipFile, name: str) -> ElementTree.Element | None:
    try:
        raw = zf.read(name)
    except KeyError:
        return None
    if b"<!DOCTYPE" in raw[:4096] or b"<!ENTITY" in raw[:4096]:
        raise unreadable("The workbook could not be read. Save it again as .xlsx or .csv.")
    try:
        return ElementTree.fromstring(raw)
    except ElementTree.ParseError:
        raise unreadable("The workbook could not be read. Save it again as .xlsx or .csv.") from None


def _children(el: ElementTree.Element | None, name: str) -> list[ElementTree.Element]:
    return [] if el is None else [c for c in el if _local(c.tag) == name]


def _text(el: ElementTree.Element) -> str:
    return "".join(t.text or "" for t in el.iter() if _local(t.tag) == "t")


def _col_index(ref: str) -> int:
    n = 0
    for ch in ref:
        if not ch.isalpha():
            break
        n = n * 26 + (ord(ch.upper()) - 64)
    return n - 1


def _xlsx(data: bytes) -> list[list[str]]:
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        raise unreadable("The workbook could not be read. Save it again as .xlsx or .csv.") from None
    infos = zf.infolist()
    if len(infos) > 5000 or sum(i.file_size for i in infos) > MAX_UNZIPPED:
        raise unreadable("The workbook is too large to read here. Save the rows you need as .csv.")
    names = {i.filename for i in infos}
    if "xl/workbook.xml" not in names:
        raise unreadable("This file is not an Excel workbook. Upload a .csv or .xlsx file.")
    book = _xml(zf, "xl/workbook.xml")
    pr = next((c for c in book.iter() if _local(c.tag) == "workbookPr"), None) if book is not None else None
    epoch = _EPOCH_1904 if pr is not None and pr.get("date1904") in ("1", "true") else _EPOCH_1900
    rels = {}
    for r in _children(_xml(zf, "xl/_rels/workbook.xml.rels"), "Relationship"):
        target = (r.get("Target") or "").lstrip("/")
        rels[r.get("Id")] = target if target.startswith("xl/") else f"xl/{target}"
    sheets = []
    for sheet in (c for c in (book.iter() if book is not None else []) if _local(c.tag) == "sheet"):
        rid = next((v for k, v in sheet.attrib.items() if _local(k) == "id"), None)
        if rid in rels:
            sheets.append(rels[rid])
    shared = [_text(si) for si in _children(_xml(zf, "xl/sharedStrings.xml"), "si")] if "xl/sharedStrings.xml" in names else []
    dates = _date_styles(_xml(zf, "xl/styles.xml") if "xl/styles.xml" in names else None)
    for part in sheets:
        if part in names:
            grid = _sheet(_xml(zf, part), shared, dates, epoch)
            if len(_trim([list(r) for r in grid])) >= 2:
                return grid
    raise unreadable("The workbook has no sheet with rows under a header.")


def _date_styles(styles: ElementTree.Element | None) -> set[int]:
    """Indexes into cellXfs whose number format shows a date."""
    if styles is None:
        return set()
    custom = {}
    for fmt in (c for c in styles.iter() if _local(c.tag) == "numFmt"):
        code = re.sub(r'"[^"]*"|\[[^\]]*\]|\\.', "", fmt.get("formatCode") or "").casefold()
        custom[int(fmt.get("numFmtId") or 0)] = bool(re.search(r"[dy]", code)) or ("m" in code and "h" not in code and "s" not in code and "0" not in code)
    out = set()
    xfs = next((c for c in styles.iter() if _local(c.tag) == "cellXfs"), None)
    for i, xf in enumerate(_children(xfs, "xf")):
        fid = int(xf.get("numFmtId") or 0)
        if fid in _DATE_FORMATS or custom.get(fid):
            out.add(i)
    return out


def _number(raw: str) -> str:
    try:
        d = Decimal(raw)
    except InvalidOperation:
        return raw
    if d == d.to_integral_value() and abs(d) < Decimal(10) ** 15:
        return str(int(d))
    return format(d.normalize(), "f")


def _sheet(sheet: ElementTree.Element | None, shared: list[str], dates: set[int], epoch: datetime) -> list[list[str]]:
    grid: list[list[str]] = []
    data = next((c for c in sheet.iter() if _local(c.tag) == "sheetData"), None) if sheet is not None else None
    for row in _children(data, "row"):
        try:
            r = int(row.get("r") or len(grid) + 1) - 1
        except ValueError:
            r = len(grid)
        if r >= MAX_ROWS + 1:
            break
        while len(grid) <= r:
            grid.append([])
        cells = grid[r]
        for c in _children(row, "c"):
            ref = c.get("r") or ""
            col = _col_index(ref) if ref else len(cells)
            if col < 0 or col >= MAX_COLUMNS:
                continue
            kind, style = c.get("t") or "n", int(c.get("s") or 0)
            v = next((x.text or "" for x in c if _local(x.tag) == "v"), "")
            if kind == "s":
                value = shared[int(v)] if v.isdigit() and int(v) < len(shared) else ""
            elif kind == "inlineStr":
                value = "".join(_text(x) for x in c if _local(x.tag) == "is")
            elif kind == "b":
                value = "TRUE" if v == "1" else "FALSE"
            elif kind == "e":
                value = ""
            elif kind in ("str", "d"):
                value = v
            elif style in dates and v:
                try:
                    day = epoch + timedelta(days=float(v))
                    value = day.date().isoformat()
                except (ValueError, OverflowError):
                    value = v
            else:
                value = _number(v) if v else ""
            while len(cells) <= col:
                cells.append("")
            cells[col] = _clip(value)
    return grid


# --- documents --------------------------------------------------------------------------------


@dataclass(frozen=True)
class Page:
    file_name: str
    image: str  # data:image/jpeg;base64,...


_IMAGE = re.compile(r"data:image/(jpeg|png|webp);base64,([A-Za-z0-9+/=\s]+)")


def check_pages(pages: list[Page]) -> None:
    if not 1 <= len(pages) <= MAX_PAGES_PER_READ:
        raise unreadable(f"Send 1 to {MAX_PAGES_PER_READ} page images at a time.", "/pages")
    for i, p in enumerate(pages):
        m = _IMAGE.fullmatch(p.image)
        if not m:
            raise unreadable("Each page must be a JPEG, PNG or WebP image.", f"/pages/{i}/image")
        try:
            size = len(base64.b64decode(m.group(2), validate=False))
        except (binascii.Error, ValueError):
            raise unreadable("A page image could not be read.", f"/pages/{i}/image") from None
        if size > MAX_IMAGE_BYTES:
            raise unreadable("A page image is over 1.5 MB. Make it smaller and try again.", f"/pages/{i}/image")


_PROMPT = """You read business documents for a supply-chain risk platform: invoices a company \
received from its suppliers, purchase orders it sent to them, and similar papers.

The pages shown come from one uploaded file. Return a JSON object {"documents": [...]}, one \
item per distinct document on the pages (a document can run over several pages; most files \
hold one). Each item:
  "type": "invoice" | "purchase_order" | "other"
  "number": the invoice or order number as printed, or ""
  "supplier": the company that sells or supplies the goods (the seller on an invoice, the \
vendor or supplier on a purchase order), never the buyer
  "supplier_country": the supplier's country, in English, from its address, or ""
  "supplier_city": the supplier's city from its address, or ""
  "issue_date": the document date as YYYY-MM-DD, or ""
  "delivery_date": the delivery, ship or arrival date the document gives, as YYYY-MM-DD, or "" \
(an invoice's payment due date is not a delivery date)
  "items": what is supplied, in at most 12 words (for example "ceramic capacitors, PCB connectors")
  "total": the document total as a plain number without separators or symbols, or null
  "currency": the ISO 4217 code of the total (USD, EUR, ...), or ""

Copy names, numbers and dates exactly as printed; never guess one that is not on the page. \
Write dates as YYYY-MM-DD whatever their printed form. Reply with the JSON object only."""


def read_documents(settings: Settings, pages: list[Page], buyer: str) -> tuple[list[dict], str]:
    """What the documents on these pages say, as ``clean_document`` dicts, and the model used.
    Raises ``UpstreamUnavailable`` (503) when the vision model cannot answer."""
    check_pages(pages)
    model = settings.groq_vision_model
    text = (f"File: {pages[0].file_name[:200]}. {len(pages)} page image(s) follow, in order."
            + (f" The company that uploaded it (the buyer) is {buyer[:120]}." if buyer else ""))  # fmt: skip
    try:
        data = groq.vision_json(settings, model, _PROMPT, text, [p.image for p in pages])
    except groq.GroqUnavailable as exc:
        log.info("reading documents failed (%s)", exc)
        raise UpstreamUnavailable("the document reader", "Reading documents is unavailable right now. Try again in a minute.") from None
    items = data.get("documents")
    if not isinstance(items, list):
        items = [data] if data.get("supplier") else []
    docs = [clean_document(d, pages[0].file_name) for d in items[:10] if isinstance(d, dict)]
    return [d for d in docs if d["supplier"] or d["total"] is not None], model


def _s(v: Any, n: int) -> str:
    return re.sub(r"\s+", " ", v).strip()[:n] if isinstance(v, str) else ""


def _iso(v: Any) -> str:
    s = _s(v, 40)
    try:
        return date.fromisoformat(s[:10]).isoformat() if re.fullmatch(r"\d{4}-\d{2}-\d{2}", s[:10]) else ""
    except ValueError:
        return ""


def _amount(v: Any) -> float | None:
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        x = float(v)
    elif isinstance(v, str):
        s = re.sub(r"[^\d.,-]", "", v)
        if s.count(",") and s.count("."):
            s = s.replace(",", "") if s.rfind(".") > s.rfind(",") else s.replace(".", "").replace(",", ".")
        elif s.count(",") == 1 and len(s.split(",")[1]) != 3:
            s = s.replace(",", ".")
        else:
            s = s.replace(",", "")
        try:
            x = float(s)
        except ValueError:
            return None
    else:
        return None
    return round(x, 2) if 0 <= x < 1e13 else None


def clean_document(d: dict, file_name: str) -> dict:
    """A document as the API returns and takes it back: every field present, text cut short,
    dates ISO or "", the total a number or null, the currency a valid ISO 4217 code or ""."""
    kind = d.get("type") if d.get("type") in DOCUMENT_TYPES else "other"
    ccy = _s(d.get("currency"), 3).upper()
    return {
        "file_name": _s(d.get("file_name"), 200) or file_name[:200],
        "type": kind,
        "number": _s(d.get("number"), 60),
        "supplier": _s(d.get("supplier"), 200),
        "supplier_country": _s(d.get("supplier_country"), 80),
        "supplier_city": _s(d.get("supplier_city"), 80),
        "issue_date": _iso(d.get("issue_date")),
        "delivery_date": _iso(d.get("delivery_date")),
        "items": _s(d.get("items"), 160),
        "total": _amount(d.get("total")),
        "currency": ccy if codes.is_currency(ccy) else "",
    }


def _key(name: str) -> str:
    s = unicodedata.normalize("NFKD", name).casefold()
    s = re.sub(r"[^a-z0-9 ]+", " ", s)
    s = re.sub(r"\b(co|corp|corporation|inc|llc|ltd|limited|gmbh|plc|pte|pvt|sa|srl|bv|ag|kk|company)\b", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def _money(x: float) -> str:
    return f"{x:.2f}".rstrip("0").rstrip(".")


def documents_grid(documents: list[dict], today: date) -> list[list[str]]:
    """One row per supplier, header first (``DOCUMENT_HEADER``): spend is the sum of its
    invoices in their most used currency (its purchase orders when it has no invoice); the
    next delivery is its earliest purchase-order or invoice delivery date from today on, with
    that document's total."""
    groups: dict[str, list[dict]] = {}
    for d in documents:
        if d["supplier"]:
            groups.setdefault(_key(d["supplier"]) or d["supplier"].casefold(), []).append(d)
    grid = [list(DOCUMENT_HEADER)]
    for docs in groups.values():
        name = Counter(d["supplier"] for d in docs).most_common(1)[0][0]
        country = _most(d["supplier_country"] for d in docs)
        city = _most(d["supplier_city"] for d in docs)
        invoices = [d for d in docs if d["type"] == "invoice" and d["total"] is not None]
        spend_from = invoices or [d for d in docs if d["type"] == "purchase_order" and d["total"] is not None]
        ccy = _most(d["currency"] for d in spend_from)
        spend = sum(d["total"] for d in spend_from if d["currency"] == ccy)
        ahead = sorted((d for d in docs if d["delivery_date"] and d["delivery_date"] >= today.isoformat()),
                       key=lambda d: d["delivery_date"])  # fmt: skip
        nxt = ahead[0] if ahead else None
        items: list[str] = []
        for d in docs:
            for part in re.split(r"[,;]", d["items"]):
                part = part.strip()
                if part and part.casefold() not in (i.casefold() for i in items):
                    items.append(part)
        counts = Counter(d["type"] for d in docs)
        what = [f"{counts['invoice']} invoice{'s' * (counts['invoice'] != 1)}" if counts["invoice"] else "",
                f"{counts['purchase_order']} purchase order{'s' * (counts['purchase_order'] != 1)}"
                if counts["purchase_order"] else "",
                f"{counts['other']} other document{'s' * (counts['other'] != 1)}" if counts["other"] else ""]  # fmt: skip
        numbers = ", ".join(d["number"] for d in docs if d["number"])[:200]
        notes = "From " + ", ".join(w for w in what if w) + (f": {numbers}" if numbers else "")
        grid.append([
            name, country, city, ", ".join(items)[:200], _money(spend) if spend_from else "", ccy if spend_from else "",
            nxt["delivery_date"] if nxt else "",
            _money(nxt["total"]) if nxt and nxt["total"] is not None and nxt["currency"] in ("", ccy) else "",
            notes[:300],
        ])  # fmt: skip
    return grid


def _most(values: Any) -> str:
    counts = Counter(v for v in values if v)
    return counts.most_common(1)[0][0] if counts else ""
