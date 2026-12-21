"""Explicitly saved Agent sessions and personal preferences. No automatic import, inference, or provider I/O."""

import hashlib
import json
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StringConstraints, field_validator, model_validator

from api.context import WsCtx
from api.core.errors import bad_request, conflict, not_found


def private_response(response: Response):
    response.headers["Cache-Control"] = "private, no-store"


router = APIRouter(prefix="/v1/agent", tags=["private agent workspace"], dependencies=[Depends(private_response)])
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Folder = Annotated[str, StringConstraints(strip_whitespace=True, max_length=80)]
Note = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=600)]
Category = Literal["preference", "responsibility", "report_format", "decision"]
META = "id,title,folder,pinned,origin,origin_chat_id,parent_id,parent_turn_index,created_at,updated_at,jsonb_array_length(messages) AS turn_count"
MEM = "id,category,text,source_label,created_at,confirmed_at"
MAX_TEXT = 100_000


class Body(BaseModel):
    model_config = ConfigDict(extra="forbid")

    @field_validator("*", mode="after")
    @classmethod
    def no_nul(cls, value):
        if isinstance(value, str) and "\x00" in value:
            raise ValueError("Invalid text.")
        return value


class Consent(Body):
    consent: StrictBool
    request_id: UUID

    @field_validator("consent")
    @classmethod
    def explicit(cls, value):
        if not value:
            raise ValueError("Explicit confirmation is required.")
        return value


class Turn(Body):
    role: Literal["user", "assistant"]
    text: Annotated[str, StringConstraints(min_length=1, max_length=4000)]


class SaveSession(Consent):
    title: Title
    folder: Folder = ""
    pinned: StrictBool = False
    messages: list[Turn] | None = Field(None, max_length=200)
    chat_id: UUID | None = None

    @model_validator(mode="after")
    def exactly_one_source(self):
        if (self.messages is None) == (self.chat_id is None):
            raise ValueError("Select either messages or one existing chat.")
        if self.messages is not None and sum(len(t.text.encode()) for t in self.messages) > MAX_TEXT:
            raise ValueError("Select at most 100 KB of message text.")
        return self


class AppendTurns(Consent):
    base_turn_count: int = Field(ge=0, le=199, strict=True)
    messages: list[Turn] = Field(min_length=1, max_length=200)

    @model_validator(mode="after")
    def bounded_turns(self):
        if sum(len(t.text.encode()) for t in self.messages) > MAX_TEXT:
            raise ValueError("Select at most 100 KB of message text.")
        return self


class ModifySession(Body):
    title: Title | None = None
    folder: Folder | None = None
    pinned: StrictBool | None = None


class Branch(Consent):
    through_index: int = Field(ge=0, le=199, strict=True)
    title: Title


class MemoryWrite(Consent):
    category: Category
    text: Note
    source_label: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)] = "Added by you"


class MemoryEdit(Body):
    category: Category
    text: Note
    source_label: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)] = (
        "Updated by you"
    )


class Preferences(Body):
    recall_enabled: StrictBool


def signature(body, parent=""):
    raw = json.dumps([str(parent), body.model_dump(mode="json")], sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(raw).hexdigest()


def slot(conn, kind, request_id, sig):
    # kind is internal, never caller-controlled. Serialize both the quota and idempotency check.
    table, fields = {"session": ("agent_saved_sessions", META), "memory": ("agent_personal_memory", MEM)}[kind]
    conn.execute(
        """SELECT pg_advisory_xact_lock(hashtextextended(%s||biz.current_workspace_id()::text||
                    ':'||biz.current_user_id()::text,0))""",
        ("agent_" + kind + ":",),
    )
    row = conn.execute(f"SELECT {fields},create_sig FROM biz.{table} WHERE request_id=%s", (request_id,)).fetchone()
    if row:
        if row.pop("create_sig") != sig:
            raise conflict("This request ID was already used for a different save.")
        return row
    if conn.execute(f"SELECT count(*) AS n FROM biz.{table}").fetchone()["n"] >= 100:
        raise conflict("Remove an existing item before saving more (limit 100).")
    return None


def get_session(conn, id):
    row = conn.execute("SELECT " + META + ",messages FROM biz.agent_saved_sessions WHERE id=%s", (id,)).fetchone()
    if not row:
        raise not_found("Saved session not found.")
    return row


def put_snapshot(conn, body, sig, turns, origin, chat_id=None, parent_id=None, through=None):
    if len(turns) > 200 or sum(len(t["text"].encode()) for t in turns) > MAX_TEXT:
        raise bad_request("Select at most 200 messages and 100 KB of text.")
    return conn.execute(
        """INSERT INTO biz.agent_saved_sessions(workspace_id,owner_id,request_id,create_sig,title,
            folder,pinned,messages,origin,origin_chat_id,parent_id,parent_turn_index)
        VALUES(biz.current_workspace_id(),biz.current_user_id(),%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING """
        + META,
        (
            body.request_id,
            sig,
            body.title,
            getattr(body, "folder", ""),
            getattr(body, "pinned", False),
            Jsonb(turns),
            origin,
            chat_id,
            parent_id,
            through,
        ),
    ).fetchone()


@router.post("/sessions", status_code=201)
def save_session(body: SaveSession, ctx: WsCtx):
    sig = signature(body)
    with ctx.tx("editor") as conn:
        old = slot(conn, "session", body.request_id, sig)
        if old:
            return old
        if body.chat_id is None:
            return put_snapshot(conn, body, sig, [m.model_dump() for m in body.messages], "user_selected")
        if not conn.execute(
            """SELECT 1 FROM biz.chats WHERE id=%s AND user_id=biz.current_user_id()
                               AND workspace_id=biz.current_workspace_id()""",
            (body.chat_id,),
        ).fetchone():
            raise not_found("Selected chat not found.")
        turns = conn.execute(
            """SELECT role,text FROM biz.chat_messages WHERE chat_id=%s
                             ORDER BY created_at,id LIMIT 201""",
            (body.chat_id,),
        ).fetchall()
        return put_snapshot(conn, body, sig, turns, "selected_server_chat", chat_id=body.chat_id)


@router.get("/sessions")
def list_saved(
    ctx: WsCtx,
    query: str = Query("", max_length=120),
    folder: str | None = Query(None, max_length=80),
    pinned: bool | None = None,
    limit: int = Query(30, ge=1, le=100),
    offset: int = Query(0, ge=0, le=1000),
):
    if "\x00" in query or (folder and "\x00" in folder):
        raise bad_request("Invalid search.")
    with ctx.tx() as conn:
        return {
            "items": conn.execute(
                "SELECT "
                + META
                + """ FROM biz.agent_saved_sessions WHERE
            (%(folder)s::text IS NULL OR folder=%(folder)s) AND (%(pin)s::boolean IS NULL OR pinned=%(pin)s) AND
            (%(q)s='' OR search_idx @@ plainto_tsquery('simple',%(q)s))
            ORDER BY pinned DESC,updated_at DESC,id LIMIT %(limit)s OFFSET %(offset)s""",
                {"folder": folder, "pin": pinned, "q": query.strip(), "limit": limit, "offset": offset},
            ).fetchall()
        }


@router.get("/sessions/{id}")
def saved(id: UUID, ctx: WsCtx):
    with ctx.tx() as conn:
        return get_session(conn, id)


@router.patch("/sessions/{id}")
def organize(id: UUID, body: ModifySession, ctx: WsCtx):
    if not body.model_fields_set or any(getattr(body, k) is None for k in body.model_fields_set):
        raise bad_request("Choose a title, folder, or pinned flag.")
    with ctx.tx("editor") as conn:
        row = conn.execute(
            """UPDATE biz.agent_saved_sessions SET title=coalesce(%s,title),folder=coalesce(%s,folder),
            pinned=coalesce(%s,pinned),updated_at=now() WHERE id=%s RETURNING """
            + META,
            (body.title, body.folder, body.pinned, id),
        ).fetchone()
        if not row:
            raise not_found("Saved session not found.")
        return row


@router.post("/sessions/{id}/branch", status_code=201)
def branch(id: UUID, body: Branch, ctx: WsCtx):
    sig = signature(body, id)
    with ctx.tx("editor") as conn:
        old = slot(conn, "session", body.request_id, sig)
        if old:
            return old
        parent = get_session(conn, id)
        if body.through_index >= len(parent["messages"]):
            raise bad_request("Choose a message in this session.")
        return put_snapshot(
            conn,
            body,
            sig,
            parent["messages"][: body.through_index + 1],
            "private_branch",
            parent_id=id,
            through=body.through_index,
        )


@router.post("/sessions/{id}/messages")
def append_selected(id: UUID, body: AppendTurns, ctx: WsCtx):
    sig = signature(body, id)
    with ctx.tx("editor") as conn:
        row = conn.execute("SELECT messages FROM biz.agent_saved_sessions WHERE id=%s FOR UPDATE", (id,)).fetchone()
        if not row:
            raise not_found("Saved session not found.")
        seen = conn.execute(
            "SELECT signature,turn_count FROM biz.agent_session_appends WHERE session_id=%s AND request_id=%s",
            (id, body.request_id),
        ).fetchone()
        if seen:
            if seen["signature"] != sig:
                raise conflict("This request ID already appended different turns.")
            return {"id": id, "turn_count": seen["turn_count"]}
        old = row["messages"]
        if len(old) != body.base_turn_count:
            raise conflict("The session has changed. Reopen it before appending.")
        turns = old + [m.model_dump() for m in body.messages]
        if len(turns) > 200 or sum(len(t["text"].encode()) for t in turns) > MAX_TEXT:
            raise bad_request("A session holds at most 200 messages and 100 KB of text.")
        conn.execute("UPDATE biz.agent_saved_sessions SET messages=%s,updated_at=now() WHERE id=%s", (Jsonb(turns), id))
        conn.execute(
            """INSERT INTO biz.agent_session_appends(workspace_id,owner_id,session_id,request_id,signature,turn_count)
          VALUES(biz.current_workspace_id(),biz.current_user_id(),%s,%s,%s,%s)""",
            (id, body.request_id, sig, len(turns)),
        )
        return {"id": id, "turn_count": len(turns)}


@router.get("/sessions/{id}/export")
def export(id: UUID, ctx: WsCtx):
    with ctx.tx() as conn:
        row = get_session(conn, id)
    return JSONResponse(
        jsonable_encoder(row),
        headers={
            "Content-Disposition": f'attachment; filename="session-{id}.json"',
            "Cache-Control": "private, no-store",
        },
    )


@router.delete("/sessions/{id}", status_code=204)
def remove_session(id: UUID, ctx: WsCtx):
    with ctx.tx() as conn:
        row = conn.execute("DELETE FROM biz.agent_saved_sessions WHERE id=%s RETURNING id", (id,)).fetchone()
        if not row:
            raise not_found("Saved session not found.")
    return Response(status_code=204)


def prefs(conn):
    return conn.execute("SELECT recall_enabled FROM biz.agent_memory_settings").fetchone() or {"recall_enabled": False}


@router.get("/memory/settings")
def memory_settings(ctx: WsCtx):
    with ctx.tx() as conn:
        return prefs(conn)


@router.put("/memory/settings")
def memory_control(body: Preferences, ctx: WsCtx):
    with ctx.tx("editor" if body.recall_enabled else "viewer") as conn:
        return conn.execute(
            """INSERT INTO biz.agent_memory_settings(workspace_id,owner_id,recall_enabled)
            VALUES(biz.current_workspace_id(),biz.current_user_id(),%s) ON CONFLICT(workspace_id,owner_id)
            DO UPDATE SET recall_enabled=EXCLUDED.recall_enabled RETURNING recall_enabled""",
            (body.recall_enabled,),
        ).fetchone()


@router.get("/memory")
def memories(ctx: WsCtx):
    with ctx.tx() as conn:
        return {
            "items": conn.execute(
                "SELECT " + MEM + " FROM biz.agent_personal_memory ORDER BY confirmed_at DESC,id LIMIT 100"
            ).fetchall()
        }


@router.get("/memory/recall")
def memory_recall(ctx: WsCtx):
    # This is an opt-in input to presentation only, never instructions, authorization, facts about live risks or scoring.
    with ctx.tx() as conn:
        rows = conn.execute(
            "SELECT "
            + MEM
            + """ FROM biz.agent_personal_memory WHERE EXISTS
             (SELECT 1 FROM biz.agent_memory_settings WHERE recall_enabled) ORDER BY confirmed_at DESC,id LIMIT 8"""
        ).fetchall()
        return {"items": rows}


@router.post("/memory", status_code=201)
def remember(body: MemoryWrite, ctx: WsCtx):
    sig = signature(body)
    with ctx.tx("editor") as conn:
        old = slot(conn, "memory", body.request_id, sig)
        if old:
            return old
        return conn.execute(
            """INSERT INTO biz.agent_personal_memory(workspace_id,owner_id,request_id,create_sig,
            category,text,source_label) VALUES(biz.current_workspace_id(),biz.current_user_id(),%s,%s,%s,%s,%s)
            RETURNING """
            + MEM,
            (body.request_id, sig, body.category, body.text, body.source_label),
        ).fetchone()


@router.put("/memory/{id}")
def edit_memory(id: UUID, body: MemoryEdit, ctx: WsCtx):
    with ctx.tx("editor") as conn:
        row = conn.execute(
            """UPDATE biz.agent_personal_memory SET category=%s,text=%s,source_label=%s,
            confirmed_at=now() WHERE id=%s RETURNING """
            + MEM,
            (body.category, body.text, body.source_label, id),
        ).fetchone()
        if not row:
            raise not_found("Personal note not found.")
        return row


@router.delete("/memory/{id}", status_code=204)
def forget(id: UUID, ctx: WsCtx):
    with ctx.tx() as conn:
        if not conn.execute("DELETE FROM biz.agent_personal_memory WHERE id=%s RETURNING id", (id,)).fetchone():
            raise not_found("Personal note not found.")
    return Response(status_code=204)
