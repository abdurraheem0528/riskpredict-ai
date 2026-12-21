"""Deterministic read-only workspace plan for Everything. No generation, scoring, or execution."""

from datetime import UTC, datetime

from api.assistant import names, stories
from api.core import engine
from api.core import serialize as ser
from api.core.errors import not_found
from api.routes import data

MAX_STORIES = 5
MAX_EVIDENCE = 4
MAX_SOURCES = 5


def scenario_catalog():
    return [{"id": p.id, "name": p.name, "kind": "hypothetical_shipping_closure"} for p in engine.chokepoints()][:30]


def pending_scenario(chokepoint_id):
    if chokepoint_id is None:
        return None
    chosen = next((p for p in engine.chokepoints() if p.id == chokepoint_id), None)
    if chosen is None:
        raise not_found("Scenario chokepoint not found.")
    return {
        "kind": "hypothetical_shipping_closure",
        "name": f"What if {chosen.name} closes?",
        "state": "draft_needs_severity",
        "assumptions": {"type": "event", "category": "logistics", "chokepoints": [chosen.id], "severity": None},
        "limitations": [
            "This is a hypothetical closure, not a report of a current incident.",
            "No exposure or financial effect has been calculated.",
            "Select severity and review the scenario through the existing simulator before running it.",
        ],
        "review_href": "/scenarios",
        "executes_action": False,
    }


def selected_risk(conn, risk_id):
    r = conn.execute(
        ser.RISK_SELECT + " WHERE r.workspace_id=biz.current_workspace_id() AND r.id=%s", (risk_id,)
    ).fetchone()
    if not r:
        raise not_found("Risk not found.")
    row = stories.story_row(r)
    row["status"] = r["status"]
    row["ref"] = f"risk:{risk_id}"
    row["href"] = f"/risks/{risk_id}"
    row["last_scored_at"] = ser.ts(r["last_scored_at"])
    return r, row


def linked_evidence(conn, risk_id):
    # These are recorded links; only expose a bounded projection, not raw provider payloads.
    rows = conn.execute(
        """SELECT ev.*, (ev.last_linked_at >= r.last_scored_at) AS latest_run
           FROM biz.risk_evidence ev JOIN biz.risks r
             ON r.workspace_id=ev.workspace_id AND r.id=ev.risk_id
           WHERE ev.workspace_id=biz.current_workspace_id() AND ev.risk_id=%s
           ORDER BY latest_run DESC,ev.contribution DESC,ev.id LIMIT 12""",
        (risk_id,),
    ).fetchall()
    rows = data.shown_evidence(rows)[:MAX_EVIDENCE]
    out = []
    for ev in rows:
        snapshot = ev["snapshot"] or {}
        out.append(
            {
                "ref": f"risk-evidence:{ev['id']}",
                "kind": ev["kind"],
                "source": ev["event_source"] or ev["anomaly_series"],
                "title": stories.short(snapshot.get("title"), 180) or None,
                "published_at": stories.short(snapshot.get("published_at"), 40) or None,
                "linked_at": ser.ts(ev["last_linked_at"]),
                "latest_scoring": bool(ev["latest_run"]),
                "match_type": ev["match_type"],
                "match_confidence": ser.r3(ev["match_confidence"]),
                "href": f"/risks/{risk_id}",
                "origin": "stored_risk_evidence",
            }
        )
    return out


def comparison(conn, risk, baseline_at):
    if baseline_at is None:
        return {"state": "not_requested"}
    if risk is None:
        return {"state": "select_risk", "cutoff": ser.ts(baseline_at)}
    row = conn.execute(
        """SELECT id,score,status,engine_version,recorded_at FROM biz.risk_history
            WHERE workspace_id=biz.current_workspace_id() AND risk_id=%s AND recorded_at<=%s
            ORDER BY recorded_at DESC,id DESC LIMIT 1""",
        (risk["id"], baseline_at),
    ).fetchone()
    basis = {"cutoff": ser.ts(baseline_at), "risk_id": str(risk["id"])}
    if not row:
        return {"state": "no_recorded_baseline", **basis}
    same_engine = bool(row["engine_version"] and row["engine_version"] == risk["engine_version"])
    return {
        "state": "recorded_baseline" if same_engine else "engine_changed_or_unknown",
        **basis,
        "baseline_at": ser.ts(row["recorded_at"]),
        "baseline_score": ser.r1(row["score"]),
        "current_score": ser.r1(risk["score"]),
        "current_scored_at": ser.ts(risk["last_scored_at"]),
        "points_change": round(float(risk["score"]) - float(row["score"]), 1) if same_engine else None,
        "baseline_status": row["status"],
        "current_status": risk["status"],
        "ref": f"risk-history:{row['id']}",
        "href": f"/risks/{risk['id']}",
    }


def build(conn, workspace_id, *, objective, risk_id=None, baseline_at=None, scenario_catalog_id=None):
    # Follow the engine's canonical grouped risk-story methodology and configured interests.
    ws = stories.workspace(conn, workspace_id)
    if not ws:
        raise not_found("Workspace not found.")
    follows = names.followed(ws["interests"])
    top = stories.top_stories(conn, follows, MAX_STORIES)
    for r in top:
        r["href"] = f"/risks/{r['id']}"
        r["ref"] = f"risk:{r['id']}"
    selected, selected_view = selected_risk(conn, risk_id) if risk_id else (None, None)
    # Baseline comparison is never silently assigned to an arbitrary top story.
    trend = comparison(conn, selected, baseline_at)
    focus = selected_view or (top[0] if top else None)
    evidence = linked_evidence(conn, focus["id"]) if focus else []
    source_counts = conn.execute(
        """SELECT count(*) AS total,count(*) FILTER(WHERE status='active') AS active,
                  count(*) FILTER(WHERE last_synced_at IS NULL) AS without_recorded_sync,
                  count(*) FILTER(WHERE status='error') AS errors
           FROM biz.sources WHERE workspace_id=biz.current_workspace_id()"""
    ).fetchone()
    sources = conn.execute(
        """SELECT id,name,status,last_synced_at FROM biz.sources WHERE workspace_id=biz.current_workspace_id()
           ORDER BY (status='error') DESC, (last_synced_at IS NULL) DESC,last_synced_at,id LIMIT %s""",
        (MAX_SOURCES,),
    ).fetchall()
    source_preview = [
        {
            "id": str(s["id"]),
            "name": stories.short(s["name"], 90),
            "status": s["status"],
            "recorded_sync_at": ser.ts(s["last_synced_at"]),
            "ref": f"source:{s['id']}",
        }
        for s in sources
    ]
    gaps = [
        "This plan uses current recorded workspace data only; it did not refresh sources or search the web.",
        "A score estimates exposure; a linked report is not proof that a supplier or route was affected.",
        "The objective is quoted for review. The checked data scope comes from your explicit selections.",
    ]
    if not source_counts["total"]:
        gaps.append("No connected sources are recorded in this workspace.")
    elif source_counts["without_recorded_sync"] or source_counts["errors"]:
        gaps.append("Some connected sources report errors or do not have a recorded sync time.")
    if not focus:
        gaps.append(
            "No open risk stories were found in your followed categories. This does not establish that there is no risk."
        )
    elif not evidence:
        gaps.append("The selected risk does not have stored linked evidence.")
    if trend["state"] == "select_risk":
        gaps.append("Select a specific risk to compare its history as of the chosen time.")
    elif trend["state"] == "no_recorded_baseline":
        gaps.append("No historical score exists at or before the selected time; no change was calculated.")
    elif trend["state"] == "engine_changed_or_unknown":
        gaps.append(
            "The historical and current scores do not have matching known engine versions; no change was calculated."
        )
    draft = pending_scenario(scenario_catalog_id)
    steps = []
    if focus:
        steps.append(
            {
                "label": "Review the scored risk and source evidence",
                "basis": [f"risk:{focus['id']}", *[e["ref"] for e in evidence]],
                "href": f"/risks/{focus['id']}",
                "kind": "read_only_link",
            }
        )
    steps.append(
        {
            "label": "Check connected source coverage",
            "basis": ["workspace-source-counts", *[s["ref"] for s in source_preview]],
            "href": "/sources",
            "kind": "read_only_link",
        }
    )
    if trend.get("ref"):
        steps.append(
            {
                "label": "Review recorded score history",
                "basis": [trend["ref"]],
                "href": trend["href"],
                "kind": "read_only_link",
            }
        )
    if draft:
        steps.append(
            {
                "label": "Review the hypothetical assumptions in the simulator",
                "basis": [f"catalog:{scenario_catalog_id}"],
                "href": draft["review_href"],
                "kind": "requires_separate_approval_to_run",
            }
        )
    return {
        "status": "reviewable" if focus else "insufficient_risk_evidence",
        "objective": objective,
        "as_of": ser.ts(datetime.now(UTC)),
        "scope": {
            "workspace_id": str(workspace_id),
            "workspace_name": ws["name"],
            "followed_categories": follows,
            "explicit_risk_id": str(risk_id) if risk_id else None,
        },
        "top_stories": top,
        "selected_risk": selected_view,
        "evidence": evidence,
        "source_coverage": {
            "ref": "workspace-source-counts",
            **source_counts,
            "sample": source_preview,
            "sampling": "Errors and missing sync records shown first; timestamps are recorded, not verified live.",
        },
        "comparison": trend,
        "scenario_draft": draft,
        "steps": steps,
        "limitations": gaps,
        "executes_action": False,
        "persisted": False,
    }
