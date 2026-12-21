"""Freeze the authorized workspace evidence. Never infer losses or departures from missing inputs."""

import datetime as dt

from api.core.errors import not_found

from .render import TITLES

ASSUMPTION = "Scores and simulations are decision support, not confirmation that a business has been affected."


def capture(conn, workspace, kind, title, note, file_id):
    stamp = dt.datetime.now(dt.UTC).isoformat(timespec="seconds")
    citations = []
    if file_id:
        row = conn.execute(
            "SELECT filename,evidence FROM biz.agent_files WHERE workspace_id=biz.current_workspace_id() AND user_id=biz.current_user_id() AND id=%s AND expires_at>now()",
            (file_id,),
        ).fetchone()
        if not row:
            raise not_found("Attachment not found.")
        for c in row["evidence"].get("citations", [])[:12]:
            citations.append({"source": row["filename"] + " / " + c["locator"], "text": c["text"]})
    items = []
    assumption = ASSUMPTION
    if kind == "scenario_comparison":
        scope = "The 12 most recent saved simulation runs in this workspace. Scenarios are what-ifs, not live events."
        rows = conn.execute(
            """SELECT id,name,description,status,created_at,
            results#>>'{baseline,portfolio_score}' AS baseline, results#>>'{scenario,portfolio_score}' AS simulated
            FROM biz.scenarios WHERE workspace_id=%s ORDER BY created_at DESC,id LIMIT 12""",
            (workspace,),
        ).fetchall()
        for r in rows:
            items.append(
                {
                    "title": r["name"][:160],
                    "summary": f"{r['status']}. Portfolio score before: {r['baseline'] or 'not recorded'}; simulated: {r['simulated'] or 'not recorded'}. "
                    + (r["description"] or "")[:240],
                    "source": f"/v1/scenarios/{r['id']}; created {r['created_at'].isoformat(timespec='seconds')}.",
                }
            )
    elif kind in ("supplier_comparison", "financial_exposure"):
        scope = "Up to 20 supplier entities, ordered by unresolved risk count, with the recorded annual spend in its original currency."
        assumption = "Annual spend is the amount recorded against each supplier, not projected loss; currencies are not summed or converted."
        rows = conn.execute(
            """SELECT e.id,e.name,e.annual_spend,e.spend_currency,e.source_id,e.source_row_number,
             count(r.id) AS n,max(r.score) AS score FROM biz.entities e
             LEFT JOIN biz.risks r ON r.workspace_id=e.workspace_id AND r.entity_id=e.id AND r.status NOT IN ('resolved','dismissed')
             WHERE e.workspace_id=%s AND e.kind='supplier' GROUP BY e.workspace_id,e.id
             ORDER BY count(r.id) DESC, e.name,e.id LIMIT 20""",
            (workspace,),
        ).fetchall()
        for r in rows:
            spend = (
                f"{r['annual_spend']} {r['spend_currency']}"
                if r["annual_spend"] is not None and r["spend_currency"]
                else "not recorded in a known currency"
            )
            items.append(
                {
                    "title": r["name"][:160],
                    "summary": f"Annual spend: {spend}. Unresolved risks: {r['n']}; highest score: {r['score'] if r['score'] is not None else 'not recorded'}.",
                    "source": f"/v1/entities/{r['id']}; source {r['source_id']}, row {r['source_row_number'] or 'not recorded'}.",
                }
            )
    else:
        scope = {
            "supplier_report": "Risks for supplier entities, ordered by score.",
            "supplier_draft": "Draft messages to review. No recipients are selected and nothing is sent.",
            "compliance_report": "Risks categorized as sanctions or trade policy.",
        }.get(kind, "Workspace risks, ordered by score.")
        scope += " At most 20 unresolved records are included."
        rows = conn.execute(
            """SELECT r.id,r.title,r.score,r.likelihood,r.impact,r.status,r.explanation,r.advice,r.last_scored_at,e.name,
            (SELECT string_agg(DISTINCT coalesce(ev.event_source,ev.anomaly_series),', ')
             FROM biz.risk_evidence ev WHERE ev.workspace_id=r.workspace_id AND ev.risk_id=r.id) AS feeds
            FROM biz.risks r JOIN biz.entities e ON e.workspace_id=r.workspace_id AND e.id=r.entity_id
            WHERE r.workspace_id=%s AND r.status NOT IN ('resolved','dismissed')
            AND (%s NOT IN ('supplier_report','supplier_draft') OR e.kind='supplier')
            AND (%s <> 'compliance_report' OR r.category IN ('sanctions','trade_policy'))
            ORDER BY r.score DESC,r.id LIMIT 20""",
            (workspace, kind, kind),
        ).fetchall()
        for r in rows:
            detail = f"{r['name']} | Score {r['score']:g}/100 | {r['status']}. " + (r["explanation"] or "")[:320]
            if kind in ("mitigation_plan", "continuity_plan", "incident_playbook"):
                label = {
                    "mitigation_plan": "Mitigation review",
                    "continuity_plan": "Continuity review",
                    "incident_playbook": "Incident triage",
                }[kind]
                detail += (
                    " "
                    + label
                    + ": "
                    + (r["advice"] or "No recommendation recorded; review the cited evidence and assign an owner.")[
                        :280
                    ]
                )
            elif kind == "supplier_draft":
                detail = f"Subject: Status check for {r['name']}. Could you confirm whether {r['title']} affects current orders and, if so, the expected timing? We have not assumed a disruption."
            items.append(
                {
                    "title": r["title"][:160],
                    "summary": detail,
                    "score": r["score"],
                    "likelihood": r["likelihood"],
                    "impact": r["impact"],
                    "source": f"/v1/risks/{r['id']}; scored {r['last_scored_at'].isoformat(timespec='seconds')}; sources: "
                    + (r["feeds"] or "not recorded")[:180]
                    + ".",
                }
            )
    return {
        "kind": kind,
        "title": title or TITLES[kind],
        "note": note or "",
        "scope": scope,
        "as_of": stamp,
        "items": items,
        "citations": citations,
        "assumption": assumption,
    }
