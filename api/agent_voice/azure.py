"""Tiny bounded Azure Speech REST client. No keys, raw logging, redirects, downloads or media storage."""

import io
import json
import os
import re
import wave
from functools import lru_cache
from xml.etree import ElementTree as ET

import httpx

from api.core.errors import Problem

LANG = {"en-US": "en-US-JennyNeural", "en-GB": "en-GB-SoniaNeural", "ur-PK": "ur-PK-UzmaNeural"}
SECONDS = 25
MAX_WAV = SECONDS * 16000 * 2 + 4096
MAX_CHARS = 800
SCOPE = "https://cognitiveservices.azure.com/.default"
ARM = re.compile(
    r"/subscriptions/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/resourceGroups/[A-Za-z0-9._()-]{1,90}/providers/Microsoft\.CognitiveServices/accounts/([A-Za-z0-9-]{2,64})",
    re.IGNORECASE,
)
SUBDOMAIN = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")


def unavailable():
    return Problem(
        503,
        "speech_unavailable",
        "Azure Speech is unavailable for this preview. Type your message or read the text instead.",
    )


def config():
    arm = os.getenv("AGENT_SPEECH_RESOURCE_ID", "")
    match = ARM.fullmatch(arm)
    if not match:
        return None
    host = os.getenv("AGENT_SPEECH_SUBDOMAIN") or match.group(2).lower()
    if not SUBDOMAIN.fullmatch(host):
        return None
    return arm, f"https://{host}.cognitiveservices.azure.com"


@lru_cache(maxsize=1)
def credential():
    from azure.identity import ManagedIdentityCredential

    return ManagedIdentityCredential(client_id=os.getenv("AGENT_SPEECH_IDENTITY_CLIENT_ID") or None)


def validated_wav(data):
    if not 44 <= len(data) <= MAX_WAV:
        raise Problem(413, "voice_size", "Choose a nonempty clip of 25 seconds or less.")
    try:
        with wave.open(io.BytesIO(data), "rb") as audio:
            n = audio.getnframes()
            if (
                audio.getnchannels() != 1
                or audio.getframerate() != 16000
                or audio.getsampwidth() != 2
                or audio.getcomptype() != "NONE"
                or not 1 <= n <= SECONDS * 16000
            ):
                raise ValueError()
            samples = audio.readframes(n)
            if len(samples) != n * 2:
                raise ValueError()
        # Strip filenames, tags and other optional RIFF chunks before transmission.
        out = io.BytesIO()
        with wave.open(out, "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(16000)
            w.writeframes(samples)
        return out.getvalue()
    except (EOFError, ValueError, wave.Error):
        raise Problem(
            415, "unsupported_voice_clip", "Use mono, 16 kHz, 16-bit PCM WAV audio, up to 25 seconds."
        ) from None


def ssml(text, lang):
    if not 1 <= len(text) <= MAX_CHARS:
        raise ValueError("unsupported length")
    text = "".join(
        c
        for c in text
        if c in "\n\r\t" or 32 <= ord(c) <= 0xD7FF or 0xE000 <= ord(c) <= 0xFFFD or 0x10000 <= ord(c) <= 0x10FFFF
    )
    root = ET.Element("speak", {"version": "1.0", "xmlns": "http://www.w3.org/2001/10/synthesis", "xml:lang": lang})
    ET.SubElement(root, "voice", {"name": LANG[lang]}).text = text
    return ET.tostring(root, encoding="utf-8")


class Speech:
    def __init__(self, arm, base, token, client):
        self.arm, self.base, self.token, self.client = arm, base, token, client

    def request(self, path, body, headers, params, max_bytes):
        try:
            auth = self.token()
            with self.client.stream(
                "POST",
                self.base + path,
                params=params,
                content=body,
                headers={
                    **headers,
                    "Authorization": f"Bearer aad#{self.arm}#{auth}",
                    "User-Agent": "RiskPredictPreview/1",
                },
            ) as resp:
                if resp.status_code == 429:
                    raise Problem(503, "speech_busy", "Speech is temporarily at capacity. You can still use text.")
                if resp.status_code != 200:
                    raise unavailable()
                response = bytearray()
                for part in resp.iter_bytes(chunk_size=16384):
                    if len(response) + len(part) > max_bytes:
                        raise unavailable()
                    response.extend(part)
                return bytes(response), resp.headers.get("content-type", "").split(";")[0].strip().lower()
        except (httpx.HTTPError, OSError):
            raise unavailable() from None

    def transcribe(self, data, lang):
        raw, mt = self.request(
            "/stt/speech/recognition/conversation/cognitiveservices/v1",
            data,
            {"Content-Type": "audio/wav; codecs=audio/pcm; samplerate=16000", "Accept": "application/json"},
            {"language": lang, "format": "simple"},
            32 * 1024,
        )
        if mt != "application/json":
            raise unavailable()
        try:
            value = json.loads(raw)
        except (ValueError, UnicodeDecodeError):
            raise unavailable() from None
        if not isinstance(value, dict):
            raise unavailable()
        if value.get("RecognitionStatus") in ("NoMatch", "InitialSilenceTimeout", "BabbleTimeout"):
            return {"status": "no_match", "text": None, "language": lang}
        text = value.get("DisplayText")
        if (
            value.get("RecognitionStatus") != "Success"
            or not isinstance(text, str)
            or not text.strip()
            or len(text) > 4500
        ):
            raise unavailable()
        return {"status": "transcribed", "text": text.strip(), "language": lang}

    def speak(self, text, lang):
        data, mt = self.request(
            "/tts/cognitiveservices/v1",
            ssml(text, lang),
            {"Content-Type": "application/ssml+xml", "X-Microsoft-OutputFormat": "audio-16khz-64kbitrate-mono-mp3"},
            {},
            2 * 1024 * 1024,
        )
        if (
            mt not in ("audio/mpeg", "audio/mp3", "application/octet-stream")
            or len(data) < 4
            or not (data.startswith(b"ID3") or (data[0] == 255 and data[1] & 224 == 224))
        ):
            raise unavailable()
        return data


def access_token():
    try:
        from azure.core.exceptions import AzureError
    except ImportError:
        raise unavailable() from None
    try:
        return credential().get_token(SCOPE).token
    except (AzureError, OSError, ValueError):
        raise unavailable() from None


def provider():
    settings = config()
    if not settings:
        raise unavailable()
    return Speech(
        *settings,
        access_token,
        httpx.Client(follow_redirects=False, trust_env=False, timeout=httpx.Timeout(12, connect=4)),
    )
