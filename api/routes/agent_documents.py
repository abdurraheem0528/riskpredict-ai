"""The Agent's documents endpoints (docs/agent.md, openapi.yaml tag ``agent``).

A document is private to the person who made it, and any member may make them. A download reads the
frozen snapshot, ends its transaction, and only then draws the file.
"""

from __future__ import annotations

from typing import Annotated, Literal
from urllib.parse import quote
from uuid import UUID

from fastapi import APIRouter, Query, Response
from pydantic import BaseModel, ConfigDict, Field

from api.agent import documents, render
from api.context import Ctx, WsCtx
from api.core.errors import invalid, not_found

router = APIRouter(prefix="/v1/agent", tags=["agent"])

Kind = Literal["executive_brief", "board_deck", "risk_register", "supplier_report", "mitigation_plan",
               "compliance_report", "scenario_report",
               "continuity_plan", "incident_playbook",
               "supplier_comparison", "financial_exposure"]  # fmt: skip
Format = Literal["pdf", "docx", "pptx", "xlsx", "csv"]
MADE_AN_HOUR, DOWNLOADS_AN_HOUR = 60, 200


class About(BaseModel):
    model_config = ConfigDict(extra="forbid")

    risk_id: UUID | None = None
    supplier_ids: list[UUID] | None = Field(default=None, min_length=2, max_length=8)


class DocumentInput(BaseModel):
    kind: Kind
    title: str | None = Field(default=None, min_length=1, max_length=documents.TITLE_CHARS)
    note: str = Field(default="", max_length=documents.NOTE_CHARS)
    timezone: str = Field(default="UTC", max_length=64)
    about: About | None = None


class DocumentPatch(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=documents.TITLE_CHARS)
    note: str | None = Field(default=None, max_length=documents.NOTE_CHARS)


def limit_made(ctx: Ctx) -> None:
    ctx.state.limiter.hit(f"agent-documents:{ctx.user_id}", MADE_AN_HOUR, 3600,
                          "You have made a lot of documents this hour. Try again a little later.")  # fmt: skip


def limit_downloads(ctx: Ctx) -> None:
    ctx.state.limiter.hit(f"agent-downloads:{ctx.user_id}", DOWNLOADS_AN_HOUR, 3600,
                          "You have downloaded a lot of files this hour. Try again a little later.")  # fmt: skip


def file_response(snapshot: dict, fmt: str) -> Response:
    """The drawn file, named for the person to keep. Call it with no transaction open."""
    if fmt not in render.formats(snapshot):
        names = ", ".join(render.FORMAT_NAMES[f] for f in render.formats(snapshot))
        raise invalid([{"field": "/format", "message": f"this document comes as {names}"}])
    name = render.filename(snapshot, fmt)
    plain = name.encode("ascii", "ignore").decode().replace('"', "").replace("\\", "") or f"document.{fmt}"
    return Response(render.render(snapshot, fmt), media_type=render.MIME[fmt], headers={
        "Content-Disposition": f"attachment; filename=\"{plain}\"; filename*=UTF-8''{quote(name, safe='')}",
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
    })  # fmt: skip


@router.get("/documents")
def list_documents(ctx: WsCtx) -> dict:
    with ctx.tx() as conn:
        return {"items": documents.listing(conn)}


@router.post("/documents", status_code=201)
def create_document(body: DocumentInput, ctx: WsCtx) -> dict:
    limit_made(ctx)
    with ctx.tx() as conn:
        return documents.create(conn, ctx, body.kind, title=body.title, note=body.note, timezone=body.timezone,
                                about=body.about.model_dump(mode="json", exclude_none=True) if body.about else None)


@router.get("/documents/{document_id}")
def get_document(document_id: UUID, ctx: WsCtx) -> dict:
    with ctx.tx() as conn:
        return documents.detail(conn, document_id)


@router.patch("/documents/{document_id}")
def update_document(document_id: UUID, body: DocumentPatch, ctx: WsCtx) -> dict:
    if not body.model_fields_set:
        raise invalid([{"field": "", "message": "give a title or a note"}])
    with ctx.tx() as conn:
        return documents.edit(conn, ctx, document_id, title=body.title, note=body.note)


@router.delete("/documents/{document_id}", status_code=204)
def delete_document(document_id: UUID, ctx: WsCtx) -> Response:
    with ctx.tx() as conn:
        documents.delete(conn, ctx, document_id)
    return Response(status_code=204)


@router.post("/documents/{document_id}/refresh")
def refresh_document(document_id: UUID, ctx: WsCtx) -> dict:
    limit_made(ctx)
    with ctx.tx() as conn:
        out = documents.refresh(conn, ctx, document_id)
        documents.log(conn, ctx, "agent.document_made", out, {"kind": out["kind"], "origin": "refresh"})
    return out


@router.get("/documents/{document_id}/sheets")
def preview_sheets(document_id: UUID, ctx: WsCtx, version: Annotated[int | None, Query(ge=1)] = None) -> dict:
    """A workbook's first sheets as rows, for the preview."""
    with ctx.tx() as conn:
        found = documents.load(conn, document_id, version)
    if found is None:
        raise not_found("document not found")
    data = found[1]
    if "xlsx" not in render.formats(data):
        raise invalid([{"field": "/document_id", "message": "this document has no sheets"}])
    from api.agent.render import tables

    return tables.preview(data)


@router.get("/documents/{document_id}/download")
def download_document(document_id: UUID, ctx: WsCtx, format: Format,
                      version: Annotated[int | None, Query(ge=1)] = None) -> Response:  # fmt: skip
    limit_downloads(ctx)
    with ctx.tx() as conn:
        found = documents.load(conn, document_id, version)
        if found is None:
            raise not_found("document not found")
        row, data = found
        if format in render.formats(data):
            documents.log(conn, ctx, "agent.document_downloaded", row, {"format": format})
    return file_response(data, format)
