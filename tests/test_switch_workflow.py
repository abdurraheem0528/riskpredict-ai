"""The power switch (.github/workflows/switch.yml) and the check that feeds.yml runs first.

The workflows' shell steps are run here with a fake ``gh`` on PATH (and a ``sleep`` that
returns at once), so no GitHub API is called. The flag is worker.yml's enabled state.
"""

from __future__ import annotations

import json
import os
import re
import stat
import subprocess
import textwrap
from pathlib import Path

import pytest

# PyYAML comes with docs/contracts/requirements.txt, which the `ci` test job installs;
# ci-engine runs the suite without it, so the module skips there.
yaml = pytest.importorskip("yaml")

WORKFLOWS = Path(__file__).resolve().parent.parent / ".github" / "workflows"

ON_LINE = "The platform is ON."
OFF_LINE = "The platform is OFF. Feeds and the worker are not running; Neon is idle."


def load(name: str) -> dict:
    doc = yaml.safe_load((WORKFLOWS / name).read_text())
    if True in doc:  # YAML 1.1 reads the key "on" as a boolean
        doc["on"] = doc.pop(True)
    return doc


def step(job: dict, step_id: str | None = None, name_start: str | None = None) -> dict:
    for s in job["steps"]:
        if (step_id and s.get("id") == step_id) or (name_start and s.get("name", "").startswith(name_start)):
            return s
    raise AssertionError(f"no step {step_id or name_start}")


# A fake gh, driven by files in $FAKE_GH: state/<workflow> holds a workflow's state, fail
# makes every call fail, and the scenario file shapes the dispatch / run answers.
FAKE_GH = textwrap.dedent(
    r'''
    #!/usr/bin/env python3
    import json, os, sys
    home = os.environ["FAKE_GH"]
    args = sys.argv[1:]
    with open(os.path.join(home, "calls"), "a") as f:
        f.write(" ".join(args) + "\n")
    if os.path.exists(os.path.join(home, "fail")):
        sys.stderr.write("HTTP 502: Bad Gateway\n")
        sys.exit(1)
    sc = json.load(open(os.path.join(home, "scenario"))) if os.path.exists(os.path.join(home, "scenario")) else {}
    def state_path(wf):
        return os.path.join(home, "state", wf)
    def count(key):
        p = os.path.join(home, "count-" + key)
        n = int(open(p).read()) + 1 if os.path.exists(p) else 1
        open(p, "w").write(str(n))
        return n
    if args[0] == "workflow":
        action, wf = args[1], args[2]
        open(state_path(wf), "w").write("active" if action == "enable" else "disabled_manually")
        sys.exit(0)
    assert args[0] == "api", args
    path = next(a for a in args[1:] if a.startswith("repos/"))
    tail = path.split("/actions/", 1)[1]
    if tail.endswith("/dispatches"):
        wf = tail.split("/")[1]
        if open(state_path(wf)).read() != "active":
            sys.stderr.write("HTTP 422: Workflow is disabled\n"); sys.exit(1)
        print(sc.get("dispatch_id", {}).get(wf, ""))
        sys.exit(0)
    if tail.startswith("workflows/") and tail.count("/") == 1:
        wf = tail.split("/")[1]
        if wf == "worker.yml" and sc.get("off_after_polls") and count("worker-state") > sc["off_after_polls"]:
            open(state_path(wf), "w").write("disabled_manually")
        print(open(state_path(wf)).read())
        sys.exit(0)
    if tail == "workflows/feeds.yml/runs":
        print(sc.get("found_feeds_run", ""))
        sys.exit(0)
    if tail == "workflows/worker.yml/runs":
        print(json.dumps({"workflow_runs": sc.get("worker_runs", [])}))
        sys.exit(0)
    if tail.startswith("runs/"):
        jq = args[args.index("--jq") + 1]
        if jq == ".updated_at":
            print("2026-12-06T10:10:00Z")
        else:
            n = count("feeds-run")
            done = n >= sc.get("polls_until_done", 1)
            print("completed " + sc.get("conclusion", "success") if done else "in_progress none")
        sys.exit(0)
    sys.stderr.write("fake gh: unexpected call\n"); sys.exit(2)
    '''
).lstrip()


@pytest.fixture
def fake(tmp_path: Path):
    home = tmp_path / "gh"
    (home / "state").mkdir(parents=True)
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    for name, body in (("gh", FAKE_GH), ("sleep", "#!/bin/sh\nexit 0\n")):
        exe = bin_dir / name
        exe.write_text(body)
        exe.chmod(exe.stat().st_mode | stat.S_IEXEC)

    class Fake:
        def __init__(self) -> None:
            self.home = home
            self.set_state(worker="active", feeds="active")

        def set_state(self, worker: str, feeds: str = "active") -> None:
            (home / "state" / "worker.yml").write_text(worker)
            (home / "state" / "feeds.yml").write_text(feeds)

        def state(self, wf: str) -> str:
            return (home / "state" / wf).read_text()

        def scenario(self, **kw) -> None:
            (home / "scenario").write_text(json.dumps(kw))

        def calls(self) -> list[str]:
            p = home / "calls"
            return p.read_text().splitlines() if p.exists() else []

        def run(self, script: str, env: dict[str, str]) -> tuple[subprocess.CompletedProcess, dict, str]:
            out, summary = tmp_path / "output", tmp_path / "summary"
            out.write_text("")
            summary.write_text("")
            full_env = {
                "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
                "FAKE_GH": str(home),
                "GITHUB_OUTPUT": str(out),
                "GITHUB_STEP_SUMMARY": str(summary),
                "GH_TOKEN": "dummy",
                "REPO": "owner/repo",
                **env,
            }
            # GitHub's default shell for run: steps.
            proc = subprocess.run(
                ["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", script],
                env=full_env, capture_output=True, text=True, timeout=60,
            )
            outputs = dict(line.split("=", 1) for line in out.read_text().splitlines() if "=" in line)
            return proc, outputs, summary.read_text()

    return Fake()


# ---- feeds.yml ------------------------------------------------------------------------

def test_feeds_reads_the_switch_before_anything_else():
    feeds = load("feeds.yml")
    jobs = feeds["jobs"]
    assert list(jobs)[0] == "switch"
    sw = jobs["switch"]
    assert sw["permissions"] == {"actions": "read"}
    assert sw["outputs"]["switched_on"] == "${{ steps.check.outputs.switched_on }}"
    # The check job has no secret, no checkout and no database step.
    assert "secrets." not in json.dumps(sw)
    assert [s.get("id") for s in sw["steps"]] == ["check"]

    fetch = jobs["fetch"]
    assert fetch["needs"] == "switch"
    assert fetch["if"] == "${{ !cancelled() && needs.switch.outputs.switched_on != 'false' }}"
    # Every database step sits in fetch or in analyse, which needs fetch's output.
    assert jobs["analyse"]["needs"] == "fetch"
    assert "needs.fetch.outputs.configured == 'true'" in jobs["analyse"]["if"]
    assert set(jobs) == {"switch", "fetch", "analyse"}
    for name, job in jobs.items():
        if name != "switch":
            assert "secrets.DATABASE_URL" in json.dumps(job)  # sanity: these are the DB jobs


def check_script() -> str:
    script = step(load("feeds.yml")["jobs"]["switch"], step_id="check")["run"]
    assert "${{" not in script
    return script


def test_feeds_on_when_worker_active(fake):
    proc, outputs, summary = fake.run(check_script(), {})
    assert proc.returncode == 0, proc.stderr
    assert outputs == {"switched_on": "true"}
    assert "::notice" not in proc.stdout and summary == ""
    assert fake.calls() == ["api repos/owner/repo/actions/workflows/worker.yml --jq .state"]


@pytest.mark.parametrize("state", ["disabled_manually", "disabled_inactivity"])
def test_feeds_off_exits_cleanly(fake, state):
    fake.set_state(worker=state)
    proc, outputs, summary = fake.run(check_script(), {})
    assert proc.returncode == 0, proc.stderr
    assert outputs == {"switched_on": "false"}
    assert (
        "::notice title=Platform off::The platform is switched off; nothing fetched. "
        "Turn it on with the Switch workflow." in proc.stdout
    )
    assert "switched off" in summary


def test_feeds_carries_on_when_the_check_fails(fake):
    (fake.home / "fail").write_text("")
    proc, outputs, _ = fake.run(check_script(), {})
    assert proc.returncode == 0, proc.stderr
    assert outputs == {"switched_on": "true"}
    assert "::warning title=Switch check failed::" in proc.stdout


# ---- switch.yml -----------------------------------------------------------------------

def test_switch_shape():
    sw = load("switch.yml")
    assert set(sw["on"]) == {"workflow_dispatch"}
    state = sw["on"]["workflow_dispatch"]["inputs"]["state"]
    assert state["type"] == "choice"
    assert sorted(state["options"]) == ["off", "on", "status"]
    assert state["default"] == "status"
    assert sw["permissions"] == {"actions": "write", "contents": "read"}
    job = sw["jobs"]["switch"]
    assert "secrets." not in (WORKFLOWS / "switch.yml").read_text()
    for s in job["steps"]:
        assert "${{" not in s.get("run", "")
        if "uses" in s:
            assert re.fullmatch(r"[\w./-]+@[0-9a-f]{40}", s["uses"]), s["uses"]


def switch_env(wanted: str) -> dict[str, str]:
    env = dict(load("switch.yml")["jobs"]["switch"]["env"])
    for k in ("GH_TOKEN", "REPO", "WANTED", "DEFAULT_BRANCH"):
        env.pop(k)
    return {**env, "WANTED": wanted, "DEFAULT_BRANCH": "main"}


def switch_script() -> str:
    return step(load("switch.yml")["jobs"]["switch"], step_id="switch")["run"]


def refresh_step() -> dict:
    return step(load("switch.yml")["jobs"]["switch"], name_start="Refresh the data now")


def test_switch_off(fake):
    proc, outputs, summary = fake.run(switch_script(), switch_env("off"))
    assert proc.returncode == 0, proc.stderr
    assert fake.state("worker.yml") == "disabled_manually"
    assert fake.state("feeds.yml") == "active"  # feeds stays enabled for cron-job.org
    assert outputs == {"switched_on": "false"}
    assert summary.strip() == (
        "The platform is OFF. Feeds and the worker are not running; Neon is idle. "
        "Run this workflow with 'on' to start it again."
    )


def test_switch_status_does_not_change_anything(fake):
    for worker, line in (("active", ON_LINE), ("disabled_manually", OFF_LINE)):
        fake.set_state(worker=worker)
        proc, _, summary = fake.run(switch_script(), switch_env("status"))
        assert proc.returncode == 0, proc.stderr
        assert summary.startswith(line)
        assert fake.state("worker.yml") == worker
    assert not any(c.startswith("workflow ") for c in fake.calls())


@pytest.mark.parametrize("feeds", ["active", "disabled_inactivity"])
def test_switch_on_enables_the_worker(fake, feeds):
    fake.set_state(worker="disabled_manually", feeds=feeds)
    proc, outputs, summary = fake.run(switch_script(), switch_env("on"))
    assert proc.returncode == 0, proc.stderr
    assert fake.state("worker.yml") == "active"
    assert fake.state("feeds.yml") == "active"
    assert outputs == {"switched_on": "true"}
    assert summary.startswith(ON_LINE)
    assert refresh_step()["if"] == "inputs.state == 'on' && steps.switch.outputs.switched_on == 'true'"


def run_refresh(fake, **scenario):
    fake.scenario(**scenario)
    return fake.run(refresh_step()["run"], switch_env("on"))


def dispatches(fake) -> list[str]:
    return [c.split("/")[5] for c in fake.calls() if "/dispatches" in c]


def test_refresh_when_workflow_run_follows(fake):
    proc, _, summary = run_refresh(
        fake,
        dispatch_id={"feeds.yml": "111"},
        polls_until_done=3,
        worker_runs=[{"id": 222, "event": "workflow_run", "created_at": "2026-12-06T10:10:05Z"}],
    )
    assert proc.returncode == 0, proc.stderr
    assert dispatches(fake) == ["feeds.yml"]
    assert "feeds run 111 finished (success) and the worker followed it (run 222)" in summary


def test_refresh_starts_the_worker_when_workflow_run_does_not(fake):
    proc, _, summary = run_refresh(
        fake,
        dispatch_id={"feeds.yml": "111", "worker.yml": "333"},
        conclusion="failure",
        # older runs, or ones started by hand, do not count
        worker_runs=[
            {"id": 9, "event": "workflow_run", "created_at": "2026-12-06T09:40:00Z"},
            {"id": 8, "event": "workflow_dispatch", "created_at": "2026-12-06T10:11:00Z"},
        ],
    )
    assert proc.returncode == 0, proc.stderr
    assert dispatches(fake) == ["feeds.yml", "worker.yml"]
    assert "the worker was started by this workflow (run 333)" in summary
    assert all("ref=main" in c for c in fake.calls() if "/dispatches" in c)


def test_refresh_finds_the_run_without_run_details(fake):
    proc, _, summary = run_refresh(fake, found_feeds_run="444", dispatch_id={"worker.yml": ""})
    assert proc.returncode == 0, proc.stderr
    assert "feeds run 444 finished" in summary
    assert "run just queued" in summary


def test_refresh_cancelled_feeds_run(fake):
    proc, _, summary = run_refresh(fake, dispatch_id={"feeds.yml": "111"}, conclusion="cancelled")
    assert proc.returncode == 0, proc.stderr
    assert dispatches(fake) == ["feeds.yml"]
    assert "cancelled" in summary and "next scheduled feeds run" in summary


def test_refresh_stops_if_switched_off_meanwhile(fake):
    proc, _, summary = run_refresh(
        fake, dispatch_id={"feeds.yml": "111"}, polls_until_done=10, off_after_polls=2
    )
    assert proc.returncode == 0, proc.stderr
    assert dispatches(fake) == ["feeds.yml"]
    assert "switched off again" in summary


def test_refresh_gives_up_politely_after_45_minutes(fake):
    proc, _, summary = run_refresh(fake, dispatch_id={"feeds.yml": "111"}, polls_until_done=1000)
    assert proc.returncode == 0, proc.stderr
    assert "still going after 45 minutes" in summary
