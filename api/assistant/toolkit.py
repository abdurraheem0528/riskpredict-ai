"""What the assistant's tool modules share (``tools``, ``feedtools``, ``api/agent/tools.py``)."""

from __future__ import annotations

import json

from pydantic import BaseModel, ConfigDict

MAX_RESULT_CHARS = 4800  # ~1,200 tokens


class ToolError(Exception):
    """A message for the model (safe: no row contents)."""


class _Args(BaseModel):
    model_config = ConfigDict(extra="ignore")


def fit(result: dict) -> dict:
    """Trim the longest list until the JSON is within ``MAX_RESULT_CHARS``."""
    while len(json.dumps(result, separators=(",", ":"))) > MAX_RESULT_CHARS:
        lists = [(k, v) for k, v in result.items() if isinstance(v, list) and v]
        if not lists:
            break
        k, v = max(lists, key=lambda kv: len(json.dumps(kv[1])))
        result[k] = v[:-1]
        result["trimmed"] = True
    return result
