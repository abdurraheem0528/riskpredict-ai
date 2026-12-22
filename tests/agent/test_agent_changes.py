"""What moved since a moment: only from recorded scores, grouped as the app lists risks."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import pytest

pytest.importorskip("fastapi")

from apiservice_fixtures import *  # noqa: F403
from apiservice_helpers import sign_up
from psycopg.types.json import Jsonb

from api.agent import changes
from api.core.db import Database

NOW = datetime(2026, 12, 22, 9, 0, tzinfo=UTC)  # a Tuesday
FRIDAY = datetime(2026, 12, 18, 9, 0, tzinfo=UTC)
BEFORE, AFTER = FRIDAY - timedelta(days=3), FRIDAY + timedelta(days=1)


class World:
    """One company with a supplier, and risks put straight into the tables."""

    def __init__(self, client, db, dsn: str) -> None:
        auth = sign_up(client, workspace="Atlas")
        self.db, self.ws = db, uuid.UUID(auth["workspace_id"])
        self.user = db.execute("SELECT user_id FROM biz.memberships WHERE workspace_id = %s", (self.ws,)).fetchone()["user_id"]
        self.pool = Database(dsn)
        connection, self.source, self.mapping = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
        db.execute("INSERT INTO biz.connections (id, workspace_id, provider, status, composio_connected_account_id)"
                   " VALUES (%s, %s, 'composio:airtable', 'active', %s)", (connection, self.ws, f"ca_{self.ws}"))  # fmt: skip
        db.execute("INSERT INTO biz.sources (id, workspace_id, connection_id, kind, external_id, external_table_id, name, status)"
                   " VALUES (%s, %s, %s, 'composio_table', 'app', 'tbl', 'Suppliers', 'active')", (self.source, self.ws, connection))  # fmt: skip
        db.execute("INSERT INTO biz.column_mappings (id, workspace_id, source_id, version, status, mapping, confirmed_at)"
                   " VALUES (%s, %s, %s, 1, 'confirmed', '{}', now())", (self.mapping, self.ws, self.source))  # fmt: skip
        db.execute("SET session_replication_role = replica")  # rows get the times the test needs
        self.entities: dict[str, uuid.UUID] = {}

    def entity(self, name: str) -> uuid.UUID:
        if name not in self.entities:
            self.entities[name] = self.db.execute(
                "INSERT INTO biz.entities (workspace_id, kind, name, source_id, mapping_id, source_row_key, source_row_hash, countries)"
                " VALUES (%s, 'supplier', %s, %s, %s, %s, 'h', '{TWN}') RETURNING id", (self.ws, name, self.source, self.mapping, name),
            ).fetchone()["id"]  # fmt: skip
        return self.entities[name]

    def risk(self, country: str, now: float, then: float | None = None, *, supplier="Formosa", status="open", changed=AFTER, seen=BEFORE,
             version="1.4.0", then_version="1.4.0", then_status="open", category="logistics") -> uuid.UUID:  # fmt: skip
        """A risk at ``country`` scoring ``now``, with a record of ``then`` from before the moment."""
        rid = uuid.uuid4()
        factors = {"explain": {"matched": {"match_type": "country", "match_value": country}}}
        self.db.execute(
            "INSERT INTO biz.risks (id, workspace_id, entity_id, fingerprint, category, title, likelihood, impact, factors, status,"
            " status_changed_at, first_seen_at, engine_version) VALUES (%s, %s, %s, %s, %s, 'T', %s, 1, %s, %s, %s, %s, %s)",
            (rid, self.ws, self.entity(supplier), str(rid), category, now / 100, Jsonb(factors), status, changed, seen, version),
        )
        if then is not None:
            self.history(rid, then, BEFORE, then_status, then_version)
        return rid

    def history(self, rid, score: float, at: datetime, status="open", version="1.4.0") -> None:
        self.db.execute("INSERT INTO biz.risk_history (workspace_id, risk_id, recorded_at, likelihood, impact, status, reason, engine_version)"
                        " VALUES (%s, %s, %s, %s, 1, %s, 'rescored', %s)", (self.ws, rid, at, score / 100, status, version))  # fmt: skip

    def since(self, moment=FRIDAY, **more) -> dict:
        with self.pool.workspace_tx(self.ws, self.user) as conn:
            return changes.since(conn, self.ws, moment, now=NOW, **more)


@pytest.fixture
def world(client, owner_db, settings):
    made = World(client, owner_db, str(settings.database_url))
    yield made
    made.pool.close()
    owner_db.execute("SET session_replication_role = origin")


def names(out: dict) -> dict:
    return {k: [(c["name"], c["before"], c["after"]) for c in out[k]] for k in ("new", "up", "down", "closed")}


def test_each_kind_of_change(world):
    world.risk("CHN", 55, seen=AFTER)
    world.risk("TWN", 62, 48)
    world.risk("JPN", 20, 41)
    world.risk("DEU", 33, 33, status="resolved")
    world.risk("KOR", 30, 28)  # moved too little to say so
    out = world.since()
    assert names(out) == {"new": [("Shipping in China", None, 55.0)], "up": [("Shipping in Taiwan", 48.0, 62.0)],
                          "down": [("Shipping in Japan", 41.0, 20.0)], "closed": [("Shipping in Germany", 33.0, None)]}  # fmt: skip
    assert out["text"] == "1 new risk, 1 went up, 1 went down and 1 closed since Friday" and out["total"] == 4
    assert [out[k][0]["level"] for k in ("new", "up", "down", "closed")] == ["medium", "high", "low", "low"]
    assert out["new"][0]["entity"] == "Formosa" and out["since"] == "2026-12-18T09:00:00Z"


def test_three_points_is_a_move_and_less_is_not(world):
    world.risk("CHN", 43, 40)
    world.risk("TWN", 42.9, 40)
    assert names(world.since())["up"] == [("Shipping in China", 40.0, 43.0)]


def test_the_last_record_at_or_before_the_moment_counts(world):
    rid = world.risk("CHN", 50, 20)
    world.history(rid, 48, FRIDAY)  # exactly at the moment
    world.history(rid, 90, AFTER)
    assert world.since()["total"] == 0


def test_a_score_of_another_engine_version_is_not_compared(world):
    world.risk("CHN", 80, 20, then_version="1.3.0")
    world.risk("TWN", 80)  # seen before, never recorded: nothing to compare with
    out = world.since()
    assert out["total"] == 0 and out["text"] == "Nothing has changed since Friday"


def test_grouped_by_story_as_the_app_lists_risks(world):
    world.risk("CHN", 30, 30)
    world.risk("CHN", 60, supplier="Shenzhen Lumen", seen=AFTER)  # another supplier, the same story: it went up
    world.risk("TWN", 45, 45, status="dismissed")
    world.risk("TWN", 20, 20, supplier="Kaohsiung Power")  # the story is still open, lower
    assert names(world.since()) == {"new": [], "up": [("Shipping in China", 30.0, 60.0)],
                                    "down": [("Shipping in Taiwan", 45.0, 20.0)], "closed": []}  # fmt: skip


def test_closed_and_back(world):
    world.risk("CHN", 40, 40, status="resolved", changed=BEFORE + timedelta(hours=1), then_status="resolved")  # closed before the moment
    world.risk("TWN", 40, seen=AFTER, status="dismissed", changed=NOW)  # came and went since: not there then, not there now
    world.risk("JPN", 44, 30, then_status="resolved")  # closed then, open again now
    assert names(world.since()) == {"new": [("Shipping in Japan", None, 44.0)], "up": [], "down": [], "closed": []}


def test_only_the_kinds_the_workspace_follows(world):
    world.risk("CHN", 55, seen=AFTER)
    world.risk("CHN", 55, seen=AFTER, category="cyber")
    assert world.since()["total"] == 2
    world.db.execute("UPDATE biz.workspaces SET interests = '{cyber}' WHERE id = %s", (world.ws,))
    assert [c["name"] for c in world.since()["new"]] == ["Cyber threats in China"]


def test_lists_are_short_and_the_total_counts_them_all(world):
    for i, country in enumerate(("CHN", "TWN", "JPN", "KOR", "DEU", "FRA", "ITA")):
        world.risk(country, 20 + i, seen=AFTER)
    out = world.since(limit=2)
    assert [c["after"] for c in out["new"]] == [26.0, 25.0] and out["total"] == 7 and out["text"] == "7 new risks since Friday"


def test_another_company_sees_nothing_of_it(world, client, settings, owner_db):
    world.risk("CHN", 55, seen=AFTER)
    other = World(client, owner_db, str(settings.database_url))
    try:
        assert other.since()["total"] == 0
        with other.pool.workspace_tx(other.ws, other.user) as conn:  # even when asked about by id
            assert changes.since(conn, world.ws, FRIDAY, now=NOW)["total"] == 0
    finally:
        other.pool.close()


def test_history_must_reach_back(world):
    world.risk("CHN", 50, 20)
    with world.pool.workspace_tx(world.ws, world.user) as conn:
        assert changes.has_history(conn, world.ws, FRIDAY) and not changes.has_history(conn, world.ws, BEFORE - timedelta(days=1))


@pytest.mark.parametrize(("moment", "zone", "text"), [
    (NOW - timedelta(hours=2), "UTC", "since earlier today"), (NOW - timedelta(days=1), "UTC", "since yesterday"), (FRIDAY, "UTC", "since Friday"),
    (NOW - timedelta(days=6), "UTC", "since Wednesday"), (NOW - timedelta(days=7), "UTC", "since 15 Dec"),
    (datetime(2025, 12, 15, tzinfo=UTC), "UTC", "since 15 Dec 2025"),
    (datetime(2026, 12, 21, 20, 0, tzinfo=UTC), "Asia/Karachi", "since earlier today"),  # already the 22nd there
    (datetime(2026, 12, 21, 20, 0, tzinfo=UTC), "Not/AZone", "since yesterday"),
])  # fmt: skip
def test_dates_as_people_say_them(moment, zone, text):
    assert changes.since_words(moment, NOW, zone) == text


@pytest.mark.parametrize(("counts", "text"), [
    ((2, 1, 0, 0), "2 new risks and 1 went up since Friday"), ((0, 1, 0, 0), "1 risk went up since Friday"),
    ((0, 0, 2, 1), "2 risks went down and 1 closed since Friday"), ((0, 0, 0, 1), "1 risk closed since Friday"),
    ((1200, 0, 0, 0), "1,200 new risks since Friday"), ((0, 0, 0, 0), "Nothing has changed since Friday"),
])  # fmt: skip
def test_the_sentence(counts, text):
    assert changes.sentence(*counts, "since Friday") == text
