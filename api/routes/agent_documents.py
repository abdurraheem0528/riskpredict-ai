"""Private Agent file and Make endpoints; register only in the preview app."""

from typing import Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Query, Request, Response
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field
from starlette.concurrency import run_in_threadpool

from api.agent_documents import blob, reader, render
from api.agent_documents.questions import find_evidence
from api.agent_documents.snapshot import capture
from api.context import WsCtx, audit
from api.core.errors import Problem, conflict, not_found

router = APIRouter(prefix="/v1/agent", tags=["Agent documents"])
FILE_META = "id,chat_id,filename,mime,size_bytes,created_at,expires_at"


class NewArtifact(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    kind: Literal[
        "executive_brief",
        "supplier_report",
        "compliance_report",
        "board_slides",
        "risk_register",
        "scenario_comparison",
        "supplier_comparison",
        "financial_exposure",
        "mitigation_plan",
        "continuity_plan",
        "incident_playbook",
        "supplier_draft",
        "risk_heatmap",
        "dashboard",
    ]
    title: str | None = Field(default=None, min_length=1, max_length=120)
    note: str = Field(default="", max_length=1000)
    file_id: UUID | None = None


class Revision(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    base_version: int = Field(ge=1, le=25)
    title: str = Field(min_length=1, max_length=120)
    note: str = Field(default="", max_length=1000)


def lock(conn, ctx):
    # Serialize quota checks and immutable-version appends without granting UPDATE.
    conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,7843))", (f"{ctx.workspace_id}/{ctx.user_id}",))


def authorize(ctx, op, limit):
    with ctx.tx():
        pass
    ctx.state.limiter.hit(f"agent-document:{ctx.workspace_id}:{ctx.user_id}:{op}", limit, 3600)


def check_files(conn, ctx, size):
    lock(conn, ctx)
    # Lifecycle on the Blob container removes unreadable, expired private objects.
    conn.execute(
        "DELETE FROM biz.agent_files WHERE workspace_id=%s AND user_id=%s AND expires_at<=now()",
        (ctx.workspace_id, ctx.user_id),
    )
    used = conn.execute(
        "SELECT count(*) n,coalesce(sum(size_bytes),0) b FROM biz.agent_files WHERE workspace_id=%s AND user_id=%s",
        (ctx.workspace_id, ctx.user_id),
    ).fetchone()
    if used["n"] >= 16 or used["b"] + size > 16 * 1024 * 1024:
        raise Problem(
            429, "file_quota", "Private attachment allowance reached. Delete an attachment or wait for expiry."
        )


def persist_upload(ctx, filename, ext, chat, data):
    with ctx.tx() as conn:
        if (
            chat
            and not conn.execute(
                "SELECT id FROM biz.chats WHERE workspace_id=biz.current_workspace_id() AND user_id=biz.current_user_id() AND id=%s",
                (chat,),
            ).fetchone()
        ):
            raise not_found("Chat not found.")
        check_files(conn, ctx, len(data))
    bs = blob.store()
    evidence = reader.extract(ext, data)
    ident = uuid4()
    key = blob.object_name(ctx.workspace_id, ctx.user_id, ident)
    bs.put(key, data)
    try:
        with ctx.tx() as conn:
            check_files(conn, ctx, len(data))
            if (
                chat
                and not conn.execute(
                    "SELECT id FROM biz.chats WHERE workspace_id=biz.current_workspace_id() AND user_id=biz.current_user_id() AND id=%s",
                    (chat,),
                ).fetchone()
            ):
                raise not_found("Chat not found.")
            row = conn.execute(
                f"""INSERT INTO biz.agent_files(id,workspace_id,user_id,chat_id,filename,mime,size_bytes,evidence)
              VALUES(%s,%s,%s,%s,%s,%s,%s,%s) RETURNING {FILE_META},evidence""",
                (ident, ctx.workspace_id, ctx.user_id, chat, filename, reader.TYPES[ext], len(data), Jsonb(evidence)),
            ).fetchone()
            audit(
                conn,
                ctx.workspace_id,
                ctx.user_id,
                "agent_file.created",
                "agent_file",
                str(ident),
                {"bytes": len(data)},
            )
            return row
    except Exception:
        try:
            bs.delete(key)
        except Problem:
            pass  # A private lifecycle rule bounds the orphan's retention.
        raise


@router.post("/files", status_code=201)
async def upload(
    ctx: WsCtx, request: Request, filename: str = Query(min_length=3, max_length=120), chat_id: UUID | None = None
):
    ext = reader.validate_name(filename, request.headers.get("content-type", ""))
    await run_in_threadpool(authorize, ctx, "upload", 24)
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > reader.LIMIT:
            raise Problem(413, "document_size", "Files must be at most 4 MiB.")
        body.extend(chunk)
    if not body:
        raise Problem(400, "empty_document", "Choose a nonempty file.")
    return await run_in_threadpool(persist_upload, ctx, filename, ext, chat_id, bytes(body))


@router.get("/files")
def files(ctx: WsCtx, chat_id: UUID | None = None):
    with ctx.tx() as conn:
        return {
            "files": conn.execute(
                f"SELECT {FILE_META} FROM biz.agent_files WHERE workspace_id=biz.current_workspace_id() AND user_id=biz.current_user_id() AND expires_at>now() AND (%s::uuid IS NULL OR chat_id=%s) ORDER BY created_at DESC LIMIT 16",
                (chat_id, chat_id),
            ).fetchall()
        }


@router.get("/files/{file_id}")
def file_details(ctx: WsCtx, file_id: UUID):
    with ctx.tx() as conn:
        row = conn.execute(
            f"SELECT {FILE_META},evidence FROM biz.agent_files WHERE workspace_id=biz.current_workspace_id() AND user_id=biz.current_user_id() AND id=%s AND expires_at>now()",
            (file_id,),
        ).fetchone()
        if not row:
            raise not_found("Attachment not found.")
        return row


class FileQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    question: str = Field(min_length=3, max_length=500)
    supplier_name: str | None = Field(default=None, min_length=2, max_length=160)


@router.post("/files/{file_id}/analyze")
def analyze_file(ctx: WsCtx, file_id: UUID, body: FileQuestion):
    authorize(ctx, "query-file", 90)
    with ctx.tx() as conn:
        row = conn.execute(
            """SELECT filename,evidence FROM biz.agent_files WHERE workspace_id=biz.current_workspace_id()
          AND user_id=biz.current_user_id() AND id=%s AND expires_at>now()""",
            (file_id,),
        ).fetchone()
        if not row:
            raise not_found("Attachment not found.")
        answer = find_evidence(row["evidence"], body.question)
        answer.update(file_id=file_id, filename=row["filename"])
        if body.supplier_name:
            matches = conn.execute(
                """SELECT id,name,source_id,source_row_number,countries,annual_spend,spend_currency
                FROM biz.entities WHERE workspace_id=biz.current_workspace_id() AND kind='supplier'
                AND lower(name)=lower(%s) ORDER BY id LIMIT 2""",
                (body.supplier_name,),
            ).fetchall()
            answer["supplier_record"] = matches[0] if len(matches) == 1 else None
            answer["supplier_match"] = "exact" if len(matches) == 1 else ("ambiguous" if matches else "not_found")
        return answer


@router.delete("/files/{file_id}", status_code=204)
def delete_file(ctx: WsCtx, file_id: UUID):
    with ctx.tx() as conn:
        row = conn.execute(
            "SELECT id FROM biz.agent_files WHERE workspace_id=biz.current_workspace_id() AND user_id=biz.current_user_id() AND id=%s",
            (file_id,),
        ).fetchone()
        if not row:
            raise not_found("Attachment not found.")
    blob.store().delete(blob.object_name(ctx.workspace_id, ctx.user_id, file_id))
    with ctx.tx() as conn:
        conn.execute(
            "DELETE FROM biz.agent_files WHERE workspace_id=biz.current_workspace_id() AND user_id=biz.current_user_id() AND id=%s",
            (file_id,),
        )
        audit(conn, ctx.workspace_id, ctx.user_id, "agent_file.deleted", "agent_file", str(file_id))
    return Response(status_code=204)


def write_version(conn, ctx, ident, number, snapshot):
    conn.execute(
        "INSERT INTO biz.agent_artifact_versions(artifact_id,workspace_id,user_id,version,snapshot) VALUES (%s,%s,%s,%s,%s)",
        (ident, ctx.workspace_id, ctx.user_id, number, Jsonb(snapshot)),
    )
    audit(
        conn, ctx.workspace_id, ctx.user_id, "agent_artifact.version", "agent_artifact", str(ident), {"version": number}
    )
    return {
        "id": ident,
        "version": number,
        "snapshot": snapshot,
        "formats": [f for f in render.MIME if f != "png" or snapshot["kind"] == "risk_heatmap"],
    }


@router.post("/artifacts", status_code=201)
def create(ctx: WsCtx, body: NewArtifact):
    authorize(ctx, "new-artifact", 30)
    with ctx.tx() as conn:
        lock(conn, ctx)
        if (
            conn.execute(
                "SELECT count(*) n FROM biz.agent_artifacts WHERE workspace_id=biz.current_workspace_id() AND user_id=biz.current_user_id()"
            ).fetchone()["n"]
            >= 100
        ):
            raise Problem(429, "artifact_quota", "Your 100-artifact preview limit has been reached.")
        snap = capture(conn, ctx.workspace_id, body.kind, body.title, body.note, body.file_id)
        ident = uuid4()
        conn.execute(
            "INSERT INTO biz.agent_artifacts(id,workspace_id,user_id) VALUES(%s,%s,%s)",
            (ident, ctx.workspace_id, ctx.user_id),
        )
        return write_version(conn, ctx, ident, 1, snap)


@router.get("/artifacts")
def artifacts(ctx: WsCtx):
    with ctx.tx() as conn:
        return {
            "artifacts": conn.execute("""SELECT DISTINCT ON (artifact_id) artifact_id AS id,version,created_at,
          snapshot->>'title' AS title,snapshot->>'kind' AS kind FROM biz.agent_artifact_versions WHERE workspace_id=biz.current_workspace_id() AND user_id=biz.current_user_id()
          ORDER BY artifact_id,version DESC""").fetchall()
        }


@router.get("/artifacts/{ident}")
def artifact(ctx: WsCtx, ident: UUID):
    with ctx.tx() as conn:
        rows = conn.execute(
            "SELECT version,created_at FROM biz.agent_artifact_versions WHERE workspace_id=biz.current_workspace_id() AND user_id=biz.current_user_id() AND artifact_id=%s ORDER BY version DESC",
            (ident,),
        ).fetchall()
        if not rows:
            raise not_found("Artifact not found.")
        current = conn.execute(
            "SELECT snapshot FROM biz.agent_artifact_versions WHERE workspace_id=biz.current_workspace_id() AND user_id=biz.current_user_id() AND artifact_id=%s AND version=%s",
            (ident, rows[0]["version"]),
        ).fetchone()
        return {
            "id": ident,
            "version": rows[0]["version"],
            "versions": rows,
            "snapshot": current["snapshot"],
            "formats": [f for f in render.MIME if f != "png" or current["snapshot"]["kind"] == "risk_heatmap"],
        }


@router.post("/artifacts/{ident}/versions", status_code=201)
def revise(ctx: WsCtx, ident: UUID, body: Revision):
    authorize(ctx, "edit-artifact", 60)
    with ctx.tx() as conn:
        lock(conn, ctx)
        row = conn.execute(
            "SELECT version,snapshot FROM biz.agent_artifact_versions WHERE workspace_id=biz.current_workspace_id() AND user_id=biz.current_user_id() AND artifact_id=%s ORDER BY version DESC LIMIT 1",
            (ident,),
        ).fetchone()
        if not row:
            raise not_found("Artifact not found.")
        if row["version"] != body.base_version:
            raise conflict("A newer version exists. Reload before editing.")
        if row["version"] >= 25:
            raise conflict("This artifact already has 25 versions.")
        snap = {**row["snapshot"], "title": body.title, "note": body.note}
        return write_version(conn, ctx, ident, row["version"] + 1, snap)


@router.get("/artifacts/{ident}/versions/{number}/download")
def download(
    ctx: WsCtx, ident: UUID, number: int, format: Literal["pdf", "docx", "pptx", "xlsx", "csv", "png"] = "pdf"
):
    authorize(ctx, "download", 120)
    with ctx.tx() as conn:
        row = conn.execute(
            "SELECT snapshot FROM biz.agent_artifact_versions WHERE workspace_id=biz.current_workspace_id() AND user_id=biz.current_user_id() AND artifact_id=%s AND version=%s",
            (ident, number),
        ).fetchone()
        if not row:
            raise not_found("Artifact version not found.")
    if format == "png" and row["snapshot"]["kind"] != "risk_heatmap":
        raise Problem(422, "unsupported_export", "PNG export is available for risk heatmaps.")
    data = render.render(row["snapshot"], format)
    return Response(
        data,
        media_type=render.MIME[format],
        headers={
            "Content-Disposition": f'attachment; filename="riskpredict-{ident}-v{number}.{format}"',
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )
