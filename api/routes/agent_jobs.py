"""Private Agent Tasks. The normal workspace session/role checks and database RLS both apply."""

from datetime import UTC, datetime
from typing import Literal
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Query
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator

from api import agent_alerts
from api import agent_jobs as jobs
from api.context import WsCtx
from api.core.errors import conflict, not_found

router = APIRouter(prefix="/v1/agent/tasks", tags=["agent tasks"])


class RequestBody(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class CreateTask(RequestBody):
    request_id: UUID
    title: str = Field(min_length=1, max_length=120)
    kind: Literal["risk_brief", "score_watch", "supplier_watch", "route_watch", "source_stale_watch"]
    cadence: Literal["once", "daily", "weekly"]
    timezone: str = Field(min_length=1, max_length=80)
    first_run_at: AwareDatetime
    risk_id: UUID | None = None
    entity_id: UUID | None = None
    source_id: UUID | None = None
    stale_after_hours: int | None = Field(None, ge=1, le=720, strict=True)
    threshold: int | None = Field(None, ge=0, le=100, strict=True)

    @model_validator(mode="after")
    def valid_schedule(self):
        try:
            ZoneInfo(self.timezone)
        except (ZoneInfoNotFoundError, ValueError):
            raise ValueError("Use an IANA time zone.") from None
        if not 2000 <= self.first_run_at.year <= 2099:
            raise ValueError("Use a schedule date from 2000 to 2099.")
        required = {
            "risk_brief": set(),
            "score_watch": {"risk_id", "threshold"},
            "supplier_watch": {"entity_id", "threshold"},
            "route_watch": {"entity_id", "threshold"},
            "source_stale_watch": {"source_id", "stale_after_hours"},
        }[self.kind]
        present = {
            k
            for k in ("risk_id", "entity_id", "source_id", "threshold", "stale_after_hours")
            if getattr(self, k) is not None
        }
        if required != present:
            raise ValueError("Choose only the target and threshold for this task type.")
        return self


class Action(RequestBody):
    action: Literal["pause", "resume", "cancel"]


class RunNow(RequestBody):
    request_id: UUID


@router.post("", status_code=201)
def create(body: CreateTask, ctx: WsCtx):
    data = body.model_dump()
    with ctx.tx("editor") as conn:
        if body.risk_id and not conn.execute("SELECT 1 FROM biz.risks WHERE id=%s", (body.risk_id,)).fetchone():
            raise not_found("Risk not found in this workspace.")
        if body.source_id and not conn.execute("SELECT 1 FROM biz.sources WHERE id=%s", (body.source_id,)).fetchone():
            raise not_found("Source not found in this workspace.")
        if body.entity_id:
            expected = {"supplier_watch": "supplier", "route_watch": "route"}[body.kind]
            if not conn.execute(
                "SELECT 1 FROM biz.entities WHERE id=%s AND kind=%s", (body.entity_id, expected)
            ).fetchone():
                raise not_found("Entity not found for this watch in this workspace.")
        row = conn.execute(
            """INSERT INTO biz.agent_tasks
            (workspace_id,owner_id,request_id,title,kind,cadence,timezone,first_run_at,next_run_at,risk_id,threshold,entity_id,source_id,stale_after_hours)
            VALUES (biz.current_workspace_id(),biz.current_user_id(),%(request_id)s,%(title)s,%(kind)s,%(cadence)s,
                    %(timezone)s,%(first_run_at)s,%(first_run_at)s,%(risk_id)s,%(threshold)s,%(entity_id)s,%(source_id)s,%(stale_after_hours)s)
            ON CONFLICT(workspace_id,owner_id,request_id) DO NOTHING RETURNING id""",
            data,
        ).fetchone()
        if row:
            return jobs.task_row(conn, row["id"])
        prev = conn.execute(
            "SELECT " + jobs.TASK_FIELDS + " FROM biz.agent_tasks WHERE request_id=%s", (body.request_id,)
        ).fetchone()
        if any(prev[k] != v for k, v in data.items() if k != "request_id"):
            raise conflict("This request ID already created a different task.")
        return prev


@router.get("")
def list_tasks(ctx: WsCtx, limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0, le=10000)):
    with ctx.tx() as conn:
        return {
            "items": conn.execute(
                "SELECT " + jobs.TASK_FIELDS + " FROM biz.agent_tasks ORDER BY created_at DESC,id LIMIT %s OFFSET %s",
                (limit, offset),
            ).fetchall()
        }


class AlertSettings(RequestBody):
    enabled: bool = True
    timezone: str = Field("UTC", min_length=1, max_length=80)
    quiet_start_minute: int | None = Field(None, ge=0, le=1439, strict=True)
    quiet_end_minute: int | None = Field(None, ge=0, le=1439, strict=True)

    @model_validator(mode="after")
    def validate_window(self):
        try:
            ZoneInfo(self.timezone)
        except (ZoneInfoNotFoundError, ValueError):
            raise ValueError("Use an IANA time zone.") from None
        a, b = self.quiet_start_minute, self.quiet_end_minute
        if (a is None) != (b is None) or (a is not None and a == b):
            raise ValueError("Specify two different local times, or omit both.")
        return self


@router.get("/alerts")
def alerts(
    ctx: WsCtx, limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0, le=10000), unread: bool = False
):
    with ctx.tx() as conn:
        return {"items": agent_alerts.inbox(conn, limit, offset, unread)}


@router.get("/alerts/settings")
def read_settings(ctx: WsCtx):
    with ctx.tx() as conn:
        return agent_alerts.settings(conn)


@router.put("/alerts/settings")
def write_settings(body: AlertSettings, ctx: WsCtx):
    with ctx.tx("editor") as conn:
        return agent_alerts.save_settings(conn, body.model_dump())


@router.post("/alerts/{alert_id}/read")
def read_alert(alert_id: UUID, ctx: WsCtx):
    with ctx.tx("editor") as conn:
        return agent_alerts.mark_read(conn, alert_id)


@router.get("/{task_id}")
def task_detail(task_id: UUID, ctx: WsCtx):
    with ctx.tx() as conn:
        task = jobs.task_row(conn, task_id)
        task["runs"] = conn.execute(
            "SELECT " + jobs.RUN_FIELDS + " FROM biz.agent_runs WHERE task_id=%s ORDER BY created_at DESC,id LIMIT 50",
            (task_id,),
        ).fetchall()
        return task


@router.patch("/{task_id}")
def control_task(task_id: UUID, body: Action, ctx: WsCtx):
    with ctx.tx("editor") as conn:
        return jobs.set_action(conn, task_id, body.action, datetime.now(UTC))


@router.post("/{task_id}/runs", status_code=202)
def run_now(task_id: UUID, body: RunNow, ctx: WsCtx):
    with ctx.tx("editor") as conn:
        task = jobs.task_row(conn, task_id, True)
        if task["state"] != "active":
            raise conflict("Resume the task before starting a run.")
        return jobs.enqueue(conn, task_id, "m:" + str(body.request_id), datetime.now(UTC))


@router.post("/{task_id}/runs/{run_id}/retry", status_code=202)
def retry(task_id: UUID, run_id: UUID, ctx: WsCtx):
    with ctx.tx("editor") as conn:
        task = jobs.task_row(conn, task_id, True)
        r = jobs.run_row(conn, task_id, run_id)
        if task["state"] != "active" or r["status"] not in ("failed", "queued") or r["attempts"] >= 3:
            raise conflict("This run cannot be retried.")
        if r["status"] == "failed":
            conn.execute(
                """UPDATE biz.agent_runs SET status='queued',error_code=NULL,finished_at=NULL
                            WHERE id=%s""",
                (run_id,),
            )
            jobs.event(conn, task_id, run_id, "retry")
        return jobs.run_row(conn, task_id, run_id)


@router.get("/{task_id}/runs/{run_id}/events")
def events(task_id: UUID, run_id: UUID, ctx: WsCtx, after: int = Query(0, ge=0), limit: int = Query(100, ge=1, le=100)):
    with ctx.tx() as conn:
        jobs.run_row(conn, task_id, run_id)
        return {
            "items": conn.execute(
                """SELECT cursor,event,at FROM biz.agent_run_events
            WHERE run_id=%s AND cursor>%s ORDER BY cursor LIMIT %s""",
                (run_id, after, limit),
            ).fetchall()
        }
