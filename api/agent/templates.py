"""Templates: a document's kind, parts and own-words texts under a name, without its data. A template is its
maker's own, or shared with the workspace; a few are built in. Making a document from one draws today's data."""

from __future__ import annotations

from datetime import datetime
from typing import NamedTuple
from uuid import UUID

from psycopg import errors
from psycopg.types.json import Jsonb

from api.agent import documents, shape
from api.agent import snapshot as snap
from api.core.errors import Problem, invalid, not_found

MAX_TEMPLATES = 50
NAME_CHARS = 80


class Builtin(NamedTuple):
    name: str
    kind: str
    parts: list[dict]


def _p(*types: str, **set_: dict) -> list[dict]:
    return [{"type": t, **set_.get(t, {})} for t in types]


BUILTIN: dict[str, Builtin] = {
    "board-pack": Builtin("Monthly board pack", "board_deck",
                          _p("cover", "stand", "changes", "top_risks", "map", "spend", "compare", "actions", "tasks", "about", "evidence")),
    "supplier-review": Builtin("Supplier review", "supplier_report",
                               _p("stand", "compare", "suppliers", "reaches", "spend", "about")),
    "one-page-status": Builtin("One-page status", "executive_brief",
                               _p("stand", "top_risks", "tasks", "about", top_risks={"rows": 3, "detail": "short"}, tasks={"rows": 5})),
}  # fmt: skip


def _named(kind: str, parts: list[dict]) -> list[str]:
    return [p.get("title") or shape.name_of(kind, p) for p in parts]


def _json(key: str, name: str, kind: str, parts: list[dict], *, shared: bool, mine: bool, builtin: bool) -> dict:
    """``AgentTemplate``."""
    return {"id": key, "name": name, "kind": kind, "parts": _named(kind, parts), "shared": shared, "mine": mine, "builtin": builtin}


def _row_json(row: dict, who) -> dict:
    return _json(str(row["id"]), row["name"], row["kind"], row["parts"], shared=row["shared"], mine=row["user_id"] == who.user_id, builtin=False)


def listing(conn, who) -> list[dict]:
    """Own first, then the team's, then the built-in ones."""
    rows = conn.execute("SELECT * FROM biz.agent_templates ORDER BY (user_id = %s) DESC, lower(name), id", (who.user_id,)).fetchall()
    return [_row_json(r, who) for r in rows] + [
        _json(key, b.name, b.kind, b.parts, shared=True, mine=False, builtin=True) for key, b in BUILTIN.items()]


def find(conn, who, ref: str) -> tuple[dict, list[dict]]:
    """``(AgentTemplate, parts)`` for an id, or a built-in's key. Another person's private one is not found."""
    if ref in BUILTIN:
        b = BUILTIN[ref]
        return _json(ref, b.name, b.kind, b.parts, shared=True, mine=False, builtin=True), b.parts
    try:
        key = UUID(str(ref))
    except ValueError:
        raise not_found("template not found") from None
    row = conn.execute("SELECT * FROM biz.agent_templates WHERE id = %s", (key,)).fetchone()
    if row is None:
        raise not_found("template not found")
    return _row_json(row, who), row["parts"]


def by_name(conn, who, name: str) -> list[dict]:
    """The templates a person means by ``name``: the exact name, else those that hold the words. Their own come first."""
    said = " ".join(str(name).casefold().removeprefix("the ").removesuffix(" template").split())
    every = listing(conn, who)
    exact = [t for t in every if t["name"].casefold() == said]
    if exact:
        return exact[:1]
    return [t for t in every if said and said in t["name"].casefold()]


def _name(value: str) -> str:
    name = " ".join(str(value or "").split())[:NAME_CHARS].strip()
    if not name:
        raise invalid([{"field": "/name", "message": "write a name"}])
    return name


def _taken(name: str) -> Problem:
    return Problem(422, "validation_failed", f"You already have a template called “{name}”.")


def save(conn, who, document_id: UUID, name: str, *, shared: bool = False) -> dict:
    name = _name(name)
    found = documents.load(conn, document_id)
    if found is None:
        raise not_found("document not found")
    row, data = found
    if row["kind"] == "research_report":
        raise Problem(422, "validation_failed", "A research report is written fresh each time, so it cannot be a template.")
    made = conn.execute("SELECT count(*) AS n FROM biz.agent_templates WHERE user_id = %s", (who.user_id,)).fetchone()["n"]
    if made >= MAX_TEMPLATES:
        raise Problem(422, "validation_failed", f"You have {MAX_TEMPLATES} templates, the most you can keep. Delete one first.")
    if name.casefold() in {b.name.casefold() for b in BUILTIN.values()}:
        raise _taken(name)
    try:
        with conn.transaction():
            kept = conn.execute(
                "INSERT INTO biz.agent_templates (workspace_id, user_id, name, kind, shared, parts)"
                " VALUES (%s, %s, %s, %s, %s, %s) RETURNING *",
                (who.workspace_id, who.user_id, name, row["kind"], shared, Jsonb(shape.template_of(data))),
            ).fetchone()
    except errors.UniqueViolation:
        raise _taken(name) from None
    documents.log(conn, who, "agent.template_saved", row, {"shared": shared})
    return _row_json(kept, who)


def _own(conn, who, ref: str) -> dict:
    found, _ = find(conn, who, ref)
    if not found["mine"]:  # built-in, or somebody else's shared one
        raise not_found("template not found")
    return found


def update(conn, who, ref: str, *, name: str | None = None, shared: bool | None = None) -> dict:
    was = _own(conn, who, ref)
    name = was["name"] if name is None else _name(name)
    try:
        with conn.transaction():
            row = conn.execute(
                "UPDATE biz.agent_templates SET name = %s, shared = %s, updated_at = now() WHERE id = %s RETURNING *",
                (name, was["shared"] if shared is None else shared, was["id"]),
            ).fetchone()
    except errors.UniqueViolation:
        raise _taken(name) from None
    return _row_json(row, who)


def delete(conn, who, ref: str) -> str:
    was = _own(conn, who, ref)
    conn.execute("DELETE FROM biz.agent_templates WHERE id = %s", (was["id"],))
    return was["name"]


def prepare(conn, who, ref: str, *, title: str | None = None, timezone: str | None = "UTC", now: datetime | None = None) -> dict:
    """The snapshot a document made from a template would start with."""
    found, parts = find(conn, who, ref)
    kind = found["kind"]
    if kind not in snap.KINDS:
        raise not_found("template not found")
    data = documents.prepare(conn, who, kind, title=title or found["name"], timezone=timezone, now=now)
    data["shape"] = shape.from_template(kind, parts)
    return data
