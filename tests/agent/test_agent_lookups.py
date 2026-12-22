"""Looking before acting (api/agent/kit_lookups.py): the team's tasks, suppliers side by side, compliance, gaps, sanctions."""

from __future__ import annotations

from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("engine")

from agent_world import *  # noqa: E402,F403
from agent_world import ask, calls, last_result, say, sol  # noqa: E402
from apiservice_fixtures import *  # noqa: E402,F401,F403  (fixtures)
from apiservice_helpers import hdr  # noqa: E402


def look(client, fake_http, me, tool: str, args: dict | None = None):
    """One lookup: what the model got back and the cards of the reply (checked against the contract)."""
    model = sol(client, fake_http, calls((tool, args or {})), say("Here it is."))
    r = ask(client, me, "Show me")
    assert r.status_code == 201, r.text
    return last_result(model.bodies[1]), r.json()["assistant_message"]["cards"]


def test_the_teams_tasks_of_both_kinds_with_what_is_late(client, team, fake_http):
    me = team["sana"]
    risk = client.get("/v1/risks", headers=hdr(me), params={"group": "story"}).json()["items"][0]["id"]
    late = (datetime.now(ZoneInfo("Asia/Karachi")).date() - timedelta(days=4)).isoformat()  # the day it is where they ask from
    client.post(f"/v1/risks/{risk}/tasks", headers=hdr(me), json={"title": "Call them", "assignee_name": "Bilal Khan", "due_date": late})
    client.post("/v1/compliance/tasks", headers=hdr(me), json={"title": "File the report"})
    client.post("/v1/compliance/tasks", headers=hdr(me), json={"title": "Old one", "status": "complete", "evidence_note": "filed"})
    result, [card] = look(client, fake_http, team["omar"], "team_tasks")  # a viewer may look
    assert (card["title"], card["total"]) == ("The team's tasks", 2)
    assert [(r["title"], r["person"], r["day"], r["late"]) for r in card["rows"]] == [
        ("Call them", "Bilal Khan", "4 days late", True), ("File the report", "Nobody yet", "No day set", False)]  # fmt: skip
    assert card["rows"][0]["link"]["to"] == f"/risks/{risk}?view=executive" and result["late"] == 1
    assert {p["name"]: p.get("view_only", False) for p in result["people"]} == {"Bilal Khan": False, "Omar Siddiqui": True, "Sana Malik": False}
    assert look(client, fake_http, me, "team_tasks", {"person": "bilal", "show": "overdue"})[1][0]["total"] == 1
    assert [r["title"] for r in look(client, fake_http, me, "team_tasks", {"show": "done"})[1][0]["rows"]] == ["Old one"]


def test_suppliers_side_by_side_say_what_is_not_set(client, team, fake_http, owner_db):
    me = team["sana"]
    owner_db.execute("INSERT INTO biz.entities (workspace_id, kind, name, source_id, mapping_id, source_row_key, source_row_hash)"
                     " SELECT workspace_id, kind, 'Zenith Resins', source_id, mapping_id, 'row:99', 'x' FROM biz.entities"
                     " WHERE kind = 'supplier' LIMIT 1")  # fmt: skip
    names = [r["name"] for r in owner_db.execute("SELECT name FROM biz.entities WHERE kind = 'supplier' ORDER BY name").fetchall()]
    assert len(names) >= 2
    owner_db.execute("UPDATE biz.entities SET annual_spend = NULL, spend_currency = NULL,"
                     " attrs = attrs || '{\"sole_source\": true}' WHERE name = %s", (names[0],))  # fmt: skip
    result, [card] = look(client, fake_http, me, "compare_suppliers", {"suppliers": names[:2]})
    assert [c["name"] for c in card["columns"]] == names[:2] and result["compared"] == 2
    by = {r["label"]: r for r in card["rows"]}
    assert by["Yearly spend"]["values"][0] == "Not set" and by["Yearly spend"]["marked"] == []
    assert by["Only source"]["values"][0] == "Yes" and by["Only source"]["marked"] == [0] and by["Only source"]["word"] == "Riskier"
    result, cards = look(client, fake_http, me, "compare_suppliers", {"suppliers": [names[0], names[0]]})
    assert cards == [] and "twice" in result["error"]


def test_compliance_and_gaps_come_from_stored_rows(client, team, fake_http, owner_db):
    me = team["sana"]
    result, _ = look(client, fake_http, me, "compliance_status")
    assert result["regulations"] == 0 and "no regulations" in result["note"]
    client.post("/v1/compliance/regulations", headers=hdr(me), json={"code": "R1", "title": "Rule one", "status": "at_risk", "gap_severity": "high"})
    client.post("/v1/compliance/regulations", headers=hdr(me), json={"code": "R2", "title": "Rule two", "status": "compliant"})
    client.post("/v1/compliance/documents", headers=hdr(me), json={"title": "Policy", "file_name": "p.pdf", "regulation_ref": "r2"})
    result, [card] = look(client, fake_http, me, "compliance_status")
    assert (result["with_open_gaps"], result["without_a_document_on_file"], result["no_document"]) == (1, 1, ["R1"])
    assert card["link"]["to"] == "/compliance"

    owner_db.execute("UPDATE biz.entities SET countries = '{}' WHERE kind = 'supplier' AND id = (SELECT id FROM biz.entities"
                     " WHERE kind = 'supplier' ORDER BY name LIMIT 1)")  # fmt: skip
    owner_db.execute("UPDATE biz.sources SET status = 'error', status_reason = 'gone'")
    result, _ = look(client, fake_http, me, "data_gaps")
    assert result["fix_first"][0]["what"] == "sources that failed"
    assert next(f for f in result["fix_first"] if f["what"] == "suppliers with no country")["count"] == 1


def test_every_supplier_is_checked_against_the_sanctions_lists(client, team, fake_http, owner_db):
    me = team["sana"]
    suppliers = [r["name"] for r in owner_db.execute("SELECT name FROM biz.entities WHERE kind = 'supplier' ORDER BY name").fetchall()]
    owner_db.execute("DELETE FROM feeds.sanctions_entries")
    result, _ = look(client, fake_http, me, "check_sanctions")
    assert result["suppliers_checked"] == 0 and "not loaded" in result["note"]  # never "no match" from an empty list
    owner_db.execute("INSERT INTO feeds.sanctions_entries (source, dataset, entity_id, entity_type, name, aliases, countries, programs, lists)"
                     " VALUES ('ofac_sdn', 'sdn', '1', 'entity', %s, '{}', '{}', '{}', '{}')", (suppliers[0].upper() + " GROUP",))  # fmt: skip
    result, _ = look(client, fake_http, me, "check_sanctions")
    assert (result["suppliers_checked"], result["suppliers_with_a_match"]) == (len(suppliers), 1)
    assert result["matches"][0]["supplier"] == suppliers[0]
