"""Read-only preview research endpoint. Register this router on the preview application."""
from typing import Literal
from uuid import UUID

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field, field_validator

from api.assistant import investigations
from api.context import WsCtx
from api.core import groq
from api.assistant.turn import TurnResult
from api.core.errors import not_found
from api.routes.assistant import save_turn, unavailable

router = APIRouter(tags=["assistant"])
Specialty = Literal["supply_chain", "financial", "compliance", "geopolitical", "research", "cyber"]


class Investigation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    question: str = Field(min_length=1, max_length=800)
    specialties: list[Specialty] | None = Field(default=None, min_length=1, max_length=3)

    @field_validator("question")
    @classmethod
    def strip_question(cls, value):
        if not value.strip():
            raise ValueError("a question is required")
        return value.strip()


@router.post("/v1/assistant/investigations")
def research(body: Investigation, ctx: WsCtx):
    try:
        return investigations.investigate(ctx, body.question, body.specialties)
    except groq.GroqUnavailable as e:
        raise unavailable(e) from None

class InvestigationMessage(Investigation):
    chat_id: UUID | None = None


@router.post("/v1/assistant/investigations/messages", status_code=201)
def research_message(body: InvestigationMessage, ctx: WsCtx):
    if body.chat_id is not None:
        with ctx.tx() as conn:
            if not conn.execute("SELECT id FROM biz.chats WHERE id = %s", (body.chat_id,)).fetchone():
                raise not_found("chat not found")
    report = research(body, ctx)
    # The model selected references; the server wrote the summary and created the card.
    result = TurnResult(text=report["summary"], cards=[{"kind": "investigation", "report": report}],
                        focus=None, suggestions=[], source="template", model=ctx.settings.azure_openai_chat_model)
    return save_turn(ctx, body.question, body.chat_id, result)
