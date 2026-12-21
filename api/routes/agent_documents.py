"""The Agent's documents endpoints (docs/agent.md, openapi.yaml tag ``agent``)."""

from __future__ import annotations

from fastapi import APIRouter

router = APIRouter(prefix="/v1/agent", tags=["agent"])
