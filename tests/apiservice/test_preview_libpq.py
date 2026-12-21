"""The real libpq must not choke on an empty service option before attempting a connection."""

import os
from types import SimpleNamespace
import time

import psycopg
import pytest
from psycopg.conninfo import conninfo_to_dict

from apiservice_fixtures import app_dsn
from api.core import preview_postgres as pg


def test_real_libpq_receives_no_service_and_can_connect_to_disposable_fixture(app_dsn, monkeypatch):
    fixture = conninfo_to_dict(app_dsn)
    if fixture.get("host") not in ("127.0.0.1", "localhost", "::1"):
        pytest.skip("Preview libpq integration test is restricted to a disposable loopback fixture.")
    for name in pg._LIBPQ_OVERRIDES.intersection(os.environ):
        monkeypatch.delenv(name)
    identity = SimpleNamespace(get_token=lambda _scope: SimpleNamespace(
        token="synthetic-not-an-azure-token", expires_on=time.time() + 600
    ))
    config = pg.PreviewDbConfig("api", pg.PREVIEW_HOST, "riskpredict_agent_preview",
                                pg.PREVIEW_ROLES["api"], "de411736-fc1c-4fce-bea3-bf9c954b7790")
    adapter = pg.PreviewPostgres(config, credential=identity)
    monkeypatch.setattr(pg, "_private_hostaddr", lambda _: "10.70.1.79")
    kwargs = adapter._connection_params()
    assert "service" not in kwargs and kwargs["sslmode"] == "verify-full"
    # Only TLS/credentials/destination differ to run against the ordinary local service.
    # Keep all other emitted libpq arguments, so a future empty service actually fails here.
    kwargs.update(host=fixture["host"], hostaddr="127.0.0.1", port=fixture.get("port", 5432),
                  dbname=fixture["dbname"], user=fixture["user"], password=fixture["password"], sslmode="disable")
    kwargs.pop("sslrootcert")
    kwargs.pop("require_auth")  # local disposable test database may use trust; Azure never does
    with psycopg.connect("", connect_timeout=3, **kwargs) as conn:
        assert conn.execute("SELECT current_database(), current_user").fetchone() == (fixture["dbname"], fixture["user"])

    monkeypatch.setenv("PGSERVICE", "should-never-be-used")
    with pytest.raises(pg.PreviewDbConfigError, match="libpq environment overrides"):
        adapter._connection_params()
