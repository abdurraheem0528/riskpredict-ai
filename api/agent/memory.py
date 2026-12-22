"""What the Agent was asked to remember (docs/agent.md "Memory"), in three places that are always kept apart: **you**
(private to one person), **company** (everyone in the workspace reads; people who may change things add) and each
**channel** (its members). The database keeps them apart (093, 098).

While memory is on, a person's own notes go into the assistant's prompt as the person's preferences: they shape the tone, the
format and what to look at first. They are never facts about a risk, never a permission, and never a reason to skip a
check (``turn.py`` says so to the model, and keeps them out of the sources of the number check).
"""

from __future__ import annotations

import re
from uuid import UUID

from api.context import audit
from api.core import serialize as ser
from api.core.errors import Problem, forbidden, invalid, not_found

MAX_NOTES = 50
MAX_CHARS = 400
OWN_HEADINGS = ("", "reports", "responsibilities", "following", "talking", "decisions")
COMPANY_HEADINGS = ("", "objectives", "suppliers", "risk_tolerance", "policies", "mitigation", "reporting")

ASKED = re.compile(r"^\W*(please\s+)?(remember|note|keep in mind|don'?t forget)(\s+(that|this|to))?\b[\s:,-]*", re.I)
WORD = re.compile(r"[\w']+")
FILLER = frozenset("a an the i i'm im i'd me my we our you your please that to of is are am be would like want".split())
TURNS_IT_ROUND = frozenset("not no never don't dont without except stop avoid instead only".split())
SECRET = re.compile(
    r"\b(password|passcode|pass\s?phrase|pin( code)?|cvv|cvc|secret|api[ -]?key|access token|security code)s?\b"
    r"\s*(is|are|=|:)\s*\S|\b(?:\d[ -]?){13,19}\b",
    re.I,
)


def as_json(row: dict) -> dict:
    """``AgentNote`` in openapi.yaml."""
    return {"id": str(row["id"]), "text": row["text"], "heading": row["heading"], "created_at": ser.ts(row["created_at"])}


def wording(text: str) -> str:
    """The note itself, without "remember that"."""
    text = ASKED.sub("", " ".join(text.split())).strip()
    return text[:1].upper() + text[1:]


def _words(text: str) -> list[str]:
    words = [w for w in WORD.findall(text.casefold().replace("’", "'")) if w not in FILLER]
    return [w[:-1] if len(w) > 3 and w.endswith("s") and not w.endswith("ss") else w for w in words]


def covers(old: str, new: str) -> bool:
    """Whether ``old`` already says what ``new`` says: the same words in the same order, or a few more. A note
    with a different number, name or a "not" in it is another note."""
    a, b = _words(old), _words(new)
    if not b:
        return old.casefold() == new.casefold()
    rest = iter(a)
    extra = list(a)
    for w in b:
        if w not in rest:  # consumes ``rest``: the order counts
            return False
        extra.remove(w)
    return not TURNS_IT_ROUND.intersection(extra)


def enabled(conn) -> bool:
    row = conn.execute("SELECT memory_on FROM biz.agent_prefs WHERE user_id = biz.current_user_id()").fetchone()
    return row is None or row["memory_on"]


def _notes(conn) -> list[dict]:
    return conn.execute("SELECT id, text, heading, created_at FROM biz.agent_notes ORDER BY created_at DESC, id").fetchall()


def shared(conn, channel_id=None) -> list[dict]:
    """The company's notes (no channel), or one channel's: newest first."""
    rows = conn.execute(
        "SELECT id, channel_id, heading, text, added_name, from_channel_id, created_at FROM biz.agent_shared_notes"
        " WHERE channel_id IS NOT DISTINCT FROM %s ORDER BY created_at DESC, id", (channel_id,)).fetchall()  # fmt: skip
    return [shared_json(r) for r in rows]


def shared_json(row: dict) -> dict:
    """``AgentSharedNote``."""
    return {**as_json(row), "added_by": row["added_name"],
            "from_channel": str(row["from_channel_id"]) if row["from_channel_id"] else None}  # fmt: skip


def view(conn) -> dict:
    """``AgentMemory`` in openapi.yaml: all three places, as far as this person may see them."""
    may = conn.execute("SELECT biz.agent_may_note(biz.current_workspace_id(), NULL, biz.current_user_id()) AS x").fetchone()["x"]
    channels = conn.execute("SELECT id, name FROM biz.agent_channels ORDER BY builtin DESC, name").fetchall()
    return {"enabled": enabled(conn), "items": [as_json(r) for r in _notes(conn)], "company": shared(conn),
            "can_change_company": bool(may),
            "channels": [{"id": str(c["id"]), "name": c["name"], "notes": shared(conn, c["id"])} for c in channels]}  # fmt: skip


def for_prompt(conn) -> list[str]:
    """The notes the assistant reads in a person's own chat, oldest first: the company's, then their own (none of
    their own while their memory is off). Never a channel's."""
    company = [f"Company: {n['text']}" for n in reversed(shared(conn))]
    return company + ([r["text"] for r in reversed(_notes(conn))] if enabled(conn) else [])


def for_channel(conn, channel_id) -> list[str]:
    """What the Agent reads when it answers in a channel: the company's notes and that channel's. Never anyone's own."""
    return ([f"Company: {n['text']}" for n in reversed(shared(conn))]
            + [f"This channel: {n['text']}" for n in reversed(shared(conn, channel_id))])  # fmt: skip


def checked(text: str) -> str:
    """The note as it would be kept, or why it is not."""
    text = wording(text)
    if not text or len(text) > MAX_CHARS:
        words = f"A note can be up to {MAX_CHARS} characters." if text else "Write what to remember."
        raise invalid([{"field": "/text", "message": words}], words)
    if SECRET.search(text):
        words = "I don't keep passwords, codes or card numbers. A password manager is the right place for them."
        raise invalid([{"field": "/text", "message": words}], words)
    return text


def _heading(heading: str, allowed: tuple[str, ...]) -> str:
    if heading not in allowed:
        raise invalid([{"field": "/heading", "message": "Choose one of the headings."}], "Choose one of the headings.")
    return heading


def add(conn, who, text: str, heading: str = "") -> dict:
    """Keep a note of one's own. ``409`` with a sentence when it is already there or there is no room."""
    text = checked(text)
    _heading(heading, OWN_HEADINGS)
    # One at a time per person, so two quick requests cannot pass the limit or save the same note twice.
    conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 93))", (f"note:{who.workspace_id}:{who.user_id}",))
    notes = _notes(conn)
    same = next((n for n in notes if covers(n["text"], text)), None)
    if same is not None:
        raise Problem(409, "conflict", f"I already have a note that says this: “{same['text']}”")
    if len(notes) >= MAX_NOTES:
        raise Problem(
            409, "conflict", f"I keep up to {MAX_NOTES} notes. Remove one you no longer need, then add this one."
        )
    row = conn.execute(
        "INSERT INTO biz.agent_notes (workspace_id, user_id, text, heading) VALUES (%s, %s, %s, %s)"
        " RETURNING id, text, heading, created_at",
        (who.workspace_id, who.user_id, text, heading),
    ).fetchone()
    audit(conn, who.workspace_id, who.user_id, "agent.note_added", "agent_note", str(row["id"]))
    return as_json(row)


def remove(conn, note_id: UUID) -> dict | None:
    """Forget a note: the note as it was, or None when there is no such note."""
    row = conn.execute("DELETE FROM biz.agent_notes WHERE id = %s RETURNING *", (note_id,)).fetchone()
    if row is None:
        return None
    audit(conn, row["workspace_id"], row["user_id"], "agent.note_removed", "agent_note", str(note_id))
    return as_json(row)


NOT_YOURS = "Only people who can make changes add or change the company's notes."


def add_shared(conn, who, text: str, heading: str = "", channel_id=None, from_channel_id=None) -> dict:
    """A company note, or a channel's (``channel_id``). Everyone who reads it sees who added it."""
    text = checked(text)
    _heading(heading, COMPANY_HEADINGS if channel_id is None else ("",))
    may = conn.execute("SELECT biz.agent_may_note(%s, %s, %s) AS x", (who.workspace_id, channel_id, who.user_id)).fetchone()["x"]
    if not may:
        raise forbidden(NOT_YOURS if channel_id is None else "You are not on this channel.")
    conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 93))", (f"note:{who.workspace_id}:{channel_id}",))
    notes = shared(conn, channel_id)
    same = next((n for n in notes if covers(n["text"], text)), None)
    if same is not None:
        raise Problem(409, "conflict", f"There is already a note that says this: “{same['text']}”")
    if len(notes) >= MAX_NOTES:
        raise Problem(409, "conflict", f"Up to {MAX_NOTES} notes are kept here. Remove one, then add this one.")
    name = conn.execute("SELECT coalesce(nullif(btrim(display_name), ''), split_part(email, '@', 1)) AS n FROM biz.users"
                        " WHERE id = %s", (who.user_id,)).fetchone()["n"]  # fmt: skip
    row = conn.execute(
        "INSERT INTO biz.agent_shared_notes (workspace_id, channel_id, heading, text, added_by, added_name, from_channel_id)"
        " VALUES (%s, %s, %s, %s, %s, %s, %s) RETURNING *",
        (who.workspace_id, channel_id, heading, text, who.user_id, name[:200], from_channel_id)).fetchone()  # fmt: skip
    audit(conn, who.workspace_id, who.user_id, "agent.note_added", "agent_note", str(row["id"]))
    return shared_json(row)


def remove_shared(conn, who, note_id: UUID) -> dict | None:
    row = conn.execute("SELECT * FROM biz.agent_shared_notes WHERE id = %s", (note_id,)).fetchone()
    if row is None:
        return None
    if conn.execute("DELETE FROM biz.agent_shared_notes WHERE id = %s", (note_id,)).rowcount == 0:
        raise forbidden(NOT_YOURS)
    audit(conn, who.workspace_id, who.user_id, "agent.note_removed", "agent_note", str(note_id))
    return shared_json(row)


def change(conn, who, note_id: UUID, *, text: str | None = None, heading: str | None = None, where: str | None = None) -> None:
    """Change a note where it is, or move it between one's own and the company's (``where``: you | company)."""
    own = conn.execute("SELECT * FROM biz.agent_notes WHERE id = %s", (note_id,)).fetchone()
    row = own or conn.execute("SELECT * FROM biz.agent_shared_notes WHERE id = %s", (note_id,)).fetchone()
    if row is None:
        raise not_found("This note is no longer here.")
    text = checked(text) if text is not None else row["text"]
    now = "you" if own else "channel" if row["channel_id"] else "company"
    if where and where != now:
        if now == "channel":
            raise invalid([{"field": "/where", "message": "A channel's note stays with its channel."}])
        if where == "company":  # first where it goes, so a refusal there keeps it here
            add_shared(conn, who, text, heading or "")
            remove(conn, note_id)
        else:
            add(conn, who, text, heading or "")
            remove_shared(conn, who, note_id)
        return
    table = "biz.agent_notes" if own else "biz.agent_shared_notes"
    allowed = OWN_HEADINGS if own else COMPANY_HEADINGS if now == "company" else ("",)
    heading = _heading(heading, allowed) if heading is not None else row["heading"]
    if conn.execute(f"UPDATE {table} SET text = %s, heading = %s WHERE id = %s", (text, heading, note_id)).rowcount == 0:
        raise forbidden(NOT_YOURS)
    audit(conn, who.workspace_id, who.user_id, "agent.note_changed", "agent_note", str(note_id))


def set_enabled(conn, who, on: bool) -> None:
    conn.execute(
        "INSERT INTO biz.agent_prefs (workspace_id, user_id, memory_on) VALUES (%s, %s, %s)"
        " ON CONFLICT (workspace_id, user_id) DO UPDATE SET memory_on = EXCLUDED.memory_on",
        (who.workspace_id, who.user_id, on),
    )
