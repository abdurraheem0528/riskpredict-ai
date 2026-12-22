"""The assistant's tools for the Agent (api/agent/tools.py), with a scripted model over HTTP."""

from __future__ import annotations

import json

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


def on_azure(client):
    from dataclasses import replace

    client.rp.settings = replace(client.rp.settings, azure_openai_base_url="https://riskpredict-test.openai.azure.com/openai/v1",
                                 azure_openai_api_key="az_test_not_a_real_key", azure_openai_chat_model="gpt-6.2-sol")  # fmt: skip


def test_azure_gets_every_tool_and_groq_only_what_fits_its_minute(client, atlas, fake_http):  # noqa: F811
    from api.agent import tools as agent_tools
    from api.assistant import tools
    from api.routes import assistant

    ctx, history = ctx_of(client, atlas), [{"role": r, "text": "Taiwan and the strait. " * 60, "cards": []} for r in ("user", "assistant") * 3]
    groq = ScriptedGroq(fake_http, *[say("Nothing to add.")] * 3)

    def offered(question: str, history=()) -> set[str]:
        assistant.answer(ctx, list(history), question)
        body = groq.bodies[-1]
        # Groq's free plan: 8,000 tokens a minute, counted before it answers (~3 characters a token)
        assert (len(json.dumps(body["messages"])) + len(json.dumps(body["tools"]))) // 3 + body["max_completion_tokens"] < 8000
        assert body["messages"][-1] == {"role": "user", "content": question}
        return {t["function"]["name"] for t in body["tools"]}

    looking = {n for n in tools.TOOLS if n not in agent_tools.TOOLS} - {"search_web"}  # no web key in the tests
    assert offered("Why is Taiwan so high?", history) == looking
    doing = agent_tools.CORE | agent_tools.TOOLS.keys()
    assert offered("Make a board deck", history) == offered("Every Monday at 9, send me a brief") == doing

    on_azure(client)
    sol = ScriptedGroq(fake_http, say("Nothing to add."), prefix="riskpredict-test.openai.azure.com/openai/v1/responses")
    assistant.answer(ctx, history, "Why is Taiwan so high?")
    assert {t["name"] for t in sol.bodies[0]["tools"]} == tools.TOOLS.keys() - {"search_web"}
