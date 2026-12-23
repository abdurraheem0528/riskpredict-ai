"""The Agent's documents endpoints (docs/agent.md, openapi.yaml tag ``agent``).

A document is private to the person who made it, and any member may make them. A download reads the
frozen snapshot, ends its transaction, and only then draws the file.
"""

from __future__ import annotations

from typing import Annotated, Literal
from urllib.parse import quote
from uuid import UUID

from fastapi import APIRouter, Query, Response
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field

from api.agent import documents, look, render, templates
from api.context import ROLE_RANK, Ctx, WsCtx
from api.core.errors import invalid, not_found

router = APIRouter(prefix="/v1/agent", tags=["agent"])

Kind = Literal["executive_brief", "board_deck", "risk_register", "supplier_report", "mitigation_plan",
               "compliance_report", "scenario_report",
               "continuity_plan", "incident_playbook",
               "supplier_comparison", "financial_exposure", "research_report", "risk_heatmap", "dashboard",
               "supplier_email"]  # fmt: skip
Format = Literal["pdf", "docx", "pptx", "xlsx", "csv", "png"]
MADE_AN_HOUR, DOWNLOADS_AN_HOUR = 60, 200
CHANGES_AN_HOUR, PREVIEWS_AN_HOUR, LOOKS_AN_HOUR = 600, 900, 60
PartType = Literal["cover", "stand", "top_risks", "map", "suppliers", "compare", "spend", "reaches", "actions", "tasks",
                   "changes", "whatifs", "scenarios", "gaps", "compliance_tasks", "regulations", "evidence", "text", "about", "heat", "mail",
                   "d_levels", "d_highest", "d_exposed", "d_spend", "d_overdue", "d_quiet", "d_history", "d_kinds", "d_countries", "d_compare", "d_top", "d_deliveries", "d_changes", "d_team", "d_reports", "d_map"]  # fmt: skip


class About(BaseModel):
    model_config = ConfigDict(extra="forbid")

    risk_id: UUID | None = None
    supplier_ids: list[UUID] | None = Field(default=None, min_length=2, max_length=8)
    # a heat map of some kinds of risk or one country
    categories: list[str] | None = Field(default=None, max_length=20)
    country: str | None = Field(default=None, max_length=100)
    # an email to a supplier
    supplier_id: UUID | None = None
    to: str | None = Field(default=None, max_length=254)
    subject: str | None = Field(default=None, max_length=200)
    body: str | None = Field(default=None, max_length=6000)


class DocumentInput(BaseModel):
    kind: Kind
    title: str | None = Field(default=None, min_length=1, max_length=documents.TITLE_CHARS)
    note: str = Field(default="", max_length=documents.NOTE_CHARS)
    timezone: str = Field(default="UTC", max_length=64)
    about: About | None = None


class DocumentPatch(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=documents.TITLE_CHARS)
    note: str | None = Field(default=None, max_length=documents.NOTE_CHARS)


class Body(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PartChange(Body):
    do: Literal["add", "remove", "restore", "move", "rename", "rows", "shorter", "fuller", "set_text", "title", "note",
                "look", "update", "size"]  # fmt: skip
    part: str | None = Field(default=None, max_length=12)
    add: PartType | None = None
    to: int | None = Field(default=None, ge=1, le=100)
    after: str | None = Field(default=None, max_length=12)
    title: str | None = Field(default=None, max_length=documents.NOTE_CHARS)
    text: str | None = Field(default=None, max_length=4000)
    rows: int | None = Field(default=None, ge=1, le=500)
    size: Literal["small", "wide", "tall"] | None = None


class DocumentChanges(Body):
    changes: list[PartChange] = Field(min_length=1, max_length=30)


class DocumentRestore(Body):
    version: int | None = Field(default=None, ge=1)


class LookInput(Body):
    name: str | None = Field(default=None, max_length=80)
    accent: str | None = Field(default=None, max_length=9)
    logo: str | None = Field(default=None, max_length=720_000)


class TemplateInput(Body):
    document_id: UUID
    name: str = Field(min_length=1, max_length=templates.NAME_CHARS)
    shared: bool = False


class TemplatePatch(Body):
    name: str | None = Field(default=None, min_length=1, max_length=templates.NAME_CHARS)
    shared: bool | None = None


class TemplateUse(Body):
    title: str | None = Field(default=None, min_length=1, max_length=documents.TITLE_CHARS)
    timezone: str = Field(default="UTC", max_length=64)


def limit_changes(ctx: Ctx) -> None:
    ctx.state.limiter.hit(f"agent-changes:{ctx.user_id}", CHANGES_AN_HOUR, 3600,
                          "You have made a lot of changes this hour. Try again a little later.")  # fmt: skip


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


@router.get("/export")
def export_now(ctx: WsCtx, kind: Literal["executive_brief", "board_deck", "risk_register", "risk_heatmap"], format: Format,
               timezone: Annotated[str, Query(max_length=64)] = "UTC") -> Response:  # fmt: skip
    """The Export menu of the Risk manager and Executive screens: today's data as a file, kept nowhere."""
    limit_downloads(ctx)
    with ctx.tx() as conn:
        data = documents.for_export(conn, ctx, kind, timezone=timezone)
        if format in render.formats(data):
            conn.execute(
                "INSERT INTO biz.audit_log (workspace_id, actor_type, actor_user_id, action, target_type, target_id, details)"
                " VALUES (%s, 'user', %s, 'agent.exported', 'workspace', %s, %s)",
                (ctx.workspace_id, ctx.user_id, str(ctx.workspace_id), Jsonb({"kind": kind, "format": format})),
            )
    return file_response(data, format)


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


def _opened(ctx: Ctx, document_id: UUID, version: int | None = None) -> dict:
    with ctx.tx() as conn:
        out, data = documents.detail(conn, document_id, version)
    return out | documents.opened(data)


@router.get("/documents/{document_id}")
def get_document(document_id: UUID, ctx: WsCtx, version: Annotated[int | None, Query(ge=1)] = None) -> dict:
    return _opened(ctx, document_id, version)


@router.post("/documents/{document_id}/changes")
def change_document(document_id: UUID, body: DocumentChanges, ctx: WsCtx) -> dict:
    limit_changes(ctx)
    with ctx.tx() as conn:
        _, done, not_done = documents.change(conn, ctx, document_id, [c.model_dump(exclude_none=True) for c in body.changes])
    return _opened(ctx, document_id) | {"done": done, "not_done": not_done}


@router.post("/documents/{document_id}/restore")
def restore_document(document_id: UUID, body: DocumentRestore, ctx: WsCtx) -> dict:
    limit_changes(ctx)
    with ctx.tx() as conn:
        _, said = documents.restore(conn, ctx, document_id, body.version)
    return _opened(ctx, document_id) | {"done": [said], "not_done": []}


@router.get("/documents/{document_id}/preview")
def preview_document(document_id: UUID, ctx: WsCtx, version: Annotated[int | None, Query(ge=1)] = None) -> Response:
    """To look at, not to keep: it does not count as a download."""
    ctx.state.limiter.hit(f"agent-previews:{ctx.user_id}", PREVIEWS_AN_HOUR, 3600,
                          "You have looked at a lot of documents this hour. Try again a little later.")  # fmt: skip
    with ctx.tx() as conn:
        found = documents.load(conn, document_id, version)
    if found is None:
        raise not_found("document not found")
    return file_response(found[1], "pdf")


@router.get("/look")
def get_look(ctx: WsCtx) -> dict:
    with ctx.tx() as conn:
        can_edit = ROLE_RANK[ctx.role] >= ROLE_RANK["admin"] and ctx.portal_role != "executive"
        return look.as_json(conn, ctx.workspace_id, can_edit=can_edit)


@router.put("/look")
def set_look(body: LookInput, ctx: WsCtx) -> dict:
    if not body.model_fields_set:
        raise invalid([{"field": "", "message": "give a name, a colour or a logo"}])
    ctx.state.limiter.hit(f"agent-look:{ctx.user_id}", LOOKS_AN_HOUR, 3600, "You have changed the look a lot. Try again later.")
    with ctx.tx("admin"):
        pass  # refused before the picture is opened
    given = {key: getattr(body, key) for key in body.model_fields_set}
    if given.get("logo"):
        given["logo"] = look.picture(given["logo"])  # decoded and drawn again with no transaction open
    with ctx.tx("admin") as conn:
        look.save(conn, ctx, **given)
        _log_look(conn, ctx, sorted(given))
        return look.as_json(conn, ctx.workspace_id, can_edit=True)


@router.delete("/look", status_code=204)
def remove_look(ctx: WsCtx) -> Response:
    with ctx.tx("admin") as conn:
        look.remove(conn, ctx)
        _log_look(conn, ctx, ["removed"])
    return Response(status_code=204)


def _log_look(conn, ctx: Ctx, changed: list[str]) -> None:
    conn.execute(
        "INSERT INTO biz.audit_log (workspace_id, actor_type, actor_user_id, action, target_type, target_id, details)"
        " VALUES (%s, 'user', %s, 'agent.look_changed', 'workspace', %s, %s)",
        (ctx.workspace_id, ctx.user_id, str(ctx.workspace_id), Jsonb({"changed": changed})),
    )


@router.get("/templates")
def list_templates(ctx: WsCtx) -> dict:
    with ctx.tx() as conn:
        return {"items": templates.listing(conn, ctx)}


@router.post("/templates", status_code=201)
def create_template(body: TemplateInput, ctx: WsCtx) -> dict:
    limit_made(ctx)
    with ctx.tx() as conn:
        return templates.save(conn, ctx, body.document_id, body.name, shared=body.shared)


@router.patch("/templates/{template_id}")
def update_template(template_id: str, body: TemplatePatch, ctx: WsCtx) -> dict:
    if not body.model_fields_set:
        raise invalid([{"field": "", "message": "give a name or whether to share it"}])
    with ctx.tx() as conn:
        return templates.update(conn, ctx, template_id, name=body.name, shared=body.shared)


@router.delete("/templates/{template_id}", status_code=204)
def delete_template(template_id: str, ctx: WsCtx) -> Response:
    with ctx.tx() as conn:
        templates.delete(conn, ctx, template_id)
    return Response(status_code=204)


@router.post("/templates/{template_id}/document", status_code=201)
def use_template(template_id: str, body: TemplateUse, ctx: WsCtx) -> dict:
    limit_made(ctx)
    with ctx.tx() as conn:
        data = templates.prepare(conn, ctx, template_id, title=body.title, timezone=body.timezone)
        return documents.store(conn, ctx, data, origin="form")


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
