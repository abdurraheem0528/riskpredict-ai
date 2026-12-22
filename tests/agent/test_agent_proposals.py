"""Proposals: nothing happens until the person confirms, then exactly once, with their own role (api/agent/proposals.py)."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("engine")

from agent_world import *  # noqa: E402,F403
from agent_world import ask, calls, last_result, matches, say, sol  # noqa: E402
from apiservice_fixtures import *  # noqa: E402,F401,F403  (fixtures)
from apiservice_helpers import event_names, hdr  # noqa: E402


def propose(client, fake_http, me, tool: str, args: dict, text: str = "Please do this") -> tuple[str, int, dict]:
    """The message id, the card's index and the card, from a turn whose model calls one tool."""
    sol(client, fake_http, calls((tool, args)), say("It is ready for you to confirm."))
    r = ask(client, me, text)
    assert r.status_code == 201, r.text
    reply = r.json()["assistant_message"]
    cards = [(i, c) for i, c in enumerate(reply["cards"]) if c["kind"] == "proposal"]
    assert cards, reply
    return reply["id"], *cards[0]


def decide(client, me, message: str, index: int = 0, decision: str = "confirm"):
    r = client.post(f"/v1/assistant/messages/{message}/proposals/{index}", headers=hdr(me), json={"decision": decision})
    if r.status_code == 200:
        matches("AssistantMessage", r.json())
    return r


def story(client, me, category: str) -> dict:
    items = client.get("/v1/risks", headers=hdr(me), params={"group": "story"}).json()["items"]
    return next(r for r in items if r["category"] == category)


# --- a risk's status -----------------------------------------------------------------------------------------


def test_acknowledging_covers_the_risk_as_the_app_shows_it_and_happens_once(client, team, fake_http, owner_db):
    me = team["sana"]
    risk = story(client, me, "logistics")  # one risk in the app, a row for each supplier and route it reaches
    reach = risk["story"]["entity_count"]
    assert reach > 1
    message, index, card = propose(client, fake_http, me, "propose_risk_status", {"risk": "Bab el-Mandeb", "status": "acknowledged"})
    assert (card["title"], card["state"]) == ("Acknowledge Shipping through Bab el-Mandeb", "proposed")
    assert (card["confirm_label"], card["done_label"], card["link"]) == (
        "Acknowledge", "Acknowledged", {"label": "Open the risk", "to": f"/risks/{risk['id']}"})  # fmt: skip
    assert f"and {reach - 1} more. " in card["detail"] and card["detail"].endswith("Its status becomes Acknowledged for everyone in Atlas.")
    states = "SELECT status, count(*) AS n FROM biz.risks WHERE category = 'logistics' GROUP BY 1"
    assert owner_db.execute(states).fetchall() == [{"status": "open", "n": reach}]  # only proposed

    r = decide(client, me, message, index)
    assert r.status_code == 200 and r.json()["cards"][index]["state"] == "done" and r.json()["id"] == message
    assert owner_db.execute(states).fetchall() == [{"status": "acknowledged", "n": reach}]
    history = "SELECT count(*) AS n FROM biz.risk_history WHERE reason = 'status_changed'"
    assert owner_db.execute(history).fetchone()["n"] == reach and event_names(owner_db).count("risk.updated") == reach
    # Clicking again changes nothing, whichever button.
    for decision in ("confirm", "dismiss"):
        again = decide(client, me, message, index, decision)
        assert again.status_code == 200 and again.json()["cards"][index]["state"] == "done"
    assert owner_db.execute(history).fetchone()["n"] == reach


def test_two_clicks_at_once_make_one_change_on_two_connections(client, team, fake_http, owner_db, settings):
    from dataclasses import replace

    from fastapi.testclient import TestClient

    from api.main import create_app

    me = team["sana"]
    message, index, _ = propose(client, fake_http, me, "propose_tasks", {"tasks": [{"risk": "Taiwan", "title": "call Formosa"}]})
    with TestClient(create_app(replace(settings, db_max_connections=2)), base_url="https://api.example.test") as live:
        with ThreadPoolExecutor(6) as pool:  # as on the live site: two connections per instance
            out = list(pool.map(lambda _: decide(live, me, message, index), range(6)))
    assert [r.status_code for r in out] == [200] * 6 and all(r.json()["cards"][index]["state"] == "done" for r in out)
    assert owner_db.execute("SELECT count(*) AS n FROM biz.mitigation_tasks").fetchone()["n"] == 1


def test_dismissing_a_proposal_does_nothing_and_cannot_be_confirmed_after(client, team, fake_http, owner_db):
    me = team["sana"]
    message, index, _ = propose(client, fake_http, me, "propose_risk_status", {"risk": "Taiwan", "status": "dismissed"})
    assert decide(client, me, message, index, "dismiss").json()["cards"][index]["state"] == "dismissed"
    assert decide(client, me, message, index, "dismiss").status_code == 200
    r = decide(client, me, message, index)
    assert r.status_code == 409 and r.json()["detail"] == "You chose not to do this. Ask me again if you want it after all."
    assert owner_db.execute("SELECT count(*) AS n FROM biz.risks WHERE status <> 'open'").fetchone()["n"] == 0


def test_a_risk_that_changed_since_is_not_overwritten(client, team, fake_http, owner_db):
    me = team["sana"]
    risk = story(client, me, "trade_policy")
    message, index, _ = propose(client, fake_http, me, "propose_risk_status", {"risk": risk["id"], "status": "acknowledged"})
    owner_db.execute("UPDATE biz.risks SET status = 'dismissed' WHERE id = %s", (risk["id"],))
    r = decide(client, me, message, index)
    assert r.status_code == 409 and r.json()["detail"].startswith("This risk is dismissed now")
    chat = client.get("/v1/assistant/chats", headers=hdr(me)).json()["items"][0]["id"]
    card = client.get(f"/v1/assistant/chats/{chat}", headers=hdr(me)).json()["messages"][1]["cards"][index]
    assert card["state"] == "proposed"  # it failed, so it still waits
    owner_db.execute("UPDATE biz.risks SET status = 'acknowledged' WHERE id = %s", (risk["id"],))
    assert decide(client, me, message, index).json()["cards"][index]["state"] == "done"  # as they wanted it


def test_view_only_people_are_told_and_a_lost_role_is_checked_again(client, team, fake_http, owner_db):
    omar, bilal = team["omar"], team["bilal"]
    model = sol(client, fake_http, calls(("propose_risk_status", {"risk": "Taiwan", "status": "acknowledged"}),
                                         ("propose_tasks", {"tasks": [{"risk": "Taiwan", "title": "Call them"}]})),
                say("Your account is view only, so I can't change this risk."))  # fmt: skip
    reply = ask(client, omar, "Acknowledge the Taiwan risk").json()["assistant_message"]
    assert reply["cards"] == [] and "view only" in last_result(model.bodies[1])["error"]
    # An editor proposes, then loses the role before confirming.
    message, index, _ = propose(client, fake_http, bilal, "propose_risk_status", {"risk": "Taiwan", "status": "acknowledged"})
    owner_db.execute("UPDATE biz.memberships SET role = 'viewer' WHERE user_id = %s", (bilal["user_id"],))
    r = decide(client, bilal, message, index)
    assert r.status_code == 403 and r.json()["detail"] == "Your account can look at risks but not change them."
    assert owner_db.execute("SELECT count(*) AS n FROM biz.risks WHERE status <> 'open'").fetchone()["n"] == 0


def test_only_the_persons_own_messages_and_only_proposals(client, team, fake_http):
    me = team["sana"]
    message, index, _ = propose(client, fake_http, me, "propose_risk_status", {"risk": "Taiwan", "status": "acknowledged"})
    assert decide(client, team["bilal"], message, index).status_code == 404
    assert decide(client, me, message, 1).status_code == 404 and decide(client, me, message, 9).status_code in (404, 422)
    assert decide(client, me, message, index, "maybe").status_code == 422
    sol(client, fake_http, calls(("list_risks", {})), say("Here they are."))
    listed = ask(client, me, "What are my risks?").json()["assistant_message"]
    assert decide(client, me, listed["id"], 0).status_code == 404  # a card, but not a proposal


# --- a task for a colleague ------------------------------------------------------------------------------------


def test_a_task_names_the_colleague_and_the_day(client, team, fake_http, owner_db):
    me = team["sana"]
    args = {"risk": "Bab el-Mandeb", "title": "confirm the new route", "assignee": "bilal", "due": "friday"}
    message, index, card = propose(client, fake_http, me, "propose_tasks", {"tasks": [args]}, "Ask Bilal to confirm the new route by Friday")
    today = date.today()
    due = date.fromisoformat(card["payload"]["tasks"][0]["due_date"])
    assert due.weekday() == 4 and 0 < (due - today).days <= 8
    assert card["title"] == "Add a task for Bilal Khan"
    [row] = card["items"]
    assert (row["title"], row["detail"]) == ("Confirm the new route", f"Bilal Khan · due Friday {due.day} {due:%B} · Shipping through Bab el-Mandeb")
    assert decide(client, me, message, index).status_code == 200
    risk = card["payload"]["tasks"][0]["risk_id"]
    [task] = client.get(f"/v1/risks/{risk}/tasks", headers=hdr(me)).json()["items"]
    assert (task["title"], task["assignee_name"], task["due_date"]) == ("Confirm the new route", "Bilal Khan", due.isoformat())


def test_names_and_dates_that_do_not_fit_come_back_to_be_asked(client, team, fake_http, owner_db):
    me, yesterday = team["sana"], (date.today() - timedelta(days=3)).isoformat()
    base = {"risk": "Taiwan", "title": "Call Formosa"}
    model = sol(client, fake_http, calls(("propose_tasks", {"tasks": [{**base, "assignee": "Fatima"}]})),
                calls(("propose_tasks", {"tasks": [{**base, "due": yesterday}]}), ("propose_tasks", {"tasks": [{**base, "risk": "Suez"}]})),
                say("Who should do this? I found Sana Malik, Bilal Khan and Omar Siddiqui."))  # fmt: skip
    reply = ask(client, me, "Give this to Fatima").json()["assistant_message"]
    results = [i["output"] for i in model.bodies[2]["input"] if i.get("type") == "function_call_output"]
    assert "Bilal Khan; Omar Siddiqui; Sana Malik" in results[0] and "is in the past" in results[1]
    assert "there is no open risk called “Suez” here" in results[2] and "Shipping through Bab el-Mandeb" in results[2]
    assert reply["cards"] == [] and owner_db.execute("SELECT count(*) AS n FROM biz.mitigation_tasks").fetchone()["n"] == 0


# --- a post in a channel ------------------------------------------------------------------------------------------


def channel(client, me, name="supply-chain", **more) -> str:
    r = client.post("/v1/agent/channels", headers=hdr(me), json={"name": name, "visibility": "workspace", **more})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def test_sharing_a_document_and_asking_for_approval(client, team, fake_http, owner_db):
    me, bilal = team["sana"], team["bilal"]
    where = channel(client, me)
    doc = client.post("/v1/agent/documents", headers=hdr(me), json={"kind": "executive_brief", "title": "Weekly brief"}).json()
    args = {"channel": "#supply-chain", "text": "This week's brief. @RiskPredict made it.", "document": "weekly brief", "approver": "Bilal"}
    message, index, card = propose(client, fake_http, me, "propose_channel_post", args)
    assert (card["title"], card["confirm_label"], card["done_label"]) == ("Post to #supply-chain", "Post to #supply-chain", "Posted")
    assert card["detail"] == ("“This week's brief. RiskPredict made it.”\n"
                              f"Shares “Weekly brief” ({doc['summary']}).\nAsks Bilal Khan to approve it.")  # fmt: skip
    assert card["link"] == {"label": "Open #supply-chain", "to": f"/agent?channel={where}"}
    posts = f"/v1/agent/channels/{where}/posts"
    assert client.get(posts, headers=hdr(bilal)).json()["items"] == []

    model_calls = len(fake_http.calls)
    assert decide(client, me, message, index).json()["cards"][index]["state"] == "done"
    assert len(fake_http.calls) == model_calls  # the Agent is not asked in the channel: no model while a transaction is open
    [post] = client.get(posts, headers=hdr(bilal)).json()["items"]
    assert post["body"] == "This week's brief. RiskPredict made it." and post["document"]["title"] == "Weekly brief"
    assert post["approval"]["status"] == "pending" and post["approval"]["can_decide"] is True
    decide(client, me, message, index)
    assert len(client.get(posts, headers=hdr(me)).json()["items"]) == 1


def test_what_was_shown_is_what_is_posted(client, team, fake_http):
    me = team["sana"]
    channel(client, me)
    doc = client.post("/v1/agent/documents", headers=hdr(me), json={"kind": "risk_register"}).json()
    message, index, _ = propose(client, fake_http, me, "propose_channel_post", {"channel": "supply chain", "document": "risk register"})
    client.post(f"/v1/agent/documents/{doc['id']}/refresh", headers=hdr(me))
    r = decide(client, me, message, index)
    assert r.status_code == 409 and "was updated after this was written" in r.json()["detail"]
    client.delete(f"/v1/agent/documents/{doc['id']}", headers=hdr(me))
    assert decide(client, me, message, index).status_code == 404


def test_a_post_that_cannot_be_right_is_never_proposed(client, team, fake_http):
    me = team["sana"]
    channel(client, me)
    channel(client, me, "board", visibility="private", member_ids=[team["bilal"]["user_id"]])
    client.post("/v1/agent/documents", headers=hdr(me), json={"kind": "board_deck"})
    post = "propose_channel_post"
    model = sol(client, fake_http,
                calls((post, {"channel": "finance", "text": "Hi"}), (post, {"channel": "supply-chain", "text": "Risk is up 4321 points"}),
                      (post, {"channel": "supply-chain", "approver": "Bilal", "text": "Look"})),
                calls((post, {"channel": "supply-chain", "document": "board deck", "approver": "me"}),
                      (post, {"channel": "board", "document": "board deck", "approver": "Omar"}),
                      (post, {"channel": "supply-chain"})),
                say("Which channel do you mean?"))  # fmt: skip
    reply = ask(client, me, "Post it").json()["assistant_message"]
    errors = [i["output"] for i in model.bodies[2]["input"] if i.get("type") == "function_call_output"]
    for said, got in zip(("There are: #riskpredict-ai, #board, #supply-chain", "no source: 4321", "an approval needs a document",
                          "nobody approves their own document", "Omar Siddiqui is not on #board", "ask what to post"), errors, strict=True):  # fmt: skip
        assert said in got, (said, got)
    assert reply["cards"] == []


def test_a_new_status_covers_every_supplier_however_many(client, team, fake_http, owner_db):
    me = team["sana"]
    reach = story(client, me, "logistics")["story"]["entity_count"]
    owner_db.execute("""
        WITH one AS (SELECT r.* FROM biz.risks r WHERE r.category = 'logistics' ORDER BY r.score DESC, r.id LIMIT 1),
        made AS (
            INSERT INTO biz.entities
            SELECT (jsonb_populate_record(e, jsonb_build_object('id', gen_random_uuid(), 'name', 'Copy ' || n,
                    'source_row_key', 'copy-' || n))).*
            FROM biz.entities e JOIN one ON one.entity_id = e.id, generate_series(1, 120) n
            RETURNING id)
        INSERT INTO biz.risks (workspace_id, entity_id, category, title, likelihood, impact, status, countries, ports, factors, lat, lon,
                               engine_version, fingerprint, first_seen_at, last_seen_at, last_scored_at)
        SELECT r.workspace_id, made.id, r.category, r.title, r.likelihood, r.impact, r.status, r.countries, r.ports, r.factors, r.lat, r.lon,
               r.engine_version, made.id::text, r.first_seen_at, r.last_seen_at, r.last_scored_at
        FROM biz.risks r JOIN one ON one.id = r.id, made""")
    message, index, _ = propose(client, fake_http, me, "propose_risk_status", {"risk": "Bab el-Mandeb", "status": "acknowledged"})
    assert decide(client, me, message, index).status_code == 200
    states = "SELECT status, count(*) AS n FROM biz.risks WHERE category = 'logistics' GROUP BY 1"
    assert owner_db.execute(states).fetchall() == [{"status": "acknowledged", "n": reach + 120}]
