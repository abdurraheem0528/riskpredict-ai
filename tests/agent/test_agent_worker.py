"""The Agent's part of the worker (``python -m worker --once``): due reports, watches and unsent files."""

from __future__ import annotations

import importlib.metadata as metadata
import json
import logging
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

pytest.importorskip("fastapi")

from agent_tasks_world import (  # noqa: E402
    KARACHI,
    MONDAY,
    TASKS,
    join,
    make,
    overdue,
    person,
    results_of,
    set_score,
    tasks_of,
)
from apiservice_fixtures import *  # noqa: E402,F403
from apiservice_helpers import hdr, sign_up  # noqa: E402
from assistant_world import add_atlas, add_feed_rows  # noqa: E402

from api.agent import tasks  # noqa: E402
from worker.main import Worker  # noqa: E402
from worker.passes import Budget  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
DAILY = {"document": "risk_register", "cadence": "daily", "time": "09:00", "timezone": KARACHI}


def test_a_worker_run_makes_the_due_report_and_checks_the_watch(client, owner_db, settings, fake_http, caplog):
    """The feeds bring news, the engine scores it, and the same run tells the person."""
    me = sign_up(client, workspace="Atlas")
    formosa = add_atlas(owner_db, me["workspace_id"])["Formosa Microcircuits"]
    report = make(client, me, report=MONDAY)
    watch = make(client, me, watch={"target": "supplier", "target_id": str(formosa), "threshold": 1})
    assert watch["watch"]["current"] is None and watch["last_result"] is None  # nothing is scored yet
    overdue(owner_db, report["id"])
    add_feed_rows(owner_db)
    caplog.set_level(logging.INFO, logger="riskpredict")
    assert Worker(settings).run_once() == 0

    [made] = results_of(client, me, report["id"])
    assert made["status"] == "done" and re.match(r"\d+ open risks, highest \d+ \(\w+\)\.$", made["headline"])
    [said] = results_of(client, me, watch["id"])
    assert re.match(r"Formosa Microcircuits reached \d+ \(\w+\)\. Your limit is 1\.$", said["headline"])
    # Private to the person, so the public log has counts only.
    assert "agent tasks: 1 workspaces, 2 run, 0 workspaces failed" in caplog.text
    for secret in ("Formosa", "open risks", "executive brief", me["email"], me["user"]["id"], me["workspace_id"], report["id"]):
        assert secret not in caplog.text

    # The next run finds nothing new in the feeds: the report is not due and the watch has nothing to add.
    caplog.clear()
    assert Worker(settings).run_once() == 0
    assert "1 done, 0 scored" in caplog.text and "agent tasks: 1 workspaces, 1 run" in caplog.text
    assert len(results_of(client, me, report["id"])) == len(results_of(client, me, watch["id"])) == 1


def test_everyones_tasks_run_except_a_disabled_persons(client, owner_db, settings, fake_http):
    owner = sign_up(client, workspace="First")
    people = [owner, join(client, owner_db, owner), join(client, owner_db, owner, "editor", "executive"),
              sign_up(client, workspace="Second")]  # fmt: skip
    made = [make(client, p, report=DAILY) for p in people]
    for t in made:
        overdue(owner_db, t["id"])
    owner_db.execute("UPDATE biz.users SET disabled_at = now() WHERE id = %s", (people[1]["user"]["id"],))
    # a workspace whose feeds have never run and that has nothing to score
    assert Worker(settings).run_once() == 0

    def runs() -> list[int]:
        return [owner_db.execute("SELECT count(*) AS n FROM biz.agent_results WHERE task_id = %s", (t["id"],)).fetchone()["n"]
                for t in made]  # fmt: skip

    assert runs() == [1, 0, 1, 1]
    # Let back in, the missed report runs once.
    owner_db.execute("UPDATE biz.users SET disabled_at = NULL")
    assert Worker(settings).run_once() == 0
    assert runs() == [1, 1, 1, 1]


def test_no_time_left_means_the_next_run(client, owner_db, settings, fake_http):
    me = sign_up(client)
    for _ in range(2):
        overdue(owner_db, make(client, me, report=DAILY)["id"])
    worker = Worker(settings)
    try:
        assert worker.agent_pass(Budget(0)) == 0
        assert tasks.worker_pass(worker.db, person(me).workspace_id, Budget(0)) == 0

        class One(Budget):  # time for one more, then none
            left_over = [False, True]
            spent = property(lambda self: self.left_over.pop(0))

        assert tasks.worker_pass(worker.db, person(me).workspace_id, One(None)) == 1
        assert worker.agent_pass() == 1 and worker.agent_pass() == 0
    finally:
        worker.db.close()


def test_trouble_with_tasks_never_stops_the_worker(client, owner_db, settings, fake_http, monkeypatch, caplog):
    me, other = sign_up(client, workspace="First"), sign_up(client, workspace="Second")
    for p in (me, other):
        overdue(owner_db, make(client, p, report=DAILY)["id"])
    real, rechecked = tasks.worker_pass, []

    def fails_for_the_first(db, ws, budget):
        if str(ws) == me["workspace_id"]:
            raise RuntimeError("Formosa row 7")
        return real(db, ws, budget)

    monkeypatch.setattr(tasks, "worker_pass", fails_for_the_first)
    monkeypatch.setattr(Worker, "recheck", lambda self, budget=None: rechecked.append(1))
    caplog.set_level(logging.INFO, logger="riskpredict")
    assert Worker(settings).run_once() == 0 and rechecked == [1]
    assert "2 workspaces, 1 run, 1 workspaces failed" in caplog.text and "Formosa" not in caplog.text
    assert tasks_of(client, other)["unread"] == 1


def _distribution_names(requirements: Path) -> set[str]:
    """What ``pip install -r`` would bring in, by this environment's own package data."""
    from packaging.requirements import Requirement

    todo = [Requirement(line.split("#")[0].strip()) for line in requirements.read_text().splitlines()
            if line.split("#")[0].strip()]  # fmt: skip
    seen: set[str] = set()
    while todo:
        req = todo.pop()
        name = re.sub(r"[-_.]+", "-", req.name).lower()
        if name in seen and not req.extras:
            continue
        seen.add(name)
        try:
            needs = [Requirement(r) for r in metadata.requires(req.name) or []]
        except metadata.PackageNotFoundError:
            continue
        extras = [{"extra": e} for e in (req.extras or [""])]
        todo += [n for n in needs if n.marker is None or any(n.marker.evaluate(e) for e in extras)]
    return seen


def test_the_worker_runs_with_only_its_own_requirements_and_files(client, owner_db, app_dsn, tmp_path):
    """``python -m worker --once`` as GitHub Actions and worker/Dockerfile run it: only the files the image has, and
    nothing importable that worker/requirements.txt does not install. No web framework, nothing that draws documents."""
    me = sign_up(client)
    report = make(client, me, report=MONDAY)
    overdue(owner_db, report["id"])

    allowed = _distribution_names(ROOT / "worker/requirements.txt")
    blocked = sorted(m for m, dists in metadata.packages_distributions().items()
                     if not {re.sub(r"[-_.]+", "-", d).lower() for d in dists} & allowed)  # fmt: skip
    assert {"fastapi", "pydantic", "reportlab", "docx", "pptx", "openpyxl", "pypdf"} <= set(blocked)
    copied = re.search(r"cp -r (worker jobs) .*?cp (api/\S+ api/\S+) .*?cp -r (api/.*?) /out", (ROOT / "worker/Dockerfile").read_text())
    for name in " ".join(copied.groups()).split() + ["engine"]:
        src, dst = ROOT / name, tmp_path / "image" / name
        dst.parent.mkdir(parents=True, exist_ok=True)
        if src.is_dir():
            shutil.copytree(src, dst, ignore=shutil.ignore_patterns("__pycache__"))
        else:
            shutil.copy(src, dst)

    code = """
import json, runpy, sys
blocked = set(json.load(open(sys.argv.pop(1))))
class OnlyTheWorkers:
    def find_spec(self, name, path=None, target=None):
        if name.partition(".")[0] in blocked:
            raise ModuleNotFoundError(f"No module named {name!r}", name=name)
sys.meta_path.insert(0, OnlyTheWorkers())
sys.argv = ["worker", "--once"]
runpy.run_module("worker", run_name="__main__")
"""
    (tmp_path / "blocked.json").write_text(json.dumps(blocked))
    run = subprocess.run([sys.executable, "-c", code, str(tmp_path / "blocked.json")], cwd=tmp_path / "image",
                         env={"PATH": os.environ["PATH"], "DATABASE_URL_APP": app_dsn, "PYTHONDONTWRITEBYTECODE": "1"},
                         capture_output=True, text=True, timeout=120)  # fmt: skip
    assert run.returncode == 0, run.stderr[-800:]
    assert "agent tasks: 1 workspaces, 1 run, 0 workspaces failed" in run.stderr, run.stderr[-800:]
    [result] = results_of(client, me, report["id"])
    assert result["status"] == "done"
    # What was stored without those libraries draws in the API.
    r = client.get(f"/v1/agent/documents/{result['document_id']}/download?format=pdf", headers=hdr(me))
    assert r.status_code == 200 and r.content.startswith(b"%PDF")


def test_unsent_files_go_after_a_day_and_nothing_else(client, owner_db, settings, fake_http):
    me = sign_up(client)
    who = (me["workspace_id"], me["user"]["id"])
    chat = owner_db.execute("INSERT INTO biz.chats (workspace_id, user_id, title) VALUES (%s, %s, 'c') RETURNING id", who).fetchone()["id"]
    for name, chat_id, age in (("sent", chat, "9 days"), ("just attached", None, "23 hours"), ("never sent", None, "25 hours")):
        owner_db.execute("INSERT INTO biz.agent_files (workspace_id, user_id, chat_id, name, kind, size_bytes, parts, chars,"
                         " created_at) VALUES (%s, %s, %s, %s, 'txt', 1, '[]', 0, now() - %s::interval)",
                         (*who, chat_id, name, age))  # fmt: skip

    def names() -> set[str]:
        return {r["name"] for r in owner_db.execute("SELECT name FROM biz.agent_files").fetchall()}

    # Someone else in the workspace can neither see nor clear them; nor does having a workspace alone show them.
    other = join(client, owner_db, me)
    worker = Worker(settings)
    try:
        with worker.db.workspace_tx(me["workspace_id"], other["user"]["id"]) as conn:
            assert conn.execute("DELETE FROM biz.agent_files").rowcount == 0
        with worker.db.workspace_tx(me["workspace_id"]) as conn:
            assert conn.execute("SELECT count(*) AS n FROM biz.agent_files").fetchone()["n"] == 0
        assert names() == {"sent", "just attached", "never sent"}
    finally:
        worker.db.close()
    assert Worker(settings).run_once() == 0
    assert names() == {"sent", "just attached"}


def test_the_worker_says_what_is_new_and_how_many_jobs_wait(client, owner_db, app_dsn, settings, fake_http, tmp_path, monkeypatch):
    """With the worker's own packages only, and the count the workflow's next step reads."""
    me = sign_up(client, workspace="Atlas")
    add_atlas(owner_db, me["workspace_id"])
    add_feed_rows(owner_db)
    output = tmp_path / "github_output"
    monkeypatch.setenv("GITHUB_OUTPUT", str(output))
    assert Worker(settings).run_once() == 0  # the first look
    assert output.read_text() == "agent_jobs=0\n" and owner_db.execute("SELECT count(*) AS n FROM biz.chats").fetchone()["n"] == 0
    make(client, me, job={"instruction": "Check sanctions"})
    owner_db.execute("UPDATE biz.risks SET likelihood = 0.9, impact = 1")
    owner_db.execute("UPDATE biz.agent_told SET rank = 0")

    blocked = [m for m, dists in metadata.packages_distributions().items()
               if not {re.sub(r"[-_.]+", "-", d).lower() for d in dists} & _distribution_names(ROOT / "worker/requirements.txt")]
    code = """
import json, os, sys
blocked = set(json.loads(os.environ["BLOCKED"]))
class OnlyTheWorkers:
    def find_spec(self, name, path=None, target=None):
        if name.partition(".")[0] in blocked or name in ("api.context", "api.routes"):
            raise ModuleNotFoundError(f"No module named {name!r}", name=name)
sys.meta_path.insert(0, OnlyTheWorkers())
from api.agent import jobs, notices
from api.core.db import Database
db = Database(os.environ["DATABASE_URL_APP"]); db.open()
print(notices.worker_pass(db, os.environ["WS"]), len(jobs.waiting(db, os.environ["WS"])))
db.close()
"""
    out = subprocess.run([sys.executable, "-c", code], cwd=ROOT, capture_output=True, text=True, timeout=60,
                         env={"PATH": os.environ["PATH"], "DATABASE_URL_APP": app_dsn, "WS": me["workspace_id"],
                              "BLOCKED": json.dumps(blocked), "PYTHONDONTWRITEBYTECODE": "1"})  # fmt: skip
    assert out.returncode == 0, out.stderr[-800:]
    assert out.stdout.strip() == "1 1"
