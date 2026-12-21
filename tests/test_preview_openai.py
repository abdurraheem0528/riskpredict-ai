import json
import time
from dataclasses import replace
from types import SimpleNamespace

import httpx
import pytest

from api.core import groq, http
from api.core.config import Settings
from api.core.preview_openai import DEPLOYMENT, PREVIEW_HOST, TOKEN_SCOPE, PreviewModelConfigError, PreviewModelUnavailable, PreviewOpenAI, PreviewOpenAIConfig

HOST = PREVIEW_HOST
ID = "15d64867-6ed2-4e78-a601-f3df0a2abfad"
ENV = {
    "AGENT_PREVIEW_OPENAI_MODE": "managed_identity",
    "AGENT_PREVIEW_OPENAI_HOST": HOST,
    "AGENT_PREVIEW_DB_USER": "riskpredict-preview-api-mi",
    "AGENT_PREVIEW_DB_IDENTITY_CLIENT_ID": ID,
}


class Credential:
    def __init__(self):
        self.scopes = []
        self.closed = False
        self.expired = False
        self.bad = False

    def get_token(self, scope):
        self.scopes.append(scope)
        n = len(self.scopes)
        return SimpleNamespace(token="fixture-token-" + str(n) if not self.bad else "unsafe\r\nheader",
                               expires_on=time.time() + (30 if self.expired else 900))

    def close(self):
        self.closed = True


def config():
    return PreviewOpenAIConfig.from_env(ENV)


def binding(monkeypatch, *, fixture=None, status=200):
    from api.core import preview_openai
    monkeypatch.setattr(preview_openai.socket, "getaddrinfo", lambda *_a, **_k: [(2, 1, 6, "", ("10.22.22.16", 443))])
    identity = Credential()
    model = PreviewOpenAI(config(), credential=identity)
    requests = []
    payload = fixture if fixture is not None else {"choices":[{"finish_reason":"stop","message":{"content":"fixture answer"}}]}

    def serve(req):
        requests.append(req)
        return httpx.Response(status, json=payload, headers=({"Location": "https://different.invalid"} if status == 307 else {}))

    monkeypatch.setattr(http, "transport", httpx.MockTransport(serve))
    s = Settings(azure_openai_base_url=model.base_url, azure_openai_chat_model=model.deployment,
                 azure_openai_reasoning_effort="off", preview_openai=model, assistant_azure_only=True)
    return s, model, identity, requests


@pytest.mark.parametrize(("name", "value"), [
    ("AGENT_PREVIEW_OPENAI_HOST", "synthetic-preview.openai.azure.com"),
    ("AGENT_PREVIEW_OPENAI_HOST", HOST + ".other.invalid"),
    ("AGENT_PREVIEW_OPENAI_HOST", "https://" + HOST),
    ("AGENT_PREVIEW_OPENAI_HOST", HOST + ":443"),
    ("AGENT_PREVIEW_OPENAI_HOST", HOST + "/openai/v1"),
    ("AGENT_PREVIEW_OPENAI_HOST", HOST + "?redirect=external"),
    ("AGENT_PREVIEW_DB_IDENTITY_CLIENT_ID", ""),
    ("AGENT_PREVIEW_DB_USER", "riskpredict-preview-jobs-mi"),
    ("AZURE_OPENAI_API_KEY", "synthetic-key-is-refused"),
    ("AZURE_OPENAI_BASE_URL", "https://synthetic.invalid"),
])
def test_bad_configuration_fails_closed(name, value):
    with pytest.raises(PreviewModelConfigError):
        PreviewOpenAIConfig.from_env({**ENV, name:value})


def test_model_uses_v1_exact_destination_bearer_and_only_chat_completions(monkeypatch):
    s, model, cred, requests = binding(monkeypatch)
    m = [{"role":"user","content":"Fixture question."}]
    assert groq.chat_provider(s) == (groq.AZURE, DEPLOYMENT)
    assert groq.chat(s, DEPLOYMENT, m, provider=groq.AZURE) == "fixture answer"
    tools = [{"type":"function","function":{"name":"workspace_evidence","parameters":{"type":"object"}}}]
    response = groq.chat_tools(s, DEPLOYMENT, m, tools, provider=groq.AZURE)
    assert response["content"] == "fixture answer"
    assert cred.scopes == [TOKEN_SCOPE]
    assert len(requests) == 2
    assert all(req.url == model.base_url + "/chat/completions" for req in requests)
    assert all(req.headers["Authorization"] == "Bearer fixture-token-1" and "api-key" not in req.headers for req in requests)
    p = json.loads(requests[-1].content)
    assert p["model"] == DEPLOYMENT and p["tools"] == tools
    assert "reasoning_effort" not in p


def test_expiring_token_refreshes_and_bad_identity_never_posts(monkeypatch):
    _, model, cred, requests = binding(monkeypatch)
    url = model.base_url + "/chat/completions"
    assert model.headers(url, DEPLOYMENT)["Authorization"].endswith("token-1")
    model._token.expires_on = time.time() + 100
    assert model.headers(url, DEPLOYMENT)["Authorization"].endswith("token-2")
    model._token.expires_on = time.time() + 100
    cred.bad = True
    with pytest.raises(PreviewModelUnavailable, match="authentication is unavailable"):
        model.headers(url, DEPLOYMENT)
    assert not requests
    model.close()
    assert cred.closed and model._token is None
    with pytest.raises(PreviewModelUnavailable, match="authentication is closed"):
        model.headers(url, DEPLOYMENT)


def test_no_redirect_key_or_alternative_model(monkeypatch):
    s, model, cred, requests = binding(monkeypatch, status=307, fixture={})
    m = [{"role":"user","content":"Fixture question."}]
    for settings, name in ((s, "different-model"), (replace(s,azure_openai_base_url="https://unsafe.invalid"), DEPLOYMENT)):
        with pytest.raises(groq.GroqUnavailable, match="authentication is unavailable"):
            groq.chat(settings,name,m,provider=groq.AZURE)
    assert not requests and not cred.scopes
    with pytest.raises(groq.GroqUnavailable):
        groq.chat(s,DEPLOYMENT,m,provider=groq.AZURE)
    assert len(requests) == 1
    assert requests[0].url.host == model._config.hostname
    assert groq.fallback_provider(replace(s,groq_api_key="synthetic",groq_chat_model="fallback"),groq.AZURE) is None

@pytest.mark.parametrize("answers", [[], ["8.8.8.8"], ["10.22.22.16", "192.0.2.1"]])
def test_openai_refuses_nonprivate_dns_before_token_or_request(monkeypatch, answers):
    from api.core import preview_openai
    s, model, cred, requests = binding(monkeypatch)
    monkeypatch.setattr(preview_openai.socket, "getaddrinfo",
                        lambda *_a, **_k: [(2,1,6,"",(ip,443)) for ip in answers])
    with pytest.raises(PreviewModelUnavailable, match="private network"):
        model.headers(model.base_url + "/chat/completions", DEPLOYMENT)
    assert not cred.scopes and not requests and s.azure_chat_enabled
