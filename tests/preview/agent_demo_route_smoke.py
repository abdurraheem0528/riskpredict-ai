"""Repeatable, network-free preview route/CORS smoke. Not a live rehearsal. No DB or credentials.

Run in the INTEGRATED preview checkout:
    PYTHONPATH=. python tests/preview/agent_demo_route_smoke.py
Deliberately refuses URL parameters, production origins and any outbound socket connection.
"""

import asyncio
import socket
import sys
from unittest.mock import patch

import httpx

from api.core.config import Settings
from api.main import create_app

API = "https://riskpredict-preview-api.invalid"
WEB = "https://riskpredict-preview-ui.invalid"
ORIGINS = {API, WEB}
CHECKS = {
    "/v1/agent/tasks": ("get", "post"),
    "/v1/agent/tasks/alerts/settings": ("get", "put"),
    "/v1/agent/files": ("get", "post"),
    "/v1/agent/artifacts": ("get", "post"),
    "/v1/agent/everything/plan": ("post",),
    "/v1/agent/voice": ("get",),
    "/v1/agent/channels": ("get", "post"),
    "/v1/agent/reviews": ("get",),
    "/v1/agent/sessions": ("get", "post"),
    "/v1/agent/memory/settings": ("get", "put"),
    "/v1/assistant/investigations/messages": ("post",),
}


def guarded_origin(url):
    if url not in ORIGINS:
        raise ValueError("Only the two fixed .invalid synthetic origins are accepted.")
    return url


async def smoke():
    api, web = guarded_origin(API), guarded_origin(WEB)
    # The API uses this synthetic DSN only to construct its lazy pool. No query is allowed.
    settings = Settings(
        database_url="postgresql://synthetic@127.0.0.1:1/never_connect",
        web_origin=web,
        public_api_url=api,
        jwt_signing_key=b"synthetic-offline-test-not-for-auth",
    )
    with patch.object(socket.socket, "connect", side_effect=AssertionError("Outbound network is disabled.")):
        app = create_app(settings, agent_preview=True)
        try:
            schema = app.openapi()["paths"]
            errors = [
                f"Missing {method.upper()} {path}"
                for path, methods in CHECKS.items()
                for method in methods
                if method not in schema.get(path, {})
            ]
            # In-process ASGI transport cannot make requests to either a cloud or local web server.
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url=api, trust_env=False, follow_redirects=False
            ) as browser:
                for path in ("/v1/agent/tasks", "/v1/agent/files", "/v1/agent/memory"):
                    response = await browser.get(path)
                    if response.status_code != 401:
                        errors.append(f"Unauthenticated {path} returned {response.status_code}, expected 401.")
                for path in ("/v1/agent/tasks/alerts/settings", "/v1/agent/memory/settings"):
                    res = await browser.options(
                        path,
                        headers={
                            "Origin": web,
                            "Access-Control-Request-Method": "PUT",
                            "Access-Control-Request-Headers": "authorization,content-type,x-workspace-id",
                        },
                    )
                    if res.status_code != 200 or res.headers.get("access-control-allow-origin") != web:
                        errors.append(f"Exact preview-origin PUT preflight failed for {path}: {res.status_code}")
                other = await browser.options(
                    "/v1/agent/memory/settings",
                    headers={"Origin": "https://other.invalid", "Access-Control-Request-Method": "PUT"},
                )
                if other.headers.get("access-control-allow-origin"):
                    errors.append("Unexpected other origin was granted.")
            if errors:
                raise SystemExit("\n".join(errors))
            print(
                "PASS: required routes, signed-out boundary, and configured preview-origin PUT preflights (in-process)."
            )
        finally:
            app.state.rp.db.close()


if __name__ == "__main__":
    if len(sys.argv) != 1:
        raise SystemExit("No origin, network target or credentials are accepted.")
    asyncio.run(smoke())
