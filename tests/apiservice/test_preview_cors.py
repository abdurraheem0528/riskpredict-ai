from api.core.config import Settings
from api.main import create_app
from fastapi.testclient import TestClient


def test_preview_put_preflight_has_one_exact_origin_and_protected_routes():
    web = "https://preview-web.invalid"
    config = Settings(
        database_url="postgresql://synthetic@127.0.0.1:1/never_connect",
        web_origin=web,
        jwt_signing_key=b"synthetic-cors-test-not-for-auth",
    )
    with TestClient(create_app(config, check_db=False, agent_preview=True), base_url="https://preview-api.invalid") as c:
        for path in (
            "/v1/agent/tasks/alerts/settings",
            "/v1/agent/memory/settings",
            "/v1/agent/channels/10000000-0000-0000-0000-000000000000/members",
        ):
            headers = {
                "Origin": web,
                "Access-Control-Request-Method": "PUT",
                "Access-Control-Request-Headers": "Authorization,Content-Type,X-Workspace-Id",
            }
            preflight = c.options(path, headers=headers)
            assert preflight.status_code == 200
            assert preflight.headers["Access-Control-Allow-Origin"] == web
            denied = c.options(path, headers={**headers, "Origin": "https://unknown.invalid"})
            assert denied.status_code == 400
            assert "Access-Control-Allow-Origin" not in denied.headers
        assert c.get("/v1/agent/channels").status_code == 401
        assert c.get("/v1/agent/memory").status_code == 401
