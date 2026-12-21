"""Short, deliberate speech gestures only; never sends a transcript into the assistant."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, ConfigDict
from starlette.concurrency import run_in_threadpool

from api.agent_voice import azure
from api.context import WsCtx
from api.core.errors import Problem, not_found

router = APIRouter(prefix="/v1/agent/voice", tags=["Agent voice"])
Language = Literal["en-US", "en-GB", "ur-PK"]


class Narrate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    chat_id: UUID
    message_id: UUID
    language: Language = "en-US"
    consent: Literal[True]


def preflight(ctx):
    with ctx.tx("viewer"):
        pass
    if not azure.config():
        raise azure.unavailable()


def meter(ctx, name):
    # Counting requests, never audio, transcript text, filenames or chat content.
    ctx.state.limiter.hit(
        f"agent-voice:{ctx.workspace_id}:{ctx.user_id}:{name}", 12, 3600, "Speech allowance reached for this hour."
    )
    ctx.state.limiter.hit(f"agent-voice:preview-total:{name}", 40, 86400, "Preview's daily speech allowance reached.")


@router.get("")
def info(ctx: WsCtx, response: Response):
    with ctx.tx("viewer"):
        pass
    response.headers["Cache-Control"] = "private, no-store"
    return {
        "configured": bool(azure.config()),
        "modes": ["dictation", "read_aloud"],
        "continuous_voice": False,
        "max_clip_seconds": azure.SECONDS,
        "max_read_chars": azure.MAX_CHARS,
        "languages": list(azure.LANG),
    }


@router.post("/transcribe")
async def dictate(
    ctx: WsCtx, request: Request, response: Response, consent: bool = False, language: Language = "en-US"
):
    if not consent:
        raise Problem(400, "speech_consent", "Start dictation explicitly to send this clip to Azure Speech.")
    await run_in_threadpool(preflight, ctx)
    if request.headers.get("content-type", "").split(";")[0].strip().lower() != "audio/wav":
        raise Problem(415, "unsupported_voice_clip", "Use a mono 16 kHz PCM WAV recording.")
    buf = bytearray()
    async for part in request.stream():
        if len(buf) + len(part) > azure.MAX_WAV:
            raise Problem(413, "voice_size", "Keep the clip within 25 seconds.")
        buf.extend(part)
    wav = await run_in_threadpool(azure.validated_wav, bytes(buf))

    def process():
        # Membership is rechecked after streaming the upload, before crossing the provider boundary.
        preflight(ctx)
        meter(ctx, "dictate")
        speech = azure.provider()
        try:
            return speech.transcribe(wav, language)
        finally:
            speech.client.close()

    response.headers["Cache-Control"] = "private, no-store"
    return await run_in_threadpool(process)


@router.post("/read-aloud")
def narrate(ctx: WsCtx, body: Narrate):
    preflight(ctx)
    # Caller supplies IDs only. A pasted/copied or another user's private message never resolves.
    with ctx.tx("viewer") as conn:
        row = conn.execute(
            """SELECT m.text FROM biz.chat_messages m JOIN biz.chats c
          ON c.workspace_id=m.workspace_id AND c.id=m.chat_id WHERE c.workspace_id=biz.current_workspace_id()
          AND c.user_id=biz.current_user_id() AND c.id=%s AND m.id=%s AND m.role='assistant'""",
            (body.chat_id, body.message_id),
        ).fetchone()
        if not row:
            raise not_found("Assistant message not found.")
    text = row["text"].strip()
    if not text:
        raise Problem(422, "speech_empty", "This message has no text to read.")
    if len(text) > azure.MAX_CHARS:
        raise Problem(422, "speech_too_long", "This preview reads assistant messages up to 800 characters.")
    meter(ctx, "narrate")
    speech = azure.provider()
    try:
        data = speech.speak(text, body.language)
    finally:
        speech.client.close()
    return Response(
        data,
        media_type="audio/mpeg",
        headers={
            "Content-Disposition": "inline",
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )
