"""No cloud speech account is accessed. Only the provider's wire transport is replaced."""

import io
import uuid
import wave

import httpx
import pytest
from apiservice_fixtures import *
from apiservice_helpers import hdr, sign_up

from api.agent_voice import azure
from api.routes import agent_voice

TEST_ARM = "/subscriptions/00000000-0000-4000-9000-000000000000/resourceGroups/preview-fixture/providers/Microsoft.CognitiveServices/accounts/example-speech"


def pcm(rate=16000, channels=1, seconds=1):
    b = io.BytesIO()
    with wave.open(b, "wb") as f:
        f.setnchannels(channels)
        f.setsampwidth(2)
        f.setframerate(rate)
        f.writeframes(b"\0\0" * channels * rate * seconds)
    return b.getvalue()


@pytest.fixture
def voice(client):
    if "/v1/agent/voice" not in client.app.openapi()["paths"]:
        client.app.include_router(agent_voice.router)
    return client


def bind(monkeypatch, handler):
    monkeypatch.setenv("AGENT_SPEECH_RESOURCE_ID", TEST_ARM)
    monkeypatch.setenv("AGENT_SPEECH_SUBDOMAIN", "speech-fixture")
    monkeypatch.setattr(
        azure,
        "provider",
        lambda: azure.Speech(
            *azure.config(),
            lambda: "synthetic-unit-token",
            httpx.Client(transport=httpx.MockTransport(handler), follow_redirects=False),
        ),
    )


def test_speech_not_configured_is_not_success(voice, monkeypatch):
    monkeypatch.delenv("AGENT_SPEECH_RESOURCE_ID", raising=False)
    a = sign_up(voice)
    h = hdr(a)
    status = voice.get("/v1/agent/voice", headers=h)
    assert status.status_code == 200 and status.json()["configured"] is False and not status.json()["continuous_voice"]
    r = voice.post("/v1/agent/voice/transcribe?consent=true", content=pcm(), headers={**h, "Content-Type": "audio/wav"})
    assert r.status_code == 503 and r.json()["code"] == "speech_unavailable"


def test_auth_wav_limits_and_dictation_never_sends_to_chat(voice, monkeypatch, owner_db):
    requests = []

    def handler(req):
        requests.append(req)
        assert req.url.host == "speech-fixture.cognitiveservices.azure.com"
        assert req.url.path == "/stt/speech/recognition/conversation/cognitiveservices/v1"
        assert req.headers["authorization"] == "Bearer aad#" + TEST_ARM + "#synthetic-unit-token"
        assert req.url.params["language"] == "ur-PK" and req.content.startswith(b"RIFF")
        return httpx.Response(200, json={"RecognitionStatus": "Success", "DisplayText": "Synthetic answer."})

    bind(monkeypatch, handler)
    a, b = sign_up(voice), sign_up(voice)
    h = {**hdr(a), "Content-Type": "audio/wav"}
    path = "/v1/agent/voice/transcribe"
    assert voice.post(path + "?consent=true", content=pcm(), headers={"Content-Type": "audio/wav"}).status_code == 401
    assert (
        voice.post(
            path + "?consent=true", content=pcm(), headers={**hdr(b, a["workspace_id"]), "Content-Type": "audio/wav"}
        ).status_code
        == 404
    )
    assert voice.post(path, content=pcm(), headers=h).status_code == 400
    assert voice.post(path + "?consent=true", content=pcm(44100), headers=h).status_code == 415
    assert voice.post(path + "?consent=true", content=b"X" * (azure.MAX_WAV + 1), headers=h).status_code == 413
    assert not requests
    r = voice.post(path + "?language=ur-PK&consent=true", content=pcm(), headers=h)
    assert r.status_code == 200, r.text
    assert r.json() == {"status": "transcribed", "text": "Synthetic answer.", "language": "ur-PK"}
    assert len(requests) == 1 and r.headers["cache-control"] == "private, no-store"
    assert (
        owner_db.execute(
            "SELECT count(*) n FROM biz.chat_messages WHERE workspace_id=%s", (a["workspace_id"],)
        ).fetchone()["n"]
        == 0
    )


def test_read_aloud_only_own_assistant_message_and_escaped_ssml(voice, monkeypatch, owner_db):
    requests = []

    def handler(req):
        requests.append(req)
        assert req.url.path == "/tts/cognitiveservices/v1"
        assert b"&lt;break" in req.content and b"<break" not in req.content and b"en-US-JennyNeural" in req.content
        assert req.headers["x-microsoft-outputformat"] == "audio-16khz-64kbitrate-mono-mp3"
        return httpx.Response(200, content=b"ID3\x04synthetic-audio-fixture", headers={"Content-Type": "audio/mpeg"})

    bind(monkeypatch, handler)
    a, b = sign_up(voice), sign_up(voice)
    # A second legitimately signed-in member of the same workspace still cannot hear the author's private message.
    rr = voice.post(
        f"/v1/workspaces/{a['workspace_id']}/members", headers=hdr(a), json={"email": b["email"], "role": "viewer"}
    )
    assert rr.status_code == 201, rr.text
    chat, msg, user_msg = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    owner_db.execute(
        "INSERT INTO biz.chats(id,workspace_id,user_id,title) VALUES (%s,%s,%s,'Test')",
        (chat, a["workspace_id"], a["user"]["id"]),
    )
    owner_db.execute(
        "INSERT INTO biz.chat_messages(id,workspace_id,chat_id,role,text,source) VALUES (%s,%s,%s,'assistant',%s,'template')",
        (msg, a["workspace_id"], chat, 'Risk A <break time="9s"/>'),
    )
    owner_db.execute(
        "INSERT INTO biz.chat_messages(id,workspace_id,chat_id,role,text) VALUES (%s,%s,%s,'user','Personal note')",
        (user_msg, a["workspace_id"], chat),
    )
    path = "/v1/agent/voice/read-aloud"
    req = {"chat_id": str(chat), "message_id": str(msg), "language": "en-US", "consent": True}
    assert voice.post(path, json={**req, "consent": False}, headers=hdr(a)).status_code == 422
    assert voice.post(path, json={**req, "text": "other data"}, headers=hdr(a)).status_code == 422
    assert voice.post(path, json={**req, "message_id": str(user_msg)}, headers=hdr(a)).status_code == 404
    assert voice.post(path, json=req, headers=hdr(b, a["workspace_id"])).status_code == 404
    assert not requests
    ok = voice.post(path, json=req, headers=hdr(a))
    assert ok.status_code == 200 and ok.content.startswith(b"ID3") and ok.headers["content-type"] == "audio/mpeg"
    owner_db.execute("UPDATE biz.chat_messages SET text=%s WHERE id=%s", ("X" * 801, msg))
    assert voice.post(path, json=req, headers=hdr(a)).status_code == 422 and len(requests) == 1


def test_speech_busy_silence_and_bad_provider_not_success(voice, monkeypatch):
    a = sign_up(voice)
    h = {**hdr(a), "Content-Type": "audio/wav"}
    url = "/v1/agent/voice/transcribe?consent=true"

    def invoke(response):
        bind(monkeypatch, lambda _: response)
        return voice.post(url, headers=h, content=pcm())

    r = invoke(httpx.Response(200, json={"RecognitionStatus": "NoMatch"}))
    assert r.status_code == 200 and r.json()["status"] == "no_match" and r.json()["text"] is None
    assert invoke(httpx.Response(429, text="private debug details")).json()["code"] == "speech_busy"
    r = invoke(httpx.Response(403, text="private debug details"))
    assert r.status_code == 503 and "private debug" not in r.text
    assert (
        invoke(httpx.Response(200, content=b"not json", headers={"Content-Type": "application/json"})).status_code
        == 503
    )
