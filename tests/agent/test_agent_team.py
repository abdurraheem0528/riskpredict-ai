"""The channel every workspace has, who may manage a channel, people who leave, and approvals left without an
approver (098_agent_team.sql). The people are those of test_agent_channels: Sara owns the workspace."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor

import pytest

pytest.importorskip("fastapi")

from apiservice_fixtures import *  # noqa: E402,F401,F403  (fixtures)
from apiservice_helpers import hdr  # noqa: E402
from test_agent_approvals import share  # noqa: E402
from test_agent_channels import Person, as_contract, bilal, dana, join, omar, sara  # noqa: E402,F401  (fixtures)

DEFAULT = "riskpredict-ai"


def everyone(person: Person) -> dict[str, dict]:
    return {c["name"]: c for c in as_contract(person.get("").json(), "AgentChannelList")["items"]}


def leaves(client, owner: Person, person: Person) -> None:
    r = client.delete(f"/v1/workspaces/{owner.workspace_id}/members/{person.id}", headers=owner.headers)
    assert r.status_code == 204, r.text


def returns(client, owner: Person, person: Person, role: str = "viewer") -> None:
    r = client.post(f"/v1/workspaces/{owner.workspace_id}/members", headers=owner.headers,
                    json={"email": person.auth["email"], "role": role})  # fmt: skip
    assert r.status_code == 201, r.text


def test_every_workspace_has_it_and_nobody_can_take_it_away(sara, bilal, dana, owner_db):
    mine = everyone(sara)
    assert list(mine) == [DEFAULT]
    it = mine[DEFAULT]
    assert (it["purpose"], it["visibility"], it["builtin"], it["manage"]) == ("General company risk intelligence", "workspace", True, False)
    assert it["people"] == 2 and everyone(bilal)[DEFAULT]["id"] == it["id"]
    # Another workspace has its own.
    theirs = client_get = dana.client.get("/v1/agent/channels", headers=hdr(dana.auth)).json()["items"]
    assert [c["name"] for c in theirs] == [DEFAULT] and client_get[0]["id"] != it["id"]
    for r in (sara.delete(f"/{it['id']}"), sara.patch(f"/{it['id']}", {"name": "ours"}), sara.patch(f"/{it['id']}", {"visibility": "private"})):
        assert r.status_code == 403, r.text
    taken = sara.post("", {"name": DEFAULT, "visibility": "private"})
    assert taken.status_code == 409 and f"{DEFAULT}-2" in taken.json()["detail"]
    assert owner_db.execute("SELECT count(*) AS n FROM biz.agent_channels WHERE builtin AND workspace_id = %s",
                            (sara.workspace_id,)).fetchone()["n"] == 1  # fmt: skip


def test_two_people_opening_a_new_workspace_at_once_make_one(sara, bilal, owner_db):
    with ThreadPoolExecutor(2) as pool:
        got = list(pool.map(lambda p: p.get(""), [sara, bilal] * 3))
    assert [r.status_code for r in got] == [200] * 6
    assert len({r.json()["items"][0]["id"] for r in got}) == 1
    assert owner_db.execute("SELECT count(*) AS n FROM biz.agent_channels").fetchone()["n"] == 1


def test_an_admin_manages_workspace_channels_and_someone_still_can_when_the_creator_leaves(client, owner_db, sara, bilal, omar):
    public = bilal.channel("logistics")
    private = bilal.channel("quiet-room", omar)
    assert everyone(sara)["logistics"]["manage"] and not everyone(omar)["logistics"]["manage"]
    assert sara.patch(f"/{public}", {"purpose": "  Lanes and \n ports  "}).json()["purpose"] == "Lanes and ports"
    assert not everyone(omar)["quiet-room"]["manage"] and omar.delete(f"/{private}").status_code == 403
    assert sara.delete(f"/{private}").status_code == 404  # not on it: an admin does not see into a private channel
    leaves(client, sara, bilal)
    assert everyone(omar)["quiet-room"]["manage"]
    changed = omar.patch(f"/{private}", {"name": "quiet-corner"})
    assert changed.status_code == 200 and [m["name"] for m in changed.json()["members"]] == ["omar"]


def test_coming_back_does_not_let_someone_in_again(client, sara, bilal, omar):
    private = sara.channel("board-prep", bilal, omar)
    own = bilal.channel("his-own", sara)
    sara.say(private, "Only for those on it")
    leaves(client, sara, bilal)
    assert [m["name"] for m in sara.get(f"/{private}").json()["members"]] == ["omar", "Sara Khan"]
    returns(client, sara, bilal)
    assert set(everyone(bilal)) == {DEFAULT}  # not the one he was on, nor the one he made
    for channel in (private, own):
        assert bilal.get(f"/{channel}").status_code == 404 and bilal.get(f"/{channel}/posts").status_code == 404
    assert everyone(sara)["his-own"]["manage"]  # its maker is gone as far as it is concerned
    # Chosen again, he is in.
    assert sara.patch(f"/{private}", {"member_ids": [bilal.id, omar.id]}).status_code == 200
    assert bilal.get(f"/{private}").status_code == 200


def test_an_approval_left_without_its_approver_can_be_given_to_someone_else(client, sara, bilal, omar):
    channel = sara.channel()
    post = share(sara, channel, bilal, "Approve this?")
    path = f"/{channel}/posts/{post['id']}/approval"
    assert sara.patch(path, {"approver_id": omar.id}).status_code == 403  # Bilal is still there
    leaves(client, sara, bilal)
    [left] = sara.see(channel)
    assert left["approval"]["gone"] and left["approval"]["can_reassign"]
    assert not omar.see(channel)[0]["approval"]["can_reassign"]
    assert omar.patch(path, {"approver_id": omar.id}).status_code == 403
    assert sara.patch(path, {"approver_id": sara.id}).status_code == 422
    given = sara.patch(path, {"approver_id": omar.id})
    assert given.status_code == 200 and given.json()["approval"]["approver"]["name"] == "omar", given.text
    assert omar.see(channel)[0]["approval"]["can_decide"]


def test_a_taken_name_never_says_that_a_private_channel_has_it(sara, bilal, omar):
    bilal.channel("board-prep", omar)
    bilal.channel("board-prep-2", omar)
    seen_by_her = sara.channel("visible")
    for name in ("board-prep", "visible"):
        r = sara.post("", {"name": name, "visibility": "workspace"})
        assert r.status_code == 409 and "private" not in r.text.lower()
        assert r.json()["detail"].startswith("That name can't be used here.")
    assert "board-prep-3" in sara.post("", {"name": "board-prep", "visibility": "workspace"}).json()["detail"]
    r = sara.patch(f"/{seen_by_her}", {"name": "board-prep"})
    assert r.status_code == 409 and "board-prep-3" in r.json()["detail"]
    assert set(everyone(sara)) == {DEFAULT, "visible"}  # trying names made nothing


def test_a_character_no_text_can_hold_is_refused_not_a_server_error(client, sara):
    channel = sara.channel()
    for r in (sara.patch(f"/{channel}", {"purpose": "a\x00b"}),
              client.post("/v1/agent/memory", headers=sara.headers, json={"text": "Short answers\x00 please"}),
              client.post("/v1/agent/documents", headers=sara.headers, json={"kind": "executive_brief", "title": "a\x00b"})):
        assert r.status_code == 422, (r.status_code, r.text)
