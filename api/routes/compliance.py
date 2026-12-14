"""Compliance portal: regulatory tracking, compliance tasks, versioned documents, summary index, and audit logs."""

from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field

from api.context import WsCtx, audit
from api.core import serialize as ser
from api.core.errors import invalid, not_found

router = APIRouter(tags=["compliance"])

RegulationStatus = Literal["compliant", "review", "at_risk", "non_compliant"]
GapSeverity = Literal["none", "low", "medium", "high", "critical"]
TaskPriority = Literal["low", "medium", "high", "critical"]
ComplianceTaskStatus = Literal["not_started", "in_progress", "blocked", "complete"]

STATUS_WEIGHTS: dict[str, int] = {
    "compliant": 100,
    "review": 75,
    "at_risk": 50,
    "non_compliant": 15,
}


def _like(q: str) -> str:
    return "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


def _date_str(v: date | datetime | str | None) -> str | None:
    if v is None:
        return None
    if isinstance(v, datetime):
        return ser.ts(v)
    if isinstance(v, date):
        return v.isoformat()
    return str(v)


def _band(index: int) -> str:
    if index >= 85:
        return "green"
    if index >= 70:
        return "amber"
    return "red"


def _reg(row: dict) -> dict:
    return {
        "id": str(row["id"]),
        "code": row["code"],
        "title": row["title"],
        "jurisdiction": row["jurisdiction"],
        "category": row["category"],
        "status": row["status"],
        "gap_severity": row["gap_severity"],
        "linked_risk_ids": [str(x) for x in (row["linked_risk_ids"] or [])],
        "notes": row["notes"],
        "effective_date": _date_str(row["effective_date"]),
        "updated_at": ser.ts(row["updated_at"]),
        "created_at": ser.ts(row["created_at"]),
    }


def _task(row: dict) -> dict:
    return {
        "id": str(row["id"]),
        "regulation_id": str(row["regulation_id"]) if row["regulation_id"] is not None else None,
        "title": row["title"],
        "description": row["description"],
        "assignee_name": row["assignee_name"],
        "priority": row["priority"],
        "status": row["status"],
        "due_date": _date_str(row["due_date"]),
        "evidence_note": row["evidence_note"],
        "created_by": str(row["created_by"]) if row["created_by"] is not None else None,
        "updated_at": ser.ts(row["updated_at"]),
        "created_at": ser.ts(row["created_at"]),
    }


def _doc(row: dict) -> dict:
    return {
        "id": str(row["id"]),
        "regulation_ref": row["regulation_ref"],
        "title": row["title"],
        "doc_type": row["doc_type"],
        "version": int(row["version"]),
        "file_name": row["file_name"],
        "file_size_bytes": int(row["file_size_bytes"] or 0),
        "uploaded_by": str(row["uploaded_by"]) if row["uploaded_by"] is not None else None,
        "uploaded_by_name": row["uploaded_by_name"],
        "effective_date": _date_str(row["effective_date"]),
        "created_at": ser.ts(row["created_at"]),
    }


def _audit_entry(row: dict) -> dict:
    return {
        "id": int(row["id"]),
        "actor_type": row["actor_type"],
        "actor_user_id": str(row["actor_user_id"]) if row["actor_user_id"] is not None else None,
        "actor_email": row["actor_email"],
        "actor_name": row["actor_display_name"] or row["actor_email"],
        "action": row["action"],
        "target_type": row["target_type"],
        "target_id": row["target_id"],
        "details": row["details"] or {},
        "created_at": ser.ts(row["created_at"]),
    }


# --- request bodies ------------------------------------------------------------------


class RegulationCreate(BaseModel):
    code: str = Field(min_length=1, max_length=80)
    title: str = Field(min_length=1, max_length=300)
    jurisdiction: str = Field(default="Global", min_length=1, max_length=120)
    category: str = Field(default="trade", min_length=1, max_length=80)
    status: RegulationStatus = "review"
    gap_severity: GapSeverity | None = None
    linked_risk_ids: list[str] = Field(default_factory=list, max_length=100)
    notes: str | None = Field(default=None, max_length=4000)
    effective_date: date | None = None


class RegulationPatch(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=300)
    jurisdiction: str | None = Field(default=None, min_length=1, max_length=120)
    category: str | None = Field(default=None, min_length=1, max_length=80)
    status: RegulationStatus | None = None
    gap_severity: GapSeverity | None = None
    linked_risk_ids: list[str] | None = Field(default=None, max_length=100)
    notes: str | None = Field(default=None, max_length=4000)
    effective_date: date | None = None


class ComplianceTaskCreate(BaseModel):
    regulation_id: UUID | None = None
    title: str = Field(min_length=1, max_length=300)
    description: str | None = Field(default=None, max_length=4000)
    assignee_name: str | None = Field(default=None, max_length=120)
    priority: TaskPriority = "medium"
    status: ComplianceTaskStatus = "not_started"
    due_date: date | None = None
    evidence_note: str | None = Field(default=None, max_length=4000)


class ComplianceTaskPatch(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=300)
    description: str | None = Field(default=None, max_length=4000)
    assignee_name: str | None = Field(default=None, max_length=120)
    priority: TaskPriority | None = None
    status: ComplianceTaskStatus | None = None
    due_date: date | None = None
    evidence_note: str | None = Field(default=None, max_length=4000)


class ComplianceDocumentCreate(BaseModel):
    regulation_ref: str = Field(default="", max_length=120)
    title: str = Field(min_length=1, max_length=300)
    doc_type: str = Field(default="policy", min_length=1, max_length=80)
    file_name: str = Field(min_length=1, max_length=300)
    file_size_bytes: int = Field(default=0, ge=0)
    effective_date: date | None = None


# --- summary -------------------------------------------------------------------------


@router.get("/v1/compliance/summary")
def compliance_summary(ctx: WsCtx) -> dict:
    with ctx.tx("viewer") as conn:
        regs = conn.execute(
            "SELECT status, gap_severity FROM biz.compliance_regulations"
        ).fetchall()
        task_counts = conn.execute(
            "SELECT count(*) FILTER (WHERE status <> 'complete') AS open_tasks,"
            " count(*) FILTER (WHERE status <> 'complete' AND due_date IS NOT NULL AND due_date::date < CURRENT_DATE)"
            " AS overdue_tasks"
            " FROM biz.compliance_tasks"
        ).fetchone()
        docs_count = conn.execute("SELECT count(*) AS n FROM biz.compliance_documents").fetchone()["n"]
        recent = conn.execute(
            "SELECT * FROM biz.compliance_regulations ORDER BY updated_at DESC, created_at DESC, id LIMIT 6"
        ).fetchall()

    if regs:
        total = sum(STATUS_WEIGHTS.get(r["status"], 50) for r in regs)
        compliance_index = int(round(total / len(regs)))
    else:
        compliance_index = 100

    open_gaps = sum(1 for r in regs if r["status"] != "compliant")
    critical_gaps = sum(1 for r in regs if r["status"] != "compliant" and r["gap_severity"] == "critical")

    return {
        "compliance_index": compliance_index,
        "band": _band(compliance_index),
        "regulations_count": len(regs),
        "open_gaps": open_gaps,
        "critical_gaps": critical_gaps,
        "overdue_tasks": int(task_counts["overdue_tasks"] or 0),
        "open_tasks": int(task_counts["open_tasks"] or 0),
        "documents_count": int(docs_count or 0),
        "recent_updates": [_reg(r) for r in recent],
    }


# --- regulations ---------------------------------------------------------------------


@router.get("/v1/compliance/regulations")
def list_regulations(
    ctx: WsCtx,
    q: Annotated[str | None, Query(max_length=120)] = None,
    category: Annotated[str | None, Query(max_length=80)] = None,
    jurisdiction: Annotated[str | None, Query(max_length=120)] = None,
    status: RegulationStatus | None = None,
) -> dict:
    q_clean = q.strip() if q else None
    cat_clean = category.strip() if category else None
    jur_clean = jurisdiction.strip() if jurisdiction else None
    with ctx.tx("viewer") as conn:
        rows = conn.execute(
            "SELECT * FROM biz.compliance_regulations"
            " WHERE (%(q)s::text IS NULL OR code ILIKE %(q)s OR title ILIKE %(q)s"
            "        OR jurisdiction ILIKE %(q)s OR category ILIKE %(q)s OR coalesce(notes, '') ILIKE %(q)s)"
            " AND (%(cat)s::text IS NULL OR lower(category) = lower(%(cat)s))"
            " AND (%(jur)s::text IS NULL OR lower(jurisdiction) = lower(%(jur)s))"
            " AND (%(st)s::text IS NULL OR status = %(st)s)"
            " ORDER BY updated_at DESC, created_at DESC, id",
            {
                "q": _like(q_clean) if q_clean else None,
                "cat": cat_clean or None,
                "jur": jur_clean or None,
                "st": status,
            },
        ).fetchall()
    return {"items": [_reg(r) for r in rows]}


@router.post("/v1/compliance/regulations", status_code=201)
def create_regulation(body: RegulationCreate, ctx: WsCtx) -> dict:
    code = body.code.strip()
    title = body.title.strip()
    if not code:
        raise invalid([{"field": "/code", "message": "code cannot be blank"}])
    if not title:
        raise invalid([{"field": "/title", "message": "title cannot be blank"}])
    gap = None if body.gap_severity in (None, "none") else body.gap_severity
    with ctx.tx("editor") as conn:
        row = conn.execute(
            "INSERT INTO biz.compliance_regulations"
            " (workspace_id, code, title, jurisdiction, category, status, gap_severity,"
            "  linked_risk_ids, notes, effective_date)"
            " VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING *",
            (
                ctx.workspace_id,
                code,
                title,
                body.jurisdiction.strip(),
                body.category.strip(),
                body.status,
                gap,
                [str(x) for x in body.linked_risk_ids],
                body.notes,
                body.effective_date,
            ),
        ).fetchone()
        audit(
            conn,
            ctx.workspace_id,
            ctx.user_id,
            "compliance.reg_created",
            target_type="compliance_regulation",
            target_id=str(row["id"]),
            details={"code": row["code"], "status": row["status"], "gap_severity": row["gap_severity"]},
        )
    return _reg(row)


@router.patch("/v1/compliance/regulations/{reg_id}")
def update_regulation(reg_id: UUID, body: RegulationPatch, ctx: WsCtx) -> dict:
    fields = body.model_fields_set
    with ctx.tx("editor") as conn:
        cur = conn.execute(
            "SELECT * FROM biz.compliance_regulations WHERE id = %s FOR UPDATE",
            (reg_id,),
        ).fetchone()
        if cur is None:
            raise not_found("regulation not found")
        row = conn.execute(
            "UPDATE biz.compliance_regulations SET"
            " title = CASE WHEN %(set_title)s THEN %(title)s ELSE title END,"
            " jurisdiction = CASE WHEN %(set_jur)s THEN %(jur)s ELSE jurisdiction END,"
            " category = CASE WHEN %(set_cat)s THEN %(cat)s ELSE category END,"
            " status = CASE WHEN %(set_st)s THEN %(st)s ELSE status END,"
            " gap_severity = CASE WHEN %(set_gap)s THEN %(gap)s ELSE gap_severity END,"
            " linked_risk_ids = CASE WHEN %(set_risks)s THEN %(risks)s ELSE linked_risk_ids END,"
            " notes = CASE WHEN %(set_notes)s THEN %(notes)s ELSE notes END,"
            " effective_date = CASE WHEN %(set_eff)s THEN %(eff)s ELSE effective_date END,"
            " updated_at = now()"
            " WHERE id = %(id)s RETURNING *",
            {
                "set_title": "title" in fields and body.title is not None,
                "title": (body.title or "").strip(),
                "set_jur": "jurisdiction" in fields and body.jurisdiction is not None,
                "jur": (body.jurisdiction or "").strip(),
                "set_cat": "category" in fields and body.category is not None,
                "cat": (body.category or "").strip(),
                "set_st": "status" in fields and body.status is not None,
                "st": body.status,
                "set_gap": "gap_severity" in fields,
                "gap": None if body.gap_severity in (None, "none") else body.gap_severity,
                "set_risks": "linked_risk_ids" in fields and body.linked_risk_ids is not None,
                "risks": [str(x) for x in (body.linked_risk_ids or [])],
                "set_notes": "notes" in fields,
                "notes": body.notes,
                "set_eff": "effective_date" in fields,
                "eff": body.effective_date,
                "id": reg_id,
            },
        ).fetchone()
        audit(
            conn,
            ctx.workspace_id,
            ctx.user_id,
            "compliance.reg_updated",
            target_type="compliance_regulation",
            target_id=str(reg_id),
            details={"fields": sorted(fields), "status": row["status"], "gap_severity": row["gap_severity"]},
        )
    return _reg(row)


# --- compliance tasks ----------------------------------------------------------------


@router.get("/v1/compliance/tasks")
def list_compliance_tasks(
    ctx: WsCtx,
    status: ComplianceTaskStatus | None = None,
    regulation_id: UUID | None = None,
    priority: TaskPriority | None = None,
) -> dict:
    with ctx.tx("viewer") as conn:
        rows = conn.execute(
            "SELECT * FROM biz.compliance_tasks"
            " WHERE (%(st)s::text IS NULL OR status = %(st)s)"
            " AND (%(reg)s::uuid IS NULL OR regulation_id = %(reg)s)"
            " AND (%(prio)s::text IS NULL OR priority = %(prio)s)"
            " ORDER BY CASE status WHEN 'complete' THEN 1 ELSE 0 END, due_date ASC NULLS LAST, created_at DESC, id",
            {"st": status, "reg": regulation_id, "prio": priority},
        ).fetchall()
    return {"items": [_task(r) for r in rows]}


@router.post("/v1/compliance/tasks", status_code=201)
def create_compliance_task(body: ComplianceTaskCreate, ctx: WsCtx) -> dict:
    title = body.title.strip()
    if not title:
        raise invalid([{"field": "/title", "message": "title cannot be blank"}])
    evidence = body.evidence_note.strip() if body.evidence_note is not None else None
    if body.status == "complete" and not evidence:
        raise invalid(
            [{"field": "/evidence_note", "message": "evidence_note is required when completing a compliance task"}],
            detail="evidence_note is required to mark a compliance task complete",
        )
    with ctx.tx("editor") as conn:
        if body.regulation_id is not None:
            exists = conn.execute(
                "SELECT 1 FROM biz.compliance_regulations WHERE id = %s",
                (body.regulation_id,),
            ).fetchone()
            if exists is None:
                raise not_found("regulation not found")
        row = conn.execute(
            "INSERT INTO biz.compliance_tasks"
            " (workspace_id, regulation_id, title, description, assignee_name, priority, status,"
            "  due_date, evidence_note, created_by)"
            " VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING *",
            (
                ctx.workspace_id,
                body.regulation_id,
                title,
                body.description,
                body.assignee_name.strip() if body.assignee_name else None,
                body.priority,
                body.status,
                body.due_date,
                evidence,
                ctx.user_id,
            ),
        ).fetchone()
        audit(
            conn,
            ctx.workspace_id,
            ctx.user_id,
            "compliance.task_created",
            target_type="compliance_task",
            target_id=str(row["id"]),
            details={"priority": row["priority"], "status": row["status"]},
        )
    return _task(row)


@router.patch("/v1/compliance/tasks/{task_id}")
def update_compliance_task(task_id: UUID, body: ComplianceTaskPatch, ctx: WsCtx) -> dict:
    fields = body.model_fields_set
    with ctx.tx("editor") as conn:
        cur = conn.execute(
            "SELECT * FROM biz.compliance_tasks WHERE id = %s FOR UPDATE",
            (task_id,),
        ).fetchone()
        if cur is None:
            raise not_found("compliance task not found")

        next_status = body.status if ("status" in fields and body.status is not None) else cur["status"]
        if "evidence_note" in fields:
            next_evidence = body.evidence_note.strip() if body.evidence_note is not None else None
        else:
            next_evidence = cur["evidence_note"]

        # User Story 2.9: marking a compliance task complete requires an evidence note.
        if next_status == "complete" and not (next_evidence or "").strip():
            raise invalid(
                [{"field": "/evidence_note", "message": "evidence_note is required when completing a compliance task"}],
                detail="evidence_note is required to mark a compliance task complete",
            )

        row = conn.execute(
            "UPDATE biz.compliance_tasks SET"
            " title = CASE WHEN %(set_title)s THEN %(title)s ELSE title END,"
            " description = CASE WHEN %(set_desc)s THEN %(desc)s ELSE description END,"
            " assignee_name = CASE WHEN %(set_assignee)s THEN %(assignee)s ELSE assignee_name END,"
            " priority = CASE WHEN %(set_prio)s THEN %(prio)s ELSE priority END,"
            " status = %(st)s,"
            " due_date = CASE WHEN %(set_due)s THEN %(due)s ELSE due_date END,"
            " evidence_note = %(ev)s,"
            " updated_at = now()"
            " WHERE id = %(id)s RETURNING *",
            {
                "set_title": "title" in fields and body.title is not None,
                "title": (body.title or "").strip(),
                "set_desc": "description" in fields,
                "desc": body.description,
                "set_assignee": "assignee_name" in fields,
                "assignee": body.assignee_name.strip() if body.assignee_name else None,
                "set_prio": "priority" in fields and body.priority is not None,
                "prio": body.priority,
                "st": next_status,
                "set_due": "due_date" in fields,
                "due": body.due_date,
                "ev": next_evidence,
                "id": task_id,
            },
        ).fetchone()
        audit(
            conn,
            ctx.workspace_id,
            ctx.user_id,
            "compliance.task_updated",
            target_type="compliance_task",
            target_id=str(task_id),
            details={"fields": sorted(fields), "status": row["status"]},
        )
    return _task(row)


# --- compliance documents ------------------------------------------------------------


@router.get("/v1/compliance/documents")
def list_compliance_documents(
    ctx: WsCtx,
    regulation_ref: Annotated[str | None, Query(max_length=120)] = None,
    doc_type: Annotated[str | None, Query(max_length=80)] = None,
    q: Annotated[str | None, Query(max_length=120)] = None,
) -> dict:
    q_clean = q.strip() if q else None
    ref_clean = regulation_ref.strip() if regulation_ref else None
    type_clean = doc_type.strip() if doc_type else None
    with ctx.tx("viewer") as conn:
        rows = conn.execute(
            "SELECT * FROM biz.compliance_documents"
            " WHERE (%(ref)s::text IS NULL OR lower(regulation_ref) = lower(%(ref)s))"
            " AND (%(dt)s::text IS NULL OR lower(doc_type) = lower(%(dt)s))"
            " AND (%(q)s::text IS NULL OR title ILIKE %(q)s OR file_name ILIKE %(q)s OR regulation_ref ILIKE %(q)s)"
            " ORDER BY created_at DESC, version DESC, id",
            {
                "ref": ref_clean or None,
                "dt": type_clean or None,
                "q": _like(q_clean) if q_clean else None,
            },
        ).fetchall()
    return {"items": [_doc(r) for r in rows]}


@router.post("/v1/compliance/documents", status_code=201)
def upload_compliance_document(body: ComplianceDocumentCreate, ctx: WsCtx) -> dict:
    title = body.title.strip()
    reg_ref = body.regulation_ref.strip()
    file_name = body.file_name.strip()
    if not title:
        raise invalid([{"field": "/title", "message": "title cannot be blank"}])
    if not file_name:
        raise invalid([{"field": "/file_name", "message": "file_name cannot be blank"}])
    with ctx.tx("editor") as conn:
        next_version = conn.execute(
            "SELECT coalesce(max(version), 0) + 1 AS v FROM biz.compliance_documents"
            " WHERE workspace_id = %s AND regulation_ref = %s AND title = %s",
            (ctx.workspace_id, reg_ref, title),
        ).fetchone()["v"]
        uploader = conn.execute(
            "SELECT coalesce(nullif(display_name, ''), email) AS name FROM biz.users WHERE id = %s",
            (ctx.user_id,),
        ).fetchone()
        uploader_name = uploader["name"] if uploader else None
        row = conn.execute(
            "INSERT INTO biz.compliance_documents"
            " (workspace_id, regulation_ref, title, doc_type, version, file_name, file_size_bytes,"
            "  uploaded_by, uploaded_by_name, effective_date)"
            " VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING *",
            (
                ctx.workspace_id,
                reg_ref,
                title,
                body.doc_type.strip(),
                next_version,
                file_name,
                body.file_size_bytes,
                ctx.user_id,
                uploader_name,
                body.effective_date,
            ),
        ).fetchone()
        audit(
            conn,
            ctx.workspace_id,
            ctx.user_id,
            "compliance.doc_uploaded",
            target_type="compliance_document",
            target_id=str(row["id"]),
            details={"regulation_ref": reg_ref, "doc_type": row["doc_type"], "version": int(row["version"])},
        )
    return _doc(row)


# --- compliance audit logs -----------------------------------------------------------


@router.get("/v1/compliance/audit-logs")
def list_compliance_audit_logs(
    ctx: WsCtx,
    action: Annotated[str | None, Query(max_length=100)] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
) -> dict:
    act = action.strip() if action else None
    prefix = f"{act}.%" if (act and "." not in act) else None
    with ctx.tx("viewer") as conn:
        rows = conn.execute(
            "SELECT a.*, u.email AS actor_email, u.display_name AS actor_display_name"
            " FROM biz.audit_log a"
            " LEFT JOIN biz.users u ON u.id = a.actor_user_id"
            " WHERE (%(act)s::text IS NULL OR a.action = %(act)s"
            "        OR (%(prefix)s::text IS NOT NULL AND a.action LIKE %(prefix)s))"
            " ORDER BY a.created_at DESC, a.id DESC LIMIT %(lim)s",
            {"act": act or None, "prefix": prefix, "lim": limit},
        ).fetchall()
    return {"items": [_audit_entry(r) for r in rows]}
