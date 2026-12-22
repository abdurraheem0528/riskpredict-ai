"""The assistant's tools for the Agent (api/agent/tools.py), with a scripted model over HTTP."""

from __future__ import annotations

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("engine")

from apiservice_fixtures import *  # noqa: E402,F401,F403  (fixtures)
from test_assistant import ScriptedGroq, atlas, calls, say, tool_results  # noqa: E402,F401  (atlas is a fixture)


def ctx_of(client, me):
    from uuid import UUID

    from api import auth
    from api.context import Ctx, Principal

    claims = auth.verify_access(client.rp.settings.jwt_signing_key, me["access_token"])
    return Ctx(client.rp, Principal(claims.user_id, claims.session_id), UUID(me["workspace_id"]))


# --- allowed_tools (an answer in a channel) -------------------------------------------------------


def test_only_the_allowed_tools_are_offered_and_callable(client, atlas, fake_http):  # noqa: F811
    from api.routes import assistant

    groq = ScriptedGroq(fake_http, calls(("get_sources", {}), ("list_risks", {})), say("Here are your risks."))
    out = assistant.answer(ctx_of(client, atlas), [], "what are our risks?", allowed_tools={"list_risks"})
    assert [t["function"]["name"] for t in groq.bodies[0]["tools"]] == ["list_risks"]
    refused, listed = tool_results(groq.bodies[1])
    assert "unknown tool" in refused["error"] and listed["stories"]
    assert [c["kind"] for c in out.cards] == ["risks"]


def test_without_a_list_every_tool_is_offered(client, atlas, fake_http):  # noqa: F811
    from api.assistant import tools
    from api.routes import assistant

    groq = ScriptedGroq(fake_http, say("Nothing to add."))
    assistant.answer(ctx_of(client, atlas), [], "what are our risks?")
    offered = [t["function"]["name"] for t in groq.bodies[0]["tools"]]
    assert offered == [n for n in tools.TOOLS if n != "search_web"]  # no web key in the tests
