"""Keyless Chat Completions on the approved RiskPredict preview model only."""
from __future__ import annotations

import ipaddress
import math
import os
import re
import socket
import threading
import time
from collections.abc import Mapping
from dataclasses import dataclass
from uuid import UUID

# Microsoft's v1 managed identity guide (data plane, not the ARM endpoint):
# https://learn.microsoft.com/azure/ai-services/openai/how-to/managed-identity
TOKEN_SCOPE = "https://ai.azure.com/.default"
DEPLOYMENT = "riskpredict-preview-gpt41mini"
PREVIEW_HOST = "riskpredict-preview-openai-261221.openai.azure.com"
_PRIVATE = tuple(ipaddress.ip_network(cidr) for cidr in (
    "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7",
))
_SAFE_TOKEN = re.compile(r"[!-~]{1,65536}")


class PreviewModelConfigError(ValueError):
    """Safe to log; only static descriptions."""


class PreviewModelUnavailable(RuntimeError):
    """A model credential is unavailable; never log provider responses/tokens."""


@dataclass(frozen=True)
class PreviewOpenAIConfig:
    hostname: str
    client_id: str

    def __post_init__(self):
        if self.hostname != PREVIEW_HOST:
            raise PreviewModelConfigError("Preview OpenAI requires the approved Microsoft Azure OpenAI hostname.")
        try:
            ident = UUID(self.client_id)
        except ValueError:
            raise PreviewModelConfigError("Preview OpenAI requires the explicit preview API managed identity.") from None
        if not ident.int or self.client_id != str(ident):
            raise PreviewModelConfigError("Preview OpenAI requires the explicit preview API managed identity.")

    @property
    def base_url(self):
        return f"https://{self.hostname}/openai/v1"

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None):
        env = os.environ if env is None else env
        if env.get("AGENT_PREVIEW_OPENAI_MODE") != "managed_identity":
            raise PreviewModelConfigError("Preview OpenAI requires managed identity.")
        if any(env.get(k) for k in ("AZURE_OPENAI_API_KEY", "AZURE_OPENAI_BASE_URL", "AZURE_OPENAI_CHAT_MODEL")):
            raise PreviewModelConfigError("Preview OpenAI refuses legacy provider configuration.")
        if env.get("AGENT_PREVIEW_DB_USER") != "riskpredict-preview-api-mi":
            raise PreviewModelConfigError("Only the isolated preview API identity may use this model.")
        return cls(env.get("AGENT_PREVIEW_OPENAI_HOST", ""), env.get("AGENT_PREVIEW_DB_IDENTITY_CLIENT_ID", ""))


def _require_private_dns(host: str):
    try:
        result = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM, proto=socket.IPPROTO_TCP)
        addresses = [ipaddress.ip_address(x[4][0]) for x in result]
    except (OSError, TypeError, ValueError, IndexError):
        raise PreviewModelUnavailable("Preview model private DNS is unavailable") from None
    if not addresses or any(not any(address in net for net in _PRIVATE) for address in addresses):
        raise PreviewModelUnavailable("Preview model requires a private network address")


def _managed_identity(config: PreviewOpenAIConfig):
    from azure.identity import ManagedIdentityCredential

    return ManagedIdentityCredential(
        client_id=config.client_id, connection_timeout=3, read_timeout=3, retry_total=0, logging_enable=False,
    )


class PreviewOpenAI:
    def __init__(self, config: PreviewOpenAIConfig, credential=None):
        self.base_url = config.base_url
        self.deployment = DEPLOYMENT
        self._config = config
        self._credential = credential
        self._lock = threading.Lock()
        self._token = None
        self._closed = False

    @classmethod
    def from_env(cls):
        return cls(PreviewOpenAIConfig.from_env())

    def headers(self, url: str, model: str) -> dict[str, str]:
        if url != self.base_url + "/chat/completions" or model != self.deployment:
            raise PreviewModelUnavailable("Preview model destination is not allowed")
        _require_private_dns(self._config.hostname)
        with self._lock:
            if self._closed:
                raise PreviewModelUnavailable("Preview model authentication is closed")
            if self._token is None or self._token.expires_on <= time.time() + 120:
                self._token = None
                try:
                    if self._credential is None:
                        self._credential = _managed_identity(self._config)
                    token = self._credential.get_token(TOKEN_SCOPE)
                    if (not isinstance(token.token, str) or not _SAFE_TOKEN.fullmatch(token.token)
                            or not isinstance(token.expires_on, (int, float)) or not math.isfinite(token.expires_on)
                            or token.expires_on <= time.time() + 60):
                        raise ValueError
                except Exception:
                    raise PreviewModelUnavailable("Preview model authentication is unavailable") from None
                self._token = token
            return {"Authorization": "Bearer " + self._token.token}

    def close(self):
        with self._lock:
            self._closed = True
            self._token = None
            if self._credential is not None:
                try:
                    self._credential.close()
                except Exception:
                    pass
                finally:
                    self._credential = None
