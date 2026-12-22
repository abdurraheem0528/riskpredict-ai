"""An email to a supplier, ready to copy or open in the person's own mail app. The app never sends it.

A draft is a document (``api/agent/documents.py``): every rewrite or edit is a new version, so "undo that" works.
Its words are kept in the snapshot's ``about``; the model writes them (``kit_interactive.draft_email``, which checks
that every number and date has a source and that no other supplier is named) or the person does. The address comes
from the supplier's own row, else from the person's last email to that supplier, else it stays empty and is said.

Only stored rows here: no web framework and no file libraries at import.
"""

from __future__ import annotations

import io
import re
from urllib.parse import quote

from api.core import serialize as ser
from api.core.errors import Problem

KIND = "supplier_email"
PURPOSES = {"delivery": "confirm a delivery", "event": "ask how an event affects them", "certificate": "ask for a certificate",
            "second_plant": "ask about a second plant", "change": "tell them of a change", "other": "something else"}  # fmt: skip
SUBJECT_CHARS, BODY_CHARS, ADDRESS_CHARS = 200, 6000, 254
MAILTO_CHARS = 1900  # longer links are cut by some mail apps and browsers
_EMAIL = re.compile(r"[A-Za-z0-9._%+'-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,24}")
_RIGHT_TO_LEFT = re.compile("[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]")


def _no(why: str, field: str = "/about") -> Problem:
    return Problem(422, "validation_failed", why, errors=[{"field": field, "message": why}])


def line(text: str | None, limit: int) -> str:
    return " ".join(str(text or "").split())[:limit].strip()


def text_of(body: str | None) -> str:
    """A body as it was written: its own lines and paragraphs, without control characters."""
    out = "".join(c for c in str(body or "").replace("\r\n", "\n").replace("\r", "\n") if c >= " " or c in "\n\t")
    return re.sub(r"\n{3,}", "\n\n", out).strip()[:BODY_CHARS]


def address(value: str | None) -> str:
    """An email address as typed, or nothing. Anything else is refused, so a link can hold nothing but it."""
    out = line(value, ADDRESS_CHARS)
    if out and not _EMAIL.fullmatch(out):
        raise _no("Write one email address, such as name@company.com.", "/to")
    return out


def check_about(about: dict | None) -> dict:
    about = dict(about or {})
    if not about.get("supplier_id"):
        raise _no("An email is to a supplier. Ask for one by name, such as “email Formosa about the delivery”.")
    subject, body = line(about.get("subject"), SUBJECT_CHARS), text_of(about.get("body"))
    if not subject or not body:
        raise _no("An email needs a subject and some words.", "/body")
    out = {"supplier_id": str(about["supplier_id"]), "purpose": about.get("purpose") if about.get("purpose") in PURPOSES else "other",
           "language": line(about.get("language"), 40) or "English", "subject": subject, "body": body}  # fmt: skip
    if about.get("to") is not None:  # typed by the person; empty means they cleared it
        out["to"] = address(about["to"])
    return out


def supplier(conn, supplier_id: str) -> dict:
    row = conn.execute("SELECT id, name, city, countries, address, attrs FROM biz.entities WHERE id = %s AND kind = 'supplier'",
                       (supplier_id,)).fetchone()  # fmt: skip
    if row is None:
        raise _no("That supplier is not in your data any more.")
    return row


def on_file(row: dict) -> str | None:
    """The email address on the supplier's own row: a field kept as an email, else one written in the address."""
    attrs = row["attrs"] if isinstance(row["attrs"], dict) else {}
    held = [str(v) for k, v in attrs.items() if "email" in k.lower().replace("-", "") and v]
    for value in [*held, row.get("address") or ""]:
        if found := _EMAIL.search(value):
            return found[0]
    return None


def last_used(conn, supplier_id: str) -> str | None:
    """The address in this person's last draft to this supplier (their documents only: row-level security)."""
    row = conn.execute(
        "SELECT v.snapshot -> 'about' ->> 'to' AS address FROM biz.agent_documents d JOIN biz.agent_document_versions v"
        " ON v.document_id = d.id AND v.version = d.version WHERE d.kind = %s AND v.snapshot -> 'about' ->> 'supplier_id' = %s"
        " AND coalesce(v.snapshot -> 'about' ->> 'to', '') <> '' ORDER BY d.updated_at DESC LIMIT 1", (KIND, str(supplier_id)),
    ).fetchone()  # fmt: skip
    return row["address"] if row else None


def build(conn, snap: dict, about: dict | None) -> None:
    about = check_about(about)
    row = supplier(conn, about["supplier_id"])
    found, source = on_file(row), "row"
    if found is None:
        found, source = last_used(conn, about["supplier_id"]), "last"
    to = about["to"] if "to" in about else found or ""
    if "to" in about:
        source = "typed" if to != found else source
    snap["about"] = about
    snap["email"] = {"to": to, "to_name": row["name"], "from": source if to else None,
                     "subject": about["subject"], "body": about["body"], "language": about["language"]}  # fmt: skip
    snap["more"] = {}


def title_for(name: str) -> str:
    return f"Email to {name}"[:120]


def summary(snap: dict) -> str:
    email = snap["email"]
    return f"To {email['to_name']}: {email['subject']}"


# --- what the person gets -----------------------------------------------------------------------------------------------


def mailto(to: str, subject: str, body: str) -> tuple[str, bool]:
    """``(link, cut)``: a mail link with everything filled in, its body cut after a whole paragraph or sentence when
    it would be too long for a link."""

    def link(words: str) -> str:
        crlf = words.replace("\n", "\r\n")
        return f"mailto:{quote(to, safe='@')}?subject={quote(subject, safe='')}&body={quote(crlf, safe='')}"

    full = link(body)
    if len(full) <= MAILTO_CHARS:
        return full, False
    ends = [m.start() for m in re.finditer(r"\n\s*\n|(?<=[.!?。？！؟])\s+|\n", body)]
    fits = [e for e in ends if len(link(body[:e].rstrip())) <= MAILTO_CHARS]
    if fits:
        return link(body[: fits[-1]].rstrip()), True
    # One endless sentence: after the last whole word that fits, else the last whole letter.
    words = body
    while words and len(link(words)) > MAILTO_CHARS:
        words = words[: max(0, len(words) - 20)]
    return link(words.rsplit(" ", 1)[0] if " " in words else words), True


def screen(snap: dict) -> dict:
    email = snap["email"]
    link, cut = mailto(email["to"], email["subject"], email["body"])
    return {
        "to": email["to"], "to_name": email["to_name"], "subject": email["subject"], "body": email["body"],
        "language": email["language"], "mailto": link, "cut": cut,
        "note": None if email["to"] else f"No address on file for {email['to_name']}",
        "address_from": {"row": "From the supplier list", "last": "From your last email to them",
                         "typed": None}.get(email.get("from") or "typed"),
    }  # fmt: skip


def docx(snap: dict) -> bytes:
    """The draft as a Word file: To, Subject and the words, right to left for a language written so."""
    from docx import Document
    from docx.oxml.ns import qn
    from docx.shared import Pt

    from api.agent.render.paint import office

    email = snap["email"]
    doc = Document()
    doc.core_properties.title = office(snap["title"])
    doc.core_properties.author = office(snap.get("prepared_by") or snap["company"])
    doc.styles["Normal"].font.name, doc.styles["Normal"].font.size = "Arial", Pt(11)

    def add(words: str, *, bold: bool = False):
        paragraph = doc.add_paragraph()
        run = paragraph.add_run(office(words))
        run.bold = bold
        if _RIGHT_TO_LEFT.search(words):
            paragraph._p.get_or_add_pPr().append(paragraph._p.makeelement(qn("w:bidi"), {}))
            run._r.get_or_add_rPr().append(run._r.makeelement(qn("w:rtl"), {}))
        return paragraph

    add(f"To: {email['to'] or email['to_name']}")
    add(f"Subject: {email['subject']}", bold=True)
    for paragraph in email["body"].split("\n"):
        add(paragraph)
    out = io.BytesIO()
    doc.save(out)
    return out.getvalue()


def place(row: dict) -> str | None:
    return ser.entity_place(row)
