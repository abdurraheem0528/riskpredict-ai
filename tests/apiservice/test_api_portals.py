"""Portals, MFA, password reset, Compliance, System Admin, Executive read-only, and Risk Collaboration API tests."""

from __future__ import annotations

import base64
import hashlib
import hmac
import struct
import time
import uuid
from datetime import date, timedelta

import psycopg
import pytest

pytest.importorskip("fastapi")  # the repository-wide CI job does not install the API

from apiservice_fixtures import *  # noqa: E402,F401,F403  (fixtures)
from apiservice_helpers import hdr, sign_up, signup_code  # noqa: E402


def _totp_code(secret_b32: str, *, for_time: int | None = None, step: int = 30, digits: int = 6) -> str:
    """RFC 6238 SHA-1 TOTP code using stdlib only."""
    padded = secret_b32.strip().upper().replace(" ", "")
    padded += "=" * ((8 - len(padded) % 8) % 8)
    key = base64.b32decode(padded)
    counter = int(time.time() if for_time is None else for_time) // step
    digest = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    code = (struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF) % (10**digits)
    return str(code).zfill(digits)


def _seed_risk(db, ws: str, label: str = "r1") -> str:
    """Insert minimal connection -> source -> mapping -> entity -> risk chain for collaboration tests."""
    conn_id, src_id, map_id, ent_id, risk_id = (uuid.uuid4() for _ in range(5))
    db.execute(
        "INSERT INTO biz.connections (id, workspace_id, provider, status, composio_connected_account_id)"
        " VALUES (%s, %s, 'composio:airtable', 'active', %s)",
        (conn_id, ws, f"ca_portal_{label}_{conn_id.hex[:6]}"),
    )
    db.execute(
        "INSERT INTO biz.sources (id, workspace_id, connection_id, kind, external_id, external_table_id, name, status)"
        " VALUES (%s, %s, %s, 'composio_table', %s, 'tbl', %s, 'active')",
        (src_id, ws, conn_id, f"app_{label}_{src_id.hex[:6]}", f"Suppliers {label}"),
    )
    db.execute(
        "INSERT INTO biz.column_mappings (id, workspace_id, source_id, version, status, mapping, confirmed_at)"
        " VALUES (%s, %s, %s, 1, 'confirmed', '{\"entity_kind\": \"supplier\", \"columns\": []}', now())",
        (map_id, ws, src_id),
    )
    db.execute(
        "INSERT INTO biz.entities (id, workspace_id, kind, name, countries, lat, lon, source_id, mapping_id,"
        " source_row_key, source_row_hash) VALUES (%s, %s, 'supplier', %s, '{JPN}', 34.6, 135.5, %s, %s, 'rec1', 'h')",
        (ent_id, ws, f"Supplier {label}", src_id, map_id),
    )
    db.execute(
        "INSERT INTO biz.risks (id, workspace_id, entity_id, fingerprint, category, title, likelihood, impact,"
        " countries, lat, lon, engine_version) VALUES (%s, %s, %s, %s, 'logistics', %s, 0.7, 0.8, '{JPN}',"
        " 34.6, 135.5, 'test')",
        (risk_id, ws, ent_id, f"fp-{label}-{risk_id.hex[:6]}", f"Port delay near {label}"),
    )
    return str(risk_id)


def test_sign_up_with_portal_role_and_auth_profile(client):
    r = client.post(
        "/v1/auth/sign-up",
        json={
            "email": "officer@example.test",
            "verification_code": signup_code(client, "officer@example.test"),
            "password": "correct horse battery",
            "display_name": "Claire Officer",
            "workspace_name": "Compliance Corp",
            "portal_role": "compliance_officer",
        },
    )
    assert r.status_code == 201, r.text
    me = r.json()

    prof = client.get("/v1/auth/profile", headers=hdr(me))
    assert prof.status_code == 200, prof.text
    body = prof.json()
    assert body["user"]["mfa_enabled"] is False
    assert body["memberships"][0]["portal_role"] == "compliance_officer"
    assert body["memberships"][0]["workspace_id"] == me["workspace_id"]


def test_reset_requires_a_sender(client, monkeypatch):
    monkeypatch.delenv("SMTP_HOST", raising=False)
    response = client.post("/v1/auth/forgot-password", json={"email": "buyer@example.test"})
    assert response.status_code == 503


def test_forgot_and_reset_password_end_to_end(client, monkeypatch):
    for key in ("SMTP_HOST", "SMTP_FROM", "SMTP_USERNAME", "SMTP_PASSWORD"):
        monkeypatch.setenv(key, "test")
    mail = {}
    monkeypatch.setattr("api.routes.auth._send_reset_email", lambda address, code: mail.update({address: code}))
    me = sign_up(client, "reset-me@example.test")

    forgot = client.post("/v1/auth/forgot-password", json={"email": me["email"]})
    assert forgot.status_code == 200, forgot.text
    assert forgot.json() == {"sent": True}
    code = mail[me["email"]]
    assert code

    new_pw = "brand-new-secure-password!"
    reset = client.post(
        "/v1/auth/reset-password",
        json={"email": me["email"], "code": code, "new_password": new_pw},
    )
    assert reset.status_code in (200, 204), reset.text

    old_login = client.post("/v1/auth/sign-in", json={"email": me["email"], "password": me["password"]})
    assert old_login.status_code == 401

    new_login = client.post("/v1/auth/sign-in", json={"email": me["email"], "password": new_pw})
    assert new_login.status_code == 200, new_login.text
    assert new_login.json()["workspace_id"] == me["workspace_id"]


def test_totp_mfa_setup_verify_signin_and_disable(client):
    me = sign_up(client, "mfa-user@example.test")
    h = hdr(me)

    setup = client.post("/v1/auth/mfa/setup", headers=h)
    assert setup.status_code == 200, setup.text
    sbody = setup.json()
    secret = sbody["secret"]
    assert secret
    assert "otpauth://totp/" in (sbody.get("otpauth_url") or sbody.get("otpauth_uri") or "")

    bad_verify = client.post("/v1/auth/mfa/verify", headers=h, json={"code": "000000"})
    assert bad_verify.status_code in (400, 401, 422)

    valid_code = _totp_code(secret)
    verify = client.post("/v1/auth/mfa/verify", headers=h, json={"code": valid_code})
    assert verify.status_code == 200, verify.text
    vbody = verify.json()
    assert vbody.get("mfa_enabled", vbody.get("enabled")) is True
    assert "recovery_codes" not in vbody  # older browser clients do not silently issue unusable codes

    # Sign-in without mfa_code must be rejected once MFA is enabled
    no_mfa = client.post("/v1/auth/sign-in", json={"email": me["email"], "password": me["password"]})
    assert no_mfa.status_code == 401 and no_mfa.json()["code"] == "mfa_required", no_mfa.text

    # Sign-in with valid mfa_code succeeds
    with_mfa = client.post(
        "/v1/auth/sign-in",
        json={"email": me["email"], "password": me["password"], "mfa_code": _totp_code(secret)},
    )
    assert with_mfa.status_code == 200, with_mfa.text
    assert with_mfa.json()["access_token"]

    # Disable MFA
    dis = client.post(
        "/v1/auth/mfa/disable",
        headers=h,
        json={"password": me["password"], "code": _totp_code(secret)},
    )
    assert dis.status_code in (200, 204), dis.text

    # Sign-in without mfa_code works again
    after = client.post("/v1/auth/sign-in", json={"email": me["email"], "password": me["password"]})
    assert after.status_code == 200, after.text



def test_saved_mfa_recovery_code_requires_password_and_can_be_used_once(client):
    me = sign_up(client, "recovery-fixture@example.test")
    primary = {"email": me["email"], "password": me["password"]}
    headers = hdr(me)
    start = client.post("/v1/auth/mfa/setup", headers=headers)
    assert start.status_code == 200
    assert start.headers["Cache-Control"] == "no-store"
    valid = _totp_code(start.json()["secret"])
    setup = client.post("/v1/auth/mfa/verify", headers=headers, json={"code": valid, "issue_recovery_codes": True})
    assert setup.status_code == 200
    assert setup.headers["Cache-Control"] == "no-store"
    codes = setup.json()["recovery_codes"]
    assert len(codes) == len(set(codes)) == 8
    assert client.post("/v1/auth/mfa/setup", headers=headers).status_code == 409
    assert client.post("/v1/auth/mfa/verify", headers=headers, json={"code": valid}).status_code == 409
    assert client.post("/v1/auth/mfa/disable", headers=headers, json={}).status_code == 401

    wrong = client.post("/v1/auth/sign-in", json={**primary, "password": "incorrect fixture password", "mfa_code": codes[0]})
    assert wrong.status_code == 401
    good = client.post("/v1/auth/sign-in", json={**primary, "mfa_code": codes[0]})
    assert good.status_code == 200
    replay = client.post("/v1/auth/sign-in", json={**primary, "mfa_code": codes[0]})
    assert replay.status_code == 401
    assert replay.json()["code"] == "invalid_mfa_code"
    next_code = client.post("/v1/auth/sign-in", json={**primary, "mfa_code": codes[1]})
    assert next_code.status_code == 200
    no_code = client.post("/v1/auth/sign-in", json=primary)
    assert no_code.status_code == 401
    assert no_code.json()["code"] == "mfa_required"


def test_compliance_regulations_tasks_documents_and_summary(client):
    me = sign_up(client, "comp@example.test")
    h = hdr(me)

    # Empty workspace defaults to compliance_index 100 (green)
    empty = client.get("/v1/compliance/summary", headers=h)
    assert empty.status_code == 200, empty.text
    es = empty.json()
    assert es["compliance_index"] == 100 and es["band"] == "green" and es["regulations_count"] == 0

    # Create regulations
    r1 = client.post(
        "/v1/compliance/regulations",
        headers=h,
        json={
            "code": "EU-CBAM",
            "title": "Carbon Border Adjustment Mechanism",
            "jurisdiction": "EU",
            "category": "esg",
            "status": "compliant",
            "gap_severity": "none",
            "notes": "Quarterly reporting active",
            "effective_date": "2026-01-01",
        },
    )
    assert r1.status_code == 201, r1.text
    reg1 = r1.json()
    assert reg1["code"] == "EU-CBAM" and reg1["status"] == "compliant"

    r2 = client.post(
        "/v1/compliance/regulations",
        headers=h,
        json={
            "code": "US-UFLPA",
            "title": "Uyghur Forced Labor Prevention Act",
            "jurisdiction": "US",
            "category": "trade",
            "status": "non_compliant",
            "gap_severity": "critical",
            "linked_risk_ids": ["risk-101"],
        },
    )
    assert r2.status_code == 201, r2.text
    reg2 = r2.json()

    # Filtered list
    filtered = client.get(
        "/v1/compliance/regulations",
        headers=h,
        params={"q": "Forced", "category": "trade", "jurisdiction": "US", "status": "non_compliant"},
    )
    assert filtered.status_code == 200
    assert [x["id"] for x in filtered.json()["items"]] == [reg2["id"]]

    # Update regulation
    upd = client.patch(
        f"/v1/compliance/regulations/{reg2['id']}",
        headers=h,
        json={"status": "at_risk", "gap_severity": "critical", "notes": "Tier-2 audit scheduled"},
    )
    assert upd.status_code == 200, upd.text
    assert upd.json()["status"] == "at_risk" and upd.json()["notes"] == "Tier-2 audit scheduled"

    # Compliance task CRUD + evidence_note required for completion (User Story 2.9)
    yesterday = (date.today() - timedelta(days=1)).isoformat()
    t_res = client.post(
        "/v1/compliance/tasks",
        headers=h,
        json={
            "regulation_id": reg2["id"],
            "title": "Collect supplier origin attestations",
            "assignee_name": "Nadia Patel",
            "priority": "critical",
            "status": "not_started",
            "due_date": yesterday,
        },
    )
    assert t_res.status_code == 201, t_res.text
    task = t_res.json()
    assert task["status"] == "not_started"
    blocked = client.patch(f"/v1/compliance/tasks/{task['id']}", headers=h, json={"status": "blocked"})
    assert blocked.status_code == 200, blocked.text
    assert blocked.json()["status"] == "blocked"
    listed = client.get("/v1/compliance/tasks", headers=h).json()["items"]
    assert any(item["id"] == task["id"] and item["status"] == "blocked" for item in listed)

    # Summary before completing task: index = round((100 + 50) / 2) = 75 (amber), 1 overdue task
    mid_sum = client.get("/v1/compliance/summary", headers=h).json()
    assert mid_sum["compliance_index"] == 75
    assert mid_sum["band"] == "amber"
    assert mid_sum["regulations_count"] == 2
    assert mid_sum["open_gaps"] == 1
    assert mid_sum["critical_gaps"] == 1
    assert mid_sum["open_tasks"] == 1
    assert mid_sum["overdue_tasks"] == 1

    # Attempt to complete task without evidence_note -> 422 Problem
    no_ev = client.patch(f"/v1/compliance/tasks/{task['id']}", headers=h, json={"status": "complete"})
    assert no_ev.status_code == 422, no_ev.text
    assert no_ev.headers["content-type"].startswith("application/problem+json")
    assert no_ev.json()["code"] == "validation_failed"

    # Complete task with evidence_note -> 200
    with_ev = client.patch(
        f"/v1/compliance/tasks/{task['id']}",
        headers=h,
        json={"status": "complete", "evidence_note": "Signed supplier declarations archived in vault"},
    )
    assert with_ev.status_code == 200, with_ev.text
    assert with_ev.json()["status"] == "complete"
    assert with_ev.json()["evidence_note"] == "Signed supplier declarations archived in vault"

    tasks_list = client.get("/v1/compliance/tasks", headers=h, params={"regulation_id": reg2["id"]})
    assert tasks_list.status_code == 200
    assert len(tasks_list.json()["items"]) == 1

    # Versioned document uploads: auto-increments version for same (regulation_ref, title)
    doc_payload = {
        "regulation_ref": "US-UFLPA",
        "title": "Supplier Origin Policy",
        "doc_type": "policy",
        "file_name": "uflpa-policy-v1.pdf",
        "file_size_bytes": 48120,
        "effective_date": "2026-02-01",
    }
    d1 = client.post("/v1/compliance/documents", headers=h, json=doc_payload)
    assert d1.status_code == 201, d1.text
    assert d1.json()["version"] == 1

    d2 = client.post(
        "/v1/compliance/documents",
        headers=h,
        json={**doc_payload, "file_name": "uflpa-policy-v2.pdf", "file_size_bytes": 51200},
    )
    assert d2.status_code == 201, d2.text
    assert d2.json()["version"] == 2

    docs = client.get("/v1/compliance/documents", headers=h)
    assert docs.status_code == 200
    assert len(docs.json()["items"]) == 2

    final_sum = client.get("/v1/compliance/summary", headers=h).json()
    assert final_sum["documents_count"] == 2
    assert final_sum["open_tasks"] == 0
    assert final_sum["overdue_tasks"] == 0
    assert len(final_sum["recent_updates"]) == 2

    # Audit logs
    logs = client.get("/v1/compliance/audit-logs", headers=h, params={"action": "compliance"})
    assert logs.status_code == 200, logs.text
    actions = {entry["action"] for entry in logs.json()["items"]}
    assert {
        "compliance.reg_created",
        "compliance.reg_updated",
        "compliance.task_created",
        "compliance.task_updated",
        "compliance.doc_uploaded",
    }.issubset(actions)
    assert all(entry["actor_email"] == me["email"] for entry in logs.json()["items"])


def test_add_member_sets_portal_and_tier_together(client):
    owner = sign_up(client, "workspace-owner@example.test", workspace="Shared Org")
    member = sign_up(client, "new-viewer@example.test", workspace="Individual")
    path = f"/v1/workspaces/{owner['workspace_id']}/members"
    body = {"email": member["email"], "role": "viewer", "portal_role": "executive"}
    assert client.post(path, headers=hdr(owner), json=body).status_code == 201
    assert client.post(path, headers=hdr(owner), json=body).status_code == 409
    users = client.get("/v1/admin/users", headers=hdr(owner)).json()["items"]
    added = next(u for u in users if u["email"] == member["email"])
    assert (added["portal_role"], added["role"]) == ("executive", "viewer")
    assert client.post(path, headers=hdr(member, workspace=owner["workspace_id"]), json=body).status_code == 403


def test_admin_portal_rbac_thresholds_templates_security_and_audit(client, owner_db):
    owner = sign_up(client, "admin-owner@example.test", workspace="Admin Org")
    member = sign_up(client, "editor-member@example.test", workspace="Member Org")
    oh = hdr(owner)

    add = client.post(
        f"/v1/workspaces/{owner['workspace_id']}/members",
        headers=oh,
        json={"email": member["email"], "role": "editor"},
    )
    assert add.status_code == 201, add.text
    mh = hdr(member, workspace=owner["workspace_id"])

    # Non-admin strictly gets 403 across all admin endpoints
    for path in (
        "/v1/admin/overview",
        "/v1/admin/users",
        "/v1/admin/thresholds",
        "/v1/admin/templates",
        "/v1/admin/security",
        "/v1/admin/audit-logs",
    ):
        r = client.get(path, headers=mh)
        assert r.status_code == 403, f"expected 403 for editor on {path}, got {r.status_code}"

    # Overview
    ov = client.get("/v1/admin/overview", headers=oh)
    assert ov.status_code == 200, ov.text
    ovb = ov.json()
    assert ovb["users_count"] == 2
    assert isinstance(ovb["feeds_ok"], int) and isinstance(ovb["feeds_total"], int)
    assert ovb["open_risks"] == 0
    assert ovb["audit_events_24h"] >= 1
    assert len(ovb["rbac_matrix"]) == 5
    assert {row["portal_role"] for row in ovb["rbac_matrix"]} == {
        "system_admin",
        "risk_manager",
        "compliance_officer",
        "analyst",
        "executive",
    }

    # Users list (verifies MFA lookup via SECURITY DEFINER function under RLS)
    ul = client.get("/v1/admin/users", headers=oh)
    assert ul.status_code == 200, ul.text
    users = ul.json()["items"]
    assert len(users) == 2
    assert all("mfa_enabled" in u and "portal_role" in u for u in users)

    # Role change guards: short reason -> 422, self-edit -> 400 cannot_edit_self
    short_reason = client.patch(
        f"/v1/admin/users/{member['user']['id']}/role",
        headers=oh,
        json={"role": "admin", "reason": "short"},
    )
    assert short_reason.status_code == 422

    self_edit = client.patch(
        f"/v1/admin/users/{owner['user']['id']}/role",
        headers=oh,
        json={"role": "admin", "reason": "Attempting to change my own workspace role"},
    )
    assert self_edit.status_code == 400 and self_edit.json()["code"] == "cannot_edit_self"

    # Valid role change
    role_ok = client.patch(
        f"/v1/admin/users/{member['user']['id']}/role",
        headers=oh,
        json={
            "role": "editor",
            "portal_role": "compliance_officer",
            "reason": "Reassigned to compliance portal for Q3 audit",
        },
    )
    assert role_ok.status_code == 200, role_ok.text
    assert role_ok.json()["portal_role"] == "compliance_officer"

    # User status disable / re-enable
    self_disable = client.patch(
        f"/v1/admin/users/{owner['user']['id']}/status",
        headers=oh,
        json={"disabled": True, "reason": "Cannot disable my own administrator account"},
    )
    assert self_disable.status_code == 400 and self_disable.json()["code"] == "cannot_edit_self"

    dis = client.patch(
        f"/v1/admin/users/{member['user']['id']}/status",
        headers=oh,
        json={"disabled": True, "reason": "Temporary suspension pending access review"},
    )
    assert dis.status_code == 200, dis.text
    assert dis.json()["disabled"] is True

    reen = client.patch(
        f"/v1/admin/users/{member['user']['id']}/status",
        headers=oh,
        json={"disabled": False, "reason": "Access review completed and approved by admin"},
    )
    assert reen.status_code == 200, reen.text
    assert reen.json()["disabled"] is False

    # Thresholds
    th_get = client.get("/v1/admin/thresholds", headers=oh)
    assert th_get.status_code == 200
    assert th_get.json()["alert_min_score"] == 60.0

    bad_th = client.patch(
        "/v1/admin/thresholds",
        headers=oh,
        json={"high_threshold": 90, "critical_threshold": 70},
    )
    assert bad_th.status_code == 422

    th_upd = client.patch(
        "/v1/admin/thresholds",
        headers=oh,
        json={"alert_min_score": 55, "high_threshold": 65, "critical_threshold": 85},
    )
    assert th_upd.status_code == 200, th_upd.text
    assert th_upd.json()["alert_min_score"] == 55.0
    assert th_upd.json()["high_threshold"] == 65.0
    assert th_upd.json()["critical_threshold"] == 85.0

    # Notification templates (create v1, then upsert v2)
    tpl_body = {
        "channel": "email",
        "name": "critical_risk_alert",
        "subject": "Critical supply risk detected",
        "body": "Risk {{title}} scored {{score}}.",
    }
    t1 = client.post("/v1/admin/templates", headers=oh, json=tpl_body)
    assert t1.status_code == 201, t1.text
    assert t1.json()["version"] == 1

    t2 = client.post(
        "/v1/admin/templates",
        headers=oh,
        json={**tpl_body, "body": "Updated: Risk {{title}} scored {{score}}."},
    )
    assert t2.status_code == 201, t2.text
    assert t2.json()["version"] == 2 and t2.json()["id"] == t1.json()["id"]

    t_list = client.get("/v1/admin/templates", headers=oh)
    assert t_list.status_code == 200 and len(t_list.json()["items"]) == 1

    # Security policy
    sec = client.patch(
        "/v1/admin/security",
        headers=oh,
        json={
            "mfa_enforced_roles": ["system_admin", "compliance_officer"],
            "session_timeout_minutes": 45,
            "password_min_length": 14,
            "retention_days": 730,
        },
    )
    assert sec.status_code == 200, sec.text
    sb = sec.json()
    assert sb["session_timeout_minutes"] == 45
    assert sb["password_min_length"] == 14
    assert sb["retention_days"] == 730
    assert sb["mfa_enforced_roles"] == ["system_admin", "compliance_officer"]

    sec_get = client.get("/v1/admin/security", headers=oh)
    assert sec_get.status_code == 200 and sec_get.json()["retention_days"] == 730

    # Admin audit logs + immutability check
    logs = client.get("/v1/admin/audit-logs", headers=oh, params={"action": "admin", "limit": 50})
    assert logs.status_code == 200, logs.text
    actions = {row["action"] for row in logs.json()["items"]}
    assert {
        "admin.role_changed",
        "admin.user_status",
        "admin.thresholds_updated",
        "admin.template_saved",
        "admin.security_updated",
    }.issubset(actions)

    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        owner_db.execute("UPDATE biz.audit_log SET action = 'tampered.row'")


def test_executive_read_only_enforcement(client, owner_db):
    owner = sign_up(client, "exec-owner@example.test", workspace="Board Corp")
    exec_user = sign_up(client, "ceo@example.test", workspace="CEO Personal")
    oh = hdr(owner)

    # Executive sign-up (even with workspace role='owner') is strictly read-only via ctx.tx
    exec_owner = client.post(
        "/v1/auth/sign-up",
        json={
            "email": "exec-only@example.test",
            "verification_code": signup_code(client, "exec-only@example.test"),
            "password": "correct horse battery",
            "workspace_name": "Exec Org",
            "portal_role": "executive",
        },
    ).json()
    eoh = hdr(exec_owner)
    assert client.get("/v1/compliance/summary", headers=eoh).status_code == 200
    assert client.post(
        "/v1/compliance/regulations",
        headers=eoh,
        json={"code": "ISO-28000", "title": "Supply Chain Security"},
    ).status_code == 403
    assert client.get("/v1/admin/overview", headers=eoh).status_code == 403

    # Add executive member as editor + portal_role=executive to verify portal_role override
    r = client.post(
        f"/v1/workspaces/{owner['workspace_id']}/members",
        headers=oh,
        json={"email": exec_user["email"], "role": "editor"},
    )
    assert r.status_code == 201
    owner_db.execute(
        "UPDATE biz.memberships SET portal_role = 'executive' WHERE workspace_id = %s AND user_id = %s",
        (owner["workspace_id"], exec_user["user"]["id"]),
    )

    risk_id = _seed_risk(owner_db, owner["workspace_id"], "exec")
    task = client.post(
        f"/v1/risks/{risk_id}/tasks",
        headers=oh,
        json={"title": "Reroute container shipments"},
    ).json()

    eh = hdr(exec_user, workspace=owner["workspace_id"])

    # Executive CAN read compliance & collaboration views
    assert client.get("/v1/compliance/summary", headers=eh).status_code == 200
    assert client.get("/v1/compliance/regulations", headers=eh).status_code == 200
    assert client.get(f"/v1/risks/{risk_id}/comments", headers=eh).status_code == 200
    assert client.get(f"/v1/risks/{risk_id}/tasks", headers=eh).status_code == 200

    # Executive gets 403 on all compliance/task/comment writes and admin routes
    assert client.post(
        "/v1/compliance/regulations",
        headers=eh,
        json={"code": "ISO-28000", "title": "Supply Chain Security"},
    ).status_code == 403
    assert client.post(
        "/v1/compliance/tasks",
        headers=eh,
        json={"title": "Executive should not create tasks"},
    ).status_code == 403
    assert client.post(
        "/v1/compliance/documents",
        headers=eh,
        json={"title": "Policy", "file_name": "p.pdf"},
    ).status_code == 403
    assert client.post(
        f"/v1/risks/{risk_id}/comments",
        headers=eh,
        json={"body": "Read-only executive comment attempt"},
    ).status_code == 403
    assert client.post(
        f"/v1/risks/{risk_id}/tasks",
        headers=eh,
        json={"title": "Read-only task attempt"},
    ).status_code == 403
    assert client.patch(
        f"/v1/tasks/{task['id']}",
        headers=eh,
        json={"status": "in_progress"},
    ).status_code == 403
    assert client.get("/v1/admin/overview", headers=eh).status_code == 403


def test_risk_comments_and_mitigation_tasks_crud(client, owner_db):
    me = sign_up(client, "collab@example.test", workspace="Ops Corp")
    h = hdr(me)
    risk_id = _seed_risk(owner_db, me["workspace_id"], "collab")

    # Empty risk starts with empty comments & tasks, unknown task returns 404
    missing_id = str(uuid.uuid4())
    assert client.get(f"/v1/risks/{missing_id}/comments", headers=h).json() == {"items": []}
    assert client.get(f"/v1/risks/{missing_id}/tasks", headers=h).json() == {"items": []}
    assert client.patch(f"/v1/tasks/{missing_id}", headers=h, json={"status": "in_progress"}).status_code == 404

    # Blank comment rejected with 422
    assert client.post(f"/v1/risks/{risk_id}/comments", headers=h, json={"body": "   "}).status_code == 422

    # Add & list comments
    c1 = client.post(
        f"/v1/risks/{risk_id}/comments",
        headers=h,
        json={"body": "Confirmed port backlog of 4 days with freight forwarder."},
    )
    assert c1.status_code == 201, c1.text
    cb = c1.json()
    assert cb["risk_id"] == risk_id
    assert cb["body"] == "Confirmed port backlog of 4 days with freight forwarder."
    assert cb["author_name"]

    comments = client.get(f"/v1/risks/{risk_id}/comments", headers=h)
    assert comments.status_code == 200
    assert [x["id"] for x in comments.json()["items"]] == [cb["id"]]

    # Create, list, and update mitigation tasks
    t1 = client.post(
        f"/v1/risks/{risk_id}/tasks",
        headers=h,
        json={
            "title": "Qualify backup Osaka carrier",
            "description": "Compare air-freight quote vs rail intermodal",
            "assignee_name": "Sam Rivera",
            "due_date": (date.today() + timedelta(days=7)).isoformat(),
        },
    )
    assert t1.status_code == 201, t1.text
    tb = t1.json()
    assert tb["status"] == "not_started" and tb["progress"] == 0

    tasks = client.get(f"/v1/risks/{risk_id}/tasks", headers=h)
    assert tasks.status_code == 200
    assert [x["id"] for x in tasks.json()["items"]] == [tb["id"]]

    t_prog = client.patch(
        f"/v1/tasks/{tb['id']}",
        headers=h,
        json={"status": "in_progress", "progress": 60, "assignee_name": "Alex Chen"},
    )
    assert t_prog.status_code == 200, t_prog.text
    assert t_prog.json()["status"] == "in_progress"
    assert t_prog.json()["progress"] == 60
    assert t_prog.json()["assignee_name"] == "Alex Chen"

    t_done = client.patch(f"/v1/tasks/{tb['id']}", headers=h, json={"status": "complete"})
    assert t_done.status_code == 200, t_done.text
    assert t_done.json()["status"] == "complete"
    assert t_done.json()["progress"] == 100

    # Verify audit trail recorded collaboration actions
    logs = client.get("/v1/compliance/audit-logs", headers=h, params={"action": "risk"})
    assert logs.status_code == 200
    actions = {row["action"] for row in logs.json()["items"]}
    assert {"risk.comment_added", "risk.task_created", "risk.task_updated"}.issubset(actions)
