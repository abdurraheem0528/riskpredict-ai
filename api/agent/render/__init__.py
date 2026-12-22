"""A document's snapshot as a file: PDF, Word, PowerPoint, Excel or CSV.

Drawing takes a second or two and holds no database connection: load the snapshot, end the
transaction, then call ``render``. The file libraries are imported inside the functions that use them.
"""

from __future__ import annotations

import re
import unicodedata

from api.agent.snapshot import KINDS

MIME: dict[str, str] = {
    "pdf": "application/pdf",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "csv": "text/csv; charset=utf-8",
    "png": "image/png",
}
FORMAT_NAMES = {"pdf": "PDF", "docx": "Word", "pptx": "PowerPoint", "xlsx": "Excel", "csv": "CSV", "png": "PNG"}


def formats(snapshot: dict) -> tuple[str, ...]:
    """What this document can be downloaded as, the usual one first."""
    return KINDS[snapshot["kind"]].formats


def filename(snapshot: dict, fmt: str) -> str:
    """"Board risk update - Kestrel Components - 2026-12-22.pptx": readable, and safe on every system."""
    parts = [_plain(snapshot["title"], 80), _plain(snapshot["company"], 60), snapshot["date"]]
    return " - ".join(p for p in parts if p) + f".{fmt}"


def _plain(text: str, limit: int) -> str:
    text = unicodedata.normalize("NFC", text or "")
    text = "".join(" " if unicodedata.category(c) in ("Cc", "Zl", "Zp") else c for c in text if unicodedata.category(c) != "Cf")
    text = " ".join(re.sub(r'[\\/:*?"<>|]+', " ", text).split())
    return text[:limit].strip(" .-")


def render(snapshot: dict, fmt: str) -> bytes:
    """The file. ``ValueError`` when this kind of document does not come in ``fmt``."""
    if fmt not in formats(snapshot):
        raise ValueError(f"{snapshot['kind']} is not made as {fmt}")
    if snapshot["kind"] == "risk_heatmap":
        from api.agent.render import picture

        return picture.heatmap(snapshot, fmt)
    if snapshot["kind"] == "dashboard":
        from api.agent.render import picture

        return picture.board(snapshot)
    if snapshot["kind"] == "supplier_email":
        from api.agent import emails

        return emails.docx(snapshot)
    from api.agent.render import deck, pdf, sheets, word

    if fmt == "pptx" or (fmt == "pdf" and snapshot["kind"] == "board_deck"):
        return getattr(deck, fmt)(snapshot)
    draw = {"pdf": pdf.draw, "docx": word.draw, "xlsx": sheets.xlsx, "csv": sheets.csv}[fmt]
    return draw(snapshot)


def layout(snapshot: dict) -> dict[str, tuple[int, int, str]]:
    """``{part id: (first, last, heading)}``: where each part falls, counted as the person counts it (slides in a
    deck, sections in a report, sheets in a workbook). A part with nothing to show is not in it."""
    from api.agent import shape
    if snapshot["kind"] in ("risk_heatmap", "dashboard", "supplier_email"):  # one section a part
        shown = [p for p in shape.listed(snapshot) if not p.get("off")]
        return {p["id"]: (n, n, shape.name_of(snapshot["kind"], p)) for n, p in enumerate(shown, 1)}
    from api.agent.render import deck, pages, sheets

    on = shape.medium(snapshot["kind"])
    if on == "deck":
        found = [(part, titles) for part, titles in deck.layout(snapshot)]
    elif on == "sheets":
        found = sheets.layout(snapshot)
    else:
        found = [(part, [pages.heading_of(snapshot, part, section)]) for part, section in pages.sections(snapshot)]
    out, number = {}, 0
    for part, titles in found:
        if titles:
            out[part["id"]] = (number + 1, number + len(titles), titles[0])
            number += len(titles)
    return out
