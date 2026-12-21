"""Same-origin SPA mount for the private Azure Agent preview image only."""

from __future__ import annotations

import os
from dataclasses import replace
from pathlib import Path

from fastapi import FastAPI, Request, Response
from starlette.exceptions import HTTPException
from starlette.responses import RedirectResponse
from starlette.staticfiles import StaticFiles

from api.core.config import Settings
from api.core.db import Database
from api.main import create_app

_DIST = Path("/app/preview-web")
_LAST_MIGRATION = "1004_agent_private"
_API_PREFIXES = ("v1", "healthz", "readyz", "openapi.json", "docs", "redoc")
_STATIC = ("assets", "fonts", "icons", "map", "globe")
_PREVIEW_CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; font-src 'self'; connect-src 'self' https://tiles.openfreemap.org; "
    "worker-src 'self' blob:; media-src 'self' blob:; frame-src 'none'; object-src 'none'; "
    "base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
)


class BrowserFiles(StaticFiles):
    """Serve built assets and direct SPA navigation, never an API 404 as HTML."""

    async def get_response(self, path: str, scope):
        if path in ("", ".") and scope["method"] in ("GET", "HEAD"):
            return RedirectResponse("/agent", headers={"Cache-Control": "private, no-store"})
        first = path.split("/", 1)[0]
        if first in _API_PREFIXES:
            raise HTTPException(404)
        try:
            result = await super().get_response(path, scope)
        except HTTPException as err:
            headers = dict(scope.get("headers", []))
            is_navigation = b"text/html" in headers.get(b"accept", b"")
            if err.status_code != 404 or not is_navigation or first in _STATIC or "." in Path(path).name:
                raise
            result = await super().get_response("app.html", scope)
        if result.headers.get("content-type", "").startswith("text/html"):
            result.headers["Cache-Control"] = "private, no-store"
            result.headers["Content-Security-Policy"] = _PREVIEW_CSP
            result.headers["Permissions-Policy"] = "camera=(), microphone=(self), geolocation=()"
            result.headers["Referrer-Policy"] = "no-referrer"
            result.headers["X-Frame-Options"] = "DENY"
            result.headers["X-Robots-Tag"] = "noindex, nofollow"
        result.headers["X-Content-Type-Options"] = "nosniff"
        return result


def mount_browser(app: FastAPI, directory: Path) -> None:
    app.mount("/", BrowserFiles(directory=directory, html=True), name="private-preview-web")


def create_preview_app() -> FastAPI:
    # Dedicated runtime settings are mandatory. The existing API default/production
    # entrypoint stays unchanged. The managed-identity adapter validates exact DB host,
    # name, role and TLS before establishing a new pool connection.
    forbidden = (
        "DATABASE_URL_APP", "DATABASE_URL_FEEDS", "DATABASE_URL_OWNER", "AGENT_PREVIEW_DATABASE_URL",
        "GROQ_API_KEY", "PARALLEL_API_KEY", "GOOGLE_OAUTH_CLIENT_SECRET", "COMPOSIO_API_KEY",
        "AZURE_OPENAI_API_KEY", "AZURE_OPENAI_BASE_URL", "AZURE_OPENAI_CHAT_MODEL",
    )
    if os.getenv("AGENT_PREVIEW_DB_MODE") != "managed_identity" or any(os.getenv(k) for k in forbidden):
        raise RuntimeError("Agent preview refuses legacy database DSNs and non-Azure provider bindings.")
    from api.core.preview_postgres import PreviewPostgres
    from api.core.preview_openai import PreviewOpenAI

    config = Settings.from_env()
    if not config.jwt_signing_key:
        raise RuntimeError("Agent preview requires its own application signing configuration.")
    mode = os.getenv("AGENT_PREVIEW_OPENAI_MODE")
    model = PreviewOpenAI.from_env() if mode is not None else None
    settings = replace(
        config, web_origin="", public_api_url="", expected_schema_version=_LAST_MIGRATION,
        db_max_connections=min(max(config.db_max_connections, 1), 3), assistant_azure_only=True,
        azure_openai_base_url=model.base_url if model else "",
        azure_openai_chat_model=model.deployment if model else "",
        azure_openai_reasoning_effort="off",
        azure_openai_max_output_tokens=min(config.azure_openai_max_output_tokens, 900),
        preview_openai=model,
    )
    identity = PreviewPostgres.from_env("api")

    def close_preview_credentials():
        try:
            identity.close()
        finally:
            if model:
                model.close()

    try:
        database = Database(
            "", max_size=settings.db_max_connections, max_idle=settings.db_max_idle_seconds,
            application_name="riskpredict-preview-api", connection_class=identity.connection_class,
            close_credential=close_preview_credentials,
        )
        app = create_app(settings, database=database, agent_preview=True)
    except Exception:
        close_preview_credentials()
        raise

    @app.get("/readyz", include_in_schema=False)
    def readiness(request: Request) -> Response:
        # For private Azure readiness probes only (do not expose as an ingress health endpoint).
        try:
            with request.app.state.rp.db.tx() as conn:
                conn.execute("SELECT 1")
        except Exception:
            return Response(status_code=503, headers={"Cache-Control": "no-store"})
        return Response(status_code=204, headers={"Cache-Control": "no-store"})

    mount_browser(app, _DIST)
    return app
