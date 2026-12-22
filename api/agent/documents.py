"""A person's documents: make, refresh, rename, list, load and delete.

A document is a kind, a title, a note and up to ``KEEP_VERSIONS`` frozen snapshots
(``api/agent/snapshot.py``). Files are drawn from a snapshot when someone downloads one, never stored.
Everything is private to the person: row-level security checks the workspace and the user, so ``conn``
must carry both. Any member may make documents; none of this changes a risk, a source or a supplier.

The worker imports this too (scheduled reports): no web framework and no file libraries here.
"""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

from psycopg.types.json import Jsonb

from api.agent import snapshot as snap
from api.core import serialize as ser
from api.core.errors import Problem, invalid, not_found

MAX_DOCUMENTS = 200  # a person, in one workspace
KEEP_VERSIONS = 50  # of one document; the oldest go first
TITLE_CHARS, NOTE_CHARS, SUMMARY_CHARS = 120, 1000, 300


def create(conn, who, kind: str, *, title: str | None = None, note: str = "", origin: str = "form",
           timezone: str | None = "UTC", now: datetime | None = None) -> dict:  # fmt: skip
    """A new document from today's data: the ``AgentDocument`` JSON."""
    if kind not in snap.KINDS:
        raise invalid([{"field": "/kind", "message": "choose one of the document kinds"}])
    made = conn.execute("SELECT count(*) AS n FROM biz.agent_documents").fetchone()["n"]
    if made >= MAX_DOCUMENTS:
        raise Problem(422, "validation_failed", f"You have {MAX_DOCUMENTS} documents, the most you can keep. Delete one first.")
    title = _title(title) or snap.KINDS[kind].title
    data = _build(conn, who, kind, title=title, note=_note(note), timezone=timezone, now=now)
    row = conn.execute(
        "INSERT INTO biz.agent_documents (workspace_id, user_id, kind, title, note, summary, origin, as_of)"
        " VALUES (%s, %s, %s, %s, %s, %s, %s, %s) RETURNING *",
        (who.workspace_id, who.user_id, kind, title, data["note"], _summary(data), origin, data["as_of"]),
    ).fetchone()
    _keep(conn, who, row, data)
    log(conn, who, "agent.document_made", row, {"kind": kind, "origin": origin})
    return as_json(row)


def refresh(conn, who, document_id: UUID, *, now: datetime | None = None) -> dict:
    """Add a version with today's data, under the same title and note."""
    row = _locked(conn, document_id)
    last = _snapshot(conn, document_id, row["version"])
    data = _build(conn, who, row["kind"], title=row["title"], note=row["note"], timezone=last.get("timezone"), now=now)
    return as_json(_next(conn, who, row, data))


def edit(conn, who, document_id: UUID, *, title: str | None = None, note: str | None = None) -> dict:
    """Change the title or note: a new version with the same data, so earlier files stay as they were."""
    row = _locked(conn, document_id)
    if title is not None and not _title(title):
        raise invalid([{"field": "/title", "message": "write a title"}])
    title = row["title"] if title is None else _title(title)
    note = row["note"] if note is None else _note(note)
    if (title, note) == (row["title"], row["note"]):
        return as_json(row)
    data = _snapshot(conn, document_id, row["version"]) | {"title": title, "note": note}
    return as_json(_next(conn, who, row, data))


def delete(conn, who, document_id: UUID) -> None:
    row = conn.execute("DELETE FROM biz.agent_documents WHERE id = %s RETURNING *", (document_id,)).fetchone()
    if row is None:
        raise not_found("document not found")
    log(conn, who, "agent.document_deleted", row)


def listing(conn) -> list[dict]:
    """``AgentDocument`` JSON of the person's own documents, the latest change first."""
    rows = conn.execute("SELECT * FROM biz.agent_documents ORDER BY updated_at DESC, id LIMIT %s", (MAX_DOCUMENTS,)).fetchall()
    return [as_json(r) for r in rows]


def detail(conn, document_id: UUID) -> dict:
    """``AgentDocumentDetail``: the document and its versions, newest first."""
    row = conn.execute("SELECT * FROM biz.agent_documents WHERE id = %s", (document_id,)).fetchone()
    if row is None:
        raise not_found("document not found")
    versions = conn.execute("SELECT version, as_of, created_at FROM biz.agent_document_versions WHERE document_id = %s"
                            " ORDER BY version DESC", (document_id,)).fetchall()  # fmt: skip
    return {**as_json(row), "versions": [{"version": v["version"], "as_of": ser.ts(v["as_of"]), "created_at": ser.ts(v["created_at"])}
                                         for v in versions]}  # fmt: skip


def load(conn, document_id: UUID, version: int | None = None) -> tuple[dict, dict] | None:
    """``(row, snapshot)`` of a version (default: the latest), or None when it is not the person's or
    not kept any more. The row describes that version: its title, note, summary and date."""
    row = conn.execute(
        "SELECT d.*, v.version AS of_version, v.as_of AS of_as_of, v.snapshot FROM biz.agent_documents d"
        " JOIN biz.agent_document_versions v ON v.document_id = d.id AND v.version = coalesce(%s, d.version)"
        " WHERE d.id = %s", (version, document_id),
    ).fetchone()  # fmt: skip
    if row is None:
        return None
    data = row.pop("snapshot")
    row["version"], row["as_of"] = row.pop("of_version"), row.pop("of_as_of")
    row["title"], row["note"], row["summary"] = data["title"], data["note"], _summary(data)
    return row, data


def as_json(row: dict) -> dict:
    """``AgentDocument``."""
    return {
        "id": str(row["id"]), "kind": row["kind"], "title": row["title"], "note": row["note"], "summary": row["summary"],
        "version": row["version"], "origin": row["origin"], "formats": list(snap.KINDS[row["kind"]].formats),
        "as_of": ser.ts(row["as_of"]), "created_at": ser.ts(row["created_at"]), "updated_at": ser.ts(row["updated_at"]),
    }  # fmt: skip


def log(conn, who, action: str, row: dict, details: dict | None = None) -> None:
    """An audit row: ids and counts only, never a title or a figure."""
    conn.execute(
        "INSERT INTO biz.audit_log (workspace_id, actor_type, actor_user_id, action, target_type, target_id, details)"
        " VALUES (%s, 'user', %s, %s, 'agent_document', %s, %s)",
        (who.workspace_id, who.user_id, action, str(row["id"]), Jsonb({"version": row["version"], **(details or {})})),
    )


# --- inside -----------------------------------------------------------------------------------------------


def _title(value: str | None) -> str:
    return " ".join((value or "").split())[:TITLE_CHARS].strip()


def _note(value: str | None) -> str:
    return (value or "").strip()[:NOTE_CHARS]


def _summary(data: dict) -> str:
    return snap.summary(data)[:SUMMARY_CHARS]


def _build(conn, who, kind: str, *, title: str, note: str, timezone: str | None, now: datetime | None) -> dict:
    person = conn.execute("SELECT coalesce(nullif(btrim(display_name), ''), email) AS name FROM biz.users WHERE id = %s",
                          (who.user_id,)).fetchone()  # fmt: skip
    return snap.build(conn, who.workspace_id, kind, title=title, note=note, prepared_by=person["name"] if person else "",
                      timezone=timezone, now=now or datetime.now(UTC))  # fmt: skip


def _locked(conn, document_id: UUID) -> dict:
    """The document, locked so that two changes at once make two versions, one after the other."""
    row = conn.execute("SELECT * FROM biz.agent_documents WHERE id = %s FOR UPDATE", (document_id,)).fetchone()
    if row is None:
        raise not_found("document not found")
    return row


def _snapshot(conn, document_id: UUID, version: int) -> dict:
    return conn.execute("SELECT snapshot FROM biz.agent_document_versions WHERE document_id = %s AND version = %s",
                        (document_id, version)).fetchone()["snapshot"]  # fmt: skip


def _next(conn, who, row: dict, data: dict) -> dict:
    row = conn.execute(
        "UPDATE biz.agent_documents SET title = %s, note = %s, summary = %s, as_of = %s, version = version + 1,"
        " updated_at = clock_timestamp() WHERE id = %s RETURNING *",
        (data["title"], data["note"], _summary(data), data["as_of"], row["id"]),
    ).fetchone()
    _keep(conn, who, row, data)
    conn.execute("DELETE FROM biz.agent_document_versions WHERE document_id = %s AND version <= %s",
                 (row["id"], row["version"] - KEEP_VERSIONS))  # fmt: skip
    return row


def _keep(conn, who, row: dict, data: dict) -> None:
    conn.execute(
        "INSERT INTO biz.agent_document_versions (workspace_id, user_id, document_id, version, snapshot, as_of)"
        " VALUES (%s, %s, %s, %s, %s, %s)",
        (who.workspace_id, who.user_id, row["id"], row["version"], Jsonb(data), data["as_of"]),
    )
