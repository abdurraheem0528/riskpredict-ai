"""show_in_app: the address is built from looked-up rows, for the person who asked, and says what it shows."""

from __future__ import annotations

from urllib.parse import parse_qs, urlsplit

from agent_world import *  # noqa: F401,F403
from agent_world import ask, calls, last_result, say, sol
from apiservice_fixtures import *  # noqa: F401,F403
from apiservice_helpers import sign_up


def show(client, fake_http, who, args: dict, text: str = "Show me") -> tuple[dict, dict]:
    model = sol(client, fake_http, calls(("show_in_app", args)), say("Done."))
    r = ask(client, who, text)
    assert r.status_code == 201, r.text
    return r.json()["assistant_message"], last_result(model.bodies[1])


def link(reply: dict) -> tuple[str, dict]:
    to = urlsplit(reply["cards"][0]["link"]["to"])
    return to.path, {k: v[0] for k, v in parse_qs(to.query).items()}


def test_places_are_looked_up_and_counted_for_each_view(client, team, fake_http):
    me, omar = team["sana"], team["omar"]
    reply, result = show(client, fake_http, me, {"view": "map", "country": "Taiwanese"})
    assert link(reply) == ("/dashboard", {"country": "TWN"}) and "in Taiwan" in result["showing"]
    reply, _ = show(client, fake_http, omar, {"view": "map", "country": "Taiwan"})
    assert link(reply) == ("/executive", {"country": "TWN"})
    reply, _ = show(client, fake_http, me, {"view": "map", "suppliers": ["formosa microcircuits"]})
    assert link(reply) == ("/dashboard", {"supplier": str(me["entities"]["Formosa Microcircuits"])})
    reply, _ = show(client, fake_http, me, {"view": "map", "place": "Suez"})
    assert link(reply) == ("/dashboard", {"gate": "suez"})


def test_a_name_nobody_has_opens_nothing(client, team, fake_http):
    me = team["sana"]
    for args in ({"view": "map", "country": "Narnia"}, {"view": "map", "suppliers": ["/admin?x=1"]},
                 {"view": "map", "place": "https://example.com"}, {"view": "map"}):  # fmt: skip
        reply, result = show(client, fake_http, me, args)
        assert "error" in result and not reply["cards"], args


def test_another_workspaces_supplier_cannot_be_shown(client, team, fake_http, owner_db):
    owner_db.execute("UPDATE biz.entities SET name = 'Hidden Foundry' WHERE id = %s",
                     (team["sana"]["entities"]["Formosa Microcircuits"],))  # fmt: skip

    outsider = sign_up(client, workspace="Elsewhere")
    reply, result = show(client, fake_http, outsider, {"view": "map", "suppliers": ["Hidden Foundry"]})
    assert "error" in result and not reply["cards"]


def test_a_level_with_no_risk_shows_the_highest_and_says_so(client, team, fake_http, owner_db):
    me = team["sana"]
    owner_db.execute("UPDATE biz.risks SET likelihood = 0.5, impact = 0.6")
    reply, result = show(client, fake_http, me, {"view": "risks", "level": "critical"})
    assert link(reply) == ("/register", {"level": "low"})
    assert result["showing"].startswith("No risk is critical: none scores 80 or more. The highest scores 30 (Low). ")
    # and the reply check lets the sentence through as it is
    from api.assistant import grounding

    src = grounding.Sources()
    src.add(result)
    src.numbers.sort()  # as the turn's own sources are
    assert not grounding.level_words(result["showing"], src)


def test_sources_that_went_quiet(client, team, fake_http, owner_db):
    me = team["sana"]
    owner_db.execute("UPDATE biz.sources SET last_synced_at = now()")
    owner_db.execute("UPDATE biz.connections SET status = 'active'")
    reply, result = show(client, fake_http, me, {"view": "sources_down"})
    assert link(reply) == ("/connect", {}) and "up to date" in result["showing"]
    owner_db.execute("UPDATE biz.connections SET status = 'needs_reauth', status_reason = 'Access was removed.'")
    reply, result = show(client, fake_http, me, {"view": "sources_down"})
    assert link(reply) == ("/connect", {"state": "down"}) and "Access was removed" in result["showing"]


def test_the_compliance_form_is_filled_only_for_who_may_press_its_button(client, team, fake_http, owner_db):
    args = {"view": "compliance_task", "title": "review supplier contracts", "due": "tomorrow", "assignee": "Bilal"}
    before = owner_db.execute("SELECT count(*) AS n FROM biz.compliance_tasks").fetchone()
    reply, _ = show(client, fake_http, team["sana"], args)
    path, query = link(reply)
    assert path == "/compliance" and query["new"] == "task" and query["assignee"] == "Bilal Khan"
    assert query["title"] == "Review supplier contracts" and query["due"]
    for who in ("bilal", "omar"):  # an editor cannot add compliance tasks, a viewer cannot add anything
        reply, result = show(client, fake_http, team[who], args)
        assert "error" in result and not reply["cards"]
    assert owner_db.execute("SELECT count(*) AS n FROM biz.compliance_tasks").fetchone() == before
