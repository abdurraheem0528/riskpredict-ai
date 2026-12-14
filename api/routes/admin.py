"""System Admin portal: overview, user & RBAC management, thresholds, notification templates, security policy, audit logs."""

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field

from api.context import WsCtx, audit
from api.core import serialize as ser
from api.core.errors import bad_request, conflict, forbidden, invalid, not_found

router = APIRouter(tags=["admin"])

WorkspaceRole = Literal["owner", "admin", "editor", "viewer"]
PortalRole = Literal["risk_manager", "compliance_officer", "executive", "system_admin", "analyst"]
TemplateChannel = Literal["email", "sms", "in_app"]

DEFAULT_SECURITY_POLICY: dict = {
    "mfa_enforced_roles": [],
    "session_timeout_minutes": 60,
    "password_min_length": 12,
    "retention_days": 365,
    "high_threshold": 60.0,
    "critical_threshold": 80.0,
}

RBAC_MATRIX: list[dict] = [
    {
        "portal_role": "system_admin",
        "label": "System Admin",
        "workspace_role": "admin",
        "description": "Full platform governance, RBAC administration, thresholds, templates, security policies, and audit trails.",
        "modules": {
            "dashboard": {"view": True, "create": True, "edit": True, "delete": True},
            "risks": {"view": True, "create": True, "edit": True, "delete": True},
            "compliance": {"view": True, "create": True, "edit": True, "delete": True},
            "scenarios": {"view": True, "create": True, "edit": True, "delete": True},
            "collaboration": {"view": True, "create": True, "edit": True, "delete": True},
            "admin": {"view": True, "create": True, "edit": True, "delete": True},
        },
    },
    {
        "portal_role": "risk_manager",
        "label": "Risk Manager",
        "workspace_role": "editor",
        "description": "Manages supply-chain risks, entities, scenarios, alerts, and mitigation tasks.",
        "modules": {
            "dashboard": {"view": True, "create": True, "edit": True, "delete": False},
            "risks": {"view": True, "create": True, "edit": True, "delete": False},
            "compliance": {"view": True, "create": False, "edit": False, "delete": False},
            "scenarios": {"view": True, "create": True, "edit": True, "delete": True},
            "collaboration": {"view": True, "create": True, "edit": True, "delete": False},
            "admin": {"view": False, "create": False, "edit": False, "delete": False},
        },
    },
    {
        "portal_role": "compliance_officer",
        "label": "Compliance Officer",
        "workspace_role": "editor",
        "description": "Manages regulatory tracking, compliance tasks, evidence documentation, and audit review.",
        "modules": {
            "dashboard": {"view": True, "create": False, "edit": False, "delete": False},
            "risks": {"view": True, "create": False, "edit": True, "delete": False},
            "compliance": {"view": True, "create": True, "edit": True, "delete": False},
            "scenarios": {"view": True, "create": False, "edit": False, "delete": False},
            "collaboration": {"view": True, "create": True, "edit": True, "delete": False},
            "admin": {"view": False, "create": False, "edit": False, "delete": False},
        },
    },
    {
        "portal_role": "analyst",
        "label": "Analyst",
        "workspace_role": "editor",
        "description": "Investigates anomalies, runs what-if scenarios, adds comments, and updates mitigation tasks.",
        "modules": {
            "dashboard": {"view": True, "create": False, "edit": False, "delete": False},
            "risks": {"view": True, "create": False, "edit": True, "delete": False},
            "compliance": {"view": True, "create": True, "edit": True, "delete": False},
            "scenarios": {"view": True, "create": True, "edit": True, "delete": False},
            "collaboration": {"view": True, "create": True, "edit": True, "delete": False},
            "admin": {"view": False, "create": False, "edit": False, "delete": False},
        },
    },
    {
        "portal_role": "executive",
        "label": "Executive",
        "workspace_role": "viewer",
        "description": "Read-only executive oversight across KPIs, risk posture, compliance index, and board summaries.",
        "modules": {
            "dashboard": {"view": True, "create": False, "edit": False, "delete": False},
            "risks": {"view": True, "create": False, "edit": False, "delete": False},
            "compliance": {"view": True, "create": False, "edit": False, "delete": False},
            "scenarios": {"view": True, "create": False, "edit": False, "delete": False},
            "collaboration": {"view": True, "create": False, "edit": False, "delete": False},
            "admin": {"view": False, "create": False, "edit": False, "delete": False},
        },
    },
]

# Uses SECURITY DEFINER biz.auth_mfa_for_user(u.id) so reading coworkers' MFA
# status does not fail against biz.mfa_settings's user_id = current_user_id() RLS.
_ADMIN_USER_SELECT = """
SELECT u.id, u.email, u.display_name, u.last_sign_in_at, u.disabled_at, u.created_at,
       m.role, m.portal_role, m.created_at AS joined_at,
       coalesce((SELECT f.enabled FROM biz.auth_mfa_for_user(u.id) f LIMIT 1), false) AS mfa_enabled
FROM biz.memberships m
JOIN biz.users u ON u.id = m.user_id
"""


def _policy(row: dict | None, workspace_id: UUID) -> dict:
    if row is None:
        return {
            "workspace_id": str(workspace_id),
            **DEFAULT_SECURITY_POLICY,
            "updated_at": None,
        }
    return {
        "workspace_id": str(row["workspace_id"]),
        "mfa_enforced_roles": list(row["mfa_enforced_roles"] or []),
        "session_timeout_minutes": int(row["session_timeout_minutes"]),
        "password_min_length": int(row["password_min_length"]),
        "retention_days": int(row["retention_days"]),
        "high_threshold": ser.r1(row["high_threshold"]),
        "critical_threshold": ser.r1(row["critical_threshold"]),
        "updated_at": ser.ts(row["updated_at"]),
    }


def _admin_user(row: dict) -> dict:
    return {
        "id": str(row["id"]),
        "email": row["email"],
        "display_name": row["display_name"],
        "role": row["role"],
        "portal_role": row["portal_role"],
        "mfa_enabled": bool(row["mfa_enabled"]),
        "disabled": row["disabled_at"] is not None,
        "disabled_at": ser.ts(row["disabled_at"]),
        "last_sign_in_at": ser.ts(row["last_sign_in_at"]),
        "joined_at": ser.ts(row["joined_at"]),
        "created_at": ser.ts(row["created_at"]),
    }


def _template(row: dict) -> dict:
    return {
        "id": str(row["id"]),
        "channel": row["channel"],
        "name": row["name"],
        "subject": row["subject"],
        "body": row["body"],
        "version": int(row["version"]),
        "updated_at": ser.ts(row["updated_at"]),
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


def _owner_count(conn, ws: UUID) -> int:
    return int(
        conn.execute(
            "SELECT count(*) AS n FROM biz.memberships WHERE workspace_id = %s AND role = 'owner'",
            (ws,),
        ).fetchone()["n"]
    )


def _require_reason(reason: str) -> str:
    clean = reason.strip()
    if len(clean) < 10:
        raise invalid(
            [{"field": "/reason", "message": "reason must be at least 10 characters"}],
            detail="a reason of at least 10 characters is required",
        )
    return clean


# --- request bodies ------------------------------------------------------------------


class UserRolePatch(BaseModel):
    role: WorkspaceRole | None = None
    portal_role: PortalRole | None = None
    reason: str = Field(default="", max_length=1000)


class UserStatusPatch(BaseModel):
    disabled: bool
    reason: str = Field(default="", max_length=1000)


class ThresholdsPatch(BaseModel):
    alert_min_score: float | None = Field(default=None, ge=0, le=100)
    high_threshold: float | None = Field(default=None, ge=0, le=100)
    critical_threshold: float | None = Field(default=None, ge=0, le=100)


class NotificationTemplateSave(BaseModel):
    id: UUID | None = None
    channel: TemplateChannel = "email"
    name: str = Field(min_length=1, max_length=120)
    subject: str = Field(default="", max_length=300)
    body: str = Field(min_length=1, max_length=10000)


class SecurityPolicyPatch(BaseModel):
    mfa_enforced_roles: list[PortalRole] | None = None
    session_timeout_minutes: int | None = Field(default=None, ge=5, le=120)
    password_min_length: int | None = Field(default=None, ge=12, le=64)
    retention_days: int | None = Field(default=None, ge=30, le=3650)
    high_threshold: float | None = Field(default=None, ge=0, le=100)
    critical_threshold: float | None = Field(default=None, ge=0, le=100)


# --- overview ------------------------------------------------------------------------


@router.get("/v1/admin/overview")
def admin_overview(ctx: WsCtx) -> dict:
    with ctx.tx("admin") as conn:
        counts = conn.execute(
            "SELECT"
            " (SELECT count(*) FROM biz.memberships WHERE workspace_id = %s) AS users_count,"
            " (SELECT count(*) FROM biz.risks WHERE status IN ('open', 'acknowledged', 'mitigating')) AS open_risks,"
            " (SELECT count(*) FROM biz.audit_log WHERE created_at >= now() - interval '24 hours') AS audit_events_24h",
            (ctx.workspace_id,),
        ).fetchone()
        feeds = conn.execute(
            "SELECT count(*) FILTER (WHERE status = 'ok') AS feeds_ok, count(*) AS feeds_total"
            " FROM feeds.source_health"
        ).fetchone()
        pol = conn.execute(
            "SELECT * FROM biz.security_policies WHERE workspace_id = %s",
            (ctx.workspace_id,),
        ).fetchone()
    return {
        "users_count": int(counts["users_count"] or 0),
        "feeds_ok": int(feeds["feeds_ok"] or 0),
        "feeds_total": int(feeds["feeds_total"] or 0),
        "open_risks": int(counts["open_risks"] or 0),
        "audit_events_24h": int(counts["audit_events_24h"] or 0),
        "security_policy": _policy(pol, ctx.workspace_id),
        "rbac_matrix": RBAC_MATRIX,
    }


# --- users & RBAC --------------------------------------------------------------------


@router.get("/v1/admin/users")
def list_admin_users(ctx: WsCtx) -> dict:
    with ctx.tx("admin") as conn:
        rows = conn.execute(
            _ADMIN_USER_SELECT + " WHERE m.workspace_id = %s ORDER BY m.created_at, u.id",
            (ctx.workspace_id,),
        ).fetchall()
    return {"items": [_admin_user(r) for r in rows]}


@router.patch("/v1/admin/users/{user_id}/role")
def update_user_role(user_id: UUID, body: UserRolePatch, ctx: WsCtx) -> dict:
    reason = _require_reason(body.reason)
    if body.role is None and body.portal_role is None:
        raise invalid([{"field": "/role", "message": "provide role or portal_role"}])
    if user_id == ctx.user_id:
        raise bad_request("you cannot change your own role", code="cannot_edit_self")

    with ctx.tx("admin") as conn:
        cur = conn.execute(
            "SELECT role, portal_role FROM biz.memberships WHERE workspace_id = %s AND user_id = %s FOR UPDATE",
            (ctx.workspace_id, user_id),
        ).fetchone()
        if cur is None:
            raise not_found("member not found")

        next_role = body.role if body.role is not None else cur["role"]
        next_portal_role = body.portal_role if body.portal_role is not None else cur["portal_role"]

        if "owner" in (cur["role"], next_role) and ctx.role != "owner":
            raise forbidden("only an owner can make or unmake owners")
        if cur["role"] == "owner" and next_role != "owner" and _owner_count(conn, ctx.workspace_id) <= 1:
            raise conflict("the workspace needs at least one owner", code="last_owner")

        conn.execute(
            "UPDATE biz.memberships SET role = %s, portal_role = %s WHERE workspace_id = %s AND user_id = %s",
            (next_role, next_portal_role, ctx.workspace_id, user_id),
        )
        audit(
            conn,
            ctx.workspace_id,
            ctx.user_id,
            "admin.role_changed",
            target_type="user",
            target_id=str(user_id),
            details={
                "reason": reason,
                "from_role": cur["role"],
                "to_role": next_role,
                "from_portal_role": cur["portal_role"],
                "to_portal_role": next_portal_role,
            },
        )
        row = conn.execute(
            _ADMIN_USER_SELECT + " WHERE m.workspace_id = %s AND m.user_id = %s",
            (ctx.workspace_id, user_id),
        ).fetchone()
    return _admin_user(row)


@router.patch("/v1/admin/users/{user_id}/status")
def update_user_status(user_id: UUID, body: UserStatusPatch, ctx: WsCtx) -> dict:
    reason = _require_reason(body.reason)
    if user_id == ctx.user_id:
        raise bad_request("you cannot disable your own account", code="cannot_edit_self")

    with ctx.tx("admin") as conn:
        cur = conn.execute(
            "SELECT role FROM biz.memberships WHERE workspace_id = %s AND user_id = %s FOR UPDATE",
            (ctx.workspace_id, user_id),
        ).fetchone()
        if cur is None:
            raise not_found("member not found")
        if cur["role"] == "owner" and ctx.role != "owner":
            raise forbidden("only an owner can change an owner's status")
        if body.disabled and cur["role"] == "owner" and _owner_count(conn, ctx.workspace_id) <= 1:
            raise conflict("cannot disable the last owner", code="last_owner")

        conn.execute("SELECT biz.admin_set_user_disabled(%s, %s)", (user_id, body.disabled))
        audit(
            conn,
            ctx.workspace_id,
            ctx.user_id,
            "admin.user_status",
            target_type="user",
            target_id=str(user_id),
            details={"disabled": body.disabled, "reason": reason},
        )
        row = conn.execute(
            _ADMIN_USER_SELECT + " WHERE m.workspace_id = %s AND m.user_id = %s",
            (ctx.workspace_id, user_id),
        ).fetchone()
    return _admin_user(row)


# --- alert & scoring thresholds ------------------------------------------------------


@router.get("/v1/admin/thresholds")
def get_thresholds(ctx: WsCtx) -> dict:
    with ctx.tx("admin") as conn:
        ws = conn.execute(
            "SELECT alert_min_score, updated_at FROM biz.workspaces WHERE id = %s",
            (ctx.workspace_id,),
        ).fetchone()
        pol = conn.execute(
            "SELECT high_threshold, critical_threshold, updated_at FROM biz.security_policies WHERE workspace_id = %s",
            (ctx.workspace_id,),
        ).fetchone()
    return {
        "alert_min_score": ser.r1(ws["alert_min_score"]),
        "high_threshold": ser.r1(pol["high_threshold"]) if pol else DEFAULT_SECURITY_POLICY["high_threshold"],
        "critical_threshold": ser.r1(pol["critical_threshold"]) if pol else DEFAULT_SECURITY_POLICY["critical_threshold"],
        "updated_at": ser.ts(pol["updated_at"]) if pol else ser.ts(ws["updated_at"]),
    }


@router.patch("/v1/admin/thresholds")
def update_thresholds(body: ThresholdsPatch, ctx: WsCtx) -> dict:
    fields = body.model_fields_set
    with ctx.tx("admin") as conn:
        ws = conn.execute(
            "SELECT alert_min_score, updated_at FROM biz.workspaces WHERE id = %s FOR UPDATE",
            (ctx.workspace_id,),
        ).fetchone()
        cur = conn.execute(
            "SELECT * FROM biz.security_policies WHERE workspace_id = %s FOR UPDATE",
            (ctx.workspace_id,),
        ).fetchone()

        cur_high = float(cur["high_threshold"]) if cur else DEFAULT_SECURITY_POLICY["high_threshold"]
        cur_crit = float(cur["critical_threshold"]) if cur else DEFAULT_SECURITY_POLICY["critical_threshold"]
        next_alert = (
            float(body.alert_min_score)
            if ("alert_min_score" in fields and body.alert_min_score is not None)
            else float(ws["alert_min_score"])
        )
        next_high = float(body.high_threshold) if ("high_threshold" in fields and body.high_threshold is not None) else cur_high
        next_crit = (
            float(body.critical_threshold)
            if ("critical_threshold" in fields and body.critical_threshold is not None)
            else cur_crit
        )

        if next_high > next_crit:
            raise invalid(
                [{"field": "/critical_threshold", "message": "critical_threshold must be >= high_threshold"}]
            )

        if "alert_min_score" in fields and body.alert_min_score is not None:
            conn.execute(
                "UPDATE biz.workspaces SET alert_min_score = %s, updated_at = now() WHERE id = %s",
                (next_alert, ctx.workspace_id),
            )

        pol = conn.execute(
            "INSERT INTO biz.security_policies (workspace_id, high_threshold, critical_threshold, updated_at)"
            " VALUES (%s, %s, %s, now())"
            " ON CONFLICT (workspace_id) DO UPDATE"
            " SET high_threshold = EXCLUDED.high_threshold,"
            "     critical_threshold = EXCLUDED.critical_threshold,"
            "     updated_at = now()"
            " RETURNING high_threshold, critical_threshold, updated_at",
            (ctx.workspace_id, next_high, next_crit),
        ).fetchone()

        audit(
            conn,
            ctx.workspace_id,
            ctx.user_id,
            "admin.thresholds_updated",
            target_type="workspace",
            target_id=str(ctx.workspace_id),
            details={
                "alert_min_score": ser.r1(next_alert),
                "high_threshold": ser.r1(pol["high_threshold"]),
                "critical_threshold": ser.r1(pol["critical_threshold"]),
            },
        )
    return {
        "alert_min_score": ser.r1(next_alert),
        "high_threshold": ser.r1(pol["high_threshold"]),
        "critical_threshold": ser.r1(pol["critical_threshold"]),
        "updated_at": ser.ts(pol["updated_at"]),
    }


# --- notification templates ----------------------------------------------------------


@router.get("/v1/admin/templates")
def list_templates(
    ctx: WsCtx,
    channel: TemplateChannel | None = None,
) -> dict:
    with ctx.tx("admin") as conn:
        rows = conn.execute(
            "SELECT * FROM biz.notification_templates"
            " WHERE (%(ch)s::text IS NULL OR channel = %(ch)s)"
            " ORDER BY channel, name, updated_at DESC, id",
            {"ch": channel},
        ).fetchall()
    return {"items": [_template(r) for r in rows]}


@router.post("/v1/admin/templates", status_code=201)
def save_template(body: NotificationTemplateSave, ctx: WsCtx) -> dict:
    name = body.name.strip()
    if not name:
        raise invalid([{"field": "/name", "message": "name cannot be blank"}])
    with ctx.tx("admin") as conn:
        if body.id is not None:
            row = conn.execute(
                "UPDATE biz.notification_templates"
                " SET channel = %s, name = %s, subject = %s, body = %s, version = version + 1, updated_at = now()"
                " WHERE id = %s RETURNING *",
                (body.channel, name, body.subject.strip(), body.body, body.id),
            ).fetchone()
            if row is None:
                raise not_found("notification template not found")
        else:
            existing = conn.execute(
                "SELECT id FROM biz.notification_templates"
                " WHERE workspace_id = %s AND channel = %s AND name = %s FOR UPDATE",
                (ctx.workspace_id, body.channel, name),
            ).fetchone()
            if existing is not None:
                row = conn.execute(
                    "UPDATE biz.notification_templates"
                    " SET subject = %s, body = %s, version = version + 1, updated_at = now()"
                    " WHERE id = %s RETURNING *",
                    (body.subject.strip(), body.body, existing["id"]),
                ).fetchone()
            else:
                row = conn.execute(
                    "INSERT INTO biz.notification_templates (workspace_id, channel, name, subject, body, version)"
                    " VALUES (%s, %s, %s, %s, %s, 1) RETURNING *",
                    (ctx.workspace_id, body.channel, name, body.subject.strip(), body.body),
                ).fetchone()

        audit(
            conn,
            ctx.workspace_id,
            ctx.user_id,
            "admin.template_saved",
            target_type="notification_template",
            target_id=str(row["id"]),
            details={"channel": row["channel"], "name": row["name"], "version": int(row["version"])},
        )
    return _template(row)


# --- security policy -----------------------------------------------------------------


@router.get("/v1/admin/security")
def get_security_policy(ctx: WsCtx) -> dict:
    with ctx.tx("admin") as conn:
        row = conn.execute(
            "SELECT * FROM biz.security_policies WHERE workspace_id = %s",
            (ctx.workspace_id,),
        ).fetchone()
    return _policy(row, ctx.workspace_id)


@router.patch("/v1/admin/security")
def update_security_policy(body: SecurityPolicyPatch, ctx: WsCtx) -> dict:
    fields = body.model_fields_set
    with ctx.tx("admin") as conn:
        cur = conn.execute(
            "SELECT * FROM biz.security_policies WHERE workspace_id = %s FOR UPDATE",
            (ctx.workspace_id,),
        ).fetchone()

        base = _policy(cur, ctx.workspace_id)
        mfa_roles = (
            list(dict.fromkeys(body.mfa_enforced_roles))
            if ("mfa_enforced_roles" in fields and body.mfa_enforced_roles is not None)
            else base["mfa_enforced_roles"]
        )
        session_timeout = (
            body.session_timeout_minutes
            if ("session_timeout_minutes" in fields and body.session_timeout_minutes is not None)
            else base["session_timeout_minutes"]
        )
        password_min = (
            body.password_min_length
            if ("password_min_length" in fields and body.password_min_length is not None)
            else base["password_min_length"]
        )
        retention_days = (
            body.retention_days
            if ("retention_days" in fields and body.retention_days is not None)
            else base["retention_days"]
        )
        high_threshold = (
            float(body.high_threshold)
            if ("high_threshold" in fields and body.high_threshold is not None)
            else float(base["high_threshold"])
        )
        critical_threshold = (
            float(body.critical_threshold)
            if ("critical_threshold" in fields and body.critical_threshold is not None)
            else float(base["critical_threshold"])
        )

        if high_threshold > critical_threshold:
            raise invalid(
                [{"field": "/critical_threshold", "message": "critical_threshold must be >= high_threshold"}]
            )

        row = conn.execute(
            "INSERT INTO biz.security_policies"
            " (workspace_id, mfa_enforced_roles, session_timeout_minutes, password_min_length,"
            "  retention_days, high_threshold, critical_threshold, updated_at)"
            " VALUES (%s, %s, %s, %s, %s, %s, %s, now())"
            " ON CONFLICT (workspace_id) DO UPDATE"
            " SET mfa_enforced_roles = EXCLUDED.mfa_enforced_roles,"
            "     session_timeout_minutes = EXCLUDED.session_timeout_minutes,"
            "     password_min_length = EXCLUDED.password_min_length,"
            "     retention_days = EXCLUDED.retention_days,"
            "     high_threshold = EXCLUDED.high_threshold,"
            "     critical_threshold = EXCLUDED.critical_threshold,"
            "     updated_at = now()"
            " RETURNING *",
            (
                ctx.workspace_id,
                mfa_roles,
                session_timeout,
                password_min,
                retention_days,
                high_threshold,
                critical_threshold,
            ),
        ).fetchone()

        audit(
            conn,
            ctx.workspace_id,
            ctx.user_id,
            "admin.security_updated",
            target_type="security_policy",
            target_id=str(ctx.workspace_id),
            details={"fields": sorted(fields), "mfa_enforced_roles": mfa_roles},
        )
    return _policy(row, ctx.workspace_id)


# --- admin audit logs ----------------------------------------------------------------


@router.get("/v1/admin/audit-logs")
def list_admin_audit_logs(
    ctx: WsCtx,
    action: Annotated[str | None, Query(max_length=100)] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
) -> dict:
    act = action.strip() if action else None
    prefix = f"{act}.%" if (act and "." not in act) else None
    with ctx.tx("admin") as conn:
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
