"""The Agent's documents: made from the workspace's rows, private to the person, versions frozen."""

from __future__ import annotations

import os
import subprocess
import sys
import uuid
from pathlib import Path
from urllib.parse import unquote

import pytest

pytest.importorskip("fastapi")

from apiservice_fixtures import *  # noqa: F403
from apiservice_helpers import hdr, sign_up
from assistant_world import ATLAS_INTERESTS, add_atlas, add_feed_rows, score

from api.agent import documents, snapshot
from api.core import serialize as ser

URL = "/v1/agent/documents"
ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture
def world(client, owner_db, settings):
    """Atlas, scored by the real engine; it follows three kinds of risk."""
    auth = sign_up(client, workspace="Atlas")
    ws = auth["workspace_id"]
    owner_db.execute("UPDATE biz.workspaces SET interests = %s WHERE id = %s", (ATLAS_INTERESTS, ws))
    add_atlas(owner_db, ws)
    add_feed_rows(owner_db)
    score(settings)
    return auth


def join(client, owner_db, auth: dict, role: str, portal: str = "risk_manager") -> dict:
    """Another member of the same workspace."""
    other = sign_up(client, workspace="Elsewhere")
    user = owner_db.execute("SELECT id FROM biz.users WHERE email = %s", (other["email"],)).fetchone()["id"]
    owner_db.execute("INSERT INTO biz.memberships (workspace_id, user_id, role, portal_role) VALUES (%s, %s, %s, %s)",
                     (auth["workspace_id"], user, role, portal))  # fmt: skip
    return {**other, "workspace_id": auth["workspace_id"]}


def make(client, auth, **body) -> dict:
    r = client.post(URL, json={"kind": "board_deck", **body}, headers=hdr(auth))
    assert r.status_code == 201, r.text
    return r.json()


def test_make_list_open_and_download(client, world):
    doc = make(client, world, title="  Q1 board  ", note="For Monday", timezone="Asia/Karachi")
    assert (doc["title"], doc["note"], doc["version"], doc["origin"]) == ("Q1 board", "For Monday", 1, "form")
    assert doc["formats"] == ["pptx", "pdf"]
    risks = client.get("/v1/risks?group=story&category=logistics,sanctions,trade_policy", headers=hdr(world)).json()["items"]
    assert doc["summary"].startswith(f"{len(risks)} open risk") and str(round(risks[0]["score"])) in doc["summary"]

    assert [d["id"] for d in client.get(URL, headers=hdr(world)).json()["items"]] == [doc["id"]]
    detail = client.get(f"{URL}/{doc['id']}", headers=hdr(world)).json()
    assert [v["version"] for v in detail["versions"]] == [1] and "snapshot" not in detail

    for fmt, magic in (("pdf", b"%PDF"), ("pptx", b"PK")):
        r = client.get(f"{URL}/{doc['id']}/download?format={fmt}", headers=hdr(world))
        assert r.status_code == 200 and r.content.startswith(magic)
        assert r.headers["cache-control"] == "private, no-store"
        assert f"Q1 board - Atlas - {doc['as_of'][:4]}" in unquote(r.headers["content-disposition"])
    r = client.get(f"{URL}/{doc['id']}/download?format=csv", headers=hdr(world))
    assert r.status_code == 422 and r.json()["errors"][0]["message"] == "this document comes as PowerPoint, PDF"


def test_every_kind_in_every_format(client, world):
    for kind, info in snapshot.KINDS.items():
        if kind in ("research_report", "supplier_email"):  # written by asking: test_agent_research.py, test_agent_interactive.py
            continue
        doc = make(client, world, kind=kind)
        assert doc["title"] == info.title and doc["formats"] == list(info.formats)
        for fmt in info.formats:
            r = client.get(f"{URL}/{doc['id']}/download?format={fmt}", headers=hdr(world))
            assert r.status_code == 200 and len(r.content) > 60, (kind, fmt)


def test_a_document_covers_the_followed_kinds_and_says_so(client, owner_db, world):
    from api.core.db import Database

    db = Database(client.rp.settings.database_url)
    user = owner_db.execute("SELECT user_id FROM biz.memberships WHERE workspace_id = %s", (world["workspace_id"],)).fetchone()
    try:
        with db.workspace_tx(world["workspace_id"], user["user_id"]) as conn:
            data = snapshot.build(conn, uuid.UUID(world["workspace_id"]), "risk_register", title="t")
            from api.routes import data as routes_data

            listed = [ser.risk(r) for r in routes_data.risk_rows(conn, categories=ATLAS_INTERESTS, group="story", limit=200)]
            everything = routes_data.story_scores(conn)
    finally:
        db.close()
    assert [(r["id"], r["score"]) for r in data["risks"]] == [(r["id"], r["score"]) for r in listed]
    assert data["scope"]["all"] is False and data["scope"]["left_out"] == len(everything) - len(listed) > 0


def test_refresh_and_rename_add_versions(client, owner_db, world):
    doc = make(client, world)
    owner_db.execute("UPDATE biz.risks SET status = 'dismissed' WHERE workspace_id = %s", (world["workspace_id"],))
    r = client.post(f"{URL}/{doc['id']}/refresh", headers=hdr(world))
    assert r.status_code == 200 and (r.json()["version"], r.json()["summary"]) == (2, "No open risks")
    r = client.patch(f"{URL}/{doc['id']}", json={"title": "Renamed"}, headers=hdr(world))
    assert (r.json()["version"], r.json()["title"], r.json()["as_of"]) == (3, "Renamed", r.json()["as_of"])
    assert client.patch(f"{URL}/{doc['id']}", json={"title": "Renamed"}, headers=hdr(world)).json()["version"] == 3
    # the first version still holds what it held
    first = client.get(f"{URL}/{doc['id']}/download?format=pptx&version=1", headers=hdr(world))
    assert first.status_code == 200 and "Board risk update" in unquote(first.headers["content-disposition"])
    assert client.get(f"{URL}/{doc['id']}/download?format=pptx&version=9", headers=hdr(world)).status_code == 404


def test_private_to_the_person_and_open_to_every_member(client, owner_db, world):
    mine = make(client, world)
    executive = join(client, owner_db, world, "viewer", "executive")
    assert client.get(URL, headers=hdr(executive)).json() == {"items": []}
    for method, path in (("GET", ""), ("DELETE", ""), ("POST", "/refresh"), ("GET", "/download?format=pdf")):
        assert client.request(method, f"{URL}/{mine['id']}{path}", headers=hdr(executive)).status_code == 404
    assert client.patch(f"{URL}/{mine['id']}", json={"note": "x"}, headers=hdr(executive)).status_code == 404
    theirs = make(client, executive, kind="executive_brief")
    assert [d["id"] for d in client.get(URL, headers=hdr(world)).json()["items"]] == [mine["id"]]
    assert client.delete(f"{URL}/{theirs['id']}", headers=hdr(executive)).status_code == 204
    outsider = sign_up(client, workspace="Other")
    assert client.get(f"{URL}/{mine['id']}", headers=hdr(outsider)).status_code == 404


def test_limits(client, owner_db, world, monkeypatch):
    monkeypatch.setattr(documents, "KEEP_VERSIONS", 3)
    monkeypatch.setattr(documents, "MAX_DOCUMENTS", 2)
    doc = make(client, world)
    for _ in range(4):
        client.post(f"{URL}/{doc['id']}/refresh", headers=hdr(world))
    kept = client.get(f"{URL}/{doc['id']}", headers=hdr(world)).json()["versions"]
    assert [v["version"] for v in kept] == [5, 4, 3]
    make(client, world)
    r = client.post(URL, json={"kind": "board_deck"}, headers=hdr(world))
    assert r.status_code == 422 and "Delete one first" in r.json()["detail"]


def test_audit_rows_hold_ids_and_counts_only(client, owner_db, world):
    doc = make(client, world, title="Secret plan", note="Keep quiet")
    client.get(f"{URL}/{doc['id']}/download?format=pdf", headers=hdr(world))
    rows = owner_db.execute("SELECT action, target_id, details FROM biz.audit_log WHERE action LIKE 'agent.%' ORDER BY id").fetchall()
    assert [r["action"] for r in rows] == ["agent.document_made", "agent.document_downloaded"]
    assert all(r["target_id"] == doc["id"] for r in rows)
    assert not any(word in str(rows) for word in ("Secret", "quiet"))


def test_bad_input(client, world):
    for body in ({"kind": "poem"}, {"kind": "board_deck", "title": ""}, {"kind": "board_deck", "note": "x" * 1001}, {}):
        assert client.post(URL, json=body, headers=hdr(world)).status_code == 422
    doc = make(client, world)
    assert client.patch(f"{URL}/{doc['id']}", json={}, headers=hdr(world)).status_code == 422
    assert client.patch(f"{URL}/{doc['id']}", json={"title": "   "}, headers=hdr(world)).status_code == 422
    assert make(client, world, timezone="Not/AZone")["version"] == 1


def test_the_worker_can_make_documents_without_web_or_file_libraries(client, owner_db, world):
    """Scheduled reports run where only worker/requirements.txt is installed."""
    user = owner_db.execute("SELECT user_id FROM biz.memberships WHERE workspace_id = %s", (world["workspace_id"],)).fetchone()
    code = f"""
import sys
for name in ("fastapi", "starlette", "pydantic", "reportlab", "docx", "pptx", "openpyxl", "pypdf"):
    sys.modules[name] = None
import os
from uuid import UUID
from api.agent import Who, documents
from api.core.db import Database
db, who = Database(os.environ["DSN"]), Who(UUID({world['workspace_id']!r}), UUID({str(user['user_id'])!r}))
with db.workspace_tx(who.workspace_id, who.user_id) as conn:
    doc = documents.create(conn, who, "executive_brief", origin="task")
    print(documents.refresh(conn, who, doc["id"])["version"])
db.close()
"""
    env = {**os.environ, "DSN": str(client.rp.settings.database_url)}
    done = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, env=env, cwd=str(ROOT), timeout=60,
                          check=False)  # fmt: skip
    assert done.returncode == 0 and done.stdout.strip() == "2", done.stderr[-2000:]


EXPORTS = {"executive_brief": ("pdf", "docx", "pptx", "xlsx"), "board_deck": ("pptx", "pdf"),
           "risk_register": ("xlsx", "csv", "pdf"), "risk_heatmap": ("png", "pdf")}  # fmt: skip
STARTS = {"pdf": b"%PDF", "png": b"\x89PNG", "docx": b"PK", "pptx": b"PK", "xlsx": b"PK"}


def test_export_gives_real_files_and_keeps_nothing(client, owner_db, world):
    """The Export menu (web/src/app/exportFile.ts): every pair it offers is a real file, also for an executive."""
    boss = join(client, owner_db, world, "viewer", "executive")
    for kind, formats in EXPORTS.items():
        for fmt in formats:
            r = client.get(f"/v1/agent/export?kind={kind}&format={fmt}&timezone=Asia/Karachi", headers=hdr(boss))
            assert r.status_code == 200, (kind, fmt, r.text)
            assert r.content.startswith(STARTS.get(fmt, b"")) and len(r.content) > 200
            assert f".{fmt}" in r.headers["content-disposition"]
    assert client.get(URL, headers=hdr(boss)).json()["items"] == []
    assert owner_db.execute("SELECT count(*) AS n FROM biz.audit_log WHERE action = 'agent.exported'").fetchone()["n"] == 11


def test_export_refuses_other_pairs_and_strangers(client, world):
    assert client.get("/v1/agent/export?kind=board_deck&format=docx", headers=hdr(world)).status_code == 422
    assert client.get("/v1/agent/export?kind=supplier_email&format=docx", headers=hdr(world)).status_code == 422
    other = sign_up(client, workspace="Elsewhere")
    assert client.get("/v1/agent/export?kind=board_deck&format=pdf", headers={**hdr(other), "X-Workspace-Id": world["workspace_id"]}).status_code == 404
