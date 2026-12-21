from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace

import psycopg
import pytest
from psycopg.conninfo import make_conninfo
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool, PoolTimeout

from api.core import preview_postgres as pg


def config_env(workload="api"):
    return {
        "AGENT_PREVIEW_DB_MODE": "managed_identity",
        "AGENT_PREVIEW_DB_HOST": pg.PREVIEW_HOST,
        "AGENT_PREVIEW_DB_NAME": "riskpredict_agent_preview",
        "AGENT_PREVIEW_DB_USER": pg.PREVIEW_ROLES[workload],
        "AGENT_PREVIEW_DB_IDENTITY_CLIENT_ID": "b1629ea5-5612-4ec2-a32a-9f791c98a7da",
    }


class FakeCredential:
    def __init__(self, clock):
        self.clock = clock
        self.calls = []
        self.failure = False
        self.ttl = 600
        self.closed = False

    def get_token(self, *scopes):
        self.calls.append(scopes)
        if self.failure:
            raise RuntimeError("must-not-appear-in-error")
        return SimpleNamespace(token=f"synthetic-token-{len(self.calls)}", expires_on=self.clock[0] + self.ttl)

    def close(self):
        self.closed = True


def dns(*addresses):
    def resolve(host, port, *, type, proto):
        assert (host, port, type, proto) == (pg.PREVIEW_HOST, 5432, pg.socket.SOCK_STREAM, pg.socket.IPPROTO_TCP)
        return [(2, type, proto, "", (address, port)) for address in addresses]

    return resolve


@pytest.fixture
def fake(monkeypatch):
    clock = [1234.0]
    monkeypatch.setattr(pg.time, "time", lambda: clock[0])
    monkeypatch.setattr(pg.socket, "getaddrinfo", dns("10.0.3.7"))
    identity = FakeCredential(clock)
    adapter = pg.PreviewPostgres(pg.PreviewDbConfig.from_env("api", config_env()), credential=identity)
    return clock, identity, adapter


@pytest.mark.parametrize(
    "change",
    [
        {"AGENT_PREVIEW_DB_MODE": ""},
        {"AGENT_PREVIEW_DB_HOST": ""},
        {"AGENT_PREVIEW_DB_HOST": "prod.postgres.database.azure.com"},
        {"AGENT_PREVIEW_DB_HOST": pg.PREVIEW_HOST + ":6432"},
        {"AGENT_PREVIEW_DB_NAME": ""},
        {"AGENT_PREVIEW_DB_NAME": "postgres"},
        {"AGENT_PREVIEW_DB_NAME": "riskpredict_production"},
        {"AGENT_PREVIEW_DB_NAME": "preview/a?user=admin"},
        {"AGENT_PREVIEW_DB_USER": "postgres"},
        {"AGENT_PREVIEW_DB_USER": pg.PREVIEW_ROLES["jobs"]},
        {"AGENT_PREVIEW_DB_IDENTITY_CLIENT_ID": "00000000-0000-0000-0000-000000000000"},
        {"AGENT_PREVIEW_DB_IDENTITY_CLIENT_ID": "token-not-uuid"},
        {"AGENT_PREVIEW_DB_IDENTITY_CLIENT_ID": ""},
        {"PGSERVICE": "other-service"},
        {"PGSERVICE": ""},
        {"PGSSLROOTCERT": "/wrong/ca"},
        {"PGSERVICEFILE": "/some/other/config"},
    ],
)
def test_explicit_preview_configuration_cannot_fall_back(change):
    env = config_env() | {"DATABASE_URL_APP": "postgresql://legacy-do-not-use"} | change
    with pytest.raises(pg.PreviewDbConfigError) as err:
        pg.PreviewDbConfig.from_env("api", env)
    assert "legacy-do-not-use" not in str(err.value)


def test_azure_managed_identity_only_uses_chosen_workload_client_id(monkeypatch):
    import azure.identity

    seen = []
    sentinel = object()
    monkeypatch.setattr(azure.identity, "ManagedIdentityCredential", lambda **options: seen.append(options) or sentinel)
    job_config = pg.PreviewDbConfig.from_env("jobs", config_env("jobs"))
    assert job_config.user == "riskpredict-preview-jobs-mi"
    assert pg._identity(job_config) is sentinel
    assert seen == [
        {
            "client_id": job_config.client_id,
            "connection_timeout": 3,
            "read_timeout": 3,
            "retry_total": 0,
            "logging_enable": False,
        }
    ]


def test_new_connections_use_verified_tls_and_refresh_tokens(fake, monkeypatch):
    clock, identity, adapter = fake
    seen = []

    def connect(cls, conninfo, **kwargs):
        assert cls is adapter.connection_class
        assert conninfo == ""
        assert kwargs["row_factory"] is dict_row
        params = {k: v for k, v in kwargs.items() if k not in ("row_factory", "autocommit", "prepare_threshold")}
        # This is the installed psycopg/libpq parser, not mocked validation of parameter names.
        assert make_conninfo("", **params)
        seen.append(kwargs)
        return object()

    monkeypatch.setattr(psycopg.Connection, "connect", classmethod(connect))
    adapter.connection_class.connect(row_factory=dict_row, connect_timeout=100)
    clock[0] += 300
    adapter.connection_class.connect(row_factory=dict_row)
    clock[0] += 150
    monkeypatch.setattr(pg.socket, "getaddrinfo", dns("10.0.3.8"))
    adapter.connection_class.connect(row_factory=dict_row)
    assert identity.calls == [(pg.TOKEN_SCOPE,)] * 2
    assert [params["password"] for params in seen] == ["synthetic-token-1", "synthetic-token-1", "synthetic-token-2"]
    assert [params["hostaddr"] for params in seen] == ["10.0.3.7", "10.0.3.7", "10.0.3.8"]
    for params in seen:
        assert params["host"] == pg.PREVIEW_HOST
        assert params["port"] == 5432
        assert params["dbname"] == "riskpredict_agent_preview"
        assert params["user"] == "riskpredict-preview-api-mi"
        assert params["connect_timeout"] == 6
        assert params["sslmode"] == "verify-full"
        assert params["sslrootcert"] == "system"
        assert params["ssl_min_protocol_version"] == "TLSv1.2"
        assert params["sslcertmode"] == "disable"
        assert params["sslsni"] == "1"
        assert params["gssencmode"] == "disable"
        assert params["require_auth"] == "!none"
        assert "service" not in params


def test_concurrent_pool_workers_share_one_refresh(fake):
    clock, identity, adapter = fake
    with ThreadPoolExecutor(max_workers=5) as executor:
        assert set(executor.map(lambda _: adapter._access_token(), range(12))) == {"synthetic-token-1"}
        clock[0] += 450
        assert set(executor.map(lambda _: adapter._access_token(), range(12))) == {"synthetic-token-2"}
    assert identity.calls == [(pg.TOKEN_SCOPE,)] * 2


@pytest.mark.parametrize("addresses", [(), ("10.3.0.7", "8.8.8.8"), ("127.0.0.1",), ("169.254.169.254",), ("::1",)])
def test_private_dns_rejects_public_mixed_loopback_or_metadata_before_getting_token(fake, monkeypatch, addresses):
    _, identity, adapter = fake
    monkeypatch.setattr(pg.socket, "getaddrinfo", dns(*addresses))
    with pytest.raises(pg.PreviewDbUnavailable, match="private VNet"):
        adapter.connection_class.connect()
    assert not identity.calls


def test_dns_failure_is_safe_and_does_not_get_token(fake, monkeypatch):
    _, identity, adapter = fake

    def failed(*args, **kwargs):
        raise pg.socket.gaierror("must-not-appear-in-error")

    monkeypatch.setattr(pg.socket, "getaddrinfo", failed)
    with pytest.raises(pg.PreviewDbUnavailable, match="private DNS is unavailable") as err:
        adapter.connection_class.connect()
    assert "must-not-appear" not in str(err.value)
    assert not identity.calls


def test_failed_refresh_and_expiring_token_never_reach_database(fake, monkeypatch):
    clock, identity, adapter = fake

    def no_driver(*args, **kwargs):
        pytest.fail("no PostgreSQL attempt should use a failed or nearly expired token")

    monkeypatch.setattr(psycopg.Connection, "connect", classmethod(no_driver))
    adapter._access_token()
    clock[0] += 450
    identity.failure = True
    with pytest.raises(pg.PreviewDbUnavailable, match="managed identity token is unavailable") as err:
        adapter.connection_class.connect()
    assert "must-not-appear" not in str(err.value)
    identity.failure = False
    identity.ttl = 40
    with pytest.raises(pg.PreviewDbUnavailable, match="managed identity token is unavailable"):
        adapter.connection_class.connect()
    adapter.close()
    adapter.close()
    assert identity.closed
    assert adapter._token is None
    with pytest.raises(pg.PreviewDbUnavailable, match="credential is closed"):
        adapter.connection_class.connect()


@pytest.mark.parametrize(
    "override", [{"password": "legacy"}, {"host": "other"}, {"sslmode": "disable"}, {"port": 6432}]
)
def test_no_caller_connection_override(fake, override):
    _, identity, adapter = fake
    with pytest.raises(pg.PreviewDbConfigError, match="rejects DSNs"):
        adapter.connection_class.connect(**override)
    with pytest.raises(pg.PreviewDbConfigError, match="rejects DSNs"):
        adapter.connection_class.connect("postgresql://legacy-never-used")
    assert not identity.calls


def test_real_pool_calls_adapter_and_logs_only_safe_driver_error(fake, monkeypatch, caplog):
    _, identity, adapter = fake

    def rejected(cls, conninfo, **params):
        assert cls is adapter.connection_class
        assert params["password"] == "synthetic-token-1"
        raise psycopg.OperationalError("provider detail with synthetic-token-1 must-not-appear")

    monkeypatch.setattr(psycopg.Connection, "connect", classmethod(rejected))
    with (
        ConnectionPool(
            "",
            connection_class=adapter.connection_class,
            min_size=0,
            max_size=1,
            timeout=0.15,
            reconnect_timeout=0,
        ) as pool,
        pytest.raises(PoolTimeout),
        pool.connection(),
    ):
        pytest.fail("no active DB")
    assert identity.calls == [(pg.TOKEN_SCOPE,)]
    assert "Could not connect to preview PostgreSQL with managed identity" in caplog.text
    assert "synthetic-token" not in caplog.text
    assert "must-not-appear" not in caplog.text



@pytest.mark.parametrize("name", ["PGSERVICE", "PGSERVICEFILE", "PGSSLMODE", "PGOPTIONS", "PGPASSWORD"])
def test_managed_connection_rejects_even_empty_ambient_overrides(fake, monkeypatch, name):
    _, identity, adapter = fake
    monkeypatch.setenv(name, "")
    with pytest.raises(pg.PreviewDbConfigError, match="libpq environment overrides"):
        adapter.connection_class.connect()
    assert not identity.calls
