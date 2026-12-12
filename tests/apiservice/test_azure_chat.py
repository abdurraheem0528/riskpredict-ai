"""The assistant on Azure OpenAI (GPT-6.2 Sol): settings, the request shape, and Groq as backup.

No network: ``api.core.http.transport`` is a MockTransport standing in for both providers.
"""

from __future__ import annotations

import json
from dataclasses import replace

import httpx
import pytest

pytest.importorskip("fastapi")  # the repository-wide CI job does not install the API

from api.core import groq, http
from api.core.config import Settings

AZ_KEY, GROQ_KEY = "az_test_not_a_real_key", "gsk_test_not_a_real_key"
AZ_URL = "https://riskpredict-test.openai.azure.com/openai/v1"


@pytest.fixture
def fake():
    sent: list[httpx.Request] = []
    replies: dict[str, list] = {"azure": [], "groq": []}

    def handler(req: httpx.Request) -> httpx.Response:
        sent.append(req)
        who = "azure" if req.url.host.endswith("openai.azure.com") else "groq"
        return replies[who].pop(0)

    http.transport = httpx.MockTransport(handler)
    groq.reset_limits()
    yield sent, replies
    http.transport = None
    groq.reset_limits()


@pytest.fixture
def settings():
    return replace(Settings.from_env(), azure_openai_base_url=AZ_URL, azure_openai_api_key=AZ_KEY,
                   azure_openai_chat_model="gpt-6.2-sol", groq_api_key=GROQ_KEY, groq_chat_model="openai/gpt-oss-120b")  # fmt: skip


def reply(content=None, calls=None, headers=None):
    msg = {"role": "assistant", "content": content, "tool_calls": calls}
    return httpx.Response(200, json={"choices": [{"index": 0, "finish_reason": "stop", "message": msg}]}, headers=headers or {})


def rreply(content=None, calls=(), status="completed", incomplete=None):
    """A Responses API reply: a reasoning item, then the text and the function calls."""
    output = [{"type": "reasoning", "id": "rs_1", "summary": []}]
    if content:
        output.append({"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": content}]})
    output += [{"type": "function_call", "call_id": c["id"], "name": c["function"]["name"],
                "arguments": c["function"]["arguments"]} for c in calls]  # fmt: skip
    body = {"status": status, "output": output}
    if incomplete:
        body["incomplete_details"] = {"reason": incomplete}
    return httpx.Response(200, json=body)


def test_settings_from_the_environment(monkeypatch):
    for k in ("AZURE_OPENAI_BASE_URL", "AZURE_OPENAI_API_KEY", "AZURE_OPENAI_CHAT_MODEL", "GROQ_API_KEY"):
        monkeypatch.delenv(k, raising=False)
    assert not Settings.from_env().azure_chat_enabled and not Settings.from_env().assistant_enabled
    monkeypatch.setenv("AZURE_OPENAI_BASE_URL", AZ_URL + "/")
    monkeypatch.setenv("AZURE_OPENAI_API_KEY", AZ_KEY)
    s = Settings.from_env()
    # the deployment name defaults to gpt-6.2-sol; a trailing slash is dropped
    assert s.azure_openai_base_url == AZ_URL and s.azure_openai_chat_model == "gpt-6.2-sol"
    assert s.azure_chat_enabled and s.assistant_enabled and s.describe()["azure_chat"] is True
    assert groq.chat_provider(s) == ("azure", "gpt-6.2-sol") and groq.fallback_provider(s, "azure") is None
    monkeypatch.setenv("AZURE_OPENAI_CHAT_MODEL", "sol-demo")
    monkeypatch.setenv("GROQ_API_KEY", GROQ_KEY)
    s = Settings.from_env()
    assert groq.chat_provider(s) == ("azure", "sol-demo")
    assert groq.fallback_provider(s, "azure") == ("groq", s.groq_chat_model)
    assert groq.fallback_provider(s, "groq") is None
    # the key itself is never in describe()
    assert AZ_KEY not in json.dumps(s.describe())


def test_azure_request_shape(fake, settings):
    sent, replies = fake
    replies["azure"].append(rreply(calls=[{"id": "call_1", "type": "function",
                                           "function": {"name": "list_risks", "arguments": "{}"}}]))  # fmt: skip
    tools = [{"type": "function", "function": {"name": "list_risks", "parameters": {"type": "object", "properties": {}}}}]
    out = groq.chat_tools(settings, "gpt-6.2-sol", [{"role": "user", "content": "hi"}], tools, provider="azure")
    assert out["tool_calls"][0]["function"]["name"] == "list_risks"
    [req] = sent
    # GPT-6.2 Sol takes function tools only on the Responses API (any Chat Completions request
    # with tools is a 400, whatever reasoning_effort says)
    assert str(req.url) == AZ_URL + "/responses"
    assert req.headers["api-key"] == AZ_KEY and "authorization" not in req.headers
    body = json.loads(req.content)
    assert "temperature" not in body and "include_reasoning" not in body and "reasoning_effort" not in body
    assert body["model"] == "gpt-6.2-sol" and body["reasoning"] == {"effort": "low"} and body["store"] is False
    assert "max_output_tokens" not in body  # no cap for the demo
    assert body["tools"] == [{"type": "function", "name": "list_risks", "description": "",
                              "parameters": {"type": "object", "properties": {}}, "strict": False}]  # fmt: skip
    assert body["input"] == [{"role": "user", "content": "hi"}]

    # without tools (the briefing) Chat Completions, with a little reasoning
    replies["azure"].append(reply("ok"))
    groq.chat_tools(settings, "gpt-6.2-sol", [{"role": "user", "content": "hi"}], [], provider="azure")
    assert str(sent[-1].url) == AZ_URL + "/chat/completions"
    assert json.loads(sent[-1].content)["reasoning_effort"] == "low"


def test_azure_per_minute_headers_are_not_taken_for_a_day_budget(fake, settings):
    _, replies = fake
    # Azure's remaining-requests counts the minute: 3 left must not trip the day's reserve of 100
    for _ in range(2):
        replies["azure"].append(reply("ok", headers={"x-ratelimit-remaining-requests": "3", "x-ratelimit-remaining-tokens": "10"}))
    for _ in range(2):
        assert groq.chat_tools(settings, "gpt-6.2-sol", [{"role": "user", "content": "hi"}], [], provider="azure")["content"] == "ok"
    groq.check_day_budget("gpt-6.2-sol", "chat")  # no raise


def test_azure_errors_are_unavailable_with_a_code_only(fake, settings):
    _, replies = fake
    replies["azure"].append(httpx.Response(400, json={"error": {"code": "unsupported_parameter", "message": "secret detail"}}))
    with pytest.raises(groq.GroqUnavailable) as e:
        groq.chat_tools(settings, "gpt-6.2-sol", [{"role": "user", "content": "hi"}], [], provider="azure")
    assert "unsupported_parameter" in str(e.value) and "secret" not in str(e.value)


def test_not_configured_is_unavailable_without_a_request(fake, settings):
    sent, _ = fake
    with pytest.raises(groq.GroqUnavailable):
        groq.chat_tools(replace(settings, azure_openai_api_key=""), "gpt-6.2-sol", [], [], provider="azure")
    assert sent == []


@pytest.mark.parametrize(
    "pasted, base, deployment",
    [
        ("https://rp.openai.azure.com/openai/v1", "https://rp.openai.azure.com/openai/v1", ""),
        ("https://rp.openai.azure.com/openai/v1/", "https://rp.openai.azure.com/openai/v1", ""),
        ("https://rp.openai.azure.com/", "https://rp.openai.azure.com/openai/v1", ""),
        ("rp.cognitiveservices.azure.com", "https://rp.cognitiveservices.azure.com/openai/v1", ""),
        ("https://rp.services.ai.azure.com/api/projects/demo", "https://rp.services.ai.azure.com/openai/v1", ""),
        ("https://rp.openai.azure.com/openai/deployments/sol-demo/chat/completions?api-version=2025-04-01-preview",
         "https://rp.openai.azure.com/openai/v1", "sol-demo"),
    ],
)
def test_any_azure_address_from_the_portal_works(monkeypatch, pasted, base, deployment):
    from api.core.config import DEFAULT_AZURE_CHAT_MODEL, azure_base_url, azure_deployment_in

    assert azure_base_url(pasted) == base
    assert azure_deployment_in(pasted) == deployment
    monkeypatch.setenv("AZURE_OPENAI_BASE_URL", pasted)
    monkeypatch.setenv("AZURE_OPENAI_API_KEY", AZ_KEY)
    monkeypatch.delenv("AZURE_OPENAI_CHAT_MODEL", raising=False)
    s = Settings.from_env()
    assert s.azure_openai_base_url == base
    assert s.azure_openai_chat_model == (deployment or DEFAULT_AZURE_CHAT_MODEL)
    monkeypatch.setenv("AZURE_OPENAI_CHAT_MODEL", "named-one")
    assert Settings.from_env().azure_openai_chat_model == "named-one"


def test_a_whole_tool_turn_on_the_responses_api(fake, settings):
    """Calls and their outputs go back as function_call / function_call_output items; the text
    is read from the message items; a reply cut off by the token cap reads as finish 'length'."""
    sent, replies = fake
    tools = [{"type": "function", "function": {"name": "list_risks", "description": "d",
                                               "parameters": {"type": "object", "properties": {}}}}]  # fmt: skip
    msgs = [{"role": "system", "content": "be brief"}, {"role": "user", "content": "what's up?"},
            {"role": "assistant", "content": "", "tool_calls": [{"id": "call_9", "type": "function",
                                                                 "function": {"name": "list_risks", "arguments": "{}"}}]},
            {"role": "tool", "tool_call_id": "call_9", "name": "list_risks", "content": "{\"risks\": []}"}]  # fmt: skip
    replies["azure"].append(rreply("All quiet."))
    out = groq.chat_tools(settings, "gpt-6.2-sol", msgs, tools, provider="azure", tool_choice="none")
    assert out == {"role": "assistant", "content": "All quiet.", "tool_calls": []}
    body = json.loads(sent[-1].content)
    assert body["tool_choice"] == "none"
    assert body["input"] == [
        {"role": "system", "content": "be brief"}, {"role": "user", "content": "what's up?"},
        {"type": "function_call", "call_id": "call_9", "name": "list_risks", "arguments": "{}"},
        {"type": "function_call_output", "call_id": "call_9", "output": "{\"risks\": []}"}]

    replies["azure"].append(rreply(status="incomplete", incomplete="max_output_tokens"))
    with pytest.raises(groq.GroqUnavailable, match="finish_reason=length"):
        groq.chat_tools(settings, "gpt-6.2-sol", msgs, tools, provider="azure")
