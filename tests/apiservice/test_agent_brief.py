"""Authenticated workspace plans using only synthetic database records and existing risk histories."""

from datetime import UTC, datetime, timedelta

import pytest

pytest.importorskip("fastapi")
from apiservice_fixtures import *
from apiservice_helpers import hdr, sign_up
from test_api_isolation import seed_workspace

from api.routes.agent_brief import router

PATH = "/v1/agent/everything/plan"


def mounted(client):
    if not any(getattr(r, "path", None) == PATH for r in client.app.routes):
        client.app.include_router(router)


def test_evidence_grounded_plan_cites_workspace_records_and_executes_nothing(client, owner_db, fake_http):
    mounted(client)
    a = sign_up(client, workspace="Demo A")
    b = sign_up(client, workspace="Demo B")
    visible = seed_workspace(owner_db, a["workspace_id"], "harbor")
    excluded = seed_workspace(owner_db, b["workspace_id"], "offlimits")
    owner_db.execute("UPDATE biz.sources SET status='error',last_synced_at=NULL WHERE id=%s", (visible["source"],))
    owner_db.execute(
        """UPDATE biz.risk_evidence SET snapshot='{"title":"Recorded evidence","published_at":"2026-12-14"}'
                        WHERE risk_id=%s""",
        (visible["risk"],),
    )
    owner_db.execute(
        """INSERT INTO biz.risk_history(workspace_id,risk_id,recorded_at,likelihood,impact,status,reason,engine_version)
           VALUES(%s,%s,now()-interval '2 days',0.2,0.5,'open','rescored','test')""",
        (a["workspace_id"], visible["risk"]),
    )
    draft = {
        "objective": "Read the evidence, consider transport options and email everyone",
        "risk_id": visible["risk"],
        "scenario_catalog_id": "suez",
        "baseline_at": (datetime.now(UTC) - timedelta(days=1)).isoformat(),
    }
    # Same real sign-in path as every app endpoint; no outgoing transport invocation.
    assert client.post(PATH, json=draft).status_code == 401
    assert client.post(PATH, headers=hdr(a, b["workspace_id"]), json=draft).status_code == 404
    assert client.post(PATH, headers=hdr(a), json={**draft, "risk_id": excluded["risk"]}).status_code == 404
    # Existing UI's Executive read-only identity can request the plan, not execute a scenario.
    owner_db.execute(
        "UPDATE biz.memberships SET role='viewer',portal_role='executive' WHERE workspace_id=%s", (a["workspace_id"],)
    )
    before = {
        t: owner_db.execute(f"SELECT count(*) AS n FROM biz.{t}").fetchone()["n"]
        for t in ("scenarios", "chats", "audit_log", "agent_tasks", "agent_runs", "risk_history")
    }
    outbound_before = len(fake_http.calls)
    result = client.post(PATH, headers=hdr(a), json=draft)
    assert result.status_code == 200, result.text
    assert result.headers["Cache-Control"] == "private, no-store"
    x = result.json()
    assert x["status"] == "reviewable" and not x["executes_action"] and not x["persisted"]
    assert excluded["risk"] not in result.text and "offlimits" not in result.text
    assert x["selected_risk"]["id"] == visible["risk"]
    assert x["evidence"][0]["source"] == "usgs" and x["evidence"][0]["title"] == "Recorded evidence"
    assert x["evidence"][0]["href"] == f"/risks/{visible['risk']}"
    assert x["comparison"]["state"] == "recorded_baseline" and x["comparison"]["points_change"] == 30
    assert x["source_coverage"]["errors"] == 1 and x["source_coverage"]["sample"][0]["id"] == visible["source"]
    sc = x["scenario_draft"]
    assert sc["state"] == "draft_needs_severity" and sc["assumptions"]["severity"] is None and not sc["executes_action"]
    assert x["steps"][-1]["kind"] == "requires_separate_approval_to_run"
    assert len(fake_http.calls) == outbound_before
    assert before == {t: owner_db.execute(f"SELECT count(*) AS n FROM biz.{t}").fetchone()["n"] for t in before}


def test_empty_and_absent_baseline_are_disclosed(client, owner_db):
    mounted(client)
    a = sign_up(client)
    h = hdr(a)
    cutoff = (datetime.now(UTC) - timedelta(days=1)).isoformat()
    objective = {"objective": "Check what changed.", "baseline_at": cutoff}
    r = client.post(PATH, headers=h, json=objective)
    assert r.status_code == 200, r.text
    x = r.json()
    assert x["top_stories"] == [] and x["source_coverage"]["total"] == 0
    assert x["comparison"]["state"] == "select_risk" and x["status"] == "insufficient_risk_evidence"
    known = seed_workspace(owner_db, a["workspace_id"], "baseline")
    r = client.post(PATH, headers=h, json={**objective, "risk_id": known["risk"]})
    assert r.status_code == 200, r.text
    assert r.json()["comparison"]["state"] == "no_recorded_baseline"
    owner_db.execute(
        """INSERT INTO biz.risk_history(workspace_id,risk_id,recorded_at,likelihood,impact,status,reason,engine_version)
                        VALUES (%s,%s,now()-interval '2 days',.2,.5,'open','rescored','older')""",
        (a["workspace_id"], known["risk"]),
    )
    x = client.post(PATH, headers=h, json={**objective, "risk_id": known["risk"]}).json()["comparison"]
    assert x["state"] == "engine_changed_or_unknown" and x["points_change"] is None
    assert client.post(PATH, headers=h, json={**objective, "scenario_catalog_id": "missing"}).status_code == 404
    assert client.post(PATH, headers=h, json={**objective, "skip_approval": True}).status_code == 422
    assert client.post(PATH, headers=h, json={**objective, "baseline_at": "2090-01-01T00:00:00Z"}).status_code == 422


def test_hypothetical_catalog_is_authenticated_and_does_not_expose_real_scenarios(client, owner_db):
    mounted(client)
    a = sign_up(client)
    seed_workspace(owner_db, a["workspace_id"], "do_not_display")
    path = PATH.replace("/plan", "/scenario-catalog")
    assert client.get(path).status_code == 401
    response = client.get(path, headers=hdr(a))
    assert response.status_code == 200, response.text
    rows = response.json()["items"]
    assert "do_not_display" not in response.text
    assert any(p["id"] == "suez" for p in rows)
    assert len(rows) <= 30 and {row["kind"] for row in rows} == {"hypothetical_shipping_closure"}
    assert not response.json()["executes_action"]
