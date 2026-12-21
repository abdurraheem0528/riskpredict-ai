"""Entra-only PostgreSQL connections for the isolated Azure Agent preview.

Use PreviewPostgres.from_env("api" | "jobs") only in the preview deployment.
Give a psycopg_pool.ConnectionPool an empty conninfo and the returned adapter's
connection_class; never pass the legacy DSN into the preview pool. The workspace
worker uses "jobs". Separate feed/admin tooling is not wired here.

Azure PostgreSQL's token-in-password protocol and canonical private DNS:
https://learn.microsoft.com/azure/postgresql/security/security-connect-with-managed-identity
https://learn.microsoft.com/azure/postgresql/flexible-server/concepts-networking-private
https://learn.microsoft.com/azure/postgresql/flexible-server/how-to-connect-tls-ssl
"""

from __future__ import annotations

import ipaddress
import logging
import math
import os
import re
import socket
import threading
import time
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Literal, Protocol
from uuid import UUID

import psycopg

log = logging.getLogger("riskpredict.preview_db")

PREVIEW_HOST = "riskpredict-agent-preview-pg-261221.postgres.database.azure.com"
PREVIEW_PORT = 5432
TOKEN_SCOPE = "https://ossrdbms-aad.database.windows.net/.default"
PREVIEW_ROLES = {"api": "riskpredict-preview-api-mi", "jobs": "riskpredict-preview-jobs-mi"}
_PREVIEW_DB_NAME = re.compile(r"(?:[a-z0-9]+[_-])*preview(?:[_-][a-z0-9]+)*")
_PRIVATE_NETWORKS = tuple(
    ipaddress.ip_network(cidr) for cidr in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7")
)
_ALLOWED_CONNECT_OPTIONS = {"autocommit", "row_factory", "prepare_threshold", "connect_timeout"}
_CONNECT_SECONDS = 6
_REFRESH_SECONDS = 180
_MIN_TOKEN_SECONDS = 60
# Never allow libpq to load a service file or inherit a proxy, TLS, authentication,
# endpoint or SQL option from ambient runner settings. Empty service values also
# need rejection: passing service="" explicitly is not a no-op to libpq.
_LIBPQ_OVERRIDES = frozenset("""
PGSERVICE PGSERVICEFILE PGSYSCONFDIR PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER
PGPASSWORD PGPASSFILE PGOPTIONS PGAPPNAME PGSSLMODE PGREQUIRESSL PGSSLCERT
PGSSLKEY PGSSLPASSWORD PGSSLROOTCERT PGSSLCRL PGSSLCRLDIR PGSSLSNI PGSSLCERTMODE
PGSSLMINPROTOCOLVERSION PGSSLMAXPROTOCOLVERSION PGGSSENCMODE PGGSSLIB
PGTARGETSESSIONATTRS PGLOADBALANCEHOSTS PGREQUIREAUTH PGCONNECT_TIMEOUT PGCHANNELBINDING
""".split())


class PreviewDbConfigError(ValueError):
    """Safe to log; the message only contains the affected variable or boundary."""


class PreviewDbUnavailable(psycopg.OperationalError):
    """Safe to log; excludes Azure/libpq response bodies, connection details and credentials."""


def require_isolated_libpq_env(env: Mapping[str, str] | None = None) -> None:
    if _LIBPQ_OVERRIDES.intersection(os.environ if env is None else env):
        raise PreviewDbConfigError("The isolated preview refuses libpq environment overrides")


class _Token(Protocol):
    @property
    def token(self) -> str: ...

    @property
    def expires_on(self) -> int: ...


class _Credential(Protocol):
    def get_token(self, *scopes: str) -> _Token: ...

    def close(self) -> None: ...


@dataclass(frozen=True)
class PreviewDbConfig:
    workload: Literal["api", "jobs"]
    host: str
    database: str
    user: str
    client_id: str

    def __post_init__(self) -> None:
        if self.host != PREVIEW_HOST:
            raise PreviewDbConfigError("AGENT_PREVIEW_DB_HOST must target the isolated Azure preview server")
        if len(self.database) > 63 or not _PREVIEW_DB_NAME.fullmatch(self.database):
            raise PreviewDbConfigError("AGENT_PREVIEW_DB_NAME must explicitly name a dedicated preview database")
        expected_user = PREVIEW_ROLES.get(self.workload)
        if expected_user is None or self.user != expected_user:
            raise PreviewDbConfigError("AGENT_PREVIEW_DB_USER must name this workload's preview managed identity")
        try:
            value = UUID(self.client_id)
        except ValueError:
            raise PreviewDbConfigError(
                "AGENT_PREVIEW_DB_IDENTITY_CLIENT_ID must explicitly name this workload's user-assigned identity"
            ) from None
        if not value.int or self.client_id != str(value):
            raise PreviewDbConfigError("AGENT_PREVIEW_DB_IDENTITY_CLIENT_ID must be a canonical nonzero UUID")

    @classmethod
    def from_env(cls, workload: Literal["api", "jobs"], env: Mapping[str, str] | None = None) -> PreviewDbConfig:
        env = os.environ if env is None else env
        if env.get("AGENT_PREVIEW_DB_MODE") != "managed_identity":
            raise PreviewDbConfigError("AGENT_PREVIEW_DB_MODE must explicitly select managed_identity for this preview")
        require_isolated_libpq_env(env)
        return cls(
            workload=workload,
            host=env.get("AGENT_PREVIEW_DB_HOST", ""),
            database=env.get("AGENT_PREVIEW_DB_NAME", ""),
            user=env.get("AGENT_PREVIEW_DB_USER", ""),
            client_id=env.get("AGENT_PREVIEW_DB_IDENTITY_CLIENT_ID", ""),
        )


def _private_hostaddr(host: str) -> str:
    try:
        answers = socket.getaddrinfo(host, PREVIEW_PORT, type=socket.SOCK_STREAM, proto=socket.IPPROTO_TCP)
        addresses = [ipaddress.ip_address(row[4][0]) for row in answers]
    except (OSError, IndexError, TypeError, ValueError):
        raise PreviewDbUnavailable("Preview PostgreSQL private DNS is unavailable") from None
    if not addresses or any(not any(addr in network for network in _PRIVATE_NETWORKS) for addr in addresses):
        raise PreviewDbUnavailable("Preview PostgreSQL must resolve only to private VNet addresses")
    # A lone pinned address keeps a connection attempt bounded. DNS is re-checked for every new socket.
    return str(next((addr for addr in addresses if addr.version == 4), addresses[0]))


def _identity(config: PreviewDbConfig) -> _Credential:
    from azure.identity import ManagedIdentityCredential

    return ManagedIdentityCredential(
        client_id=config.client_id,
        connection_timeout=3,
        read_timeout=3,
        retry_total=0,
        logging_enable=False,
    )


class PreviewPostgres:
    """One adapter per workload process/pool; owns one bounded, memory-only token cache."""

    def __init__(self, config: PreviewDbConfig, *, credential: _Credential | None = None) -> None:
        self._config = config
        self._credential = credential
        self._token: _Token | None = None
        self._lock = threading.Lock()
        self._closed = False
        adapter = self

        class ManagedIdentityConnection(psycopg.Connection):
            @classmethod
            def connect(cls, conninfo: str = "", **kwargs) -> ManagedIdentityConnection:
                if conninfo or kwargs.keys() - _ALLOWED_CONNECT_OPTIONS:
                    raise PreviewDbConfigError("Preview PostgreSQL rejects DSNs and connection-option overrides")
                timeout = kwargs.pop("connect_timeout", _CONNECT_SECONDS)
                if type(timeout) is not int or timeout < 1:
                    raise PreviewDbConfigError("Preview PostgreSQL connect_timeout must be a positive integer")
                params = adapter._connection_params()
                try:
                    return super().connect(
                        "",
                        connect_timeout=min(timeout, _CONNECT_SECONDS),
                        application_name=f"riskpredict-preview-{config.workload}",
                        autocommit=kwargs.pop("autocommit", True),
                        prepare_threshold=kwargs.pop("prepare_threshold", None),
                        **params,
                        **kwargs,
                    )
                except psycopg.Error:
                    # psycopg_pool logs connection exceptions; never include a raw server/driver error.
                    raise PreviewDbUnavailable(
                        "Could not connect to preview PostgreSQL with managed identity"
                    ) from None

        self.connection_class = ManagedIdentityConnection

    @classmethod
    def from_env(cls, workload: Literal["api", "jobs"]) -> PreviewPostgres:
        return cls(PreviewDbConfig.from_env(workload))

    def _access_token(self) -> str:
        with self._lock:
            if self._closed:
                raise PreviewDbUnavailable("Preview PostgreSQL credential is closed")
            if self._token is not None and self._token.expires_on > time.time() + _REFRESH_SECONDS:
                return self._token.token
            self._token = None
            try:
                if self._credential is None:
                    self._credential = _identity(self._config)
                candidate = self._credential.get_token(TOKEN_SCOPE)
                token, expiry = candidate.token, candidate.expires_on
                if (
                    not token
                    or not isinstance(token, str)
                    or len(token) > 65536
                    or any(not 0x21 <= ord(char) <= 0x7E for char in token)
                    or not isinstance(expiry, (float, int))
                    or not math.isfinite(expiry)
                    or expiry <= time.time() + _MIN_TOKEN_SECONDS
                ):
                    raise ValueError
            # Keep SDK or provider-specific errors out of the pool logs.
            except Exception:  # noqa: BLE001
                raise PreviewDbUnavailable("A valid preview PostgreSQL managed identity token is unavailable") from None
            self._token = candidate
            return token

    def _connection_params(self) -> dict[str, str | int]:
        # No Azure credential is acquired until the fixed endpoint resolves privately.
        # Keep the hostname for SNI and verify-full, while libpq dials the checked address.
        require_isolated_libpq_env()
        hostaddr = _private_hostaddr(self._config.host)
        return {
            "host": self._config.host,
            "hostaddr": hostaddr,
            "port": PREVIEW_PORT,
            "dbname": self._config.database,
            "user": self._config.user,
            "password": self._access_token(),
            "sslmode": "verify-full",
            "sslrootcert": "system",
            "ssl_min_protocol_version": "TLSv1.2",
            "sslcertmode": "disable",
            "sslsni": "1",
            "gssencmode": "disable",
            "require_auth": "!none",
            "passfile": os.devnull,
            "options": "",
        }

    def close(self) -> None:
        """Call after closing/draining the pool; clear the in-memory token and SDK session."""
        with self._lock:
            if self._closed:
                return
            self._closed = True
            self._token = None
            if self._credential is not None:
                try:
                    self._credential.close()
                except Exception:  # noqa: BLE001 - SDK shutdown errors are not safe to log verbatim.
                    log.warning("Preview PostgreSQL identity transport did not close cleanly")
                finally:
                    self._credential = None
