"""Helpers for the tests of scheduled reports, watches and the Agent's opening (test data only)."""

from __future__ import annotations

from pathlib import Path
from uuid import UUID

from apiservice_helpers import hdr, sign_up

from api.agent import Who

TASKS = "/v1/agent/tasks"
KARACHI = "Asia/Karachi"
MONDAY = {"document": "executive_brief", "cadence": "weekly", "time": "09:00", "timezone": KARACHI, "weekday": 0}


def matches(name: str, value) -> None:
    """``value`` is the contract's schema ``name`` (where PyYAML and jsonschema are installed)."""
    try:
        import yaml
        from jsonschema import Draft202012Validator, FormatChecker
    except ImportError:
        return
    if not hasattr(matches, "spec"):
        matches.spec = yaml.safe_load((Path(__file__).parents[2] / "docs/contracts/openapi.yaml").read_text())
    schema = {"$ref": f"#/components/schemas/{name}", "components": matches.spec["components"]}
    errors = [f"{'/'.join(map(str, e.path))}: {e.message}" for e in
              Draft202012Validator(schema, format_checker=FormatChecker()).iter_errors(value)]  # fmt: skip
    assert not errors, errors


def person(auth: dict) -> Who:
    return Who(UUID(auth["workspace_id"]), UUID(auth["user"]["id"]))


def join(client, db, auth: dict, role: str = "viewer", portal: str = "risk_manager") -> dict:
    """Another member of the same workspace."""
    other = sign_up(client, workspace="Elsewhere")
    db.execute("INSERT INTO biz.memberships (workspace_id, user_id, role, portal_role) VALUES (%s, %s, %s, %s)",
               (auth["workspace_id"], other["user"]["id"], role, portal))  # fmt: skip
    return {**other, "workspace_id": auth["workspace_id"]}


def set_score(db, entity: UUID, score: float) -> None:
    """Every risk of this entity at this score, as a re-scoring would leave it."""
    db.execute("UPDATE biz.risks SET likelihood = %s, impact = 1 WHERE entity_id = %s", (score / 100, entity))


def make(client, auth: dict, **body) -> dict:
    r = client.post(TASKS, json=body, headers=hdr(auth))
    assert r.status_code == 201, r.text
    matches("AgentTask", r.json())
    return r.json()


def tasks_of(client, auth: dict) -> dict:
    r = client.get(TASKS, headers=hdr(auth))
    assert r.status_code == 200, r.text
    matches("AgentTaskList", r.json())
    return r.json()


def results_of(client, auth: dict, task_id: str) -> list[dict]:
    r = client.get(f"{TASKS}/{task_id}", headers=hdr(auth))
    assert r.status_code == 200, r.text
    matches("AgentTaskDetail", r.json())
    return r.json()["results"]


def overdue(db, task_id: str, ago: str = "5 minutes") -> None:
    """Its next run was a while ago and nothing ran it."""
    db.execute("UPDATE biz.agent_tasks SET next_run_at = date_trunc('minute', now() - %s::interval) WHERE id = %s", (ago, task_id))
