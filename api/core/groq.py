"""Groq for exactly five jobs (contracts decision 9):

1. suggesting a column mapping, which the user then confirms,
2. wording the advice text for a risk,
3. wording the assistant's replies and briefing (``chat_tools``; ``api/assistant``), whose
   numbers come only from the database and the engine and are checked in code, and
4. suggesting an importance label for a supplier with no criticality (``api/core/importance``;
   engine 1.4.0): a label the engine weighs with its fixed table, and a person can override,
5. reading uploaded invoices and purchase orders (``vision_json``; ``api/core/uploads``, model
   ``GROQ_VISION_MODEL``, default ``qwen/qwen3.8-27b``): what each document says, which the
   person checks and can correct before it is stored.

Groq never produces a number that is stored as a score. Model ids come from
``GROQ_MAPPING_MODEL`` / ``GROQ_ADVICE_MODEL`` / ``GROQ_CHAT_MODEL`` (defaults:
``openai/gpt-oss-120b``, ``openai/gpt-oss-20b`` and ``openai/gpt-oss-120b``, models on Groq's
free plan). When Groq is not configured,
down, rate-limited or out of quota, callers get ``GroqUnavailable`` and fall back
(heuristic mapping, template advice).

**Reasoning models.** gpt-oss models think before they answer, and the thinking counts
against ``max_completion_tokens``. A budget sized for the answer alone can be used up by
the reasoning, leaving ``content`` empty (``finish_reason = "length"``). So for them this
sends ``reasoning_effort = "low"`` and ``include_reasoning = false`` (the reasoning is
not needed back), and each caller's budget leaves room for both.

**Free-plan limits** (per model, per organization): 30 requests/min, 1,000 requests/day,
8,000 tokens/min, 200,000 tokens/day. Budgets per call: mapping ≤ ~1.5k prompt +
``MAPPING_MAX_TOKENS``; advice ≤ ~0.6k prompt + ``ADVICE_MAX_TOKENS``. Groq returns its
remaining per-minute tokens and per-day requests in response headers; ``chat`` reads
them and, when a call that may wait (the worker's advice) would go over the minute's
tokens, waits for the reset (at most ``MAX_WAIT_SECONDS``). Advice stops for the rest
of the process once fewer than ``ADVICE_DAY_RESERVE`` of the model's requests are left
today, so mapping suggestions keep working when both use one model; the assistant does the
same with ``ASSISTANT_DAY_RESERVE``, and waits at most ``CHAT_MAX_WAIT_SECONDS`` for the
minute's tokens (it answers a person who is waiting).

**Providers.** The assistant (``chat_tools``, and ``chat`` with purpose ``chat``) can run on
Azure OpenAI instead (``AZURE_OPENAI_*``; ``chat_provider``): the same OpenAI-style request to
the deployment's v1 endpoint, with the key in an ``api-key`` header, no ``temperature`` and no
``include_reasoning`` (newer OpenAI reasoning models reject both), ``reasoning_effort`` low, and
a completion budget bounded by the caller and ``AZURE_OPENAI_MAX_OUTPUT_TOKENS``. Azure's rate-limit headers count per minute,
not per day, so they are not remembered for the day's reserve. ``GroqUnavailable`` stands for
"the model could not answer" whichever provider was asked.

Logs and exception texts carry a short reason or code only: never the prompt, the
reply or the key.
"""

from __future__ import annotations

import json
import logging
import math
import re
import time
from typing import Any

import httpx

from api.core import http
from api.core.config import Settings
from api.core.preview_openai import PreviewModelUnavailable

log = logging.getLogger("riskpredict.groq")

MAPPING_MAX_TOKENS = 3000
ADVICE_MAX_TOKENS = 1000
MAX_WAIT_SECONDS = 30.0
ADVICE_DAY_RESERVE = 100
# The assistant (purpose "chat"): one call's completion budget leaves room for low reasoning
# and a reply of a few short paragraphs; it waits at most 20 s for the minute's tokens.
CHAT_MAX_TOKENS = 900
GROQ, AZURE = "groq", "azure"
CHAT_MAX_WAIT_SECONDS = 20.0
ASSISTANT_DAY_RESERVE = 100
DAY_RESERVES = {"advice": ADVICE_DAY_RESERVE, "chat": ASSISTANT_DAY_RESERVE}

# Per process and model (Groq's limits are per model): what its last response said is left
# (x-ratelimit-* headers).
_LIMITS: dict[str, dict[str, float | None]] = {}


class GroqUnavailable(Exception):
    """Safe to log: a short reason, never the prompt or the reply. ``retry_after`` (seconds)
    when Groq or the remembered limits say when it is worth trying again; ``day_budget`` when
    the reason is the day's request budget (kept for mapping, or used up)."""

    def __init__(self, reason: str, *, retry_after: float | None = None, day_budget: bool = False):
        super().__init__(reason)
        self.retry_after = retry_after
        self.day_budget = day_budget


def is_reasoning_model(model: str) -> bool:
    return "gpt-oss" in model.casefold()


def _seconds(value: str | None) -> float | None:
    """Groq's reset durations: ``7.66s``, ``2m59.56s``, ``1h2m3s``, ``250ms``."""
    if not value:
        return None
    total, found = 0.0, False
    for num, unit in re.findall(r"(\d+(?:\.\d+)?)(ms|h|m|s)", value.strip()):
        found = True
        total += float(num) * {"h": 3600.0, "m": 60.0, "s": 1.0, "ms": 0.001}[unit]
    return total if found else None


def _int(value: str | None) -> int | None:
    try:
        return int(value) if value is not None else None
    except ValueError:
        return None


def _limits(model: str) -> dict[str, float | None]:
    return _LIMITS.setdefault(model, {"tokens_left": None, "tokens_reset_at": None, "requests_left": None,
                                      "requests_reset_at": None})  # fmt: skip


def _note_limits(model: str, resp: httpx.Response) -> None:
    lim, h = _limits(model), resp.headers
    tokens = _int(h.get("x-ratelimit-remaining-tokens"))
    if tokens is not None:
        lim["tokens_left"] = tokens
        reset = _seconds(h.get("x-ratelimit-reset-tokens"))
        lim["tokens_reset_at"] = time.monotonic() + reset if reset is not None else None
    requests = _int(h.get("x-ratelimit-remaining-requests"))
    if requests is not None:
        lim["requests_left"] = requests
        reset = _seconds(h.get("x-ratelimit-reset-requests"))
        lim["requests_reset_at"] = time.monotonic() + reset if reset is not None else None


def _estimate(messages: list[dict], max_tokens: int) -> int:
    chars = sum(len(str(m.get("content", ""))) for m in messages)
    return chars // 3 + max_tokens  # ~3–4 characters per token; the completion budget in full


def _until(at: float | None) -> float | None:
    return None if at is None else max(0.0, at - time.monotonic())


def check_day_budget(model: str, purpose: str) -> None:
    """Raise when ``purpose`` must leave the rest of today's requests to mapping."""
    lim, reserve = _limits(model), DAY_RESERVES.get(purpose)
    if reserve is not None and lim["requests_left"] is not None and lim["requests_left"] < reserve:
        raise GroqUnavailable("daily request budget kept for mapping", retry_after=_until(lim["requests_reset_at"]),
                              day_budget=True)  # fmt: skip


def _pace(model: str, need: int, *, may_wait: bool, purpose: str, max_wait: float = MAX_WAIT_SECONDS) -> None:
    lim = _limits(model)
    left, reset_at = lim["tokens_left"], lim["tokens_reset_at"]
    check_day_budget(model, purpose)
    if left is None or left >= need or reset_at is None:
        return
    wait = reset_at - time.monotonic()
    if wait <= 0:
        return
    if not may_wait or wait > max_wait:
        raise GroqUnavailable("over the per-minute token budget", retry_after=wait)
    time.sleep(wait)


def reset_limits() -> None:
    """Forget the remembered limits (tests)."""
    _LIMITS.clear()


def chat_provider(settings: Settings) -> tuple[str, str]:
    """``(provider, model)`` for the assistant: Azure when it is set up, otherwise Groq."""
    if settings.azure_chat_enabled or settings.assistant_azure_only:
        return AZURE, settings.azure_openai_chat_model
    return GROQ, settings.groq_chat_model


def fallback_provider(settings: Settings, provider: str) -> tuple[str, str] | None:
    """Groq's chat model when ``provider`` is Azure and Groq is set up: it answers when Azure cannot."""
    if not settings.assistant_azure_only and provider == AZURE and settings.groq_api_key and settings.groq_chat_model:
        return GROQ, settings.groq_chat_model
    return None


def _body(model: str, messages: list[dict], max_tokens: int, provider: str = GROQ, *, settings: Settings) -> dict[str, Any]:
    if provider == AZURE:
        body = {"model": model, "messages": messages,
                "max_completion_tokens": min(max_tokens, settings.azure_openai_max_output_tokens)}
        if settings.azure_openai_reasoning_effort != "off":
            body["reasoning_effort"] = settings.azure_openai_reasoning_effort
        return body
    body: dict[str, Any] = {"model": model, "messages": messages, "temperature": 0, "max_completion_tokens": max_tokens}
    if is_reasoning_model(model):
        body["reasoning_effort"] = "low"
        body["include_reasoning"] = False
    return body


def _post(settings: Settings, model: str, body: dict, timeout: float, provider: str = GROQ,
          responses: bool = False) -> tuple[dict, Any]:  # fmt: skip
    """One chat completion: ``(message, finish_reason)``. Raises ``GroqUnavailable``. With
    ``responses`` (Azure only) the body goes to the Responses API and its output is read back
    into the same chat-style message."""
    if settings.preview_openai is not None and (provider != AZURE or len(json.dumps(body).encode()) > 192_000):
        raise GroqUnavailable("preview request is outside the model's scope")
    if provider == AZURE:
        path = "responses" if responses else "chat/completions"
        url = f"{settings.azure_openai_base_url}/{path}"
        if settings.preview_openai is not None:
            try:
                headers = settings.preview_openai.headers(url, model)
            except PreviewModelUnavailable:
                raise GroqUnavailable("preview model authentication is unavailable") from None
        else:
            headers = {"api-key": settings.azure_openai_api_key}
    else:
        url, headers = f"{settings.groq_base_url}/chat/completions", {"Authorization": f"Bearer {settings.groq_api_key}"}
    try:
        if settings.preview_openai is not None:
            transport = http.client(timeout=min(timeout, 25), trust_env=False)
        else:
            transport = http.client(timeout=timeout)
        with transport as c:
            resp = c.post(url, headers=headers, json=body)
    except httpx.HTTPError:
        raise GroqUnavailable("unreachable") from None
    if settings.preview_openai is not None and 300 <= resp.status_code < 400:
        raise GroqUnavailable("preview model redirects are not permitted")
    if provider == GROQ:
        _note_limits(model, resp)
    if resp.status_code == 429:
        retry = None
        for header, scale in (("retry-after-ms", 0.001), ("retry-after", 1.0)):
            try:
                seconds = float(resp.headers[header]) * scale
            except (KeyError, ValueError, OverflowError):
                continue
            if math.isfinite(seconds) and seconds > 0:
                retry = min(seconds, 86400.0)
                break
        left = _limits(model)["requests_left"] if provider == GROQ else None
        raise GroqUnavailable("rate limited or out of quota", retry_after=retry, day_budget=left is not None and left <= 0)
    if resp.status_code >= 400:
        code = param = None
        try:
            err = resp.json().get("error")
            if isinstance(err, dict):
                code, param = err.get("code") or err.get("type"), err.get("param")
        except (ValueError, AttributeError):
            pass
        # Only the provider's error *code* (Groq: model_decommissioned; Azure: DeploymentNotFound) and
        # the request field it names (e.g. reasoning_effort), never its message.
        def ok(v: Any) -> str | None:
            return v if isinstance(v, str) and re.fullmatch(r"[A-Za-z0-9_.\[\]-]{1,60}", v) else None
        safe = ", ".join(x for x in (ok(code), ok(param) and f"param {param}") if x)
        raise GroqUnavailable(f"status {resp.status_code}" + (f" ({safe})" if safe else ""))
    if responses:
        return _from_responses(resp)
    try:
        choice = resp.json()["choices"][0]
        message = choice["message"]
        finish = choice.get("finish_reason")
        if not isinstance(message, dict):
            raise TypeError
    except (ValueError, KeyError, IndexError, TypeError, AttributeError):
        raise GroqUnavailable("unexpected response") from None
    if provider == AZURE and finish not in ("stop", "tool_calls", "function_call"):
        raise _empty(finish)
    return message, finish


def _to_responses(model: str, messages: list[dict], tools: list[dict], tool_choice: str, *, settings: Settings,
                  max_tokens: int) -> dict:
    """The Responses API body for a chat-style turn. GPT-6.2 Sol (and GPT-6 Astra, 6.1 Sol,
    6.2 Astra) take function tools only here: on Chat Completions any request with ``tools``
    is a 400, whatever ``reasoning_effort`` says (Microsoft Learn, "Tool calling with reasoning
    models"). Stateless (``store`` false): the whole conversation goes each time, as it does
    on Chat Completions."""
    items: list[dict] = []
    for m in messages:
        role = m.get("role")
        if role == "tool":
            items.append({"type": "function_call_output", "call_id": m["tool_call_id"], "output": m.get("content") or ""})
            continue
        if m.get("content"):
            items.append({"role": role, "content": m["content"]})
        for call in m.get("tool_calls") or []:
            fn = call["function"]
            items.append({"type": "function_call", "call_id": call["id"], "name": fn["name"], "arguments": fn["arguments"]})
    flat = [{"type": "function", "name": t["function"]["name"], "description": t["function"].get("description", ""),
             "parameters": t["function"].get("parameters") or {"type": "object", "properties": {}},
             "strict": False} for t in tools]  # fmt: skip
    body = {"model": model, "input": items, "tools": flat, "tool_choice": tool_choice, "store": False,
            "max_output_tokens": min(max_tokens, settings.azure_openai_max_output_tokens)}
    if settings.azure_openai_reasoning_effort != "off":
        body["reasoning"] = {"effort": settings.azure_openai_reasoning_effort}
    return body


def _from_responses(resp: httpx.Response) -> tuple[dict, Any]:
    """A Responses API reply as a chat-style ``(message, finish_reason)``."""
    try:
        data = resp.json()
        if data.get("status") != "completed":
            if data.get("status") == "incomplete" and (data.get("incomplete_details") or {}).get("reason") == "max_output_tokens":
                raise _empty("length")
            raise GroqUnavailable("Azure did not complete the response")
        output = data["output"]
        if not isinstance(output, list):
            raise TypeError
        texts, calls = [], []
        for item in output:
            if not isinstance(item, dict) or item.get("status") not in (None, "completed"):
                raise GroqUnavailable("Azure did not complete an output item")
            kind = item.get("type")
            if kind == "message":
                for part in item.get("content") or []:
                    if not isinstance(part, dict) or part.get("type") == "refusal":
                        raise GroqUnavailable("Azure did not return a usable response")
                    if part.get("type") == "output_text":
                        if not isinstance(part.get("text"), str):
                            raise TypeError
                        texts.append(part["text"])
            elif kind == "function_call":
                calls.append({"id": item.get("call_id"), "type": "function",
                              "function": {"name": item.get("name"), "arguments": item.get("arguments")}})  # fmt: skip
    except (ValueError, KeyError, TypeError, AttributeError):
        raise GroqUnavailable("unexpected response") from None
    finish = "tool_calls" if calls else "stop"
    return {"role": "assistant", "content": "".join(texts) or None, "tool_calls": calls}, finish


def _empty(finish: Any) -> GroqUnavailable:
    why = finish if isinstance(finish, str) and re.fullmatch(r"[a-z_]{1,30}", finish) else "unknown"
    return GroqUnavailable(f"empty reply (finish_reason={why})")


def _configured(settings: Settings, model: str, provider: str) -> bool:
    return bool(model) and (settings.azure_chat_enabled if provider == AZURE else bool(settings.groq_api_key))


def chat(settings: Settings, model: str, messages: list[dict], *, json_mode: bool = False, max_tokens: int = ADVICE_MAX_TOKENS,
         purpose: str = "advice", may_wait: bool = False, max_wait: float = MAX_WAIT_SECONDS,
         timeout: float = 30, provider: str = GROQ) -> str:  # fmt: skip
    if not _configured(settings, model, provider):
        raise GroqUnavailable("not configured")
    if provider == GROQ:
        _pace(model, _estimate(messages, max_tokens), may_wait=may_wait, purpose=purpose, max_wait=max_wait)
    body = _body(model, messages, max_tokens, provider, settings=settings)
    if json_mode:
        body["response_format"] = {"type": "json_object"}
    message, finish = _post(settings, model, body, timeout, provider)
    content = message.get("content")
    if not isinstance(content, str) or not content.strip():
        raise _empty(finish)
    return content


_CALL_ID = re.compile(r"[A-Za-z0-9_.:-]{1,80}")
_TOOL_NAME = re.compile(r"[a-z_]{1,40}")


def chat_tools(settings: Settings, model: str, messages: list[dict], tools: list[dict], *,
               tool_choice: str = "auto", max_tokens: int = CHAT_MAX_TOKENS, may_wait: bool = True,
               max_wait: float = CHAT_MAX_WAIT_SECONDS, timeout: float = 30, provider: str = GROQ) -> dict:  # fmt: skip
    """One assistant step with OpenAI-style ``tools`` (``tool_choice`` ``auto`` or ``none``).

    Returns ``{"role": "assistant", "content": str | None, "tool_calls": [...]}``: the calls
    with ``id``, ``function.name`` and ``function.arguments`` (a JSON string), checked for
    shape only (the caller validates the arguments). Paces against the per-minute tokens
    (waiting at most ``max_wait``) and keeps the day's reserve for mapping (purpose ``chat``).
    A reply with neither text nor a call raises ``GroqUnavailable``."""
    if not _configured(settings, model, provider):
        raise GroqUnavailable("not configured")
    if provider == GROQ:
        _pace(model, len(json.dumps(messages)) // 3 + len(json.dumps(tools)) // 3 + max_tokens, may_wait=may_wait,
              purpose="chat", max_wait=max_wait)  # fmt: skip
    if provider == AZURE and tools and settings.preview_openai is None:
        body = _to_responses(model, messages, tools, tool_choice, settings=settings, max_tokens=max_tokens)
        message, finish = _post(settings, model, body, timeout, provider, responses=True)
    else:
        body = _body(model, messages, max_tokens, provider, settings=settings)
        if tools:
            body["tools"] = tools
            body["tool_choice"] = tool_choice
        message, finish = _post(settings, model, body, timeout, provider)
    calls = []
    for call in message.get("tool_calls") or []:
        fn = call.get("function") if isinstance(call, dict) else None
        if not isinstance(fn, dict):
            continue
        cid, name, args = call.get("id"), fn.get("name"), fn.get("arguments")
        if not (isinstance(cid, str) and _CALL_ID.fullmatch(cid) and isinstance(name, str) and _TOOL_NAME.fullmatch(name)):
            continue
        calls.append({"id": cid, "type": "function",
                      "function": {"name": name, "arguments": args if isinstance(args, str) else json.dumps(args or {})}})  # fmt: skip
    content = message.get("content")
    content = content if isinstance(content, str) and content.strip() else None
    if content is None and not calls:
        raise _empty(finish)
    return {"role": "assistant", "content": content, "tool_calls": calls}


_FENCE = re.compile(r"^\s*```(?:json)?\s*(.*?)\s*```\s*$", re.DOTALL)


VISION_MAX_TOKENS = 4000
VISION_IMAGE_TOKENS = 1600  # a page image, roughly, for pacing (Groq counts images as tokens too)


def vision_json(settings: Settings, model: str, prompt: str, text: str, images: list[str], *,
                timeout: float = 45) -> dict:  # fmt: skip
    """Read page images (``data:image/...;base64,`` URLs, at most 3: Groq's limit per request)
    into a JSON object (job 5: reading uploaded invoices and purchase orders, which a person
    then checks before anything is stored). The images are sent and dropped; nothing is
    logged but a short reason."""
    if not settings.groq_api_key or not model:
        raise GroqUnavailable("not configured")
    _pace(model, len(prompt + text) // 3 + VISION_IMAGE_TOKENS * len(images) + VISION_MAX_TOKENS,
          may_wait=True, purpose="mapping", max_wait=15)  # fmt: skip
    content: list[dict] = [{"type": "text", "text": text}]
    content += [{"type": "image_url", "image_url": {"url": url}} for url in images]
    body = _body(model, [{"role": "system", "content": prompt}, {"role": "user", "content": content}], VISION_MAX_TOKENS, settings=settings)
    body["response_format"] = {"type": "json_object"}
    message, finish = _post(settings, model, body, timeout)
    reply = message.get("content")
    if not isinstance(reply, str) or not reply.strip():
        raise _empty(finish)
    reply = re.sub(r"(?s)<think>.*?</think>", "", reply).strip()
    m = _FENCE.match(reply)
    try:
        data = json.loads(m.group(1) if m else reply)
    except ValueError:
        raise GroqUnavailable("reply was not JSON") from None
    if not isinstance(data, dict):
        raise GroqUnavailable("reply was not a JSON object")
    return data


def chat_json(settings: Settings, model: str, messages: list[dict]) -> dict:
    text = chat(settings, model, messages, json_mode=True, max_tokens=MAPPING_MAX_TOKENS, purpose="mapping")
    m = _FENCE.match(text)
    try:
        data = json.loads(m.group(1) if m else text)
    except ValueError:
        raise GroqUnavailable("reply was not JSON") from None
    if not isinstance(data, dict):
        raise GroqUnavailable("reply was not a JSON object")
    return data
