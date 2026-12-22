"""What a person asked the Agent to remember (docs/agent.md "Memory"): short notes, private to them.

While memory is on, the notes go into the assistant's prompt as the person's preferences: they shape the tone, the
format and what to look at first. They are never facts about a risk, never a permission, and never a reason to skip a
check (``turn.py`` says so to the model, and keeps them out of the sources of the number check).
"""

from __future__ import annotations

import re
from uuid import UUID

from api.context import audit
from api.core import serialize as ser
from api.core.errors import Problem, invalid

MAX_NOTES = 50
MAX_CHARS = 400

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
    return {"id": str(row["id"]), "text": row["text"], "created_at": ser.ts(row["created_at"])}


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
    return conn.execute("SELECT id, text, created_at FROM biz.agent_notes ORDER BY created_at DESC, id").fetchall()


def view(conn) -> dict:
    """``AgentMemory`` in openapi.yaml."""
    return {"enabled": enabled(conn), "items": [as_json(r) for r in _notes(conn)]}


def for_prompt(conn) -> list[str]:
    """The notes the assistant reads, oldest first; none while memory is off."""
    return [r["text"] for r in reversed(_notes(conn))] if enabled(conn) else []


def add(conn, who, text: str) -> dict:
    """Keep a note. ``409`` with a sentence when it is already there or there is no room."""
    text = wording(text)
    if not text or len(text) > MAX_CHARS:
        words = f"A note can be up to {MAX_CHARS} characters." if text else "Write what to remember."
        raise invalid([{"field": "/text", "message": words}], words)
    if SECRET.search(text):
        words = "I don't keep passwords, codes or card numbers. A password manager is the right place for them."
        raise invalid([{"field": "/text", "message": words}], words)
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
        "INSERT INTO biz.agent_notes (workspace_id, user_id, text) VALUES (%s, %s, %s) RETURNING id, text, created_at",
        (who.workspace_id, who.user_id, text),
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


def set_enabled(conn, who, on: bool) -> None:
    conn.execute(
        "INSERT INTO biz.agent_prefs (workspace_id, user_id, memory_on) VALUES (%s, %s, %s)"
        " ON CONFLICT (workspace_id, user_id) DO UPDATE SET memory_on = EXCLUDED.memory_on",
        (who.workspace_id, who.user_id, on),
    )
