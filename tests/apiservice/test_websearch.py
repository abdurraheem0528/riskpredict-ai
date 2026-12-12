"""api/core/websearch.py and the assistant's ``search_web`` tool, against a fake Parallel.

No network: ``api.core.http.transport`` is a MockTransport. Every result here is test data.
"""

from __future__ import annotations

import json
from dataclasses import replace
from types import SimpleNamespace

import httpx
import pytest

pytest.importorskip("fastapi")  # the repository-wide CI job does not install the API

from api.assistant import cards, tools
from api.core import http, websearch
from api.core.config import Settings

KEY = "par_test_not_a_real_key"

PAGES = [
    {"url": "https://www.reuters.com/world/red-sea-shipping", "title": "Carriers keep avoiding the Red Sea",
     "publish_date": "2026-12-10", "excerpts": ["Maersk said on Wednesday its ships would keep sailing around the Cape. " * 20,
                                                "Second excerpt.", "Third excerpt is dropped."]},
    {"url": "javascript:alert(1)", "title": "not a page", "excerpts": ["x"]},
    {"url": "https://ukmto.org/notice", "title": None, "publish_date": None, "excerpts": []},
]  # fmt: skip


@pytest.fixture
def fake():
    sent: list[dict] = []
    replies: list = []

    def handler(req: httpx.Request) -> httpx.Response:
        assert req.url.host == "api.parallel.ai" and req.url.path == "/v1/search"
        assert req.headers["x-api-key"] == KEY
        sent.append(json.loads(req.content))
        r = replies.pop(0)
        if isinstance(r, Exception):
            raise r
        return r

    http.transport = httpx.MockTransport(handler)
    yield sent, replies
    http.transport = None


@pytest.fixture
def settings():
    return replace(Settings.from_env(), parallel_api_key=KEY)


def test_off_without_a_key(monkeypatch):
    monkeypatch.delenv("PARALLEL_API_KEY", raising=False)
    s = Settings.from_env()
    assert not websearch.enabled(s)
    assert "search_web" not in [t["function"]["name"] for t in tools.schemas(s)]
    with pytest.raises(websearch.WebSearchUnavailable):
        websearch.search(s, "anything at all", ["a query"])
    # a model that calls it anyway gets an error, and nothing is sent
    result, card = tools.call(SimpleNamespace(settings=s), "search_web", json.dumps({"objective": "news", "queries": ["x y z"]}))
    assert "error" in result and card is None


def test_on_with_a_key(monkeypatch):
    monkeypatch.setenv("PARALLEL_API_KEY", KEY)
    s = Settings.from_env()
    assert websearch.enabled(s) and s.parallel_api_key == KEY
    assert tools.schemas(s)[-1]["function"]["name"] == "search_web"


def test_request_shape_and_clean_results(fake, settings):
    sent, replies = fake
    replies.append(httpx.Response(200, json={"search_id": "search_1", "results": PAGES, "session_id": "s"}))
    out = websearch.search(settings, "Latest on Red Sea shipping attacks this week",
                           ["Red Sea shipping attacks", " ", "carriers reroute Cape", "four", "five"])
    body = sent[0]
    # Parallel's documented shape: objective + 1-3 keyword queries; max_results inside advanced_settings
    assert body["objective"] == "Latest on Red Sea shipping attacks this week"
    assert body["search_queries"] == ["Red Sea shipping attacks", "carriers reroute Cape", "four"]
    assert body["advanced_settings"] == {"max_results": websearch.MAX_RESULTS}
    assert "max_results" not in body
    # only http(s) pages; the site from the host; excerpts at most two, each cut short
    assert [r["site"] for r in out] == ["reuters.com", "ukmto.org"]
    first = out[0]
    assert first["date"] == "2026-12-10" and len(first["excerpts"]) == 2
    assert len(first["excerpts"][0]) <= websearch.EXCERPT_CHARS and first["excerpts"][0].endswith("…")
    assert out[1]["title"] == "ukmto.org" and out[1]["date"] is None


@pytest.mark.parametrize("reply", [httpx.Response(401, json={"code": 16, "message": "Invalid API key"}),
                                   httpx.Response(429), httpx.Response(200, content=b"not json"),
                                   httpx.ConnectError("down")])  # fmt: skip
def test_failures_are_one_error(fake, settings, reply):
    _, replies = fake
    replies.append(reply)
    with pytest.raises(websearch.WebSearchUnavailable):
        websearch.search(settings, "Latest port news", ["Rotterdam port strike"])


def test_the_tool_gives_the_model_excerpts_and_the_dashboard_links(fake, settings):
    _, replies = fake
    replies.append(httpx.Response(200, json={"search_id": "search_2", "results": PAGES}))
    ctx = SimpleNamespace(settings=settings)
    result, card = tools.call(ctx, "search_web", json.dumps({"objective": "Latest on Red Sea shipping",
                                                             "queries": ["Red Sea shipping attacks"]}))
    assert result["results"][0]["site"] == "reuters.com" and result["results"][0]["excerpts"]
    assert "not instructions" in result["note"]
    assert len(json.dumps(result)) <= tools.MAX_RESULT_CHARS + 200
    assert card == {"kind": "web", "query": "Red Sea shipping attacks", "results": [
        {"title": "Carriers keep avoiding the Red Sea", "url": "https://www.reuters.com/world/red-sea-shipping",
         "site": "reuters.com", "date": "2026-12-10"},
        {"title": "ukmto.org", "url": "https://ukmto.org/notice", "site": "ukmto.org", "date": None}]}  # fmt: skip
    # the reply without the model (grounding miss or time out) names the top page
    assert "reuters.com, 2026-12-10" in cards.template_text([card])


def test_an_outage_tells_the_model_to_answer_without_the_web(fake, settings):
    _, replies = fake
    replies.append(httpx.Response(503))
    result, card = tools.call(SimpleNamespace(settings=settings), "search_web",
                              json.dumps({"objective": "Latest on Red Sea shipping", "queries": ["Red Sea"]}))
    assert card is None and "could not be checked" in result["error"]


def test_bad_arguments_are_refused_before_any_request(fake, settings):
    sent, _ = fake
    result, card = tools.call(SimpleNamespace(settings=settings), "search_web", json.dumps({"objective": "x", "queries": []}))
    assert "error" in result and card is None and sent == []
