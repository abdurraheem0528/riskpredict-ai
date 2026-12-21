"""The Agent: documents, scheduled reports and watches, attachments, memory and channels (docs/agent.md)."""

from __future__ import annotations

from dataclasses import dataclass
from uuid import UUID


@dataclass(frozen=True)
class Who:
    """A person in a workspace, where there is no request (the worker). A request's ``Ctx`` has the same two."""

    workspace_id: UUID
    user_id: UUID
