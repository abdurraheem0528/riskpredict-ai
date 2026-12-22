"""Documents made of parts: changing them by id, undo, the company look and templates."""
# ruff: noqa: F811 -- pytest fixtures imported by name

from __future__ import annotations

import base64
import io
import json
import zipfile
from concurrent.futures import ThreadPoolExecutor

import pytest
from agent_tasks_world import matches
from agent_world import ask, calls, last_result, say, sol, team  # noqa: F401
from apiservice_fixtures import *  # noqa: F403
from apiservice_helpers import hdr, sign_up
from test_assistant import atlas  # noqa: F401
from test_agent_documents import URL, join, make, world  # noqa: F401

from api.agent import documents, snapshot

LOOK, TEMPLATES = "/v1/agent/look", "/v1/agent/templates"


def open_(client, auth, doc_id, **params) -> dict:
    r = client.get(f"{URL}/{doc_id}", params=params, headers=hdr(auth))
    assert r.status_code == 200, r.text
    matches("AgentDocumentDetail", r.json())
    return r.json()


def change(client, auth, doc_id, *changes) -> dict:
    r = client.post(f"{URL}/{doc_id}/changes", json={"changes": list(changes)}, headers=hdr(auth))
    assert r.status_code == 200, r.text
    matches("AgentDocumentChanged", r.json())
    return r.json()


def restore(client, auth, doc_id, **body):
    return client.post(f"{URL}/{doc_id}/restore", json=body, headers=hdr(auth))


def shown(detail: dict) -> list[dict]:
    return [p for p in detail["parts"] if not p["removed"]]


def part(detail: dict, type_: str) -> dict:
    return next(p for p in detail["parts"] if p["type"] == type_)


def slides(client, auth, doc_id) -> list[str]:
    """Every slide's words, from the file a person would download."""
    from pptx import Presentation

    r = client.get(f"{URL}/{doc_id}/download?format=pptx", headers=hdr(auth))
    assert r.status_code == 200, r.text
    out = []
    for slide in Presentation(io.BytesIO(r.content)).slides:
        words = [s.text_frame.text for s in slide.shapes if s.has_text_frame]
        words += [c.text for s in slide.shapes if s.has_table for row in s.table.rows for c in row.cells]
        out.append("\n".join(words))
    return out


def files(client, auth, doc) -> None:
    for fmt in doc["formats"]:
        r = client.get(f"{URL}/{doc['id']}/download?format={fmt}", headers=hdr(auth))
        assert r.status_code == 200 and len(r.content) > 60, (doc["kind"], fmt, r.text[:200])
    if doc["kind"] in ("supplier_comparison", "financial_exposure"):  # workbooks only: looked at as rows
        r = client.get(f"{URL}/{doc['id']}/sheets", headers=hdr(auth))
        assert r.status_code == 200 and r.json()["sheets"], r.text[:200]
        return
    r = client.get(f"{URL}/{doc['id']}/preview", headers=hdr(auth))
    assert r.status_code == 200 and r.content.startswith(b"%PDF")


def test_every_kind_has_parts_that_can_be_shaped(client, world):
    for kind in snapshot.KINDS.keys() - {"research_report", "risk_heatmap", "dashboard", "supplier_email"}:  # these have files of their own
        doc = make(client, world, kind=kind)
        was = open_(client, world, doc["id"])
        assert shown(was) and all(p["number"] or p["empty"] for p in shown(was)), kind
        added = change(client, world, doc["id"], *[{"do": "add", "add": a["type"]} for a in was["add"] if a["type"] != "text"],
                       {"do": "add", "add": "text", "title": "Our ask", "text": "Approve a second source."})  # fmt: skip
        assert part(added, "text")["heading"] == "Our ask", (kind, added["not_done"])
        files(client, world, added)
        movable = [p for p in shown(added) if not p["fixed"]]
        out = change(client, world, doc["id"], {"do": "remove", "part": movable[0]["id"]},
                     {"do": "move", "part": movable[-1]["id"], "to": 2}, {"do": "rename", "part": movable[1]["id"], "title": "Mine"})  # fmt: skip
        assert part(out, movable[0]["type"])["removed"] and len(out["done"]) >= 2, (kind, out["not_done"])
        files(client, world, out)
        back = change(client, world, doc["id"], {"do": "restore", "part": movable[0]["id"]})
        assert not part(back, movable[0]["type"])["removed"]


def test_slide_numbers_are_what_a_person_counts(client, world):
    doc = make(client, world)
    was = open_(client, world, doc["id"])
    words = slides(client, world, doc["id"])
    assert [p["type"] for p in shown(was)][0] == "cover"
    for p in shown(was):
        if p["number"] and p["type"] != "cover":
            assert p["heading"] in words[p["number"] - 1], p["type"]
    fourth = next(p for p in shown(was) if p["number"] and p["number"] <= 4 <= p["last"])
    out = change(client, world, doc["id"], {"do": "remove", "part": fourth["id"]})
    assert out["version"] == 2 and len(slides(client, world, doc["id"])) == len(words) - (fourth["last"] - fourth["number"] + 1)
    assert [p["number"] for p in shown(out) if p["number"]] == sorted({p["number"] for p in shown(out) if p["number"]})
    assert max(p["last"] or 0 for p in shown(out)) == len(slides(client, world, doc["id"]))
    # the cover stays, a second removal is said rather than done, and nothing changed means no new version
    cover = part(out, "cover")
    again = change(client, world, doc["id"], {"do": "remove", "part": cover["id"]}, {"do": "remove", "part": fourth["id"]},
                   {"do": "move", "part": cover["id"], "to": 3}, {"do": "remove", "part": "p999"})  # fmt: skip
    assert again["version"] == 2 and again["done"] == [] and len(again["not_done"]) == 4


def test_undo_walks_back_and_an_old_version_can_be_taken_again(client, world):
    doc = make(client, world)
    first = slides(client, world, doc["id"])
    risks = part(open_(client, world, doc["id"]), "top_risks")
    change(client, world, doc["id"], {"do": "rename", "part": risks["id"], "title": "Second"})
    change(client, world, doc["id"], {"do": "rename", "part": risks["id"], "title": "Third"})
    r = restore(client, world, doc["id"])
    assert r.status_code == 200 and r.json()["version"] == 4 and part(r.json(), "top_risks")["heading"] == "Second"
    r = restore(client, world, doc["id"])
    assert part(r.json(), "top_risks")["title"] is None and slides(client, world, doc["id"]) == first
    r = restore(client, world, doc["id"])
    assert r.status_code == 422 and "nothing to undo" in r.json()["detail"]
    r = restore(client, world, doc["id"], version=3)
    assert part(r.json(), "top_risks")["heading"] == "Third"
    assert part(restore(client, world, doc["id"]).json(), "top_risks")["title"] is None  # going back can be undone
    old = open_(client, world, doc["id"], version=2)
    assert old["shown"] == 2 and part(old, "top_risks")["heading"] == "Second" and old["version"] > 2
    assert restore(client, world, doc["id"], version=99).status_code == 404


def test_two_changes_at_once_both_count(client, world):
    doc = make(client, world)
    was = open_(client, world, doc["id"])
    ids = [part(was, t)["id"] for t in ("stand", "top_risks", "suppliers", "actions")]
    with ThreadPoolExecutor(4) as pool:
        list(pool.map(lambda i: change(client, world, doc["id"], {"do": "rename", "part": ids[i], "title": f"Mine {i}"}), range(4)))
    now = open_(client, world, doc["id"])
    assert now["version"] == 5 and sorted(p["title"] for p in now["parts"] if p["title"]) == [f"Mine {i}" for i in range(4)]


def test_update_with_todays_data_keeps_the_shape(client, owner_db, world):
    doc = make(client, world)
    was = open_(client, world, doc["id"])
    change(client, world, doc["id"], {"do": "remove", "part": part(was, "map")["id"]},
           {"do": "add", "add": "text", "title": "Ask", "text": "Approve it."})  # fmt: skip
    owner_db.execute("UPDATE biz.risks SET status = 'dismissed' WHERE workspace_id = %s", (world["workspace_id"],))
    r = client.post(f"{URL}/{doc['id']}/refresh", headers=hdr(world))
    now = open_(client, world, doc["id"])
    assert r.json()["summary"] == "No open risks" and part(now, "map")["removed"] and part(now, "text")["text"] == "Approve it."
    files(client, world, now)


def test_a_version_made_before_parts_existed_can_be_shaped(client, owner_db, world):
    doc = make(client, world)
    owner_db.execute("UPDATE biz.agent_document_versions SET snapshot = snapshot - 'more' - 'workspace' WHERE document_id = %s", (doc["id"],))
    was = open_(client, world, doc["id"])
    files(client, world, was)
    renamed = change(client, world, doc["id"], {"do": "rename", "part": part(was, "stand")["id"], "title": "Now"})
    assert len(renamed["done"]) == 1
    out = change(client, world, doc["id"], {"do": "add", "add": "spend"})
    assert "today’s data" in out["done"][0]
    assert out["not_done"] == []
    assert part(out, "spend")["number"]
    assert part(out, "stand")["title"] == "Now"
    files(client, world, out)


def test_the_parts_are_private_and_a_viewer_shapes_their_own(client, owner_db, world):
    mine = make(client, world)
    executive = join(client, owner_db, world, "viewer", "executive")
    outsider = sign_up(client, workspace="Other")
    for who in (executive, outsider):
        h = hdr(who)
        assert client.post(f"{URL}/{mine['id']}/changes", json={"changes": [{"do": "title", "title": "x"}]}, headers=h).status_code == 404
        assert client.post(f"{URL}/{mine['id']}/restore", json={}, headers=h).status_code == 404
        assert client.get(f"{URL}/{mine['id']}/preview", headers=h).status_code == 404
        assert client.post(TEMPLATES, json={"document_id": mine["id"], "name": "Taken"}, headers=h).status_code == 404
    theirs = make(client, executive)
    out = change(client, executive, theirs["id"], {"do": "remove", "part": part(open_(client, executive, theirs["id"]), "map")["id"]})
    assert out["version"] == 2


def test_bad_changes_are_refused(client, world):
    doc = make(client, world)
    for body in ({}, {"changes": []}, {"changes": [{"do": "explode"}]}, {"changes": [{"do": "add", "add": "poem"}]},
                 {"changes": [{"do": "title", "title": "x", "sql": "drop"}]}, {"changes": [{"do": "remove"}] * 31}):  # fmt: skip
        assert client.post(f"{URL}/{doc['id']}/changes", json=body, headers=hdr(world)).status_code == 422, body


# --- the company look ----------------------------------------------------------------------------------------


def picture(size=(400, 100), colour=(20, 90, 200, 255), fmt="PNG") -> str:
    from PIL import Image

    out = io.BytesIO()
    image = Image.new("RGBA", size, colour)
    image.convert("RGB" if fmt == "JPEG" else "RGBA").save(out, fmt)
    return base64.b64encode(out.getvalue()).decode()


def inside(client, auth, doc_id, fmt) -> tuple[bytes, list[str]]:
    r = client.get(f"{URL}/{doc_id}/download?format={fmt}", headers=hdr(auth))
    assert r.status_code == 200, r.text
    names = zipfile.ZipFile(io.BytesIO(r.content)).namelist() if fmt != "pdf" else []
    return r.content, names


def test_the_look_is_on_every_new_file_and_a_version_keeps_its_own(client, owner_db, world):
    before = make(client, world, kind="executive_brief")
    r = client.put(LOOK, json={"name": "Atlas Group", "accent": "1b7f4d", "logo": picture(fmt="JPEG")}, headers=hdr(world))
    assert r.status_code == 200, r.text
    matches("AgentLook", r.json())
    assert r.json()["accent"] == "#1B7F4D" and r.json()["logo"].startswith("data:image/png;base64,") and r.json()["can_edit"]
    old = open_(client, world, before["id"])
    assert old["look_differs"] and "media" not in str(inside(client, world, before["id"], "docx")[1])

    doc = make(client, world, kind="executive_brief")
    assert not open_(client, world, doc["id"])["look_differs"]
    for fmt in ("docx", "pptx", "xlsx"):
        assert any("media/" in n for n in inside(client, world, doc["id"], fmt)[1]), fmt
    assert b"/Image" in inside(client, world, doc["id"], "pdf")[0]
    assert "Atlas Group" in "\n".join(slides(client, world, doc["id"]))

    out = change(client, world, before["id"], {"do": "look"})
    assert not out["look_differs"] and out["version"] == 2
    assert client.put(LOOK, json={"logo": None}, headers=hdr(world)).json()["accent"] == "#1B7F4D"  # left out stays
    assert client.delete(LOOK, headers=hdr(world)).status_code == 204
    assert client.get(LOOK, headers=hdr(world)).json()["company"] == "Atlas"
    assert any("media/" in n for n in inside(client, world, doc["id"], "docx")[1])  # that version was made with it


def test_only_an_admin_sets_the_look_and_it_is_the_workspaces_own(client, owner_db, world):
    for who in (join(client, owner_db, world, "editor"), join(client, owner_db, world, "viewer", "executive"),
                join(client, owner_db, world, "admin", "executive")):  # fmt: skip
        assert client.put(LOOK, json={"name": "x"}, headers=hdr(who)).status_code == 403
        assert client.delete(LOOK, headers=hdr(who)).status_code == 403
        assert client.get(LOOK, headers=hdr(who)).json()["can_edit"] is False
    client.put(LOOK, json={"name": "Atlas Group"}, headers=hdr(world))
    outsider = sign_up(client, workspace="Other")
    assert client.get(LOOK, headers=hdr(outsider)).json()["name"] is None


@pytest.mark.parametrize("bad", [
    {"accent": "#FFEE88"}, {"accent": "green"}, {"logo": "not base64 at all!"},
    {"logo": base64.b64encode(b"<svg xmlns='http://www.w3.org/2000/svg'/>").decode()},
    {"logo": base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"0" * 100).decode()},
    {"logo": base64.b64encode(b"\xff\xd8\xff" + b"0" * 530_000).decode()},
])  # fmt: skip
def test_a_bad_colour_or_picture_is_refused_and_nothing_changes(client, world, bad):
    client.put(LOOK, json={"name": "Kept"}, headers=hdr(world))
    assert client.put(LOOK, json=bad, headers=hdr(world)).status_code == 422
    look = client.get(LOOK, headers=hdr(world)).json()
    assert (look["name"], look["accent"], look["logo"]) == ("Kept", None, None)


def test_the_picture_is_drawn_again_and_never_kept_as_sent(client, owner_db, world):
    from PIL import Image

    out = io.BytesIO()
    Image.new("RGB", (3000, 3000), (200, 30, 30)).save(out, "PNG")
    sent = out.getvalue() + b"<script>alert(1)</script>"
    r = client.put(LOOK, json={"logo": base64.b64encode(sent).decode()}, headers=hdr(world))
    assert r.status_code == 200, r.text
    kept = bytes(owner_db.execute("SELECT logo FROM biz.agent_looks WHERE workspace_id = %s", (world["workspace_id"],)).fetchone()["logo"])
    assert b"script" not in kept and max(Image.open(io.BytesIO(kept)).size) <= 600


# --- templates -------------------------------------------------------------------------------------------------


def test_a_template_keeps_the_shape_and_words_but_no_data(client, owner_db, world):
    doc = make(client, world)
    was = open_(client, world, doc["id"])
    change(client, world, doc["id"], {"do": "remove", "part": part(was, "map")["id"]},
           {"do": "add", "add": "text", "title": "Our ask", "text": "Approve a second source."})  # fmt: skip
    r = client.post(TEMPLATES, json={"document_id": doc["id"], "name": "  Board   monthly "}, headers=hdr(world))
    assert r.status_code == 201, r.text
    matches("AgentTemplate", r.json())
    kept = r.json()
    assert kept["name"] == "Board monthly" and not kept["shared"] and "Our ask" in kept["parts"]
    stored = owner_db.execute("SELECT parts FROM biz.agent_templates").fetchone()["parts"]
    assert not any(word in json.dumps(stored) for word in ("risks\":", "score", "spend\":"))
    assert client.post(TEMPLATES, json={"document_id": doc["id"], "name": "board MONTHLY"}, headers=hdr(world)).status_code == 422
    assert client.post(TEMPLATES, json={"document_id": doc["id"], "name": "Monthly board pack"}, headers=hdr(world)).status_code == 422

    made = client.post(f"{TEMPLATES}/{kept['id']}/document", json={"title": "January"}, headers=hdr(world))
    assert made.status_code == 201, made.text
    new = open_(client, world, made.json()["id"])
    assert [p["type"] for p in shown(new)] == [p["type"] for p in shown(open_(client, world, doc["id"]))]
    assert part(new, "map")["removed"] and part(new, "text")["text"] == "Approve a second source."


def test_templates_are_private_until_shared_and_only_the_maker_changes_them(client, owner_db, world):
    doc = make(client, world)
    mine = client.post(TEMPLATES, json={"document_id": doc["id"], "name": "Mine"}, headers=hdr(world)).json()
    other = join(client, owner_db, world, "editor")
    outsider = sign_up(client, workspace="Other")

    def names(who):
        r = client.get(TEMPLATES, headers=hdr(who))
        matches("AgentTemplateList", r.json())
        return [t["name"] for t in r.json()["items"] if not t["builtin"]]

    assert names(other) == [] and client.post(f"{TEMPLATES}/{mine['id']}/document", json={}, headers=hdr(other)).status_code == 404
    assert client.patch(f"{TEMPLATES}/{mine['id']}", json={"shared": True}, headers=hdr(world)).json()["shared"]
    assert names(other) == ["Mine"] and names(outsider) == []
    assert client.post(f"{TEMPLATES}/{mine['id']}/document", json={}, headers=hdr(other)).status_code == 201
    assert client.patch(f"{TEMPLATES}/{mine['id']}", json={"name": "Theirs"}, headers=hdr(other)).status_code == 404
    assert client.delete(f"{TEMPLATES}/{mine['id']}", headers=hdr(other)).status_code == 404
    assert client.post(f"{TEMPLATES}/{mine['id']}/document", json={}, headers=hdr(outsider)).status_code == 404
    assert client.delete(f"{TEMPLATES}/board-pack", headers=hdr(world)).status_code == 404
    assert client.delete(f"{TEMPLATES}/{mine['id']}", headers=hdr(world)).status_code == 204
    assert client.delete(f"{TEMPLATES}/{mine['id']}", headers=hdr(world)).status_code == 404


def test_the_built_in_templates_make_documents(client, world, monkeypatch):
    listed = client.get(TEMPLATES, headers=hdr(world)).json()["items"]
    assert [t["name"] for t in listed] == ["Monthly board pack", "Supplier review", "One-page status"]
    for t in listed:
        r = client.post(f"{TEMPLATES}/{t['id']}/document", json={}, headers=hdr(world))
        assert r.status_code == 201, r.text
        files(client, world, r.json())
    monkeypatch.setattr(documents, "MAX_DOCUMENTS", 1)
    assert client.post(f"{TEMPLATES}/board-pack/document", json={}, headers=hdr(world)).status_code == 422
    assert client.post(f"{TEMPLATES}/nothing/document", json={}, headers=hdr(world)).status_code == 404


# --- by asking -------------------------------------------------------------------------------------------------


def turn(client, fake_http, me, text: str, tool: str, args: dict, chat_id=None):
    """One message whose model calls ``tool`` once: ``(what the tool returned, the answer)``."""
    seen: list[dict] = []
    sol(client, fake_http, calls((tool, args)), say(lambda body: (seen.append(last_result(body)), "Done.")[1]))
    r = ask(client, me, text, chat_id)
    assert r.status_code == 201, r.text
    return seen[-1], r.json()


HIS = ("Create a 10-slide presentation for our board covering our biggest risks, financial exposure, affected suppliers "
       "and recommended actions. Use our company branding.")  # fmt: skip
THEN = "Remove slide four, add a comparison chart and make the recommendations more concise."


def test_his_two_requests(client, team, fake_http):
    me = team["sana"]
    made, answer = turn(client, fake_http, me, HIS, "make_document",
                        {"kind": "board_deck", "slides": 10, "audience": "board", "branding": True,
                         "parts": ["top_risks", "spend", "suppliers", "actions"]})  # fmt: skip
    card = answer["assistant_message"]["cards"][0]
    doc = card["document"]
    words = slides(client, me, doc["id"])
    assert len(words) == 10 or any(f"{len(words)} slides, not 10" in said for said in made["tell_them"])
    assert "For the board" in words[0] and any("No company look" in said for said in made["tell_them"])
    before = open_(client, me, doc["id"])
    fourth = next(p for p in shown(before) if p["number"] == 4)

    out, answer = turn(client, fake_http, me, THEN, "edit_document", {"changes": [
        {"do": "remove", "part": "slide four"}, {"do": "add", "add": "compare"},
        {"do": "shorter", "part": "the recommendations"}]}, answer["chat_id"])  # fmt: skip
    after = open_(client, me, doc["id"])
    assert after["version"] == 2 and part(after, fourth["type"])["removed"]  # one new version for the three changes
    assert answer["assistant_message"]["cards"][0]["change"].startswith("Removed") and part(after, "actions")["detail"] == "short"
    assert out["not_done"] == [] or "two suppliers" in out["not_done"][0]

    turn(client, fake_http, me, "Undo that", "edit_document", {"changes": [{"do": "undo"}]}, answer["chat_id"])
    assert slides(client, me, doc["id"]) == words


def test_parts_named_by_asking_and_what_cannot_be_named(client, team, fake_http):
    me = team["sana"]
    doc = make(client, me)
    out, _ = turn(client, fake_http, me, "Remove the heat map and the last slide", "edit_document",
                  {"changes": [{"do": "remove", "part": "heat map"}, {"do": "remove", "part": "last"}]})  # fmt: skip
    assert part(open_(client, me, doc["id"]), "map")["removed"] and out["version"] == 2
    for ref in ("slide 40", "the poem"):
        out, _ = turn(client, fake_http, me, f"Remove {ref}", "edit_document", {"changes": [{"do": "remove", "part": ref}]})
        assert "There are:" in out["error"]
    assert open_(client, me, doc["id"])["version"] == 2
    # the model's own words do not get in unasked, and a number must have a source
    for text, message in (("Remove the map", "Buy everything now."), ("Add a note", "We will lose 4471 million.")):
        out, _ = turn(client, fake_http, me, text, "edit_document", {"changes": [{"do": "add_text", "title": "Note", "text": message}]})
        assert out["error"], text
    assert open_(client, me, doc["id"])["version"] == 2


def test_the_look_and_a_shared_template_wait_for_a_click(client, team, fake_http, owner_db):
    me, bilal = team["sana"], team["bilal"]
    out, _ = turn(client, fake_http, bilal, "Use our green #1B7F4D", "set_company_look", {"colour": "#1B7F4D"})
    assert "admin" in out["error"]
    out, answer = turn(client, fake_http, me, "Use our green #1B7F4D", "set_company_look", {"colour": "#1B7F4D"})
    card = answer["assistant_message"]["cards"][0]
    matches("AssistantProposalCard", card)
    assert client.get(LOOK, headers=hdr(me)).json()["accent"] is None
    url = f"/v1/assistant/messages/{answer['assistant_message']['id']}/proposals/0"
    assert client.post(url, headers=hdr(me), json={"decision": "confirm"}).status_code == 200
    assert client.get(LOOK, headers=hdr(bilal)).json()["accent"] == "#1B7F4D"

    make(client, me)
    out, answer = turn(client, fake_http, me, "Save this as a template called Weekly pack and share it with the team",
                       "save_template", {"name": "Weekly pack", "share_with_team": True})  # fmt: skip
    listed = lambda: [t["name"] for t in client.get(TEMPLATES, headers=hdr(bilal)).json()["items"] if not t["builtin"]]
    assert listed() == []
    url = f"/v1/assistant/messages/{answer['assistant_message']['id']}/proposals/0"
    assert client.post(url, headers=hdr(me), json={"decision": "confirm"}).status_code == 200
    assert listed() == ["Weekly pack"]
    turn(client, fake_http, bilal, "Make the weekly pack", "make_document", {"kind": "board_deck", "template": "weekly pack"})
    assert client.get(URL, headers=hdr(bilal)).json()["items"][0]["title"] == "Weekly pack"
