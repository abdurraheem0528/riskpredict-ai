"""A person's documents: make, refresh, rename, list, load and delete.

A document is a kind, a title, a note and up to ``KEEP_VERSIONS`` frozen snapshots
(``api/agent/snapshot.py``). Files are drawn from a snapshot when someone downloads one, never stored.
Which parts it has, in what order, is in the snapshot too (``api/agent/shape.py``); a change to them is a
new version with the same data, and every new version wears the company's look as it is now.
Everything is private to the person: row-level security checks the workspace and the user, so ``conn``
must carry both. Any member may make documents; none of this changes a risk, a source or a supplier.

The worker imports this too (scheduled reports): no web framework and no file libraries here.
"""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

from psycopg.types.json import Jsonb

from api.agent import dashboard, emails, look, plans, shape
from api.agent import snapshot as snap
from api.core import serialize as ser
from api.core.errors import Problem, invalid, not_found

MAX_DOCUMENTS = 200  # a person, in one workspace
KEEP_VERSIONS = 50  # of one document; the oldest go first
TITLE_CHARS, NOTE_CHARS, SUMMARY_CHARS = 120, 1000, 300


def create(conn, who, kind: str, *, title: str | None = None, note: str = "", origin: str = "form",
           timezone: str | None = "UTC", now: datetime | None = None, about: dict | None = None) -> dict:  # fmt: skip
    """A new document from today's data: the ``AgentDocument`` JSON."""
    return store(conn, who, prepare(conn, who, kind, title=title, note=note, timezone=timezone, now=now, about=about),
                 origin=origin)


def prepare(conn, who, kind: str, *, title: str | None = None, note: str = "", timezone: str | None = "UTC",
            now: datetime | None = None, about: dict | None = None) -> dict:  # fmt: skip
    """The snapshot a new document would start with. Its parts can be chosen before it is stored, with no
    transaction open while slides are counted."""
    if kind not in snap.KINDS:
        raise invalid([{"field": "/kind", "message": "choose one of the document kinds"}])
    _room(conn)
    data = _build(conn, who, kind, title=_title(title) or snap.KINDS[kind].title, note=_note(note), timezone=timezone, now=now,
                  about=plans.check_about(kind, about))
    if kind == "dashboard":  # the tiles that fit what it is called and the person's job
        data["shape"] = dashboard.parts_for(dashboard.pick(data["title"], getattr(who, "portal_role", None)))
    if kind == emails.KIND and not _title(title):
        data["title"] = emails.title_for(data["email"]["to_name"])
    return data


def for_export(conn, who, kind: str, *, timezone: str | None = "UTC", now: datetime | None = None) -> dict:
    """Today's data as one of the documents, to download at once: stored nowhere, so it takes none of the person's room."""
    return _build(conn, who, kind, title=snap.KINDS[kind].title, note="", timezone=timezone, now=now)


def store(conn, who, data: dict, *, origin: str) -> dict:
    _room(conn)
    row = conn.execute(
        "INSERT INTO biz.agent_documents (workspace_id, user_id, kind, title, note, summary, origin, as_of)"
        " VALUES (%s, %s, %s, %s, %s, %s, %s, %s) RETURNING *",
        (who.workspace_id, who.user_id, data["kind"], data["title"], data["note"], _summary(data), origin, data["as_of"]),
    ).fetchone()
    _keep(conn, who, row, data)
    log(conn, who, "agent.document_made", row, {"kind": data["kind"], "origin": origin})
    return as_json(row)


def refresh(conn, who, document_id: UUID, *, now: datetime | None = None) -> dict:
    """Add a version with today's data, under the same title, note and parts."""
    row = _locked(conn, document_id)
    data = _today(conn, who, row, _snapshot(conn, document_id, row["version"]), now)
    data["change"] = {"text": "Updated with today’s data", "from": row["version"]}
    return as_json(_next(conn, who, row, data))


def revise(conn, who, document_id: UUID, data: dict, said: str) -> dict:
    """A new version whose content was made elsewhere (a research report looked into again), in the same shape."""
    row = _locked(conn, document_id)
    last = _snapshot(conn, document_id, row["version"])
    if row["kind"] != data["kind"]:
        raise invalid([{"field": "/kind", "message": "that document is of another kind"}])
    data |= {key: last[key] for key in ("shape", "audience") if key in last}
    data["note"] = row["note"]
    data["change"] = {"text": said, "from": row["version"]}
    out = _next(conn, who, row, data)
    log(conn, who, "agent.document_changed", out, {"changes": 1})
    return as_json(out)


def _today(conn, who, row: dict, last: dict, now: datetime | None) -> dict:
    """Today's data in the shape the document has."""
    if row["kind"] == "research_report":
        raise Problem(422, "validation_failed", "A research report is not updated with new data. Ask me to look again.")
    data = _build(conn, who, row["kind"], title=row["title"], note=row["note"], timezone=last.get("timezone"), now=now, about=last.get("about"))
    return data | {key: last[key] for key in ("shape", "audience") if key in last}


def today(conn, who, document_id: UUID, *, timezone: str | None = None, now: datetime | None = None) -> dict:
    """The latest version with today's data, stored nowhere: what a live document shows."""
    row = conn.execute("SELECT * FROM biz.agent_documents WHERE id = %s", (document_id,)).fetchone()
    if row is None:
        raise not_found("document not found")
    last = _snapshot(conn, document_id, row["version"])
    return _today(conn, who, row, last | ({"timezone": timezone} if timezone else {}), now)


def edit_about(conn, who, document_id: UUID, kind: str, given: dict, *, now: datetime | None = None) -> dict:
    """Change what a document of ``kind`` is about (an email's address and words): a new version, undone like any."""
    row = _locked(conn, document_id)
    if row["kind"] != kind:
        raise not_found("document not found")
    last = _snapshot(conn, document_id, row["version"])
    about = {**last["about"], **given}
    if about == last["about"]:
        return as_json(row)
    data = _today(conn, who, row, last | {"about": about}, now)
    said = [word for key, word in (("to", "the address"), ("subject", "the subject"), ("body", "the words")) if about.get(key) != last["about"].get(key)]
    data["change"] = {"text": f"Changed {' and '.join(said) or 'the draft'}", "from": row["version"]}
    out = _next(conn, who, row, data)
    log(conn, who, "agent.document_changed", out, {"changes": len(said)})
    return as_json(out)


def edit(conn, who, document_id: UUID, *, title: str | None = None, note: str | None = None) -> dict:
    """Change the title or note: a new version with the same data, so earlier files stay as they were."""
    changes = [{"do": do, "title": value} for do, value in (("title", title), ("note", note)) if value is not None]
    if title is not None and not _title(title):
        raise invalid([{"field": "/title", "message": "write a title"}])
    return change(conn, who, document_id, changes)[0]


def change(conn, who, document_id: UUID, changes: list[dict], *, now: datetime | None = None) -> tuple[dict, list[str], list[str]]:
    """Changes to the parts, the name, the note or the look, together as one new version. Returns the document,
    what was done and what could not be. Parts are named by id; two people's clicks at once both count, as the
    second works on what the first left."""
    row = _locked(conn, document_id)
    before = _snapshot(conn, document_id, row["version"])
    data, done, not_done = dict(before), [], []
    if row["kind"] in dashboard.KINDS:  # these show today's data, so a change keeps today's
        data = _today(conn, who, row, before, now)
    if any(c["do"] == "update" for c in changes):
        data = _today(conn, who, row, before, now)
        done.append("Updated it with today’s data")
    elif shape.needs_data(data, changes):  # made before parts could be added: it needs what was not kept then
        data = _today(conn, who, row, before, now)
        done.append("Updated it with today’s data first, as that part needs it")
    now_look = look.current(conn, who.workspace_id)
    parts = []
    for c in changes:
        if c["do"] == "title":
            if (title := _title(c.get("title"))) and title != data["title"]:
                data["title"] = title
                done.append(f"Renamed the document to “{title}”")
            elif not title:
                not_done.append("A document needs a name.")
        elif c["do"] == "note":
            if (note := _note(c.get("title"))) != data["note"]:
                data["note"] = note
                done.append("Changed the note" if note else "Took the note off")
        elif c["do"] == "look":
            if look.same(data, now_look):
                not_done.append("It already has the company look." if now_look else "No company look is set yet.")
            else:
                done.append("Put the company look on it" if now_look else "Took the old company look off it")
        elif c["do"] != "update":
            parts.append(c)
    if parts:
        result = shape.apply(data, parts)
        done += result.done
        not_done += result.not_done
        if result.done:
            data["shape"] = result.shape
    if not done:
        return as_json(row), done, not_done
    look.apply(data, now_look)
    data["change"] = {"text": _said(done), "from": row["version"]}
    out = _next(conn, who, row, data)
    log(conn, who, "agent.document_changed", out, {"changes": len(done)})
    return as_json(out), done, not_done


def restore(conn, who, document_id: UUID, version: int | None = None) -> tuple[dict, str]:
    """A new version that is an earlier one again: ``version``, or (None) the one the latest was made from, which
    undoes the last change. Returns the document and what happened."""
    row = _locked(conn, document_id)
    last = _snapshot(conn, document_id, row["version"])
    undo = version is None
    if undo:
        version = (last.get("change") or {}).get("from") if "change" in last else row["version"] - 1
        if not version:
            raise Problem(422, "validation_failed", "There is nothing to undo: this is how the document was made.")
    if version == row["version"]:
        return as_json(row), "That is the version you have."
    found = conn.execute("SELECT snapshot FROM biz.agent_document_versions WHERE document_id = %s AND version = %s",
                         (document_id, version)).fetchone()  # fmt: skip
    if found is None:
        raise not_found("that version is not kept any more")
    data = found["snapshot"]
    was = (last.get("change") or {}).get("text")
    said = f"Undid: {was}" if undo and was and not was.startswith("Undid: ") else "Undid the last change" if undo else (
        f"Went back to version {version}")  # fmt: skip
    # Undoing again walks further back; going back to a version can itself be undone.
    data["change"] = {"text": said[:SUMMARY_CHARS], "from": (data.get("change") or {}).get("from") if undo else row["version"]}
    out = _next(conn, who, row, data)
    log(conn, who, "agent.document_changed", out, {"went_back_to": version})
    return as_json(out), said


def _said(done: list[str]) -> str:
    """"Removed “Map”. Added suppliers side by side"."""
    return ". ".join(dict.fromkeys(done))[:SUMMARY_CHARS]


def delete(conn, who, document_id: UUID) -> None:
    row = conn.execute("DELETE FROM biz.agent_documents WHERE id = %s RETURNING *", (document_id,)).fetchone()
    if row is None:
        raise not_found("document not found")
    log(conn, who, "agent.document_deleted", row)


def listing(conn) -> list[dict]:
    """``AgentDocument`` JSON of the person's own documents, the latest change first."""
    rows = conn.execute("SELECT * FROM biz.agent_documents ORDER BY updated_at DESC, id LIMIT %s", (MAX_DOCUMENTS,)).fetchall()
    return [as_json(r) for r in rows]


def detail(conn, document_id: UUID, version: int | None = None) -> tuple[dict, dict]:
    """``AgentDocumentDetail`` but for its parts, with the snapshot to add them from (``opened``). The title and
    parts are those of ``version`` (default: the latest); ``versions`` is newest first."""
    latest = conn.execute("SELECT * FROM biz.agent_documents WHERE id = %s", (document_id,)).fetchone()
    found = load(conn, document_id, version) if latest else None
    if found is None:
        raise not_found("document not found")
    row, data = found
    versions = conn.execute("SELECT version, as_of, created_at, snapshot -> 'change' ->> 'text' AS change"
                            " FROM biz.agent_document_versions WHERE document_id = %s ORDER BY version DESC", (document_id,)).fetchall()  # fmt: skip
    now_look = look.current(conn, latest["workspace_id"])
    return {
        **as_json(latest), "title": row["title"], "note": row["note"], "summary": row["summary"], "as_of": ser.ts(row["as_of"]),
        "shown": row["version"], "look_differs": not look.same(data, now_look),
        **({"question": data["research"]["question"]} if data.get("research") else {}),
        "versions": [{"version": v["version"], "as_of": ser.ts(v["as_of"]), "created_at": ser.ts(v["created_at"]),
                      "change": v["change"] or ("Made" if v["version"] == 1 else "Updated")} for v in versions],
    }, data  # fmt: skip


def opened(data: dict) -> dict:
    """The parts of a version and what can be added to it. Call with no transaction open: it lays the file out."""
    return {"parts": parts_of(data), "add": [{"type": t, "name": shape.name_of(data["kind"], {"type": t})} for t in shape.can_add(data)]}


def parts_of(data: dict) -> list[dict]:
    """``AgentPart``: each part of a version as the person counts and names it. It lays the document out, which
    takes a moment: call it with no transaction open."""
    from api.agent import render

    where = render.layout(data)
    kind, out = data["kind"], []
    for part in shape.listed(data):
        info, removed = shape.TYPES[part["type"]], bool(part.get("off"))
        first, last, heading = where.get(part["id"], (None, None, None))
        value, low, high = _rows(data, part)
        detail = part.get("detail")
        halves = info.rows is not None and value is not None and value > low
        usual_detail = shape.details(kind, part["type"])
        out.append({
            "id": part["id"], "type": part["type"], "name": shape.name_of(kind, part), "number": first, "last": last,
            "heading": heading, "removed": removed, "empty": not removed and first is None,
            "rows": {"value": value, "min": low, "max": high} if value is not None and high > low else None,
            "detail": detail, "can_shorten": part["type"] != "text" and (detail == "full" or detail is None and ("short" in usual_detail or halves)),
            "can_fill": part["type"] != "text" and (detail == "short" or detail is None and "full" in usual_detail),
            "text": part.get("text") if part["type"] == "text" else None, "title": part.get("title"),
            "fixed": part["type"] == "cover",
        })  # fmt: skip
    return out


def _rows(data: dict, part: dict) -> tuple[int | None, int, int]:
    """How many rows a part shows, and between what numbers that can be set."""
    info = shape.TYPES[part["type"]]
    if info.rows is None:
        return None, 0, 0
    low, high = info.rows
    view = shape.view(data)
    count = {
        "top_risks": len((data.get("more") or {}).get("risks") or view.get("risks") or []),
        "evidence": len((data.get("more") or {}).get("risks") or view.get("risks") or []),
        "actions": len((data.get("more") or {}).get("risks") or view.get("risks") or []),
        "suppliers": len(shape.supplier_list(data)), "compare": len(shape.supplier_list(data)), "tasks": len(shape.task_list(data)),
        "whatifs": len(shape.scenario_items(data)), "changes": (shape.change_data(data) or {}).get("total", 0),
        "spend": len((shape.spend_at_risk(data) or {}).get("by_country", [])),
    }.get(part["type"], 0)  # fmt: skip
    high = min(high, max(count, low))
    value = part.get("rows") or shape.DEFAULT_ROWS.get((data["kind"], part["type"]), shape.ANY_ROWS.get(part["type"], 10))
    return max(low, min(value, high)), low, high


def _room(conn) -> None:
    made = conn.execute("SELECT count(*) AS n FROM biz.agent_documents").fetchone()["n"]
    if made >= MAX_DOCUMENTS:
        raise Problem(422, "validation_failed", f"You have {MAX_DOCUMENTS} documents, the most you can keep. Delete one first.")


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


def _build(conn, who, kind: str, *, title: str, note: str, timezone: str | None, now: datetime | None,
           about: dict | None = None) -> dict:
    person = conn.execute("SELECT coalesce(nullif(btrim(display_name), ''), email) AS name FROM biz.users WHERE id = %s",
                          (who.user_id,)).fetchone()  # fmt: skip
    return snap.build(conn, who.workspace_id, kind, title=title, note=note, prepared_by=person["name"] if person else "",
                      timezone=timezone, now=now or datetime.now(UTC), about=about)  # fmt: skip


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
