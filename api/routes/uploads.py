"""Uploaded files as a source (migration 080; contracts README "Uploads").

* ``POST /v1/uploads/spreadsheet``: a CSV or ``.xlsx`` file as the raw request body. Its rows
  are stored and it becomes a source like a picked sheet: a mapping is suggested and the
  person confirms it.
* ``POST /v1/uploads/documents/read``: up to 3 page images of one invoice or purchase order
  file; the vision model says what the documents on them are. Nothing is stored.
* ``POST /v1/uploads/documents``: the documents as the person checked them. They become one
  row per supplier, stored, and a source.

Every upload sits under the workspace's one ``upload`` connection, made on first use. The
raw body is read without a form parser, so no multipart package is needed.
"""

from __future__ import annotations

import logging
from datetime import date
from typing import Annotated
from uuid import UUID

import psycopg
from fastapi import APIRouter, Body, Query
from psycopg.types.json import Jsonb
from pydantic import BaseModel, Field

from api.context import WsCtx, audit
from api.core import providers, uploads
from api.core import serialize as ser
from api.core.errors import invalid
from api.routes.sources import SAMPLE_ROWS, _source, _suggest_now

log = logging.getLogger("riskpredict.uploads")
router = APIRouter(tags=["uploads"])

UPLOAD_NAME = "Uploaded files"
READS_PER_MINUTE = 20
READS_PER_DAY = 300


def _upload_connection(conn, ctx) -> UUID:
    conn.execute(
        "INSERT INTO biz.connections (workspace_id, provider, display_name, status, created_by)"
        " VALUES (%s, 'upload', %s, 'active', %s) ON CONFLICT (workspace_id) WHERE provider = 'upload' DO NOTHING",
        (ctx.workspace_id, UPLOAD_NAME, ctx.user_id),
    )
    return conn.execute("SELECT id FROM biz.connections WHERE provider = 'upload'").fetchone()["id"]


def _store(ctx, method: str, name: str, files: list[dict], grid: list[list[str]], model: str | None = None) -> dict:
    """Store the grid, add it as a source, suggest a mapping; the source as the API shows it."""
    table = providers.grid_table(grid, 1, SAMPLE_ROWS, name, None)
    with ctx.tx("editor") as conn:
        conn_id = _upload_connection(conn, ctx)
        up = conn.execute(
            "INSERT INTO biz.uploads (workspace_id, connection_id, method, name, files, grid, model, created_by)"
            " VALUES (%s, %s, %s, %s, %s, %s, %s, %s) RETURNING id",
            (ctx.workspace_id, conn_id, method, name, Jsonb(files), Jsonb(grid), model, ctx.user_id),
        ).fetchone()
        try:
            with conn.transaction():
                row = conn.execute(
                    "INSERT INTO biz.sources (workspace_id, connection_id, kind, external_id, name, header_row, columns,"
                    " row_count, created_by) VALUES (%s, %s, 'upload', %s, %s, 1, %s, %s, %s) RETURNING id",
                    (ctx.workspace_id, conn_id, str(up["id"]), name, Jsonb(table.columns), len(grid) - 1, ctx.user_id),
                ).fetchone()  # fmt: skip
        except psycopg.errors.UniqueViolation:  # a fresh uuid each time: not expected
            raise invalid([{"field": "", "message": "try the upload again"}]) from None
        audit(conn, ctx.workspace_id, ctx.user_id, "source.created", "source", str(row["id"]),
              {"upload": method, "rows": len(grid) - 1})  # fmt: skip
    _suggest_now(ctx.state, ctx.workspace_id, row["id"])
    with ctx.tx() as conn:
        return ser.source(_source(conn, row["id"]))


def _display_name(file_name: str) -> str:
    base = file_name.strip().rsplit("/", 1)[-1].rsplit("\\", 1)[-1]
    stem = base.rsplit(".", 1)[0] if "." in base else base
    return (stem or "Uploaded file")[:300]


@router.post("/v1/uploads/spreadsheet", status_code=201)
def upload_spreadsheet(
    ctx: WsCtx,
    file: Annotated[bytes, Body(media_type="application/octet-stream")],
    file_name: Annotated[str, Query(min_length=1, max_length=200)],
) -> dict:
    with ctx.tx("editor"):
        pass  # the role is checked before the file is read
    grid = uploads.read_spreadsheet(file, file_name)
    return _store(ctx, "spreadsheet", _display_name(file_name), [{"name": file_name[:200], "bytes": len(file)}], grid)


class PageIn(BaseModel):
    file_name: str = Field(min_length=1, max_length=200)
    image: str = Field(min_length=30, max_length=2_100_000)


class ReadDocuments(BaseModel):
    pages: list[PageIn] = Field(min_length=1, max_length=uploads.MAX_PAGES_PER_READ)


@router.post("/v1/uploads/documents/read")
def read_documents(body: ReadDocuments, ctx: WsCtx) -> dict:
    with ctx.tx("editor") as conn:
        ws = conn.execute("SELECT name FROM biz.workspaces WHERE id = %s", (ctx.workspace_id,)).fetchone()
    limiter = ctx.state.limiter
    limiter.hit(f"upload-read-min:{ctx.workspace_id}", READS_PER_MINUTE, 60, "too many pages at once; wait a minute")
    limiter.hit(f"upload-read-day:{ctx.workspace_id}", READS_PER_DAY, 86400, "today's document reads are used up")
    pages = [uploads.Page(p.file_name, p.image) for p in body.pages]
    docs, model = uploads.read_documents(ctx.settings, pages, ws["name"] if ws else "")
    return {"documents": docs, "model": model}


class DocumentIn(BaseModel):
    file_name: str = Field(default="", max_length=200)
    type: str = Field(default="other", pattern="^(invoice|purchase_order|other)$")
    number: str = Field(default="", max_length=60)
    supplier: str = Field(default="", max_length=200)
    supplier_country: str = Field(default="", max_length=80)
    supplier_city: str = Field(default="", max_length=80)
    issue_date: str = Field(default="", max_length=10)
    delivery_date: str = Field(default="", max_length=10)
    items: str = Field(default="", max_length=160)
    total: float | None = Field(default=None, ge=0, lt=1e13)
    currency: str = Field(default="", max_length=3)


class FileIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    pages: int = Field(default=1, ge=1, le=500)


class SaveDocuments(BaseModel):
    name: str = Field(min_length=1, max_length=300)
    files: list[FileIn] = Field(default_factory=list, max_length=uploads.MAX_DOCUMENTS)
    documents: list[DocumentIn] = Field(min_length=1, max_length=uploads.MAX_DOCUMENTS)
    model: str | None = Field(default=None, max_length=100)


@router.post("/v1/uploads/documents", status_code=201)
def save_documents(body: SaveDocuments, ctx: WsCtx) -> dict:
    docs = [uploads.clean_document(d.model_dump(), d.file_name) for d in body.documents]
    errors = [{"field": f"/documents/{i}/supplier", "message": "name the supplier"} for i, d in enumerate(docs)
              if not d["supplier"]]  # fmt: skip
    if errors:
        raise invalid(errors, "every document needs its supplier")
    grid = uploads.documents_grid(docs, date.today())
    files = [f.model_dump() for f in body.files]
    return _store(ctx, "documents", body.name.strip()[:300] or "Invoices and orders", files, grid, body.model)
