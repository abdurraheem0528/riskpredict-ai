"""Settings from environment variables.

Nothing here is ever logged. ``Settings.describe()`` lists which optional
integrations are configured (names only, never values).
"""

from __future__ import annotations

import base64
import binascii
import os
import re
from dataclasses import dataclass, field
from urllib.parse import urlsplit
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from api.core.preview_openai import PreviewOpenAI


class ConfigError(Exception):
    """Safe to print: names the variable, never its value."""


def _b64(value: str) -> bytes:
    v = value.strip()
    pad = "=" * (-len(v) % 4)
    try:
        return base64.urlsafe_b64decode(v.replace("+", "-").replace("/", "_") + pad)
    except (binascii.Error, ValueError):
        raise ConfigError("not valid base64") from None


def parse_key_ring(value: str) -> tuple[tuple[str, bytes], ...]:
    """``k1:<base64 32 bytes>[,k2:...]``. The first entry encrypts, all decrypt."""
    ring: list[tuple[str, bytes]] = []
    for part in (p.strip() for p in value.split(",")):
        if not part:
            continue
        key_id, sep, material = part.partition(":")
        if not sep or not key_id or len(key_id) > 40:
            raise ConfigError("TOKEN_ENCRYPTION_KEYS entries must look like <id>:<base64 key>")
        try:
            key = _b64(material)
        except ConfigError:
            raise ConfigError(f"TOKEN_ENCRYPTION_KEYS entry {key_id} is not valid base64") from None
        if len(key) != 32:
            raise ConfigError(f"TOKEN_ENCRYPTION_KEYS entry {key_id} must decode to 32 bytes")
        if any(k == key_id for k, _ in ring):
            raise ConfigError(f"TOKEN_ENCRYPTION_KEYS has {key_id} twice")
        ring.append((key_id, key))
    return tuple(ring)


def parse_pairs(value: str) -> dict[str, str]:
    """``airtable:ac_123,notion:ac_456`` → ``{"airtable": "ac_123", ...}``."""
    out: dict[str, str] = {}
    for part in (p.strip() for p in value.split(",")):
        if not part:
            continue
        k, sep, v = part.partition(":")
        if sep and k.strip() and v.strip():
            out[k.strip().lower()] = v.strip()
    return out


# Groq's free-plan models (Llama was retired for free accounts). Used when the variables
# are unset; set GROQ_MAPPING_MODEL / GROQ_ADVICE_MODEL / GROQ_CHAT_MODEL to override.
DEFAULT_GROQ_MAPPING_MODEL = "openai/gpt-oss-120b"
DEFAULT_AZURE_CHAT_MODEL = "gpt-6.2-sol"  # the usual deployment name; AZURE_OPENAI_CHAT_MODEL overrides


def azure_base_url(raw: str) -> str:
    """The Azure OpenAI v1 base, ``https://<resource>.<host>/openai/v1``, from whatever the portal
    shows: the resource endpoint (``https://x.openai.azure.com/``), a Foundry or Cognitive
    Services endpoint, the v1 base itself, or a deployment's full target URI with
    ``/openai/deployments/<name>/chat/completions?api-version=...``."""
    raw = raw.strip()
    if not raw:
        return ""
    if "://" not in raw:
        raw = "https://" + raw
    u = urlsplit(raw)
    if not u.netloc:
        return raw.rstrip("/")
    return f"{u.scheme or 'https'}://{u.netloc}/openai/v1"


def azure_deployment_in(raw: str) -> str:
    """The deployment name in a pasted target URI (``.../openai/deployments/<name>/...``), or ``""``."""
    m = re.search(r"/openai/deployments/([^/?#]+)", raw or "")
    return m.group(1) if m else ""
DEFAULT_GROQ_ADVICE_MODEL = "openai/gpt-oss-20b"
# The assistant (api/assistant). Checked on Groq's docs, 7 Dec 2026: the free plan's text
# models (openai/gpt-oss-120b, openai/gpt-oss-20b, qwen/qwen3.8-27b) all have the same limits,
# 30 requests/min, 1,000 requests/day, 8,000 tokens/min and 200,000 tokens/day, and all three
# support local tool calls (the gpt-oss models one call at a time). With no tokens-per-minute
# to gain, the largest model wins: gpt-oss-120b is the one most likely to call the tools with
# valid arguments and to keep to the numbers it was given. It is the mapping model's default
# too, so the assistant leaves the last ASSISTANT_DAY_RESERVE requests of each day to mapping
# (api/core/groq.py). Set GROQ_CHAT_MODEL to another model, e.g. qwen/qwen3.8-27b (its own
# per-model budget), to keep the two apart; set it to `off` (or unset GROQ_API_KEY) to switch
# the assistant off.
DEFAULT_GROQ_CHAT_MODEL = "openai/gpt-oss-120b"
# Reads uploaded invoices and purchase orders (page images): a vision model on Groq's free plan.
DEFAULT_GROQ_VISION_MODEL = "qwen/qwen3.8-27b"


CHAT_OFF = ("off", "none", "disabled")


def chat_model(value: str) -> str:
    """``GROQ_CHAT_MODEL``: unset or empty → the default; ``off`` → no model (the assistant is
    switched off: the briefing uses its template and messages answer 503)."""
    if value.casefold() in CHAT_OFF:
        return ""
    return value or DEFAULT_GROQ_CHAT_MODEL


def _env(name: str, default: str = "") -> str:
    return os.environ.get(name, default).strip()


def _int(name: str, default: int) -> int:
    raw = _env(name)
    if not raw:
        return default
    try:
        return int(raw)
    except ValueError:
        raise ConfigError(f"{name} must be an integer") from None


@dataclass(frozen=True)
class Settings:
    database_url: str = ""
    jwt_signing_key: bytes = b""
    token_keys: tuple[tuple[str, bytes], ...] = ()
    web_origin: str = ""
    public_api_url: str = ""
    # The request header that holds the client's address, set by the platform's edge and
    # not forgeable by the client (Vercel: x-real-ip). Empty: the socket peer address.
    client_ip_header: str = ""
    google_client_id: str = ""
    google_client_secret: str = ""
    google_picker_api_key: str = ""
    google_project_number: str = ""
    composio_api_key: str = ""
    composio_webhook_secret: str = ""
    composio_auth_configs: dict[str, str] = field(default_factory=dict)
    composio_trigger_slugs: dict[str, str] = field(default_factory=dict)
    composio_base_url: str = "https://backend.composio.dev/api/v3.1"
    groq_api_key: str = ""
    groq_mapping_model: str = ""
    groq_advice_model: str = ""
    groq_chat_model: str = ""
    groq_vision_model: str = ""
    groq_base_url: str = "https://api.groq.com/openai/v1"
    # The assistant on Azure OpenAI (Microsoft Foundry): its v1 endpoint, e.g.
    # https://<resource>.openai.azure.com/openai/v1, a key, and the deployment name. When all are
    # set the assistant and its briefing use Azure; Groq stays for column mapping and advice, and
    # answers a question when Azure cannot (api/core/groq.py, "providers").
    azure_openai_base_url: str = ""
    azure_openai_api_key: str = ""
    azure_openai_chat_model: str = ""
    azure_openai_reasoning_effort: str = "low"
    azure_openai_max_output_tokens: int = 1600
    assistant_azure_only: bool = False
    preview_openai: PreviewOpenAI | None = field(default=None, repr=False, compare=False)
    # Live web search for the assistant (api/core/websearch.py): off unless PARALLEL_API_KEY is set.
    parallel_api_key: str = ""
    parallel_base_url: str = "https://api.parallel.ai"
    expected_schema_version: str = "091_signup_verification"
    db_max_connections: int = 5
    db_max_idle_seconds: int = 60
    # work done inside a request (serverless: no background loop); Vercel stops at 300 s
    inline_budget_seconds: int = 240
    webhook_budget_seconds: int = 20
    # worker timing (the loop for docker compose; `--once` for GitHub Actions)
    worker_db_interval_seconds: int = 1800
    source_recheck_seconds: int = 900
    worker_once_budget_seconds: int = 480
    advice_per_run: int = 20

    @classmethod
    def from_env(cls) -> Settings:
        jwt_raw = _env("JWT_SIGNING_KEY")
        jwt_key = b""
        if jwt_raw:
            try:
                jwt_key = _b64(jwt_raw)
            except ConfigError:
                raise ConfigError("JWT_SIGNING_KEY must be base64") from None
            if len(jwt_key) < 32:
                raise ConfigError("JWT_SIGNING_KEY must decode to at least 32 bytes")
        effort = _env("AZURE_OPENAI_REASONING_EFFORT", "low").lower()
        if effort not in {"off", "low", "medium", "high"}:
            raise ConfigError("AZURE_OPENAI_REASONING_EFFORT must be off, low, medium or high")
        maximum = _int("AZURE_OPENAI_MAX_OUTPUT_TOKENS", 1600)
        if not 1 <= maximum <= 4096:
            raise ConfigError("AZURE_OPENAI_MAX_OUTPUT_TOKENS must be between 1 and 4096")
        only = _env("ASSISTANT_AZURE_ONLY", "false").lower()
        if only not in {"true", "false", "1", "0"}:
            raise ConfigError("ASSISTANT_AZURE_ONLY must be true or false")
        return cls(
            azure_openai_reasoning_effort=effort,
            azure_openai_max_output_tokens=maximum,
            assistant_azure_only=only in {"true", "1"},
            database_url=_env("DATABASE_URL_APP"),
            jwt_signing_key=jwt_key,
            token_keys=parse_key_ring(_env("TOKEN_ENCRYPTION_KEYS")),
            web_origin=_env("WEB_ORIGIN").rstrip("/"),
            public_api_url=_env("PUBLIC_API_URL").rstrip("/"),
            client_ip_header=_env("CLIENT_IP_HEADER").lower(),
            google_client_id=_env("GOOGLE_OAUTH_CLIENT_ID"),
            google_client_secret=_env("GOOGLE_OAUTH_CLIENT_SECRET"),
            google_picker_api_key=_env("GOOGLE_PICKER_API_KEY"),
            google_project_number=_env("GOOGLE_CLOUD_PROJECT_NUMBER"),
            composio_api_key=_env("COMPOSIO_API_KEY"),
            composio_webhook_secret=_env("COMPOSIO_WEBHOOK_SECRET"),
            composio_auth_configs=parse_pairs(_env("COMPOSIO_AUTH_CONFIGS")),
            composio_trigger_slugs=parse_pairs(_env("COMPOSIO_TRIGGER_SLUGS")),
            groq_api_key=_env("GROQ_API_KEY"),
            parallel_api_key=_env("PARALLEL_API_KEY"),
            azure_openai_base_url=azure_base_url(_env("AZURE_OPENAI_BASE_URL")),
            azure_openai_api_key=_env("AZURE_OPENAI_API_KEY"),
            azure_openai_chat_model=_env("AZURE_OPENAI_CHAT_MODEL")
            or azure_deployment_in(_env("AZURE_OPENAI_BASE_URL"))
            or (DEFAULT_AZURE_CHAT_MODEL if _env("AZURE_OPENAI_BASE_URL") else ""),
            groq_mapping_model=_env("GROQ_MAPPING_MODEL") or DEFAULT_GROQ_MAPPING_MODEL,
            groq_advice_model=_env("GROQ_ADVICE_MODEL") or DEFAULT_GROQ_ADVICE_MODEL,
            groq_chat_model=chat_model(_env("GROQ_CHAT_MODEL")),
            groq_vision_model=chat_model(_env("GROQ_VISION_MODEL") or DEFAULT_GROQ_VISION_MODEL),
            expected_schema_version=_env("EXPECTED_SCHEMA_VERSION", "091_signup_verification"),
            # Each serverless instance owns its own pool. Keep room for sign-in,
            # background jobs and other viewers during an import.
            db_max_connections=_int("DB_MAX_CONNECTIONS", 2 if _env("VERCEL") else 5),
            db_max_idle_seconds=_int("DB_MAX_IDLE_SECONDS", 10 if _env("VERCEL") else 60),
            inline_budget_seconds=_int("INLINE_BUDGET_SECONDS", 240),
            webhook_budget_seconds=_int("WEBHOOK_BUDGET_SECONDS", 20),
            worker_db_interval_seconds=_int("WORKER_DB_INTERVAL_SECONDS", 1800),
            source_recheck_seconds=_int("SOURCE_RECHECK_SECONDS", 900),
            worker_once_budget_seconds=_int("WORKER_ONCE_BUDGET_SECONDS", 480),
            advice_per_run=_int("ADVICE_PER_RUN", 20),
        )

    # --- what is configured -------------------------------------------------------
    @property
    def google_enabled(self) -> bool:
        return bool(self.google_client_id and self.google_client_secret and self.token_keys)

    @property
    def composio_enabled(self) -> bool:
        return bool(self.composio_api_key)

    @property
    def drive_watch_enabled(self) -> bool:
        # Google only delivers push notifications to an HTTPS address.
        return self.public_api_url.startswith("https://")

    def describe(self) -> dict[str, bool]:
        """Which integrations are on. Names only; safe to log."""
        return {
            "database": bool(self.database_url),
            "jwt": bool(self.jwt_signing_key),
            "token_encryption": bool(self.token_keys),
            "google": self.google_enabled,
            "drive_watch": self.drive_watch_enabled,
            "composio": self.composio_enabled,
            "groq_mapping": bool(self.groq_api_key and self.groq_mapping_model),
            "groq_advice": bool(self.groq_api_key and self.groq_advice_model),
            "groq_chat": bool(self.groq_api_key and self.groq_chat_model),
            "groq_vision": bool(self.groq_api_key and self.groq_vision_model),
            "azure_chat": self.azure_chat_enabled,
            "web_search": bool(self.parallel_api_key),
        }

    @property
    def azure_chat_enabled(self) -> bool:
        return bool(self.azure_openai_base_url and self.azure_openai_chat_model and (self.preview_openai or self.azure_openai_api_key))

    @property
    def assistant_enabled(self) -> bool:
        return self.azure_chat_enabled or (not self.assistant_azure_only and bool(self.groq_api_key and self.groq_chat_model))
