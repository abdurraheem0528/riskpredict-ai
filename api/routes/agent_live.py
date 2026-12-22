"""What a heat map, a dashboard or an email shows on screen (docs/agent.md, openapi.yaml tag ``agent``).

The latest version of a heat map or dashboard is drawn from today's data and **stored nowhere**; an earlier version
shows its own figures. Everything is private to the person, as their documents are (row-level security), and no
transaction is open while a file is drawn.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query, Response
from pydantic import BaseModel, ConfigDict, Field

from api.agent import dashboard, documents, emails
from api.agent.toolbase import path_to
from api.context import Ctx, WsCtx
from api.core import serialize as ser
from api.core.errors import invalid, not_found
from api.routes.agent_documents import file_response, limit_changes, limit_downloads

router = APIRouter(prefix="/v1/agent", tags=["agent"])

SCREENS_AN_HOUR = 900
SCREEN_KINDS = (*dashboard.KINDS, emails.KIND)


def _snapshot(ctx: Ctx, document_id: UUID, version: int | None, timezone: str | None) -> tuple[dict, dict, bool]:
    """``(row, snapshot, live)``: today's data for the latest version of a live kind, else the version's own."""
    with ctx.tx() as conn:
        found = documents.load(conn, document_id, version)
        if found is None or found[0]["kind"] not in SCREEN_KINDS:
            raise not_found("document not found")
        row, data = found
        if version is None and row["kind"] in dashboard.KINDS:
            return row, documents.today(conn, ctx, document_id, timezone=timezone, now=datetime.now(UTC)), True
    return row, data, False


def _screen(ctx: Ctx, data: dict, live: bool) -> dict:
    return dashboard.screen(data, live=live, link=lambda to: path_to(ctx, to))


@router.get("/documents/{document_id}/screen")
def show_screen(document_id: UUID, ctx: WsCtx, version: Annotated[int | None, Query(ge=1)] = None,
                timezone: Annotated[str | None, Query(max_length=64)] = None) -> dict:  # fmt: skip
    ctx.state.limiter.hit(f"agent-screens:{ctx.user_id}", SCREENS_AN_HOUR, 3600,
                          "You have opened a lot of views this hour. Try again a little later.")  # fmt: skip
    _, data, live = _snapshot(ctx, document_id, version, timezone)
    return _screen(ctx, data, live)


@router.get("/documents/{document_id}/screen/file")
def download_screen(document_id: UUID, ctx: WsCtx, format: Literal["png", "pdf"],
                    version: Annotated[int | None, Query(ge=1)] = None,
                    timezone: Annotated[str | None, Query(max_length=64)] = None,
                    theme: Literal["light", "dark"] = "light",
                    category: Annotated[str | None, Query(max_length=200)] = None,
                    country: Annotated[str | None, Query(max_length=100)] = None) -> Response:  # fmt: skip
    """What is on screen, as a file: the heat map narrowed as it is narrowed there."""
    limit_downloads(ctx)
    row, data, _ = _snapshot(ctx, document_id, version, timezone)
    if row["kind"] == emails.KIND or row["kind"] == "dashboard" and format == "png":
        raise invalid([{"field": "/format", "message": "this document does not come in that format"}])
    with ctx.tx() as conn:
        documents.log(conn, ctx, "agent.document_downloaded", row, {"format": format})
    if row["kind"] == "dashboard":
        return file_response(data, "pdf")
    from api.agent.render import picture

    categories = None if category is None else [c for c in category.split(",") if c in ser.CATEGORIES]
    drawn = picture.heatmap(data, format, theme, categories, country)
    response = file_response({**data, "kind": "risk_heatmap"}, format)  # for its name and headers
    return Response(drawn, media_type=response.media_type, headers={k: v for k, v in response.headers.items()
                                                                   if k.lower() != "content-length"})  # fmt: skip


class EmailPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    to: str | None = Field(default=None, max_length=emails.ADDRESS_CHARS)
    subject: str | None = Field(default=None, max_length=emails.SUBJECT_CHARS)
    body: str | None = Field(default=None, max_length=emails.BODY_CHARS)


@router.patch("/documents/{document_id}/email")
def edit_email(document_id: UUID, body: EmailPatch, ctx: WsCtx) -> dict:
    limit_changes(ctx)
    given = body.model_dump(exclude_none=True)
    with ctx.tx() as conn:
        documents.edit_about(conn, ctx, document_id, emails.KIND, given)
    _, data, live = _snapshot(ctx, document_id, None, None)
    return _screen(ctx, data, live)
