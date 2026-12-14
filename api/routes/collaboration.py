"""Risk collaboration: threaded risk comments and mitigation tasks."""

from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Path
from pydantic import BaseModel, Field

from api.context import WsCtx, audit
from api.core import serialize as ser
from api.core.errors import invalid, not_found

router = APIRouter(tags=["collaboration"])

MitigationStatus = Literal["not_started", "in_progress", "blocked", "complete"]
RiskIdPath = Annotated[str, Path(min_length=1, max_length=200)]


def _date_str(v: date | datetime | str | None) -> str | None:
    if v is None:
        return None
    if isinstance(v, datetime):
        return ser.ts(v)
    if isinstance(v, date):
        return v.isoformat()
    return str(v)


def _comment(row: dict) -> dict:
    return {
        "id": str(row["id"]),
        "risk_id": str(row["risk_id"]),
        "author_user_id": str(row["author_user_id"]) if row["author_user_id"] is not None else None,
        "author_name": row["author_name"],
        "body": row["body"],
        "created_at": ser.ts(row["created_at"]),
    }


def _mitigation_task(row: dict) -> dict:
    return {
        "id": str(row["id"]),
        "risk_id": str(row["risk_id"]),
        "title": row["title"],
        "description": row["description"],
        "assignee_name": row["assignee_name"],
        "due_date": _date_str(row["due_date"]),
        "status": row["status"],
        "progress": int(row["progress"] or 0),
        "created_by": str(row["created_by"]) if row["created_by"] is not None else None,
        "updated_at": ser.ts(row["updated_at"]),
        "created_at": ser.ts(row["created_at"]),
    }


# --- request bodies ------------------------------------------------------------------


class CommentCreate(BaseModel):
    body: str = Field(min_length=1, max_length=2000)


class MitigationTaskCreate(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    description: str | None = Field(default=None, max_length=4000)
    assignee_name: str | None = Field(default=None, max_length=120)
    due_date: date | None = None
    status: MitigationStatus = "not_started"
    progress: int = Field(default=0, ge=0, le=100)


class MitigationTaskPatch(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=300)
    description: str | None = Field(default=None, max_length=4000)
    assignee_name: str | None = Field(default=None, max_length=120)
    due_date: date | None = None
    status: MitigationStatus | None = None
    progress: int | None = Field(default=None, ge=0, le=100)


# --- risk comments -------------------------------------------------------------------


@router.get("/v1/risks/{risk_id}/comments")
def list_risk_comments(risk_id: RiskIdPath, ctx: WsCtx) -> dict:
    with ctx.tx("viewer") as conn:
        rows = conn.execute(
            "SELECT * FROM biz.risk_comments WHERE risk_id = %s ORDER BY created_at ASC, id ASC",
            (risk_id,),
        ).fetchall()
    return {"items": [_comment(r) for r in rows]}


@router.post("/v1/risks/{risk_id}/comments", status_code=201)
def add_risk_comment(risk_id: RiskIdPath, body: CommentCreate, ctx: WsCtx) -> dict:
    text = body.body.strip()
    if not text:
        raise invalid([{"field": "/body", "message": "comment body cannot be blank"}])
    with ctx.tx("editor") as conn:
        author = conn.execute(
            "SELECT coalesce(nullif(display_name, ''), email) AS name FROM biz.users WHERE id = %s",
            (ctx.user_id,),
        ).fetchone()
        author_name = author["name"] if author else "Member"
        row = conn.execute(
            "INSERT INTO biz.risk_comments (workspace_id, risk_id, author_user_id, author_name, body)"
            " VALUES (%s, %s, %s, %s, %s) RETURNING *",
            (ctx.workspace_id, risk_id, ctx.user_id, author_name, text),
        ).fetchone()
        audit(
            conn,
            ctx.workspace_id,
            ctx.user_id,
            "risk.comment_added",
            target_type="risk",
            target_id=risk_id,
            details={"comment_id": str(row["id"])},
        )
    return _comment(row)


# --- mitigation tasks ----------------------------------------------------------------


@router.get("/v1/risks/{risk_id}/tasks")
def list_risk_tasks(risk_id: RiskIdPath, ctx: WsCtx) -> dict:
    with ctx.tx("viewer") as conn:
        rows = conn.execute(
            "SELECT * FROM biz.mitigation_tasks WHERE risk_id = %s"
            " ORDER BY CASE status WHEN 'complete' THEN 1 ELSE 0 END, due_date ASC NULLS LAST, created_at DESC, id",
            (risk_id,),
        ).fetchall()
    return {"items": [_mitigation_task(r) for r in rows]}


@router.post("/v1/risks/{risk_id}/tasks", status_code=201)
def create_risk_task(risk_id: RiskIdPath, body: MitigationTaskCreate, ctx: WsCtx) -> dict:
    title = body.title.strip()
    if not title:
        raise invalid([{"field": "/title", "message": "title cannot be blank"}])
    progress = body.progress
    if body.status == "complete" and "progress" not in body.model_fields_set:
        progress = 100
    with ctx.tx("editor") as conn:
        row = conn.execute(
            "INSERT INTO biz.mitigation_tasks"
            " (workspace_id, risk_id, title, description, assignee_name, due_date, status, progress, created_by)"
            " VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING *",
            (
                ctx.workspace_id,
                risk_id,
                title,
                body.description,
                body.assignee_name.strip() if body.assignee_name else None,
                body.due_date,
                body.status,
                progress,
                ctx.user_id,
            ),
        ).fetchone()
        audit(
            conn,
            ctx.workspace_id,
            ctx.user_id,
            "risk.task_created",
            target_type="mitigation_task",
            target_id=str(row["id"]),
            details={"risk_id": risk_id, "status": row["status"]},
        )
    return _mitigation_task(row)


@router.patch("/v1/tasks/{task_id}")
def update_mitigation_task(task_id: UUID, body: MitigationTaskPatch, ctx: WsCtx) -> dict:
    fields = body.model_fields_set
    with ctx.tx("editor") as conn:
        cur = conn.execute(
            "SELECT * FROM biz.mitigation_tasks WHERE id = %s FOR UPDATE",
            (task_id,),
        ).fetchone()
        if cur is None:
            raise not_found("mitigation task not found")

        next_status = body.status if ("status" in fields and body.status is not None) else cur["status"]
        if "progress" in fields and body.progress is not None:
            next_progress = body.progress
        elif "status" in fields and body.status == "complete":
            next_progress = 100
        else:
            next_progress = int(cur["progress"] or 0)

        row = conn.execute(
            "UPDATE biz.mitigation_tasks SET"
            " title = CASE WHEN %(set_title)s THEN %(title)s ELSE title END,"
            " description = CASE WHEN %(set_desc)s THEN %(desc)s ELSE description END,"
            " assignee_name = CASE WHEN %(set_assignee)s THEN %(assignee)s ELSE assignee_name END,"
            " due_date = CASE WHEN %(set_due)s THEN %(due)s ELSE due_date END,"
            " status = %(st)s,"
            " progress = %(prog)s,"
            " updated_at = now()"
            " WHERE id = %(id)s RETURNING *",
            {
                "set_title": "title" in fields and body.title is not None,
                "title": (body.title or "").strip(),
                "set_desc": "description" in fields,
                "desc": body.description,
                "set_assignee": "assignee_name" in fields,
                "assignee": body.assignee_name.strip() if body.assignee_name else None,
                "set_due": "due_date" in fields,
                "due": body.due_date,
                "st": next_status,
                "prog": next_progress,
                "id": task_id,
            },
        ).fetchone()
        audit(
            conn,
            ctx.workspace_id,
            ctx.user_id,
            "risk.task_updated",
            target_type="mitigation_task",
            target_id=str(task_id),
            details={
                "risk_id": str(row["risk_id"]),
                "status": row["status"],
                "progress": int(row["progress"] or 0),
                "fields": sorted(fields),
            },
        )
    return _mitigation_task(row)
