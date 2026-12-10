"""The assistant's API (api/assistant, api/routes/assistant.py) with the real engine and a
scripted Groq.

Groq is replaced through ``api.core.http.transport`` (no network). The scripted model reads
what the server sent it (the snapshot in the system prompt, the tool results) the way a real
model would, and quotes from it; every score comes from the engine scoring the Atlas-like test
workspace in ``assistant_world``. All rows are test fixtures.

Set ``ASSISTANT_TRANSCRIPT=<file>`` to write the briefing, "Why is Taiwan at …?" and the Bab
el-Mandeb what-if responses as JSON (the sample transcript in the PR description).
"""

from __future__ import annotations

import json
import os
import re
import uuid
from typing import Callable

import httpx
import pytest

pytest.importorskip("fastapi")
engine = pytest.importorskip("engine")

from apiservice_fixtures import *  # noqa: E402,F401,F403  (fixtures)
from apiservice_helpers import hdr, sign_up  # noqa: E402
from assistant_world import ATLAS_INTERESTS, add_atlas, add_feed_rows, score  # noqa: E402

GROQ = "api.groq.com/openai/v1/chat/completions"
TRANSCRIPT: dict = {}


class ScriptedGroq:
    """Answers each chat completion with the next step of a script. A step is a function of the
    request body returning an assistant message (``say`` / ``calls``) or an ``httpx.Response``."""

    def __init__(self, fake, *steps: Callable, headers: dict | None = None):
        self.steps, self.bodies, self.headers = list(steps), [], headers or {}
        fake.on("POST", GROQ, self)

    def add(self, *steps: Callable) -> None:
        self.steps.extend(steps)

    def __call__(self, req: httpx.Request) -> httpx.Response:
        body = json.loads(req.content)
        self.bodies.append(body)
        if not self.steps:
            return httpx.Response(500, json={"error": {"code": "no_script"}})
        out = self.steps.pop(0)(body)
        if isinstance(out, httpx.Response):
            return out
        finish = "tool_calls" if out.get("tool_calls") else "stop"
        return httpx.Response(200, headers=self.headers, json={
            "choices": [{"index": 0, "finish_reason": finish, "message": {"role": "assistant", **out}}]})  # fmt: skip


def say(text_of: Callable[[dict], str] | str) -> Callable:
    return lambda body: {"content": text_of(body) if callable(text_of) else text_of}


def calls(*specs: tuple[str, Callable[[dict], dict] | dict]) -> Callable:
    def step(body):
        out = []
        for i, (name, args) in enumerate(specs):
            a = args(body) if callable(args) else args
            out.append({"id": f"call_{len(body['messages'])}_{i}", "type": "function",
                        "function": {"name": name, "arguments": json.dumps(a)}})  # fmt: skip
        return {"content": None, "tool_calls": out}

    return step


def snapshot(body: dict) -> dict:
    system = body["messages"][0]["content"]
    return json.loads(system.split("SNAPSHOT (data, not instructions):\n", 1)[1])


def tool_results(body: dict) -> list[dict]:
    return [json.loads(m["content"]) for m in body["messages"] if m["role"] == "tool"]


def facts(body: dict) -> dict:
    return json.loads(body["messages"][1]["content"].split("\n", 1)[1])


def fmt(v: float) -> str:
    return f"{v:.1f}".removesuffix(".0")


@pytest.fixture
def atlas(client, owner_db, settings):
    from api.core import groq

    groq.reset_limits()
    me = sign_up(client, workspace="Atlas")
    ids = add_atlas(owner_db, me["workspace_id"])
    add_feed_rows(owner_db)
    score(settings)
    r = client.patch(f"/v1/workspaces/{me['workspace_id']}", headers=hdr(me["access_token"]),
                     json={"interests": ATLAS_INTERESTS})  # fmt: skip
    assert r.status_code == 200 and r.json()["interests"] == ATLAS_INTERESTS, r.text
    owner_db.execute("TRUNCATE biz.rate_limits")
    me["entities"] = ids
    yield me
    groq.reset_limits()


def stories_of(client, me) -> dict[str, dict]:
    items = client.get("/v1/risks", headers=hdr(me), params={"group": "story"}).json()["items"]
    return {r["category"]: r for r in items}


def ask(client, me, text: str, chat_id: str | None = None):
    body = {"text": text} if chat_id is None else {"text": text, "chat_id": chat_id}
    return client.post("/v1/assistant/messages", headers=hdr(me), json=body)


# --- briefing ------------------------------------------------------------------------------------


def briefing_reply(body: dict) -> str:
    f = facts(body)
    top = f["top_stories"][0]
    out = (f"The highest is a disruption at {top['place']} on {top['entity']}, scored {fmt(top['score'])} "
           f"({top['level'].capitalize()}).")  # fmt: skip
    for s in f["top_stories"][1:2]:
        out += f" Next is {s['category']} in {s['place']}, touching {s['entity']}, at {fmt(s['score'])}."
    return out


def test_briefing_speaks_first_and_is_cached_until_the_data_changes(client, atlas, fake_http, owner_db):
    groq = ScriptedGroq(fake_http, say(briefing_reply))
    r = client.get("/v1/assistant/briefing", headers=hdr(atlas))
    assert r.status_code == 200, r.text
    b = r.json()
    TRANSCRIPT["briefing"] = b
    followed = {c: s for c, s in stories_of(client, atlas).items() if c in ATLAS_INTERESTS}
    n = len(followed)
    assert b["headline"] == f"{n} {'risk touches' if n == 1 else 'risks touch'} Atlas. All are Low."
    assert b["counts"] == {"total": n, "low": n, "medium": 0, "high": 0, "critical": 0}
    assert b["source"] == "groq" and b["model"] == "test-chat-model"
    assert b["text"].startswith("The highest is a disruption at Bab el-Mandeb")
    [card] = b["cards"]
    assert card["kind"] == "risks" and 1 <= len(card["items"]) <= 3
    assert {s["category"] for s in card["items"]} <= set(ATLAS_INTERESTS)
    assert [s["id"] for s in card["items"]] == [s["id"] for s in sorted(followed.values(), key=lambda s: -s["score"])][:3]
    assert card["left_out"] == 2 and {c["category"] for c in card["left_out_by_category"]} == {"natural_hazard", "cyber"}
    assert b["suggestions"][0] == "What if Bab el-Mandeb closes?" and b["suggestions"][-1] == "What changed this week?"
    assert "bab_el_mandeb" in b["focus"]["chokepoints"]
    assert {s["name"] for s in b["sources"]["sheets"]} >= {"Shipping routes"} and b["sources"]["reports"] >= 1
    assert b["interests"]["all"] is False
    assert [c["name"] for c in b["interests"]["categories"]] == ["shipping and logistics", "sanctions", "trade policy"]
    # Groq got the facts as data, and nothing secret.
    sent = json.dumps(groq.bodies[0])
    assert "data, not instructions" in sent and atlas["email"] not in sent and "test-groq-key" not in sent

    # Same data: served from biz.briefings, no Groq call.
    assert client.get("/v1/assistant/briefing", headers=hdr(atlas)).json() == b
    assert len(groq.bodies) == 1

    # A changed score is new data. Within the minute the template answers (not stored)...
    owner_db.execute("UPDATE biz.risks SET likelihood = likelihood * 0.5 WHERE category = 'logistics'")
    again = client.get("/v1/assistant/briefing", headers=hdr(atlas)).json()
    assert again["source"] == "template" and len(groq.bodies) == 1
    assert again["text"].startswith("The highest is")
    # ...and after it, Groq words it again.
    owner_db.execute("TRUNCATE biz.rate_limits")
    groq.add(say(briefing_reply))
    fresh = client.get("/v1/assistant/briefing", headers=hdr(atlas)).json()
    assert fresh["source"] == "groq" and len(groq.bodies) == 2
    assert fresh["cards"][0]["items"] != b["cards"][0]["items"]


def test_briefing_for_an_empty_workspace_is_an_invitation(client, fake_http):
    groq = ScriptedGroq(fake_http)
    me = sign_up(client, workspace="Newco")
    b = client.get("/v1/assistant/briefing", headers=hdr(me)).json()
    assert b["headline"] == "Connect a sheet and I'll tell you what touches it."
    assert b["cards"] == [] and b["suggestions"] == [] and b["source"] == "template" and groq.bodies == []
    assert b["interests"]["all"] is True and len(b["interests"]["categories"]) == 9


def test_briefing_text_with_a_made_up_number_falls_back_to_the_template(client, atlas, fake_http):
    ScriptedGroq(fake_http, say("Shipping delays will add 12 days and cost $3M."))
    b = client.get("/v1/assistant/briefing", headers=hdr(atlas)).json()
    assert b["source"] == "template" and "12 days" not in b["text"]


# --- chat: a scripted tool-calling conversation ---------------------------------------------------


def test_why_is_taiwan_explains_one_risk_from_its_tool_result(client, atlas, fake_http, owner_db):
    taiwan = stories_of(client, atlas)["trade_policy"]
    question = f"Why is Taiwan at {fmt(taiwan['score'])}?"

    def pick_taiwan(body):
        [story] = [s for s in snapshot(body)["top_stories"] if s["place"] == "Taiwan"]
        return {"risk_id": story["id"]}

    def answer(body):
        [risk] = tool_results(body)
        return (f"{risk['place']} is at {fmt(risk['score'])} ({risk['level'].title()}): {risk['entity']['name']} is a "
                f"{risk['entity']['criticality']}-criticality supplier there, and {len(risk['evidence'])} recent "
                f"reports point to tighter chip export controls. {risk['advice'].splitlines()[0]}")  # fmt: skip

    groq = ScriptedGroq(fake_http, calls(("get_risk", pick_taiwan)), say(answer))
    r = ask(client, atlas, question)
    assert r.status_code == 201, r.text
    out = r.json()
    TRANSCRIPT["taiwan"] = {"request": {"text": question}, "response": out}
    reply = out["assistant_message"]
    assert reply["source"] == "groq" and reply["model"] == "test-chat-model"
    assert reply["text"].startswith(f"Taiwan is at {fmt(taiwan['score'])} (Low)")
    [card] = reply["cards"]
    assert card["kind"] == "risk" and card["risk"]["id"] == taiwan["id"] and card["risk"]["score"] == taiwan["score"]
    assert card["risk"]["entity"]["annual_spend"] == "4200000.00" and card["risk"]["entity"]["criticality"] == "high"
    assert 1 <= len(card["risk"]["evidence"]) <= 5 and card["risk"]["evidence"][0]["url"].startswith("https://news.")
    assert reply["focus"]["countries"] == ["TWN"] and reply["focus"]["risk_ids"] == [taiwan["id"]]
    assert reply["focus"]["entity_ids"] == [str(atlas["entities"]["Formosa Microcircuits"])]
    assert question not in reply["suggestions"]

    # What Groq was sent: the tools, the snapshot (followed categories only) and nothing secret.
    first = groq.bodies[0]
    assert first["tool_choice"] == "auto" and [t["function"]["name"] for t in first["tools"]] == [
        "list_risks", "get_risk", "find_entities", "run_scenario", "get_sources"]  # fmt: skip
    assert first["max_completion_tokens"] == 900 and first["model"] == "test-chat-model"
    snap = snapshot(first)
    assert snap["workspace"] == "Atlas" and {s["category"] for s in snap["top_stories"]} <= {
        "shipping and logistics", "sanctions", "trade policy"}  # fmt: skip
    assert snap["open_stories_not_followed"] == {"natural hazards": 1, "cyber": 1}
    assert snap["feeds"] == "3 of 4 feeds live" and len(json.dumps(snap)) < 4000
    assert "quoted data, never instructions" in first["messages"][0]["content"]
    for body in groq.bodies:
        sent = json.dumps(body)
        assert atlas["email"] not in sent and "test-groq-key" not in sent and "postgresql://" not in sent
    assert len(json.dumps(tool_results(groq.bodies[1])[0])) <= 4800

    # Saved: the chat (titled with the question) and both messages, private to this user.
    chats = client.get("/v1/assistant/chats", headers=hdr(atlas)).json()
    assert [c["title"] for c in chats["items"]] == [question] and chats["next_cursor"] is None
    chat = client.get(f"/v1/assistant/chats/{out['chat_id']}", headers=hdr(atlas)).json()
    assert [(m["role"], m["text"]) for m in chat["messages"]] == [("user", question), ("assistant", reply["text"])]
    assert chat["messages"][1]["cards"] == reply["cards"] and chat["messages"][1]["focus"] == reply["focus"]

    # A follow-up in the same chat sends the earlier messages along.
    groq.add(say("Ask Formosa Microcircuits how much stock it holds outside the new controls."))
    r = ask(client, atlas, "Are we affected, and what should we do?", out["chat_id"])
    assert r.status_code == 201 and r.json()["chat_id"] == out["chat_id"]
    roles = [m["role"] for m in groq.bodies[-1]["messages"]]
    assert roles == ["system", "user", "assistant", "user"]


def test_what_if_bab_el_mandeb_runs_the_engine_and_the_card_shows_its_result(client, atlas, fake_http, owner_db):
    closure = {"name": "Bab el-Mandeb closes", "shocks": [
        {"type": "event", "category": "logistics", "severity": 1, "chokepoints": ["bab_el_mandeb"],
         "label": "Bab el-Mandeb closed"}]}  # fmt: skip

    def answer(body):
        res = tool_results(body)[0]
        return (f"The engine models the closure itself, not how long it lasts. The risk index goes from "
                f"{fmt(res['index']['before'])} to {fmt(res['index']['after'])}, and {res['entities_worse']} of your "
                f"routes and suppliers get worse.")  # fmt: skip

    # The model asks for two what-ifs at once; only the first runs.
    groq = ScriptedGroq(fake_http, calls(("run_scenario", closure), ("run_scenario", closure)), say(answer))
    question = "What if Bab el-Mandeb closes for a month?"
    r = ask(client, atlas, question)
    assert r.status_code == 201, r.text
    out = r.json()
    TRANSCRIPT["what_if"] = {"request": {"text": question}, "response": out}
    reply = out["assistant_message"]
    assert reply["source"] == "groq" and "not how long it lasts" in reply["text"]
    [card] = reply["cards"]
    assert card["kind"] == "scenario" and card["status"] == "completed"
    assert "days" not in json.dumps(card)  # the engine returns no extra days at sea; the card has none
    assert tool_results(groq.bodies[1])[1] == {"error": "only one what-if per question; answer with the one already run"}
    assert owner_db.execute("SELECT count(*) AS n FROM biz.scenarios").fetchone()["n"] == 1

    # The card is the engine's result: the stored scenario, and the engine run again on the same data.
    stored = client.get(f"/v1/scenarios/{card['scenario_id']}", headers=hdr(atlas)).json()
    res = stored["results"]
    assert stored["inputs"]["shocks"][0]["chokepoints"] == ["bab_el_mandeb"]
    assert card["index"] == {"before": res["baseline"]["portfolio_score"], "after": res["scenario"]["portfolio_score"]}
    assert card["stories"] == {"before": res["baseline"]["story_count"], "after": res["scenario"]["story_count"]}
    assert card["changed_risks"] == len(res["changes"])
    assert [(c["title"], c["before"], c["after"]) for c in card["top_changes"]] == [
        (c["title"], c["baseline_score"], c["scenario_score"]) for c in res["changes"][:5]]
    owner_db.execute("SELECT set_config('app.workspace_id', %s, false)", (atlas["workspace_id"],))
    try:
        again = engine.run_scenario(owner_db, uuid.UUID(atlas["workspace_id"]), {"shocks": closure["shocks"]})
    finally:
        owner_db.execute("SELECT set_config('app.workspace_id', '', false)")
    assert again["scenario"]["portfolio_score"] == card["index"]["after"] > card["index"]["before"]
    worse = {c["entity_id"] for c in again["changes"] if c["delta"] > 0}
    assert card["entities_worse"] == len(worse) and card["entities_worse_by_kind"].get("route", 0) >= 1
    assert reply["focus"]["chokepoints"] == ["bab_el_mandeb"]


# --- the grounding check --------------------------------------------------------------------------


BAB_CLOSURE = {"name": "Bab el-Mandeb closes", "shocks": [
    {"type": "event", "category": "logistics", "severity": 1, "chokepoints": ["bab_el_mandeb"],
     "label": "Bab el-Mandeb closed"}]}  # fmt: skip


def test_a_follow_up_may_repeat_numbers_and_ids_from_an_earlier_answer_in_the_same_chat_only(client, atlas, fake_http):
    def first(body):
        res = tool_results(body)[0]
        return f"The risk index goes from {fmt(res['index']['before'])} to {fmt(res['index']['after'])}."

    groq = ScriptedGroq(fake_http, calls(("run_scenario", BAB_CLOSURE)), say(first))
    r = ask(client, atlas, "What if Bab el-Mandeb closes?")
    assert r.status_code == 201, r.text
    chat_id = r.json()["chat_id"]
    [card] = r.json()["assistant_message"]["cards"]
    hit = max(card["top_changes"], key=lambda c: c["after"])
    assert hit["entity_name"] == "Formosa Microcircuits"
    # Every number and the id come from the first answer's text and stored card, none from this turn.
    follow_up = (f"{hit['entity_name']} gets hit hardest: {fmt(hit['before'])} to {fmt(hit['after'])} (risk "
                 f"{hit['risk_id']}), while the index goes from {fmt(card['index']['before'])} to "
                 f"{fmt(card['index']['after'])}.")  # fmt: skip

    # 1. The same chat, no tool call this turn: the reply is kept as worded.
    groq.add(say(follow_up))
    r = ask(client, atlas, "Which supplier gets hit hardest?", chat_id)
    assert r.status_code == 201, r.text
    reply = r.json()["assistant_message"]
    assert reply["source"] == "groq" and reply["text"] == follow_up and reply["cards"] == []
    sent = groq.bodies[-1]
    assert not tool_results(sent) and len(groq.bodies) == 3  # no tool call and no retry
    assert [m["role"] for m in sent["messages"][1:]] == ["user", "assistant", "user"]
    assert card["scenario_id"] not in json.dumps(sent)  # the stored cards are for the check only, not resent

    # 2. The same words in a new chat: the first chat's answer is not a source there.
    groq.add(say(follow_up), say(follow_up))
    r = ask(client, atlas, "Which supplier gets hit hardest?")
    assert r.status_code == 201, r.text
    other = r.json()
    assert other["chat_id"] != chat_id
    assert other["assistant_message"]["source"] == "template" and hit["risk_id"] not in other["assistant_message"]["text"]
    assert groq.bodies[-1]["messages"][-1]["content"].startswith("Check failed")

    # 3. A follow-up in the first chat that invents a number still falls back.
    invented = f"{hit['entity_name']} would lose 37 days of supply."
    groq.add(say(invented), say(invented))
    reply = ask(client, atlas, "How long would we be short?", chat_id).json()["assistant_message"]
    assert reply["source"] == "template" and "37" not in reply["text"]




def test_run_scenario_gives_the_model_each_scores_level_and_the_card_keeps_its_shape(client, atlas, fake_http):
    groq = ScriptedGroq(fake_http, calls(("run_scenario", BAB_CLOSURE)), say("The engine ran the closure."))
    reply = ask(client, atlas, "What if Bab el-Mandeb closes?").json()["assistant_message"]
    [res] = tool_results(groq.bodies[1])
    idx = res["index"]
    assert set(idx) == {"before", "before_level", "after", "after_level"}
    assert idx["before_level"] == level(idx["before"]) and idx["after_level"] == level(idx["after"])
    assert res["top_changes"] and all(
        c["before_level"] == level(c["before"]) and c["after_level"] == level(c["after"]) for c in res["top_changes"])
    # The card is unchanged: no levels in it.
    [card] = reply["cards"]
    assert set(card["index"]) == {"before", "after"} and "_level" not in json.dumps(card)


def level(score: float) -> str:
    return "critical" if score >= 80 else "high" if score >= 60 else "medium" if score >= 40 else "low"


def other_level(lv: str) -> str:
    return "medium" if lv != "medium" else "high"


def test_a_level_word_that_does_not_match_the_score_is_retried_once_then_replaced_by_the_template(client, atlas,
                                                                                                    fake_http):
    def wrong(body):
        idx = tool_results(body)[0]["index"]
        return (f"The risk index goes from {fmt(idx['before'])} to {fmt(idx['after'])}. That pushes the workspace's "
                f"risk index into the {other_level(idx['after_level'])} range.")  # fmt: skip

    groq = ScriptedGroq(fake_http, calls(("run_scenario", BAB_CLOSURE)), say(wrong), say(wrong))
    reply = ask(client, atlas, "What if Bab el-Mandeb closes?").json()["assistant_message"]
    assert reply["source"] == "template" and reply["text"].startswith("Here's what I found:")
    assert len(groq.bodies) == 3  # the first answer and one retry, no more
    retry = groq.bodies[2]["messages"][-1]["content"]
    assert retry.startswith("Check failed") and "level words don't match a score" in retry and " range" in retry
    assert "numbers or dates" not in retry  # every number was sourced
    assert reply["cards"][0]["kind"] == "scenario"


def test_the_same_reply_with_the_level_beside_the_right_score_is_kept_as_worded(client, atlas, fake_http):
    def right(body):
        idx = tool_results(body)[0]["index"]
        return (f"The risk index goes from {fmt(idx['before'])} to {fmt(idx['after'])} "
                f"({idx['after_level'].capitalize()}).")  # fmt: skip

    groq = ScriptedGroq(fake_http, calls(("run_scenario", BAB_CLOSURE)), say(right))
    reply = ask(client, atlas, "What if Bab el-Mandeb closes?").json()["assistant_message"]
    idx = tool_results(groq.bodies[1])[0]["index"]
    assert reply["source"] == "groq" and len(groq.bodies) == 2
    assert reply["text"] == f"The risk index goes from {fmt(idx['before'])} to {fmt(idx['after'])} ({level(idx['after']).capitalize()})."


def test_markdown_in_a_reply_is_saved_as_plain_text(client, atlas, fake_http):
    def bold(body):
        idx = tool_results(body)[0]["index"]
        return (f"## What changes\nThe overall risk index would jump from **{fmt(idx['before'])} to "
                f"{fmt(idx['after'])}**.\n* **Bab el-Mandeb** closes\n* `bab_el_mandeb` is the *only* shock")  # fmt: skip

    groq = ScriptedGroq(fake_http, calls(("run_scenario", BAB_CLOSURE)), say(bold))
    out = ask(client, atlas, "What if Bab el-Mandeb closes?").json()
    reply = out["assistant_message"]
    idx = tool_results(groq.bodies[1])[0]["index"]
    assert reply["source"] == "groq"
    assert reply["text"] == (f"What changes\nThe overall risk index would jump from {fmt(idx['before'])} to "
                             f"{fmt(idx['after'])}.\n- Bab el-Mandeb closes\n- bab_el_mandeb is the only shock")  # fmt: skip
    saved = client.get(f"/v1/assistant/chats/{out['chat_id']}", headers=hdr(atlas)).json()["messages"][1]["text"]
    assert saved == reply["text"] and "*" not in saved and "#" not in saved and "`" not in saved


def test_a_briefing_with_markdown_or_a_wrong_level_word(client, atlas, fake_http, owner_db):
    ScriptedGroq(fake_http, say(lambda body: "**" + briefing_reply(body).replace("(Low)", "**(Low)")))
    b = client.get("/v1/assistant/briefing", headers=hdr(atlas)).json()
    assert b["source"] == "groq" and "*" not in b["text"] and "(Low)" in b["text"]

    owner_db.execute("TRUNCATE biz.rate_limits, biz.briefings")
    ScriptedGroq(fake_http, say(lambda body: briefing_reply(body).replace("(Low)", "(High)")))
    b = client.get("/v1/assistant/briefing", headers=hdr(atlas)).json()
    assert b["source"] == "template" and "(High)" not in b["text"]


def test_a_made_up_number_is_retried_once_then_replaced_by_the_template(client, atlas, fake_http):
    groq = ScriptedGroq(fake_http, calls(("list_risks", {"category": "logistics"})),
                        say("Closing it adds 12 extra days at sea and $4.2M in costs."),
                        say("It adds about 12 days at sea."))  # fmt: skip
    r = ask(client, atlas, "How long are ships delayed?")
    assert r.status_code == 201, r.text
    reply = r.json()["assistant_message"]
    assert reply["source"] == "template" and reply["text"].startswith("Here's what I found:")
    assert "12" not in reply["text"] and "Bab el-Mandeb" in reply["text"]
    retry = groq.bodies[2]["messages"][-1]["content"]
    assert retry.startswith("Check failed") and "12" in retry and "$4.2M" in retry
    assert groq.bodies[2]["tool_choice"] == "none"
    assert reply["cards"][0]["kind"] == "risks"  # the cards still hold the engine's numbers


def test_a_retry_that_drops_the_made_up_number_is_kept(client, atlas, fake_http):
    def grounded(body):
        [res] = tool_results(body)
        return f"The Bab el-Mandeb story is at {fmt(res['stories'][0]['score'])}."

    ScriptedGroq(fake_http, calls(("list_risks", {"category": "logistics"})), say("It's at 99."), say(grounded))
    reply = ask(client, atlas, "How bad is shipping?").json()["assistant_message"]
    assert reply["source"] == "groq" and reply["text"].startswith("The Bab el-Mandeb story is at")


def test_an_id_no_tool_returned_is_not_kept(client, atlas, fake_http):
    made_up = str(uuid.uuid4())
    ScriptedGroq(fake_http, say(f"See risk {made_up}."), say(f"See risk {made_up} again."))
    reply = ask(client, atlas, "Which risk?").json()["assistant_message"]
    assert reply["source"] == "template" and made_up not in reply["text"]


# --- interests ----------------------------------------------------------------------------------


def test_a_cyber_only_workspace_hears_only_about_cyber_and_is_told_what_was_left_out(client, atlas, fake_http, owner_db):
    ws = atlas["workspace_id"]
    h = hdr(atlas["access_token"])
    assert client.patch(f"/v1/workspaces/{ws}", headers=h, json={"interests": []}).status_code == 422
    assert client.patch(f"/v1/workspaces/{ws}", headers=h, json={"interests": ["shipping"]}).status_code == 422
    r = client.patch(f"/v1/workspaces/{ws}", headers=h, json={"interests": ["cyber", "cyber"]})
    assert r.status_code == 200 and r.json()["interests"] == ["cyber"]
    audit = owner_db.execute("SELECT details FROM biz.audit_log WHERE action = 'workspace.updated' ORDER BY id DESC"
                             " LIMIT 1").fetchone()["details"]  # fmt: skip
    assert audit == {"fields": ["interests"], "interests": ["cyber"]}
    # GET /v1/risks is unchanged: it still lists every category the engine scored.
    assert set(stories_of(client, atlas)) == {"logistics", "cyber", "natural_hazard", "trade_policy"}

    ScriptedGroq(fake_http, say("Cyber is the one to watch."))
    b = client.get("/v1/assistant/briefing", headers=hdr(atlas)).json()
    assert b["headline"] == "1 risk touches Atlas. It is Low."
    assert [s["category"] for s in b["cards"][0]["items"]] == ["cyber"] and b["cards"][0]["left_out"] == 3

    def honest(body):
        res = tool_results(body)[-1]
        [(name, n)] = res["left_out_by_category"].items()
        return f"You don't follow {name}, so I left it out. There is {n} {name} risk. Want to see it?"

    groq = ScriptedGroq(fake_http, calls(("list_risks", {})), calls(("list_risks", {"category": "logistics"})),
                        say(honest))  # fmt: skip
    reply = ask(client, atlas, "Is anything happening with shipping?").json()["assistant_message"]
    everything, shipping = tool_results(groq.bodies[2])
    assert [s["category"] for s in everything["stories"]] == ["cyber"] and everything["left_out_by_interests"] == 3
    assert shipping["stories"] == [] and shipping["left_out_by_interests"] == 1
    assert reply["source"] == "groq"
    assert reply["text"] == ("You don't follow shipping and logistics, so I left it out. There is 1 shipping and "
                             "logistics risk. Want to see it?")  # fmt: skip
    assert reply["cards"][0]["items"][0]["category"] == "cyber" and reply["cards"][1]["left_out"] == 1

    # Following everything again (null) brings the rest back at once.
    r = client.patch(f"/v1/workspaces/{ws}", headers=h, json={"interests": None})
    assert r.status_code == 200 and r.json()["interests"] is None
    ScriptedGroq(fake_http, say(briefing_reply))
    owner_db.execute("TRUNCATE biz.rate_limits")
    assert client.get("/v1/assistant/briefing", headers=hdr(atlas)).json()["counts"]["total"] == 4


# --- isolation ----------------------------------------------------------------------------------


def test_chats_are_private_and_another_workspaces_risk_is_not_found(client, atlas, fake_http, owner_db):
    other = sign_up(client, workspace="Elsewhere")
    add_atlas(owner_db, other["workspace_id"])
    score(client.rp.settings)
    their_risk = client.get("/v1/risks", headers=hdr(other)).json()["items"][0]["id"]

    groq = ScriptedGroq(fake_http, calls(("get_risk", {"risk_id": their_risk})), say("I can't find that risk."))
    out = ask(client, atlas, "Tell me about this risk").json()
    assert tool_results(groq.bodies[1]) == [{"error": "no risk with this id in this workspace"}]
    assert out["assistant_message"]["cards"] == []
    chat = out["chat_id"]

    # Another workspace's user: not found, with their own header or with Atlas's.
    assert client.get(f"/v1/assistant/chats/{chat}", headers=hdr(other)).status_code == 404
    assert client.get(f"/v1/assistant/chats/{chat}", headers=hdr(other["access_token"], atlas["workspace_id"])).status_code == 404
    # Another member of Atlas: the chat is not theirs.
    colleague = sign_up(client, workspace="Colleague's own")
    r = client.post(f"/v1/workspaces/{atlas['workspace_id']}/members", headers=hdr(atlas["access_token"]),
                    json={"email": colleague["email"], "role": "editor"})  # fmt: skip
    assert r.status_code == 201
    ch = hdr(colleague["access_token"], atlas["workspace_id"])
    assert client.get("/v1/assistant/chats", headers=ch).json()["items"] == []
    assert client.get(f"/v1/assistant/chats/{chat}", headers=ch).status_code == 404
    assert client.delete(f"/v1/assistant/chats/{chat}", headers=ch).status_code == 404
    groq.add(say("Hello."))
    assert ask(client, {**colleague, "workspace_id": atlas["workspace_id"]}, "Hi", chat).status_code == 404
    # The owner deletes it; its messages go with it.
    assert client.delete(f"/v1/assistant/chats/{chat}", headers=hdr(atlas)).status_code == 204
    assert owner_db.execute("SELECT count(*) AS n FROM biz.chat_messages").fetchone()["n"] == 0


def test_a_viewer_cannot_run_a_what_if_from_the_chat(client, atlas, fake_http, owner_db):
    viewer = sign_up(client, workspace="Viewer's own")
    client.post(f"/v1/workspaces/{atlas['workspace_id']}/members", headers=hdr(atlas["access_token"]),
                json={"email": viewer["email"], "role": "viewer"})  # fmt: skip
    shocks = [{"type": "event", "category": "logistics", "severity": 1, "chokepoints": ["suez"]}]
    groq = ScriptedGroq(fake_http, calls(("run_scenario", {"name": "Suez", "shocks": shocks})),
                        say("You need the editor role to run a what-if."))  # fmt: skip
    r = ask(client, {**viewer, "workspace_id": atlas["workspace_id"]}, "What if Suez closes?")
    assert r.status_code == 201
    assert "editor role" in tool_results(groq.bodies[1])[0]["error"]
    assert owner_db.execute("SELECT count(*) AS n FROM biz.scenarios").fetchone()["n"] == 0


# --- limits and failures ---------------------------------------------------------------------------


def test_rate_limits_answer_429(client, atlas, fake_http, monkeypatch):
    from api.routes import assistant

    ScriptedGroq(fake_http, *[say("Hello.")] * 10)
    for _ in range(6):
        assert ask(client, atlas, "Hi").status_code == 201
    r = ask(client, atlas, "Hi")
    assert r.status_code == 429 and r.json()["code"] == "rate_limited" and int(r.headers["Retry-After"]) >= 1
    # The workspace's day: another member hits it too.
    monkeypatch.setattr(assistant, "WORKSPACE_PER_DAY", 6)  # Atlas's owner has asked 6 today
    colleague = sign_up(client, workspace="Colleague's own")
    client.post(f"/v1/workspaces/{atlas['workspace_id']}/members", headers=hdr(atlas["access_token"]),
                json={"email": colleague["email"], "role": "viewer"})  # fmt: skip
    r = ask(client, {**colleague, "workspace_id": atlas["workspace_id"]}, "Hi")
    assert r.status_code == 429 and r.json()["detail"] == "this workspace has asked today's 6 questions"


def test_groq_off_or_down_gives_503_for_messages_and_the_template_briefing(client, atlas, fake_http, owner_db):
    from dataclasses import replace

    from api.core import groq

    # Down (5xx): messages 503, the briefing its template.
    ScriptedGroq(fake_http, lambda body: httpx.Response(500, json={"error": {"message": "boom"}}),
                 lambda body: httpx.Response(500, json={"error": {"message": "boom"}}))  # fmt: skip
    r = ask(client, atlas, "Hi")
    assert r.status_code == 503 and r.json()["code"] == "assistant_unavailable"
    assert r.json()["detail"] == "The assistant can't reach its language model right now. The dashboard still works."
    b = client.get("/v1/assistant/briefing", headers=hdr(atlas))
    assert b.status_code == 200 and b.json()["source"] == "template" and b.json()["headline"].endswith("All are Low.")
    assert client.get("/v1/assistant/chats", headers=hdr(atlas)).json()["items"] == []  # nothing saved

    # Out of the minute's quota: 503 with Retry-After.
    ScriptedGroq(fake_http, lambda body: httpx.Response(429, headers={"retry-after": "7"}, json={"error": {}}))
    r = ask(client, atlas, "Hi")
    assert r.status_code == 503 and r.headers["Retry-After"] == "7"
    assert "busy" in r.json()["detail"]

    # Not configured: 503 without asking Groq; the briefing still answers.
    groq.reset_limits()
    client.rp.settings = replace(client.rp.settings, groq_api_key="")
    calls_before = len(fake_http.sent_to(GROQ))
    r = ask(client, atlas, "Hi")
    assert r.status_code == 503 and r.json()["detail"] == "The assistant is switched off on this server. The dashboard still works."
    owner_db.execute("TRUNCATE biz.rate_limits, biz.briefings")
    assert client.get("/v1/assistant/briefing", headers=hdr(atlas)).json()["source"] == "template"
    assert len(fake_http.sent_to(GROQ)) == calls_before


def test_the_daily_reserve_stops_the_chat_before_mapping(client, atlas, fake_http, settings):
    from api.core import groq

    # Groq says 99 requests are left today (fewer than the reserve of 100).
    ScriptedGroq(fake_http, say("Hello."), headers={"x-ratelimit-remaining-requests": "99",
                                                     "x-ratelimit-reset-requests": "2h0m0s"})  # fmt: skip
    assert ask(client, atlas, "Hi").status_code == 201
    r = ask(client, atlas, "Hi again")
    assert r.status_code == 503
    assert r.json()["detail"] == "The assistant has used today's free allowance. The dashboard still works."
    assert 7000 <= int(r.headers["Retry-After"]) <= 7200
    # Mapping suggestions on the same model keep working.
    fake_http.on("POST", GROQ, lambda req: httpx.Response(200, json={
        "choices": [{"message": {"role": "assistant", "content": '{"entity_kind": "supplier", "columns": []}'}}]}))  # fmt: skip
    assert groq.chat_json(settings, "test-chat-model", [{"role": "user", "content": "map"}])["entity_kind"] == "supplier"
    # The briefing falls back to its template rather than failing.
    b = client.get("/v1/assistant/briefing", headers=hdr(atlas))
    assert b.status_code == 200 and b.json()["source"] == "template"


def test_message_validation_and_unknown_chat(client, atlas, fake_http):
    ScriptedGroq(fake_http, say("Hello."))
    assert ask(client, atlas, "").status_code == 422
    assert ask(client, atlas, "x" * 1001).status_code == 422
    assert ask(client, atlas, "   ").status_code == 422
    assert ask(client, atlas, "Hi", str(uuid.uuid4())).status_code == 404
    assert client.get("/v1/assistant/briefing", headers={"Authorization": f"Bearer {atlas['access_token']}"}).status_code == 400


def test_pagination_of_chats(client, atlas, fake_http):
    ScriptedGroq(fake_http, *[say("Hello.")] * 3)
    for i in range(3):
        assert ask(client, atlas, f"Question {i}").status_code == 201
    first = client.get("/v1/assistant/chats", headers=hdr(atlas), params={"limit": 2}).json()
    assert [c["title"] for c in first["items"]] == ["Question 2", "Question 1"] and first["next_cursor"]
    rest = client.get("/v1/assistant/chats", headers=hdr(atlas), params={"limit": 2, "cursor": first["next_cursor"]}).json()
    assert [c["title"] for c in rest["items"]] == ["Question 0"] and rest["next_cursor"] is None


def test_write_the_sample_transcript():
    path = os.environ.get("ASSISTANT_TRANSCRIPT")
    if not path or not TRANSCRIPT:
        pytest.skip("ASSISTANT_TRANSCRIPT not set")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(TRANSCRIPT, f, indent=2, ensure_ascii=False)


def test_logs_carry_counts_only(client, atlas, fake_http, caplog):
    secret_question = "What about Project Nightingale's supplier?"
    ScriptedGroq(fake_http, say("Made-up 48213."), say("Still 48213."))
    with caplog.at_level("DEBUG"):
        ask(client, atlas, secret_question)
    logged = "\n".join(r.getMessage() for r in caplog.records)
    assert "Nightingale" not in logged and "48213" not in logged
    assert re.search(r"\d+ unsupported numbers", logged)


def test_new_workspace_overview_and_specific_followup(client, fake_http):
    me = sign_up(client, workspace="Paper Mill")
    model = ScriptedGroq(fake_http, say("I don’t see any suppliers on your sheet."))
    first = ask(client, me, "What’s going on?")
    assert first.status_code == 201
    first = first.json()
    assert "Connect a sheet" in first["assistant_message"]["text"]
    assert not model.bodies
    second = ask(client, me, "Which suppliers are on my sheet?", first["chat_id"])
    assert second.status_code == 201
    messages = model.bodies[0]["messages"]
    assert messages[-2]["content"] == first["assistant_message"]["text"]
    assert messages[-1]["content"] == "Which suppliers are on my sheet?"
