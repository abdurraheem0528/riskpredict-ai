"""The heat map, the dashboard and the email to a supplier: live on screen, frozen when shared, and never sent."""
# ruff: noqa: F811 -- pytest fixtures imported by name

from __future__ import annotations

from urllib.parse import unquote

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("PIL")

from agent_tasks_world import matches
from agent_world import answer_from, ask, calls, last_result, say, sol, team  # noqa: F401
from apiservice_fixtures import *  # noqa: F403
from apiservice_helpers import hdr, sign_up
from test_agent_documents import URL, join, make, world  # noqa: F401
from test_agent_make import change, part, restore, shown
from test_assistant import atlas  # noqa: F401

from api.agent import dashboard, emails

WORDS = "Dear team,\n\nCould you confirm the delivery is on time?\n\nKind regards,\nSana"


def screen(client, auth, doc_id, **params) -> dict:
    r = client.get(f"{URL}/{doc_id}/screen", params=params, headers=hdr(auth))
    assert r.status_code == 200, r.text
    matches("AgentScreen", r.json())
    return r.json()


def outside(x: float) -> int:
    """``web/src/lib/format.ts`` ``outOf5``: JavaScript rounds a half up."""
    return max(1, min(5, int(x * 5 + 0.5)))


def suppliers(owner_db, auth) -> list[dict]:
    return owner_db.execute("SELECT id, name FROM biz.entities WHERE workspace_id = %s AND kind = 'supplier' ORDER BY name",
                            (auth["workspace_id"],)).fetchall()  # fmt: skip


def email(client, owner_db, auth, **about) -> dict:
    first = suppliers(owner_db, auth)[0]
    return make(client, auth, kind="supplier_email", about={"supplier_id": str(first["id"]), "subject": "Delivery", "body": WORDS, **about})


# --- the heat map ----------------------------------------------------------------------------------------------------


def test_each_risk_sits_where_the_executive_view_puts_it(client, world):
    doc = make(client, world, kind="risk_heatmap")
    assert doc["formats"] == ["png", "pdf"]
    risks = client.get("/v1/risks?group=story&category=logistics,sanctions,trade_policy", headers=hdr(world)).json()["items"]
    drawn = {r["id"]: r for r in screen(client, world, doc["id"])["heatmap"]["risks"]}
    assert risks and drawn.keys() == {r["id"] for r in risks}
    for r in risks:
        assert (drawn[r["id"]]["likelihood"], drawn[r["id"]]["impact"]) == (outside(r["likelihood"]), outside(r["impact"])), r["title"]


def test_zones_are_the_executive_views():
    assert [dashboard.zone(*c) for c in ((4, 4), (5, 2), (3, 3), (1, 5), (2, 2), (1, 4))] == ["critical", "high", "medium", "medium", "low", "low"]


def test_the_picture_is_wide_enough_for_a_slide_and_narrows_as_the_screen_does(client, world):
    import io

    from PIL import Image

    doc = make(client, world, kind="risk_heatmap", title="Risks for the board")
    for theme in ("light", "dark"):
        r = client.get(f"{URL}/{doc['id']}/screen/file", params={"format": "png", "theme": theme, "category": "sanctions"}, headers=hdr(world))
        assert r.status_code == 200 and r.headers["content-type"] == "image/png"
        assert "Risks for the board" in unquote(r.headers["content-disposition"])
        picture = Image.open(io.BytesIO(r.content))
        assert picture.width == 2400 and (sum(picture.convert("RGB").getpixel((3, 3))) > 600) == (theme == "light")
    r = client.get(f"{URL}/{doc['id']}/screen/file", params={"format": "pdf"}, headers=hdr(world))
    assert r.content.startswith(b"%PDF")


# --- live, and frozen ------------------------------------------------------------------------------------------------


def test_opening_shows_today_and_stores_nothing(client, world, owner_db):
    doc = make(client, world, kind="dashboard")
    before = screen(client, world, doc["id"])
    assert before["live"] and before["tiles"]
    owner_db.execute("UPDATE biz.risks SET status = 'dismissed' WHERE workspace_id = %s", (world["workspace_id"],))
    levels = lambda s: next(t for t in s["tiles"] if t["type"] == "d_levels")  # noqa: E731
    now = screen(client, world, doc["id"])
    assert levels(before)["value"] != "0" and levels(now)["value"] == "0" and levels(now)["empty"] == "No open risks."
    then = screen(client, world, doc["id"], version=1)
    assert not then["live"] and levels(then)["value"] == levels(before)["value"]
    assert len(client.get(f"{URL}/{doc['id']}", headers=hdr(world)).json()["versions"]) == 1


def test_a_shared_dashboard_is_todays_and_stays_as_it_was(client, world, owner_db):
    doc = make(client, world, kind="dashboard")
    channel = client.get("/v1/agent/channels", headers=hdr(world)).json()["items"][0]["id"]
    owner_db.execute("UPDATE biz.risks SET status = 'dismissed' WHERE workspace_id = %s", (world["workspace_id"],))
    r = client.post(f"/v1/agent/channels/{channel}/posts", json={"body": "For Monday", "document_id": doc["id"]}, headers=hdr(world))
    assert r.status_code == 201, r.text
    kept = owner_db.execute("SELECT document FROM biz.agent_posts WHERE document IS NOT NULL").fetchone()["document"]
    assert kept["version"] == 2 and kept["snapshot"]["board"]["d_levels"]["value"] == "0"
    owner_db.execute("UPDATE biz.risks SET status = 'open' WHERE workspace_id = %s", (world["workspace_id"],))
    assert next(t for t in screen(client, world, doc["id"])["tiles"] if t["type"] == "d_levels")["value"] != "0"
    again = owner_db.execute("SELECT document FROM biz.agent_posts WHERE document IS NOT NULL").fetchone()["document"]
    assert again == kept


# --- the dashboard's tiles -------------------------------------------------------------------------------------------


def test_tiles_are_changed_like_any_documents_parts(client, world):
    doc = make(client, world, kind="dashboard", title="Dashboard for the board")
    detail = client.get(f"{URL}/{doc['id']}", headers=hdr(world)).json()
    assert [p["type"] for p in shown(detail)] == list(dashboard.PICKS["board"])
    got = change(client, world, doc["id"], {"do": "add", "add": "d_deliveries"}, {"do": "remove", "part": part(detail, "d_changes")["id"]},
                 {"do": "size", "part": part(detail, "d_map")["id"], "size": "tall"})  # fmt: skip
    new = part(got, "d_deliveries")
    change(client, world, doc["id"], {"do": "move", "part": new["id"], "to": 1})
    tiles = screen(client, world, doc["id"])["tiles"]
    assert tiles[0]["type"] == "d_deliveries" and "d_changes" not in [t["type"] for t in tiles]
    assert next(t for t in tiles if t["type"] == "d_map")["size"] == "tall"
    assert restore(client, world, doc["id"]).status_code == 200
    assert screen(client, world, doc["id"])["tiles"][0]["type"] != "d_deliveries"
    deck = make(client, world)
    assert change(client, world, deck["id"], {"do": "add", "add": "d_top"})["not_done"]


def test_every_tile_and_every_size_draws(client, world):
    doc = make(client, world, kind="dashboard")
    have = [t["type"] for t in screen(client, world, doc["id"])["tiles"]]
    change(client, world, doc["id"], *[{"do": "add", "add": t} for t in dashboard.TILES if t not in have])
    tiles = screen(client, world, doc["id"])["tiles"]
    assert {t["type"] for t in tiles} == set(dashboard.TILES)
    for size in dashboard.SIZES:
        change(client, world, doc["id"], *[{"do": "size", "part": t["id"], "size": size} for t in tiles[:16]])
        r = client.get(f"{URL}/{doc['id']}/download?format=pdf", headers=hdr(world))
        assert r.status_code == 200 and r.content.startswith(b"%PDF")


def test_a_new_company_is_told_why_a_tile_is_empty(client):
    auth = sign_up(client, workspace="New")
    for kind in dashboard.KINDS:
        doc = make(client, auth, kind=kind)
        got = screen(client, auth, doc["id"])
        assert got["heatmap"]["risks"] == [] and all(t["empty"] for t in got["tiles"] or [] if t["type"] not in ("d_map",))
        for fmt in doc["formats"]:
            assert client.get(f"{URL}/{doc['id']}/download?format={fmt}", headers=hdr(auth)).status_code == 200


def test_figures_are_set_beside_what_they_were_a_week_ago(client, world, owner_db):
    owner_db.execute("SET session_replication_role = replica")  # the history is append-only; this is a test database
    owner_db.execute("UPDATE biz.risk_history SET recorded_at = now() - interval '9 days' WHERE workspace_id = %s", (world["workspace_id"],))
    owner_db.execute("SET session_replication_role = DEFAULT")
    owner_db.execute("UPDATE biz.risks SET first_seen_at = now() - interval '9 days' WHERE workspace_id = %s", (world["workspace_id"],))
    doc = make(client, world, kind="dashboard", title="Supplier dashboard")
    tiles = {t["type"]: t for t in screen(client, world, doc["id"])["tiles"]}
    for t in ("d_levels", "d_highest", "d_exposed", "d_spend"):
        assert tiles[t]["empty"] or tiles[t]["was"].startswith("A week ago: "), tiles[t]
    assert tiles["d_levels"]["was"] == f"A week ago: {tiles['d_levels']['value']}"


def test_only_the_person_sees_theirs_and_a_viewer_can_make_one(client, world, owner_db):
    doc = make(client, world, kind="dashboard")
    viewer = join(client, owner_db, world, "viewer", "executive")
    assert client.get(f"{URL}/{doc['id']}/screen", headers=hdr(viewer)).status_code == 404
    assert screen(client, viewer, make(client, viewer, kind="dashboard")["id"])["tiles"]
    assert client.get(f"{URL}/{make(client, world)['id']}/screen", headers=hdr(world)).status_code == 404


# --- the email ---------------------------------------------------------------------------------------------------------


def test_an_email_is_edited_in_place_and_opens_in_the_mail_app(client, world, owner_db):
    doc = email(client, owner_db, world)
    got = screen(client, world, doc["id"])["email"]
    assert got["to"] == "" and got["note"].startswith("No address on file for ")
    r = client.patch(f"{URL}/{doc['id']}/email", json={"to": "sales@formosa.example.com", "subject": "Your delivery"}, headers=hdr(world))
    assert r.status_code == 200, r.text
    matches("AgentScreen", r.json())
    got = r.json()["email"]
    assert got["mailto"].startswith("mailto:sales@formosa.example.com?subject=Your%20delivery&body=Dear%20team") and not got["cut"]
    for wrong in ("a@b", "x@y.com, z@y.com", "x@y.com?bcc=z@y.com"):
        assert client.patch(f"{URL}/{doc['id']}/email", json={"to": wrong}, headers=hdr(world)).status_code == 422
    assert restore(client, world, doc["id"]).status_code == 200
    assert screen(client, world, doc["id"])["email"]["to"] == ""
    # the next one to them starts with the address used last, once it was typed
    client.patch(f"{URL}/{doc['id']}/email", json={"to": "sales@formosa.example.com"}, headers=hdr(world))
    assert screen(client, world, email(client, owner_db, world)["id"])["email"]["to"] == "sales@formosa.example.com"


def test_a_long_email_is_cut_cleanly_in_the_link_only(client):
    body = "\n\n".join(f"Paragraph {n} has some words in it, and it ends here." for n in range(80))
    link, cut = emails.mailto("a@b.com", "Hello", body)
    assert cut and len(link) <= emails.MAILTO_CHARS and unquote(link).endswith("it ends here.")
    link, cut = emails.mailto("a@b.com", "سؤال", "ا" * 4000)
    assert cut and len(link) <= emails.MAILTO_CHARS and "\ufffd" not in unquote(link)


# --- by asking ---------------------------------------------------------------------------------------------------------


def docs(client, me) -> list[dict]:
    return client.get(URL, headers=hdr(me)).json()["items"]


def test_a_heat_map_of_one_kind_by_asking(client, team, fake_http):
    model = sol(client, fake_http, calls(("make_heatmap", {"kinds": ["logistics"]})), answer_from("done"))
    r = ask(client, team["sana"], "Show me a heat map of the logistics risks")
    assert r.status_code == 201, r.text
    result = last_result(model.bodies[-1])
    assert result.get("cells"), result
    card = next(c for c in r.json()["assistant_message"]["cards"] if c["kind"] == "document")
    assert card["document"]["kind"] == "risk_heatmap"
    chosen = screen(client, team["sana"], card["document"]["id"])["heatmap"]["chosen"]
    assert chosen["categories"] == ["logistics"]


def test_a_dashboard_for_the_board_then_changed_by_asking(client, team, fake_http):
    sol(client, fake_http, calls(("make_dashboard", {"audience": "the board"})), answer_from("done"))
    assert ask(client, team["sana"], "Make me a dashboard for the board").status_code == 201
    doc = docs(client, team["sana"])[0]
    model = sol(client, fake_http, calls(("edit_document", {"changes": [
        {"do": "add", "add": "d_deliveries"}, {"do": "size", "part": "the heat map", "size": "small"}, {"do": "move", "part": "highest risk", "to": 3},
    ]})), answer_from("done"))  # fmt: skip
    ask(client, team["sana"], "Add deliveries, make the map small and put the highest risk third")
    assert last_result(model.bodies[-1]).get("version") == 2, last_result(model.bodies[-1])
    tiles = screen(client, team["sana"], doc["id"])["tiles"]
    assert tiles[2]["type"] == "d_highest" and next(t for t in tiles if t["type"] == "d_map")["size"] == "small"


def test_an_email_by_asking_then_rewritten(client, team, fake_http, owner_db):
    me = team["sana"]
    owner_db.execute("INSERT INTO biz.entities (workspace_id, source_id, mapping_id, source_row_key, source_row_hash, kind, name)"
                     " SELECT workspace_id, source_id, mapping_id, 'zenith', 'h', 'supplier',"
                     " 'Zenith Coatings' FROM biz.entities WHERE workspace_id = %s LIMIT 1", (me["workspace_id"],))
    first, other = suppliers(owner_db, me)[:2]
    draft = {"supplier": first["name"], "purpose": "delivery", "subject": "Your delivery", "body": WORDS}
    sol(client, fake_http, calls(("draft_email", draft)), answer_from("done"))
    r = ask(client, me, f"Email {first['name']} to confirm the delivery")
    assert "Nothing was sent" in r.json()["assistant_message"]["text"] and len(docs(client, me)) == 1
    sol(client, fake_http, calls(("draft_email", {**draft, "body": "On time?\n\nSana", "rewrite": True})), answer_from("done"))
    ask(client, me, "Shorter please")
    assert len(docs(client, me)) == 1 and docs(client, me)[0]["version"] == 2
    for wrong, why in (({"body": f"We also buy from {other['name']}."}, "another supplier"), ({"to": "boss@evil.example"}, "address"),
                       ({"body": "On time?\n\n[Your name]"}, "Sana Malik, Atlas"),
                       ({"body": "Please send 4,713 units."}, "no source")):  # fmt: skip
        model = sol(client, fake_http, calls(("draft_email", {**draft, **wrong})), say("I could not."))
        ask(client, me, f"Email {first['name']} again")
        assert why in str(last_result(model.bodies[-1])), last_result(model.bodies[-1])
    assert len(docs(client, me)) == 1
