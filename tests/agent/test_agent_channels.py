"""Team channels (api/agent/channels.py): who sees a channel, posts, threads, paging, unread counts and pins.

Sara owns the workspace; Bilal is a viewer, Omar an executive with no display name, Lena an editor. Dana has a
workspace of her own. All rows are test data. Every answer is also checked against docs/contracts/openapi.yaml.
"""

from __future__ import annotations

import functools
import uuid
from pathlib import Path

import pytest

pytest.importorskip("fastapi")

from apiservice_fixtures import *  # noqa: E402,F401,F403  (fixtures)
from apiservice_helpers import hdr, sign_up  # noqa: E402

CHANNELS = "/v1/agent/channels"
SPEC = Path(__file__).resolve().parents[2] / "docs/contracts/openapi.yaml"


# --- helpers (the other channel tests use them too) ---------------------------------------------------


@functools.lru_cache(maxsize=1)
def _components() -> dict:
    yaml = pytest.importorskip("yaml")
    return yaml.safe_load(SPEC.read_text())["components"]


def as_contract(value, schema: str):
    """``value``, after checking it is what the contract calls ``schema``: no field missing, none unknown."""
    jsonschema = pytest.importorskip("jsonschema")
    root = {"$ref": f"#/components/schemas/{schema}", "components": _components()}
    jsonschema.Draft202012Validator(root, format_checker=jsonschema.FormatChecker()).validate(value)
    known = _components()["schemas"][schema].get("properties")
    if known and isinstance(value, dict):
        assert set(value) <= set(known), f"{schema} has no {set(value) - set(known)}"
    return value


class Person:
    """Someone signed in, looking at Sara's workspace."""

    def __init__(self, client, auth: dict, workspace_id: str, name: str):
        self.client, self.auth, self.name = client, auth, name
        self.id, self.workspace_id = auth["user"]["id"], workspace_id
        self.headers = hdr(auth, workspace_id)

    def get(self, path: str, **params):
        return self.client.get(CHANNELS + path, headers=self.headers, params=params)

    def post(self, path: str, body: dict | None = None):
        return self.client.post(CHANNELS + path, headers=self.headers, json=body)

    def patch(self, path: str, body: dict):
        return self.client.patch(CHANNELS + path, headers=self.headers, json=body)

    def delete(self, path: str):
        return self.client.delete(CHANNELS + path, headers=self.headers)

    def channel(self, name: str = "supply-chain", *people: Person) -> str:
        """Makes a channel, private when it is for ``people``, and returns its id."""
        r = self.post("", {"name": name, "visibility": "private" if people else "workspace",
                           "member_ids": [p.id for p in people]})  # fmt: skip
        assert r.status_code == 201, r.text
        return as_contract(r.json(), "AgentChannelDetail")["id"]

    def say(self, channel: str, body: str = "", **more) -> dict:
        r = self.post(f"/{channel}/posts", {"body": body, **more})
        assert r.status_code == 201, r.text
        return as_contract(r.json(), "AgentPosted")["post"]

    def see(self, channel: str, **params) -> list[dict]:
        r = self.get(f"/{channel}/posts", **params)
        assert r.status_code == 200, r.text
        return as_contract(r.json(), "AgentPostList")["items"]

    def listed(self) -> dict[str, dict]:
        """The channels people made, by name: every workspace also has #riskpredict-ai (test_agent_team.py)."""
        items = as_contract(self.get("").json(), "AgentChannelList")["items"]
        return {c["name"]: c for c in items if not c["builtin"]}


def join(client, owner_db, sara: Person, name: str, role: str = "viewer", portal_role: str | None = None) -> Person:
    auth = sign_up(client, f"{name.split()[0].lower()}@example.test", workspace=f"{name}'s own")
    r = client.post(f"/v1/workspaces/{sara.workspace_id}/members", headers=sara.headers,
                    json={"email": auth["email"], "role": role})  # fmt: skip
    assert r.status_code == 201, r.text
    owner_db.execute("UPDATE biz.memberships SET portal_role = coalesce(%s, portal_role) WHERE workspace_id = %s AND user_id = %s",
                     (portal_role, sara.workspace_id, auth["user"]["id"]))  # fmt: skip
    if " " in name:
        owner_db.execute("UPDATE biz.users SET display_name = %s WHERE id = %s", (name, auth["user"]["id"]))
    return Person(client, auth, sara.workspace_id, name)


@pytest.fixture
def sara(client, owner_db) -> Person:
    return owner(client, owner_db)


def owner(client, owner_db) -> Person:
    auth = sign_up(client, "sara@example.test", workspace="Kestrel Components")
    owner_db.execute("UPDATE biz.users SET display_name = 'Sara Khan' WHERE id = %s", (auth["user"]["id"],))
    return Person(client, auth, auth["workspace_id"], "Sara Khan")


@pytest.fixture
def bilal(client, owner_db, sara) -> Person:
    return join(client, owner_db, sara, "Bilal Ahmed")


@pytest.fixture
def omar(client, owner_db, sara) -> Person:
    return join(client, owner_db, sara, "omar", portal_role="executive")


@pytest.fixture
def dana(client, owner_db, sara) -> Person:
    """In a workspace of her own, trying Sara's ids."""
    auth = sign_up(client, "dana@example.test", workspace="Elsewhere")
    return Person(client, auth, auth["workspace_id"], "dana")


def audited(owner_db, action: str) -> list[dict]:
    return owner_db.execute("SELECT target_type, target_id, details FROM biz.audit_log WHERE action = %s ORDER BY id",
                            (action,)).fetchall()  # fmt: skip


# --- channels -------------------------------------------------------------------------------------------


def test_a_workspace_channel_is_there_for_everyone_and_only_its_creator_manages_it(sara, bilal, omar, owner_db):
    channel = sara.channel("supply-chain")
    for person in (sara, bilal, omar):
        shown = person.listed()["supply-chain"]
        assert shown["id"] == channel and shown["people"] == 3 and shown["visibility"] == "workspace"
        assert shown["manage"] is (person is sara)
        assert shown["unread"] == 0 and shown["last_post_at"] is None
        detail = as_contract(person.get(f"/{channel}").json(), "AgentChannelDetail")
        # Omar chose no name: people see the part of his email before the @, never the whole address.
        assert [m["name"] for m in detail["members"]] == ["Bilal Ahmed", "omar", "Sara Khan"] and detail["pinned"] == []
    for person in (bilal, omar):  # they can see it, so they are told why, not that it is missing
        assert person.patch(f"/{channel}", {"name": "mine-now"}).status_code == 403
        assert person.delete(f"/{channel}").status_code == 403
    [made] = audited(owner_db, "agent.channel_made")
    assert made["target_id"] == channel and made["details"] == {"visibility": "workspace", "people_added": 0}


def test_viewers_and_executives_can_make_channels_too(sara, bilal, omar):
    bilal.channel("quality")
    omar.channel("board", bilal)
    assert set(sara.listed()) == {"quality"} and set(bilal.listed()) == {"quality", "board"}
    assert omar.listed()["board"]["manage"] and omar.patch(f"/{omar.listed()['board']['id']}", {"name": "directors"}).status_code == 200


def test_a_private_channel_is_invisible_to_others_through_every_endpoint(client, owner_db, sara, bilal, omar):
    channel = sara.channel("board-prep", bilal)
    first = sara.say(channel, "Only for us")
    sara.patch(f"/{channel}/posts/{first['id']}", {"pinned": True})
    post = f"/{channel}/posts/{first['id']}"

    assert bilal.listed()["board-prep"]["people"] == 2 and [p["body"] for p in bilal.see(channel)] == ["Only for us"]
    assert omar.listed() == {}
    real = [omar.get(f"/{channel}"), omar.patch(f"/{channel}", {"name": "x1"}), omar.delete(f"/{channel}"),
            omar.post(f"/{channel}/read"), omar.get(f"/{channel}/posts"), omar.get(f"/{channel}/posts", thread=first["id"]),
            omar.post(f"/{channel}/posts", {"body": "hello?"}), omar.patch(post, {"pinned": False}), omar.delete(post),
            omar.post(f"{post}/decision", {"decision": "approved"}), omar.get(f"{post}/document", format="pdf")]  # fmt: skip
    # The same words as for a channel that never existed: nothing to tell them apart.
    nowhere = str(uuid.uuid4())
    made_up = [omar.get(f"/{nowhere}"), omar.patch(f"/{nowhere}", {"name": "x1"}), omar.delete(f"/{nowhere}"),
               omar.post(f"/{nowhere}/read"), omar.get(f"/{nowhere}/posts"), omar.get(f"/{nowhere}/posts", thread=first["id"]),
               omar.post(f"/{nowhere}/posts", {"body": "hello?"}),
               omar.patch(f"/{nowhere}/posts/{first['id']}", {"pinned": False}), omar.delete(f"/{nowhere}/posts/{first['id']}"),
               omar.post(f"/{nowhere}/posts/{first['id']}/decision", {"decision": "approved"}),
               omar.get(f"/{nowhere}/posts/{first['id']}/document", format="pdf")]  # fmt: skip
    for got, unknown in zip(real, made_up, strict=True):
        assert (got.status_code, got.json()) == (404, unknown.json()), got.request.url
    # Its name is the one thing that can show, and it says no more than that the name is taken.
    taken = omar.post("", {"name": "board-prep", "visibility": "workspace"})
    assert (taken.status_code, taken.json()["code"]) == (409, "conflict") and "private" not in taken.text
    assert owner_db.execute("SELECT count(*) AS n FROM biz.agent_posts").fetchone()["n"] == 1


def test_removing_someone_ends_their_access_at_once(client, owner_db, sara, bilal, omar):
    channel = sara.channel("board-prep", bilal, omar)
    said = bilal.say(channel, "I can see this")
    changed = sara.patch(f"/{channel}", {"member_ids": [omar.id]})
    assert changed.status_code == 200 and [m["name"] for m in changed.json()["members"]] == ["omar", "Sara Khan"]
    assert bilal.listed() == {} and bilal.get(f"/{channel}").status_code == 404
    assert bilal.get(f"/{channel}/posts").status_code == 404 and bilal.post(f"/{channel}/posts", {"body": "x"}).status_code == 404
    assert bilal.delete(f"/{channel}/posts/{said['id']}").status_code == 404
    assert [p["body"] for p in omar.see(channel)] == ["I can see this"]
    [change] = audited(owner_db, "agent.channel_changed")
    assert change["details"] == {"fields": ["member_ids"], "people_added": 0, "people_removed": 1}

    # Leaving the workspace is the same, and what they said keeps the name they had.
    gone = client.delete(f"/v1/workspaces/{sara.workspace_id}/members/{omar.id}", headers=sara.headers)
    assert gone.status_code == 204
    assert omar.get("").status_code == 404 and omar.get(f"/{channel}/posts").status_code == 404
    assert sara.listed()["board-prep"]["people"] == 1
    client.delete(f"/v1/workspaces/{sara.workspace_id}/members/{bilal.id}", headers=sara.headers)
    [kept] = sara.see(channel)
    assert kept["author"] == {"id": bilal.id, "name": "Bilal Ahmed"} and kept["mine"] is False


def test_only_members_of_the_workspace_can_be_added(sara, bilal, dana):
    for who in (dana.id, str(uuid.uuid4())):
        r = sara.post("", {"name": "board-prep", "visibility": "private", "member_ids": [bilal.id, who]})
        assert r.status_code == 422 and r.json()["errors"][0]["field"] == "/member_ids"
    channel = sara.channel("board-prep", bilal)
    assert sara.patch(f"/{channel}", {"member_ids": [dana.id]}).status_code == 422
    # Naming oneself or someone twice changes nothing: the creator is always on it.
    r = sara.patch(f"/{channel}", {"member_ids": [sara.id, bilal.id, bilal.id]})
    assert r.status_code == 200 and r.json()["people"] == 2


def test_another_workspace_sees_nothing_even_with_the_ids(sara, dana):
    channel = sara.channel("supply-chain")
    post = sara.say(channel, "Ours")
    as_member = Person(dana.client, dana.auth, sara.workspace_id, "dana")  # Sara's workspace id, Dana's sign-in
    for person in (dana, as_member):
        for r in (person.get(f"/{channel}"), person.get(f"/{channel}/posts"), person.post(f"/{channel}/posts", {"body": "x"}),
                  person.patch(f"/{channel}/posts/{post['id']}", {"pinned": True}), person.delete(f"/{channel}/posts/{post['id']}"),
                  person.post(f"/{channel}/read"), person.patch(f"/{channel}", {"name": "x1"}), person.delete(f"/{channel}")):  # fmt: skip
            assert r.status_code == 404
    assert dana.listed() == {} and as_member.get("").status_code == 404
    dana.channel("supply-chain")  # the same name is free in her own workspace
    assert dana.listed()["supply-chain"]["people"] == 1


def test_a_private_channel_has_room_for_two_hundred(sara):
    r = sara.post("", {"name": "big", "visibility": "private", "member_ids": [str(uuid.uuid4()) for _ in range(201)]})
    assert r.status_code == 422 and "up to 200 people" in r.json()["detail"]


def test_names(sara, bilal):
    channel = sara.channel("supply-chain")
    other = sara.channel("logistics")
    assert sara.post("", {"name": "supply-chain", "visibility": "workspace"}).status_code == 409
    assert sara.patch(f"/{other}", {"name": "supply-chain"}).status_code == 409
    renamed = sara.patch(f"/{other}", {"name": "routes-2026"})
    assert renamed.status_code == 200 and as_contract(renamed.json(), "AgentChannelDetail")["name"] == "routes-2026"
    assert set(bilal.listed()) == {"supply-chain", "routes-2026"}
    for bad in ("Supply Chain", "#supply", "a", "x" * 41, "-a-", "a--b", "", "naïve", "two\n", None):
        for r in (sara.post("", {"name": bad, "visibility": "workspace"}), sara.patch(f"/{channel}", {"name": bad})):
            assert r.status_code == 422 and r.json()["errors"][0]["field"] == "/name", bad
            assert bad is None or "like supply-chain" in r.json()["detail"]  # a sentence, where the app shows one
    assert sara.patch(f"/{channel}", {}).status_code == 422
    assert sara.patch(f"/{channel}", {"visibility": None}).status_code == 422


def test_opening_and_closing_a_channel(sara, bilal, omar):
    channel = sara.channel("board-prep", bilal)
    assert omar.listed() == {}
    opened = sara.patch(f"/{channel}", {"visibility": "workspace"}).json()
    assert opened["people"] == 3 and omar.listed()["board-prep"]["visibility"] == "workspace"
    # Closing it again starts from its creator, so nobody is left on it by accident.
    closed = sara.patch(f"/{channel}", {"visibility": "private"}).json()
    assert closed["people"] == 1 and bilal.listed() == omar.listed() == {}
    both = sara.patch(f"/{channel}", {"visibility": "private", "member_ids": [omar.id]}).json()
    assert [m["name"] for m in both["members"]] == ["omar", "Sara Khan"]


def test_deleting_a_channel_takes_its_posts_with_it(sara, bilal, owner_db):
    channel = sara.channel("supply-chain")
    bilal.say(channel, "One", reply_to=sara.say(channel, "Start")["id"])
    bilal.post(f"/{channel}/read")
    assert sara.delete(f"/{channel}").status_code == 204 and sara.delete(f"/{channel}").status_code == 404
    for table in ("agent_channels", "agent_posts", "agent_channel_reads"):
        own = " WHERE NOT builtin" if table == "agent_channels" else ""  # the channel everyone has stays
        assert owner_db.execute(f"SELECT count(*) AS n FROM biz.{table}{own}").fetchone()["n"] == 0
    [gone] = audited(owner_db, "agent.channel_deleted")
    assert gone["target_id"] == channel and gone["details"] == {"posts": 2}
    sara.channel("supply-chain")  # its name is free again


def test_one_person_cannot_fill_the_workspace_with_channels(sara, bilal, monkeypatch):
    from api.agent import channels

    monkeypatch.setattr(channels, "CHANNELS_EACH", 2)
    sara.channel("one"), sara.channel("two")
    r = sara.post("", {"name": "three", "visibility": "workspace"})
    assert r.status_code == 409 and "made 2 channels" in r.json()["detail"]
    bilal.channel("three")


# --- posts ------------------------------------------------------------------------------------------------


def test_a_post_says_who_wrote_it_and_when(sara, bilal, omar):
    channel = sara.channel()
    said = sara.say(channel, "  The Taiwan delivery moved to 23 December.\n")
    assert said["body"] == "The Taiwan delivery moved to 23 December." and said["author"] == {"id": sara.id, "name": "Sara Khan"}
    assert said["mine"] is True and said["from_agent"] is False and said["cards"] == []
    assert said["document"] is said["approval"] is said["reply_to"] is None and said["replies"] == 0
    omar.say(channel, "Thanks")
    seen = bilal.see(channel)
    assert [(p["author"]["name"], p["body"], p["mine"]) for p in seen] == [
        ("Sara Khan", "The Taiwan delivery moved to 23 December.", False), ("omar", "Thanks", False)]  # fmt: skip


def test_a_changed_name_shows_on_earlier_posts(sara, bilal, owner_db):
    channel = sara.channel()
    bilal.say(channel, "Hello")
    owner_db.execute("UPDATE biz.users SET display_name = 'Bilal A.' WHERE id = %s", (bilal.id,))
    assert sara.see(channel)[0]["author"]["name"] == "Bilal A."
    owner_db.execute("UPDATE biz.users SET display_name = '   ' WHERE id = %s", (bilal.id,))
    assert sara.see(channel)[0]["author"]["name"] == "bilal"


def test_what_a_post_needs(sara, owner_db):
    channel = sara.channel()
    for body in ({}, {"body": ""}, {"body": "  \n "}, {"body": "\x00"}):
        r = sara.post(f"/{channel}/posts", body)
        assert r.status_code == 422 and r.json()["errors"][0]["field"] == "/body", body
    long = sara.post(f"/{channel}/posts", {"body": "x" * 4001})
    assert long.status_code == 422 and long.json()["detail"] == "A post can be up to 4,000 characters."
    assert sara.say(channel, "x" * 4000)["body"] == "x" * 4000
    assert sara.say(channel, "a\x00b")["body"] == "ab"  # not a character the database can hold
    assert sara.post(f"/{channel}/posts", {"body": "x", "reply_to": str(uuid.uuid4())}).status_code == 404
    elsewhere = sara.say(sara.channel("other"), "Elsewhere")
    assert sara.post(f"/{channel}/posts", {"body": "x", "reply_to": elsewhere["id"]}).status_code == 404
    assert owner_db.execute("SELECT count(*) AS n FROM biz.agent_posts").fetchone()["n"] == 3


def test_threads_and_reply_counts(sara, bilal):
    channel = sara.channel()
    start, other = sara.say(channel, "Start"), sara.say(channel, "Something else")
    one = bilal.say(channel, "One", reply_to=start["id"])
    two = sara.say(channel, "Two", reply_to=one["id"])  # a reply to a reply stays in the same thread
    assert one["reply_to"] == two["reply_to"] == start["id"]
    assert [(p["body"], p["replies"]) for p in bilal.see(channel)] == [("Start", 2), ("Something else", 0)]
    for opened_from in (start, two):
        assert [(p["body"], p["replies"]) for p in bilal.see(channel, thread=opened_from["id"])] == [
            ("Start", 2), ("One", 0), ("Two", 0)]  # fmt: skip
    assert [p["body"] for p in bilal.see(channel, thread=other["id"])] == ["Something else"]
    assert bilal.get(f"/{channel}/posts", thread=str(uuid.uuid4())).status_code == 404


def test_paging_back_through_posts(sara, bilal):
    channel = sara.channel()
    start = [sara.say(channel, f"Post {n}") for n in range(7)]
    replies = [bilal.say(channel, f"Reply {n}", reply_to=start[0]["id"]) for n in range(3)]

    def page(**params):
        r = bilal.get(f"/{channel}/posts", limit=3, **params).json()
        return [p["body"] for p in r["items"]], r["more"], r["items"][0]["id"] if r["items"] else None

    got, more, first = page()
    assert (got, more) == (["Post 4", "Post 5", "Post 6"], True)
    got, more, first = page(before=first)
    assert (got, more) == (["Post 1", "Post 2", "Post 3"], True)
    got, more, first = page(before=first)
    assert (got, more) == (["Post 0"], False)
    assert page(before=first) == ([], False, None)
    # A thread pages the same way.
    got, more, first = page(thread=start[0]["id"])
    assert (got, more, first) == (["Reply 0", "Reply 1", "Reply 2"], True, replies[0]["id"])
    assert page(thread=start[0]["id"], before=first)[:2] == (["Post 0"], False)
    assert bilal.get(f"/{channel}/posts", before=str(uuid.uuid4())).status_code == 404
    for limit in (0, 101):
        assert bilal.get(f"/{channel}/posts", limit=limit).status_code == 422


def test_unread_counts_what_others_said_since_you_last_looked(sara, bilal, omar, owner_db):
    channel = sara.channel()
    start = sara.say(channel, "One")
    bilal.say(channel, "Two", reply_to=start["id"])
    assert (sara.listed()["supply-chain"]["unread"], bilal.listed()["supply-chain"]["unread"]) == (1, 1)
    assert omar.listed()["supply-chain"]["unread"] == 2
    assert omar.listed()["supply-chain"]["last_post_at"] == sara.see(channel, thread=start["id"])[-1]["created_at"]
    for person in (sara, bilal, omar):
        assert person.post(f"/{channel}/read").status_code == 204
        assert person.listed()["supply-chain"]["unread"] == 0
    sara.say(channel, "Three")
    assert [p.listed()["supply-chain"]["unread"] for p in (sara, bilal, omar)] == [0, 1, 1]
    # Someone who joins later does not start with everything said before they came.
    lena = join(sara.client, owner_db, sara, "Lena Vogt", "editor")
    assert lena.listed()["supply-chain"]["unread"] == 0
    sara.say(channel, "Welcome, Lena")
    assert lena.listed()["supply-chain"]["unread"] == 1


def test_a_post_still_being_saved_when_you_look_stays_unread(sara, bilal, settings, owner_db):
    """Its time is from before the look, but nobody could have seen it yet."""
    import psycopg

    channel = sara.channel()
    sara.say(channel, "Before")
    with psycopg.connect(settings.database_url) as slow:
        slow.execute("SELECT set_config('app.workspace_id', %s, true), set_config('app.user_id', %s, true)",
                     (sara.workspace_id, sara.id))  # fmt: skip
        slow.execute("INSERT INTO biz.agent_posts (workspace_id, channel_id, author_id, author_name, body)"
                     " VALUES (%s, %s, %s, 'Sara Khan', 'Slow')", (sara.workspace_id, channel, sara.id))  # fmt: skip
        assert bilal.post(f"/{channel}/read").status_code == 204
        assert bilal.listed()["supply-chain"]["unread"] == 0
    assert bilal.listed()["supply-chain"]["unread"] == 1


def test_the_list_is_one_statement_however_many_channels(sara, bilal, monkeypatch):
    import psycopg

    for n in range(6):
        sara.say(sara.channel(f"channel-{n}"), "Hello")
    seen: list[str] = []
    real = psycopg.Connection.execute
    monkeypatch.setattr(psycopg.Connection, "execute",
                        lambda self, query, *a, **k: seen.append(str(query)) or real(self, query, *a, **k))  # fmt: skip
    listed = bilal.listed()
    assert [c["unread"] for c in listed.values()] == [1] * 6 and len([q for q in seen if "agent_" in q]) == 1
    # And a page of posts is a fixed few, whatever is in it.
    channel = listed["channel-0"]["id"]
    seen.clear()
    bilal.see(channel)
    few = len([q for q in seen if "agent_" in q])
    for _ in range(5):
        sara.say(channel, "More", reply_to=sara.say(channel, "Start")["id"])
    seen.clear()
    assert len(bilal.see(channel)) == 6 and len([q for q in seen if "agent_" in q]) == few


def test_pins(sara, bilal):
    channel = sara.channel()
    first, second = sara.say(channel, "First"), sara.say(channel, "Second")
    for post in (first, second):
        r = bilal.patch(f"/{channel}/posts/{post['id']}", {"pinned": True})  # anyone on the channel can
        assert r.status_code == 200 and as_contract(r.json(), "AgentPost")["pinned"] is True
    assert [p["body"] for p in sara.get(f"/{channel}").json()["pinned"]] == ["Second", "First"]
    assert sara.patch(f"/{channel}/posts/{second['id']}", {"pinned": False}).json()["pinned"] is False
    assert [p["body"] for p in bilal.get(f"/{channel}").json()["pinned"]] == ["First"]
    assert sara.patch(f"/{channel}/posts/{uuid.uuid4()}", {"pinned": True}).status_code == 404


def test_people_delete_only_their_own_posts(sara, bilal, owner_db):
    channel = sara.channel()
    mine, theirs = bilal.say(channel, "Bilal's"), sara.say(channel, "Sara's")
    r = bilal.delete(f"/{channel}/posts/{theirs['id']}")
    assert r.status_code == 404 and "your own" in r.json()["detail"]
    assert sara.delete(f"/{channel}/posts/{mine['id']}").status_code == 404  # nor can the channel's creator
    assert bilal.delete(f"/{channel}/posts/{mine['id']}").status_code == 204
    assert bilal.delete(f"/{channel}/posts/{mine['id']}").status_code == 404
    assert [p["body"] for p in sara.see(channel)] == ["Sara's"]


def test_sixty_posts_an_hour(sara, bilal, monkeypatch):
    from api.agent import channels

    monkeypatch.setattr(channels, "POSTS_PER_HOUR", 3)
    channel, other = sara.channel(), sara.channel("other")
    for where in (channel, other, channel):
        sara.say(where, "Hello")
    r = sara.post(f"/{other}/posts", {"body": "One more"})
    assert r.status_code == 429 and r.json()["code"] == "rate_limited" and 0 < int(r.headers["Retry-After"]) <= 3600
    bilal.say(channel, "Mine are counted apart")


def test_a_channel_is_found_by_the_name_people_write(client, sara, bilal, omar):
    from api.agent import Who, channels

    private = sara.channel("board-prep", bilal)
    sara.channel("supply-chain")
    db = client.rp.db

    def find(person, name):
        who = Who(uuid.UUID(person.workspace_id), uuid.UUID(person.id))
        with db.workspace_tx(who.workspace_id, who.user_id) as conn:
            return channels.find(conn, who, name), [c["name"] for c in channels.visible(conn, who)]

    for written in ("supply-chain", "#supply-chain", "Supply chain", " #Supply_Chain "):
        found, names = find(omar, written)
        assert found["name"] == "supply-chain" and len(found["members"]) == 3 and names == ["riskpredict-ai", "supply-chain"]
    assert find(omar, "board-prep")[0] is None and find(omar, "")[0] is None
    found, names = find(bilal, "#board-prep")
    assert found["id"] == private and [m["name"] for m in found["members"]] == ["Bilal Ahmed", "Sara Khan"]
    assert names == ["riskpredict-ai", "board-prep", "supply-chain"]
