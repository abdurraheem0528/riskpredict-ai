"""Shared by the Agent's chat tests: a scored company, colleagues, and a scripted model (test data only)."""

from __future__ import annotations

from dataclasses import replace
from uuid import UUID

import pytest
from agent_tasks_world import matches
from apiservice_helpers import hdr, sign_up
from test_assistant import ScriptedGroq, atlas, calls, say, snapshot, tool_results

__all__ = ["ScriptedGroq", "answer_from", "ask", "atlas", "calls", "colleague", "ctx_of", "last_result", "matches", "on_azure", "say", "snapshot",
           "sol", "team", "tool_results"]  # fmt: skip

SOL = "riskpredict-test.openai.azure.com/openai/v1/responses"


def on_azure(client) -> None:
    """The live set-up: Azure answers with every tool (Groq gets fewer, see ``for_small_model``)."""
    client.rp.settings = replace(client.rp.settings, azure_openai_base_url="https://riskpredict-test.openai.azure.com/openai/v1",
                                 azure_openai_api_key="az_test_not_a_real_key", azure_openai_chat_model="gpt-6.2-sol")  # fmt: skip


def sol(client, fake_http, *steps) -> ScriptedGroq:
    on_azure(client)
    return ScriptedGroq(fake_http, *steps, prefix=SOL)


def last_result(body: dict) -> dict:
    """What the last tool call returned, as the model sees it (Azure's Responses API)."""
    import json

    return json.loads([i for i in body["input"] if i.get("type") == "function_call_output"][-1]["output"])


def answer_from(key: str):
    """The model words its reply from one field of the tool's result."""
    return say(lambda body: str(last_result(body).get(key) or last_result(body)))


def ask(client, me, text: str, chat_id: str | None = None, **more):
    """A message, as the web app sends it. Every answer is checked against the contract."""
    body = {"text": text, "timezone": "Asia/Karachi", **more, **({"chat_id": chat_id} if chat_id else {})}
    r = client.post("/v1/assistant/messages", headers=hdr(me), json=body)
    if r.status_code == 201:
        matches("AssistantTurn", r.json())
    return r


def ctx_of(client, me):
    from api import auth
    from api.context import Ctx, Principal

    claims = auth.verify_access(client.rp.settings.jwt_signing_key, me["access_token"])
    return Ctx(client.rp, Principal(claims.user_id, claims.session_id), UUID(me["workspace_id"]))


def colleague(client, me, owner_db, name: str, role: str = "editor", portal: str = "risk_manager") -> dict:
    """Another person in the same workspace, as ``sign_up`` returns them."""
    them = sign_up(client, workspace=f"{name}'s own")
    r = client.post(f"/v1/workspaces/{me['workspace_id']}/members", headers=hdr(me),
                    json={"email": them["email"], "role": role, "portal_role": portal})  # fmt: skip
    assert r.status_code == 201, r.text
    owner_db.execute("UPDATE biz.users SET display_name = %s WHERE id = %s", (name, r.json()["user"]["id"]))
    return {**them, "workspace_id": me["workspace_id"], "user_id": r.json()["user"]["id"], "name": name}


@pytest.fixture
def team(client, atlas, owner_db, monkeypatch):  # noqa: F811
    """Sana (owner), Bilal (editor) and Omar (an executive, view only), in the scored Atlas workspace. They may
    ask more than six questions a minute."""
    from api.routes import assistant

    monkeypatch.setattr(assistant, "USER_PER_MINUTE", 1000)
    owner_db.execute("UPDATE biz.users SET display_name = 'Sana Malik' WHERE email = %s", (atlas["email"],))
    people = {"sana": atlas, "bilal": colleague(client, atlas, owner_db, "Bilal Khan"),
              "omar": colleague(client, atlas, owner_db, "Omar Siddiqui", "viewer", "executive")}  # fmt: skip
    owner_db.execute("TRUNCATE biz.rate_limits")
    return people
