"""A person's chats, organised: folders, a branch from any answer, and a frozen copy to export or share.

Everything here runs in the person's own transaction, so row-level security keeps it to their chats.
"""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

from psycopg.types.json import Jsonb

from api.assistant import cards as cardmod
from api.core import serialize as ser
from api.core.errors import Problem, not_found

MAX_FOLDERS = 50
NAME_CHARS = 60
SHARED_MESSAGES = 60  # a shared copy keeps the last of a very long chat
SHARED_CHARS = 2000


def _refused(field: str, why: str) -> Problem:
    return Problem(422, "validation_failed", why, errors=[{"field": field, "message": why}])


def _chat(conn, chat_id: UUID) -> dict:
    row = conn.execute("SELECT * FROM biz.chats WHERE id = %s", (chat_id,)).fetchone()
    if row is None:
        raise not_found("chat not found")
    return row


# --- folders ------------------------------------------------------------------------------------------------


def folder_json(row: dict) -> dict:
    return {"id": str(row["id"]), "name": row["name"], "chats": row.get("chats", 0)}


def folders(conn) -> list[dict]:
    rows = conn.execute("SELECT f.id, f.name, (SELECT count(*) FROM biz.chats c WHERE c.folder_id = f.id) AS chats"
                        " FROM biz.agent_folders f ORDER BY lower(f.name), f.id").fetchall()  # fmt: skip
    return [folder_json(r) for r in rows]


def _name(name: str) -> str:
    clean = " ".join(name.replace("\x00", "").split())[:NAME_CHARS].strip()
    if not clean:
        raise _refused("/name", "Write a name for the folder.")
    return clean


def find_folder(conn, name: str) -> dict | None:
    return conn.execute("SELECT id, name FROM biz.agent_folders WHERE lower(name) = lower(%s)", (_name(name),)).fetchone()


def add_folder(conn, who, name: str) -> dict:
    """The folder of this name, made if there is none: asking twice makes one."""
    if found := find_folder(conn, name):
        return folder_json(found)
    if conn.execute("SELECT count(*) AS n FROM biz.agent_folders").fetchone()["n"] >= MAX_FOLDERS:
        raise _refused("/name", f"You can keep {MAX_FOLDERS} folders. Delete one you no longer use.")
    row = conn.execute("INSERT INTO biz.agent_folders (workspace_id, user_id, name) VALUES (%s, %s, %s)"
                       " ON CONFLICT DO NOTHING RETURNING id, name", (who.workspace_id, who.user_id, _name(name))).fetchone()  # fmt: skip
    return folder_json(row or find_folder(conn, name))


def rename_folder(conn, folder_id: UUID, name: str) -> dict:
    other = find_folder(conn, name)
    if other and other["id"] != folder_id:
        raise _refused("/name", "You have a folder with this name already.")
    row = conn.execute("UPDATE biz.agent_folders SET name = %s WHERE id = %s RETURNING id, name", (_name(name), folder_id)).fetchone()
    if row is None:
        raise not_found("folder not found")
    return folder_json(row)


def delete_folder(conn, folder_id: UUID) -> None:
    if conn.execute("DELETE FROM biz.agent_folders WHERE id = %s RETURNING id", (folder_id,)).fetchone() is None:
        raise not_found("folder not found")


def move(conn, chat_id: UUID, folder_id: UUID | None) -> dict:
    """Put a chat in a folder, or take it out. The row."""
    if folder_id and conn.execute("SELECT 1 FROM biz.agent_folders WHERE id = %s", (folder_id,)).fetchone() is None:
        raise not_found("folder not found")
    row = conn.execute("UPDATE biz.chats SET folder_id = %s WHERE id = %s RETURNING *", (folder_id, chat_id)).fetchone()
    if row is None:
        raise not_found("chat not found")
    return row


# --- branches -----------------------------------------------------------------------------------------------


def _upto(conn, chat_id: UUID, message_id: UUID | None) -> list[dict]:
    rows = conn.execute("SELECT * FROM biz.chat_messages WHERE chat_id = %s ORDER BY created_at, id", (chat_id,)).fetchall()
    if message_id is None:
        return rows
    for i, r in enumerate(rows):
        if r["id"] == message_id:
            return rows[: i + 1]
    raise not_found("message not found")


def branch(conn, who, chat_id: UUID, message_id: UUID | None = None) -> dict:
    """A new chat with everything up to there, its files too. The new chat's row."""
    source = _chat(conn, chat_id)
    rows = _upto(conn, chat_id, message_id)
    title = f"{source['title'][:110].rstrip()}, branch"
    new = conn.execute(
        "INSERT INTO biz.chats (workspace_id, user_id, title, folder_id, branched_from) VALUES (%s, %s, %s, %s, %s) RETURNING *",
        (who.workspace_id, who.user_id, title, source["folder_id"], chat_id),
    ).fetchone()
    attached = {f["id"] for r in rows if r["role"] == "user" for f in r["cards"] or []}
    ids: dict[str, str] = {}
    for old in conn.execute("SELECT id FROM biz.agent_files WHERE chat_id = %s ORDER BY created_at, id", (chat_id,)).fetchall():
        if str(old["id"]) in attached:
            made = conn.execute(
                "INSERT INTO biz.agent_files (workspace_id, user_id, chat_id, name, kind, size_bytes, parts, chars, partial, created_at)"
                " SELECT workspace_id, user_id, %s, name, kind, size_bytes, parts, chars, partial, created_at"
                " FROM biz.agent_files WHERE id = %s RETURNING id",
                (new["id"], old["id"]),
            ).fetchone()
            ids[str(old["id"])] = str(made["id"])
    for r in rows:
        cards = r["cards"] or []
        if r["role"] == "user":
            cards = [{**f, "id": ids.get(f["id"], f["id"])} for f in cards]
        else:
            # A change still waiting for a click waits in one place only, or it could be made twice.
            cards = [{**c, "state": "elsewhere"} if c["kind"] == "proposal" and c["state"] == "proposed" else c for c in cards]
        conn.execute(
            "INSERT INTO biz.chat_messages (workspace_id, chat_id, role, text, cards, focus, model, source, links, created_at)"
            " VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
            (who.workspace_id, new["id"], r["role"], r["text"], Jsonb(cards), Jsonb(r["focus"]) if r["focus"] is not None else None,
             r["model"], r["source"], Jsonb(r["links"]), r["created_at"]),
        )
    return new


# --- a frozen copy, to export or share ----------------------------------------------------------------------


def _card_words(card: dict) -> list[str]:
    if card["kind"] in cardmod.KEPT:
        return [cardmod._done_line(card)]
    if card["kind"] == "open":
        return []
    if card["kind"] == "conversation":
        return [f"A shared conversation: {card['title']}"]
    return [line.removeprefix("- ") for line in cardmod.template_text([card]).split("\n")[1:]]


def _plain(text: str) -> str:
    """The reply as it reads: the marks that split it into messages and bold its labels are not words."""
    return "\n".join(line for line in text.replace("**", "").split("\n") if line.strip() != "---").strip()


def _message(row: dict, asker: str) -> dict:
    cards = row["cards"] or []
    if row["role"] == "user":
        notes = [f"Attached: {', '.join(f['name'] for f in cards)}"] if cards else []
        return {"who": asker, "mine": True, "at": ser.ts(row["created_at"]), "text": row["text"], "notes": notes, "sources": []}
    sources = [{"title": x["title"], "url": x["url"]} for c in cards if c["kind"] == "web" for x in c["results"]]
    return {"who": "RiskPredict", "mine": False, "at": ser.ts(row["created_at"]), "text": _plain(row["text"]),
            "notes": [line for c in cards for line in _card_words(c)], "sources": sources}  # fmt: skip


def copy_of(conn, who, chat_id: UUID, message_id: UUID | None = None, *, answer_only: bool = False) -> dict:
    """``{title, by, at, messages}``: the chat as it reads now, or up to a message; with ``answer_only``, that answer and
    the question before it."""
    chat = _chat(conn, chat_id)
    rows = _upto(conn, chat_id, message_id)
    if answer_only and message_id:
        rows = rows[-2:] if len(rows) > 1 and rows[-2]["role"] == "user" else rows[-1:]
    if not rows:
        raise _refused("/chat_id", "There is nothing in this chat yet.")
    me = conn.execute("SELECT display_name, email FROM biz.users WHERE id = %s", (who.user_id,)).fetchone()
    by = (me["display_name"] or "").strip() or me["email"]
    return {"title": chat["title"], "by": by, "at": ser.ts(datetime.now(UTC)), "messages": [_message(r, by) for r in rows]}


def card_of(copy: dict) -> dict:
    """The copy as a channel post carries it (``AssistantConversationCard``)."""
    kept = copy["messages"][-SHARED_MESSAGES:]
    messages = [{**m, "text": m["text"][:SHARED_CHARS], "notes": m["notes"][:8], "sources": m["sources"][:8]} for m in kept]
    return {"kind": "conversation", "title": copy["title"], "by": copy["by"], "at": copy["at"], "messages": messages,
            "left_out": len(copy["messages"]) - len(messages)}  # fmt: skip
