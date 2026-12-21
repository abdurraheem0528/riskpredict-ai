from fastapi.testclient import TestClient

from api.core.config import Settings
from api.main import create_app
from api.preview_app import mount_browser


def test_preview_keeps_auth_api_and_asset_404_under_the_browser_origin(tmp_path):
    (tmp_path / "index.html").write_text("<title>Landing page should not boot Agent</title>")
    (tmp_path / "app.html").write_text("<title>Private preview browser</title>")
    assets = tmp_path / "assets"
    assets.mkdir()
    (assets / "demo.js").write_text("console.log('fixture')")
    cfg = Settings(
        database_url="postgresql://synthetic@127.0.0.1:1/never_connect",
        jwt_signing_key=b"synthetic-same-origin-test-not-for-auth",
    )
    app = create_app(cfg, check_db=False, agent_preview=True)
    mount_browser(app, tmp_path)
    with TestClient(app, base_url="https://preview.invalid") as c:
        for path in ("/", "/agent", "/dashboard", "/sign-in"):
            res = c.get(path, headers={"Accept": "text/html"})
            assert res.status_code == 200
            assert "private, no-store" == res.headers["cache-control"]
            assert "Private preview browser" in res.text
            assert "Landing page" not in res.text
            assert "media-src 'self' blob:" in res.headers["Content-Security-Policy"]
            assert "microphone=(self)" in res.headers["Permissions-Policy"]
        assert c.get("/assets/demo.js").status_code == 200
        for path in ("/v1/not-a-route", "/assets/unknown.js", "/unknown.css"):
            res = c.get(path, headers={"Accept": "text/html"})
            assert res.status_code == 404
            assert "Private preview browser" not in res.text
        assert c.get("/v1/agent/tasks").status_code == 401
        assert c.get("/healthz").status_code in {200, 204}


def test_preview_factory_uses_only_the_dedicated_pool_and_current_schema(tmp_path, monkeypatch):
    import base64

    from api import preview_app
    from api.core import preview_postgres

    (tmp_path / "index.html").write_text("<title>Preview</title>")
    monkeypatch.setattr(preview_app, "_DIST", tmp_path)
    monkeypatch.setenv("AGENT_PREVIEW_DB_MODE", "managed_identity")
    monkeypatch.delenv("AGENT_PREVIEW_OPENAI_MODE", raising=False)
    monkeypatch.setenv("JWT_SIGNING_KEY", base64.urlsafe_b64encode(b"p" * 32).decode())
    monkeypatch.delenv("DATABASE_URL_APP", raising=False)
    monkeypatch.delenv("DATABASE_URL_FEEDS", raising=False)
    monkeypatch.delenv("DATABASE_URL_OWNER", raising=False)
    monkeypatch.delenv("AGENT_PREVIEW_DATABASE_URL", raising=False)
    for provider in ("GROQ_API_KEY", "PARALLEL_API_KEY", "GOOGLE_OAUTH_CLIENT_SECRET", "COMPOSIO_API_KEY",
                     "AZURE_OPENAI_API_KEY", "AZURE_OPENAI_BASE_URL", "AZURE_OPENAI_CHAT_MODEL"):
        monkeypatch.delenv(provider, raising=False)
    monkeypatch.setenv("DB_MAX_CONNECTIONS", "42")
    calls = []

    class SyntheticIdentity:
        connection_class = object

        def close(self):
            calls.append("close")

    identity = SyntheticIdentity()

    def from_env(mode):
        calls.append(mode)
        return identity

    monkeypatch.setattr(preview_postgres.PreviewPostgres, "from_env", staticmethod(from_env))

    # Observe injected database settings without connecting or acquiring Azure tokens.
    class SyntheticDatabase:
        def __init__(self, dsn, **options):
            calls.append((dsn, options))
            self.kwargs = options

        def close(self):
            self.kwargs["close_credential"]()

    monkeypatch.setattr(preview_app, "Database", SyntheticDatabase)
    app = preview_app.create_preview_app()
    assert calls[0] == "api"
    assert calls[1][0] == ""
    assert calls[1][1]["connection_class"] is object
    assert calls[1][1]["max_size"] == 3
    assert app.state.rp.settings.expected_schema_version == "1004_agent_private"
    assert app.state.rp.settings.assistant_azure_only
    with TestClient(app) as client:
        assert client.get("/v1/agent/voice").status_code == 401
        assert client.get("/healthz").status_code == 200
    assert calls[-1] == "close"

    # A stray production-style DNS binding fails before creating a pool or Azure credential.
    monkeypatch.setenv("DATABASE_URL_APP", "postgresql://fixture.invalid/rp")
    import pytest
    with pytest.raises(RuntimeError, match="legacy database DSNs"):
        preview_app.create_preview_app()
    assert calls[-1] == "close"


def test_all_agent_only_routes_are_off_in_the_default_app():
    cfg = Settings(database_url="postgresql://synthetic@127.0.0.1:1/never_connect")
    default = create_app(cfg, check_db=False)
    preview = create_app(cfg, check_db=False, agent_preview=True)
    common = set(default.openapi()["paths"])
    privileged = set(preview.openapi()["paths"]) - common
    assert "/v1/assistant/messages" in common
    assert all(not path.startswith("/v1/agent/") and "/investigations" not in path for path in common)
    expected = {
        "/v1/agent/channels", "/v1/agent/tasks", "/v1/agent/files", "/v1/agent/memory", "/v1/agent/everything/plan",
        "/v1/agent/sessions", "/v1/agent/voice", "/v1/assistant/investigations/messages",
    }
    assert expected <= privileged
    with TestClient(default) as client:
        assert client.get("/v1/agent/channels").status_code == 404
