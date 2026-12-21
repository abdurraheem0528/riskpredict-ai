"""Preview Everything sidecar. The user's business objective is data, never an action instruction."""

from datetime import UTC, datetime
from uuid import UUID

import psycopg
from fastapi import APIRouter, Response
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator

from api.agent_brief import build, scenario_catalog
from api.context import WsCtx
from api.core.errors import Problem

router = APIRouter(prefix="/v1/agent/everything", tags=["Agent Everything preview"])


class PlanRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    objective: str = Field(min_length=1, max_length=600)
    risk_id: UUID | None = None
    baseline_at: AwareDatetime | None = None
    scenario_catalog_id: str | None = Field(default=None, pattern=r"^[a-z_]{1,40}$")

    @field_validator("objective")
    @classmethod
    def safe_text(cls, value):
        if "\x00" in value:
            raise ValueError("Invalid text.")
        return value

    @field_validator("baseline_at")
    @classmethod
    def past_date(cls, value):
        if value is not None and (value.year < 2000 or value > datetime.now(UTC)):
            raise ValueError("Choose a past comparison time.")
        return value


@router.get("/scenario-catalog")
def read_scenario_choices(ctx: WsCtx, response: Response):
    response.headers["Cache-Control"] = "private, no-store"
    with ctx.tx():
        return {"items": scenario_catalog(), "executes_action": False}


@router.post("/plan")
def preview_plan(body: PlanRequest, ctx: WsCtx, response: Response):
    # POST has an objective but no side effects and never invokes the normal Agent tool dispatcher.
    response.headers["Cache-Control"] = "private, no-store"
    try:
        with ctx.tx() as conn:
            conn.execute("SET LOCAL transaction_read_only = on")
            conn.execute("SET LOCAL statement_timeout = '5s'")
            return build(conn, ctx.workspace_id, **body.model_dump())
    except psycopg.errors.QueryCanceled:
        raise Problem(503, "internal", "Workspace evidence took too long to load. Try again.") from None
