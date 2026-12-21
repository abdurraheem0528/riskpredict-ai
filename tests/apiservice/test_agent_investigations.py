"""Authenticated route wiring, quotas and private evidence selection. Synthetic data/transport only."""
from __future__ import annotations

import json
from contextlib import contextmanager
from dataclasses import replace
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from api import context
from api.assistant import investigations as inv
from api.core import groq, http
from api.core.config import ConfigError, Settings
from api.core.errors import Problem
from api.routes.agent_investigations import router


def risk(num, category, url="https://example.com/report"):
    return {"id": f"risk-{num}", "title": "Shipment exposure", "category": category, "score": 61,
            "entity": {"name": f"Example {num}"}, "private": "not-for-model",
            "lead": {"source": "Example Observer", "title": f"Report {num}",
                     "published_at": "2026-01-02T00:00:00Z", "url": url}}


@pytest.fixture
def run(monkeypatch):
    app = FastAPI()
    app.include_router(router)

    @app.exception_handler(Problem)
    async def handler(_request, e):
        return JSONResponse(e.body(), status_code=e.status, headers=e.headers)

    st = SimpleNamespace(rows=[risk(1, "financial"), risk(2, "logistics")], sent=[], replies=[], queries=[],
                         charged=[], denied=False, privileged=False, follows=None)
    c = SimpleNamespace(settings=Settings(azure_openai_base_url="https://synthetic.invalid/openai/v1",
                                         azure_openai_api_key="fake-azure", azure_openai_chat_model="test-mini",
                                         azure_openai_reasoning_effort="off", groq_api_key="should-not-be-sent"),
                        workspace_id="test-workspace", user_id="test-user")

    @contextmanager
    def tx():
        if st.denied:
            raise Problem(404, "not_found")
        st.privileged = True
        try:
            yield st
        finally:
            st.privileged = False

    def hit(*args):
        assert not st.privileged
        st.charged.append(args)
        if getattr(st, "limited", False):
            raise Problem(429, "rate_limited")

    c.tx = tx
    c.state = SimpleNamespace(limiter=SimpleNamespace(hit=hit))
    app.dependency_overrides[context.header_ctx] = lambda: c

    def workspace(conn, ws):
        assert conn.privileged and ws == c.workspace_id
        return {"interests": st.follows}

    def rows(conn, categories, group, limit):
        assert conn.privileged and group == "story" and limit <= 12
        st.queries.append(categories)
        return [r for r in conn.rows if r["category"] in categories][:limit]

    def model(request):
        assert not st.privileged   # no Azure call holds a scarce database slot
        assert request.url.host == "synthetic.invalid"
        body = json.loads(request.content)
        st.sent.append(body)
        assert "should-not-be-sent" not in str(request.headers)
        reply = st.replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        if isinstance(reply, httpx.Response):
            return reply
        return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps(reply)}, "finish_reason": "stop"}]})

    monkeypatch.setattr(inv.stories, "workspace", workspace)
    monkeypatch.setattr(inv.data, "risk_rows", rows)
    monkeypatch.setattr(inv.ser, "risk", lambda r: r)
    monkeypatch.setattr(http, "transport", httpx.MockTransport(model))
    with TestClient(app) as client:
        yield st, c, lambda **kw: client.post("/v1/assistant/investigations", json={"question": "What happened?", **kw})


def test_cited_scoped_results_and_isolated_specialists(run):
    st, _, post = run
    st.replies = [{"refs": ["E2"]}, {"refs": ["E1"]}]
    r = post(question="How are our supplier and currency risks changing?")
    assert r.status_code == 200
    res = r.json()
    assert res["status"] == "completed" and [x["specialty"] for x in res["specialists"]] == ["supply_chain", "financial"]
    assert [x["risk_id"] for x in res["findings"]] == ["risk-2", "risk-1"]
    assert res["distinct_reports"] == 1  # identical URLs are not independent confirmations
    assert len(res["timeline"]) == 2 and res["findings"][0]["event_at"] is None
    assert "No live web search" in str(res["limitations"])
    assert len(st.charged) == 3
    for body, only in zip(st.sent, ["E2", "E1"], strict=True):
        payload = json.loads(body["messages"][1]["content"])
        assert [e["ref"] for e in payload["evidence"]] == [only]
        assert body["max_completion_tokens"] == inv.OUTPUT_TOKENS and "reasoning_effort" not in body
        assert "not-for-model" not in str(body) and "risk-1" not in str(body) and "https://" not in str(body)


def test_no_evidence_retains_uncertainty_and_does_not_bill(run):
    st, _, post = run
    st.follows = ["sanctions"]
    r = post(specialties=["compliance"])
    assert r.status_code == 200 and r.json()["status"] == "insufficient_evidence"
    assert r.json()["findings"] == [] and st.queries == [["sanctions"]] and not st.sent and not st.charged


@pytest.mark.parametrize("invalid", [{"refs":["E999"]}, {"refs":["E1", "E1"]}, {"refs":["E1"], "claim": "unverified"}])
def test_model_cannot_return_unscoped_claim_or_reference(run, invalid):
    st, _, post = run
    st.replies = [invalid]
    assert post(specialties=["research"]).status_code == 503


def test_auth_and_local_limit_before_provider(run):
    st, _, post = run
    st.denied = True
    assert post().status_code == 404 and not st.queries and not st.sent and not st.charged
    st.denied, st.limited = False, True
    assert post().status_code == 429 and not st.sent


def test_partial_and_throttled_work_is_not_marked_successful(run):
    st, _, post = run
    st.replies = [{"refs":["E1"]}, httpx.Response(429, headers={"retry-after-ms":"2500"})]
    r = post(specialties=["financial","supply_chain","research"])
    assert r.status_code == 200 and r.json()["status"] == "partial"
    assert [s["status"] for s in r.json()["specialists"]] == ["completed","unavailable","unavailable"]
    assert len(st.sent) == 2 and len(r.json()["findings"]) == 1
    st.replies = [httpx.Response(429, headers={"retry-after-ms":"2500"})]
    r = post()
    assert r.status_code == 503 and r.headers["Retry-After"] == "3"


def test_no_azure_fails_closed_even_with_other_provider_configured(run):
    st, c, post = run
    c.settings = replace(c.settings, azure_openai_api_key="")
    assert post().status_code == 503 and not st.sent


def test_azure_timeout_does_not_invent_result_or_call_fallback(run):
    st, _, post = run
    st.replies = [httpx.ReadTimeout("sensitive provider message")]
    r = post()
    assert r.status_code == 503 and "sensitive provider" not in r.text and len(st.sent) == 1


@pytest.mark.parametrize("body", [{"question":"  "},{"specialties":["unknown"]},{"workspace_id":"another"},
                                  {"specialties":["financial","research","cyber","compliance"]}])
def test_reject_bad_input_or_caller_selected_workspace(run, body):
    st, _, post = run
    assert post(**body).status_code == 422 and not st.queries and not st.sent


def test_source_url_is_not_an_arbitrary_link(run):
    st, _, post = run
    st.rows = [risk(1, "logistics", "javascript:alert(1)")]
    st.replies = [{"refs":["E1"]}]
    assert post().json()["findings"][0]["url"] is None


def test_azure_only_and_protected_settings(monkeypatch):
    monkeypatch.setenv("ASSISTANT_AZURE_ONLY", "true")
    monkeypatch.setenv("GROQ_API_KEY", "synthetic")
    monkeypatch.delenv("AZURE_OPENAI_BASE_URL", raising=False)
    s = Settings.from_env()
    assert not s.assistant_enabled and groq.chat_provider(s)[0] == "azure" and groq.fallback_provider(s, "azure") is None
    monkeypatch.setenv("AZURE_OPENAI_MAX_OUTPUT_TOKENS", "800000")
    with pytest.raises(ConfigError):
        Settings.from_env()


@pytest.mark.parametrize("status, reason", [("failed", None), ("incomplete", "max_output_tokens"), ("in_progress", None)])
def test_never_show_partial_azure_output_as_finished(status, reason):
    res = httpx.Response(200, json={"status":status, "incomplete_details":{"reason": reason},
                                    "output":[{"type":"message","content":[{"type":"output_text","text":"partial!"}]}]})
    with pytest.raises(groq.GroqUnavailable):
        groq._from_responses(res)
