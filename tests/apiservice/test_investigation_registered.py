"""Real preview router, auth, role, persistence and DB RLS. Uses only disposable test DBs."""
import json
from dataclasses import replace

import httpx
import pytest

pytest.importorskip("fastapi")
from fastapi.testclient import TestClient

from apiservice_fixtures import *  # noqa: F403,F401
from apiservice_helpers import hdr, sign_up
from assistant_world import add_atlas, add_feed_rows, score


def test_real_workspace_investigation_saved_and_isolated(app_dsn, settings, owner_db, fake_http):
    from api.main import create_app

    s = replace(settings, azure_openai_api_key="synthetic", azure_openai_chat_model="test",
                azure_openai_base_url="https://synthetic.invalid/openai/v1", assistant_azure_only=True)
    def rank(request):
        payload = json.loads(json.loads(request.content)["messages"][1]["content"])
        refs = [e["ref"] for e in payload["evidence"][:2]]
        return httpx.Response(200, json={"choices":[{"finish_reason":"stop","message":{"content":json.dumps({"refs":refs})}}]})
    fake_http.on("POST", "synthetic.invalid/openai/v1/chat/completions", rank)
    with TestClient(create_app(s, agent_preview=True), base_url="https://api.example.test") as c:
        a, b = sign_up(c, workspace="QA Logistics"), sign_up(c, workspace="Empty Co")
        add_atlas(owner_db, a["workspace_id"])
        add_feed_rows(owner_db)
        score(settings)
        path = "/v1/assistant/investigations/messages"
        body = {"question":"Investigate current supplier evidence","specialties":["research"]}
        assert c.post(path, json=body).status_code == 401
        turn = c.post(path, headers=hdr(a), json=body)
        assert turn.status_code == 201, turn.text
        t = turn.json()
        report = t["assistant_message"]["cards"][0]["report"]
        assert report["status"] == "completed" and report["findings"]
        thread = "/v1/assistant/chats/" + t["chat_id"]
        assert c.get(thread, headers=hdr(a)).json()["messages"][-1]["cards"][0]["report"] == report
        assert c.get(thread, headers=hdr(b)).status_code == 404
        assert c.post(path, headers=hdr(b), json={**body, "chat_id":t["chat_id"]}).status_code == 404
        assert c.post(path, headers=hdr(b), json=body).json()["assistant_message"]["cards"][0]["report"]["findings"] == []
