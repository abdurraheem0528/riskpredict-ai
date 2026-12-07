"""An Atlas-like workspace for the assistant tests, scored by the real engine (test data only).

Atlas imports chips from Taiwan and ships them from Asia to Europe through Bab el-Mandeb and
Suez; it also runs some software. The public feed rows below are made up for the tests, in the
style of tests/apiservice/test_end_to_end.py: a quake near Hsinchu, a disruption at Bab
el-Mandeb, a vulnerability in a package Atlas uses and Taiwan export-control news. The worker's
database pass scores them with ``engine/`` as in production; nothing here sets a score.

Atlas follows shipping and logistics, sanctions and trade policy (``ATLAS_INTERESTS``).
"""

from __future__ import annotations

import uuid
from uuid import UUID

from psycopg.types.json import Jsonb

ENTITIES = [
    # kind, name, extra columns
    ("supplier", "Formosa Microcircuits", {"countries": ["TWN"], "ports": ["TWKHH"], "city": "Hsinchu", "lat": 24.8,
                                           "lon": 120.97, "criticality": "high", "annual_spend": 4200000,
                                           "spend_currency": "USD"}),
    ("route", "Kaohsiung to Rotterdam", {"ports": ["TWKHH", "NLRTM"],
                                         "attrs": '{"chokepoints": ["Bab el-Mandeb", "Suez Canal"]}'}),
    ("route", "Singapore to Rotterdam", {"ports": ["SGSIN", "NLRTM"], "attrs": '{"chokepoints": ["Bab el-Mandeb"]}'}),
    ("software", "Python HTTP client", {"software": ["pkg:pypi/requests@2.31.0"]}),
]  # fmt: skip

ATLAS_INTERESTS = ["logistics", "sanctions", "trade_policy"]
SHEETS = {"supplier": "Suppliers", "route": "Shipping routes", "software": "Software"}


def add_atlas(db, ws: str) -> dict[str, UUID]:
    """Atlas's connected sheets and their entities, as the worker's sync step writes them."""
    conn = uuid.uuid4()
    db.execute("INSERT INTO biz.connections (id, workspace_id, provider, status, composio_connected_account_id)"
               " VALUES (%s, %s, 'composio:airtable', 'active', %s)", (conn, ws, f"ca_{ws[:8]}"))  # fmt: skip
    sources: dict[str, tuple[UUID, UUID]] = {}
    for kind, sheet in SHEETS.items():
        src, mapping = uuid.uuid4(), uuid.uuid4()
        db.execute("INSERT INTO biz.sources (id, workspace_id, connection_id, kind, external_id, external_table_id,"
                   " name, status, last_synced_at) VALUES (%s, %s, %s, 'composio_table', %s, 'tbl', %s, 'active', now())",
                   (src, ws, conn, f"app-{kind}-{ws[:8]}", sheet))  # fmt: skip
        db.execute("INSERT INTO biz.column_mappings (id, workspace_id, source_id, version, status, mapping, confirmed_at)"
                   " VALUES (%s, %s, %s, 1, 'confirmed', %s, now())",
                   (mapping, ws, src, Jsonb({"entity_kind": kind, "columns": []})))  # fmt: skip
        sources[kind] = (src, mapping)
    ids = {}
    for i, (kind, name, extra) in enumerate(ENTITIES):
        src, mapping = sources[kind]
        cols = ["workspace_id", "kind", "name", "source_id", "mapping_id", "source_row_key", "source_row_hash", *extra]
        vals = [ws, kind, name, src, mapping, f"rec{i}", f"h{i}", *extra.values()]
        row = db.execute(f"INSERT INTO biz.entities ({', '.join(cols)}) VALUES ({', '.join(['%s'] * len(vals))})"
                         " RETURNING id", vals).fetchone()  # fmt: skip
        ids[name] = row["id"]
    return ids


def add_feed_rows(db) -> None:
    db.execute("""
        INSERT INTO feeds.events (source, raw_id, type, title, published_at, countries, ports, severity, lat, lon,
                                  software, attrs) VALUES
         ('usgs', 'us-atlas-1', 'hazard.earthquake', 'M5.9 earthquake near Hsinchu, Taiwan', now() - interval '20 hours',
          '{TWN}', '{}', 0.45, 24.75, 121.05, '{}', '{"magnitude": 5.9}'),
         ('portwatch', 'pw-atlas-1', 'port.disruption', 'Bab el-Mandeb transits fall as ships divert',
          now() - interval '6 hours', '{YEM}', '{}', 0.7, 12.6, 43.3, '{}', '{}'),
         ('osv', 'GHSA-atls-0001', 'cyber.vulnerability', 'requests leaks proxy credentials',
          now() - interval '2 days', '{}', '{}', 0.6, NULL, NULL, '{PyPI:requests}', '{}')
    """)  # fmt: skip
    for raw_id, title, hours in (("g-atlas-1", "Taiwan tightens export controls on advanced chips", 5),
                                 ("g-atlas-2", "Taiwan adds chip-making tools to its export control list", 9)):
        db.execute("INSERT INTO feeds.events (source, raw_id, type, title, url, published_at, first_seen_at, countries)"
                   " VALUES ('gdelt', %s, 'news', %s, %s, now() - make_interval(hours => %s),"
                   " now() - make_interval(hours => %s), '{TWN}')",
                   (raw_id, title, f"https://news.example.test/{raw_id}", hours, hours))  # fmt: skip
        db.execute("INSERT INTO feeds.event_tags (source, raw_id, model, model_version, input_md5, entities, event_type,"
                   " type_confidence, type_source, tagged_at) VALUES ('gdelt', %s, 'm', 'v', 'x', %s, 'trade_policy',"
                   " 0.9, 'model', now())",
                   (raw_id, Jsonb({"countries": ["TWN"], "companies": [], "places": [], "commodities": ["chips"]})))  # fmt: skip
    db.execute("INSERT INTO feeds.source_health (source, status, last_run_at, last_success_at) VALUES"
               " ('usgs', 'ok', clock_timestamp(), clock_timestamp()), ('portwatch', 'ok', clock_timestamp(),"
               " clock_timestamp()), ('osv', 'error', clock_timestamp(), NULL),"
               " ('gdelt', 'ok', clock_timestamp(), clock_timestamp())"
               " ON CONFLICT (source) DO UPDATE SET last_run_at = EXCLUDED.last_run_at")  # fmt: skip


def score(settings) -> None:
    """The worker's database pass: the real engine scores every workspace."""
    from worker.main import Worker

    worker = Worker(settings)
    worker.db.open()
    try:
        worker.db_pass()
    finally:
        worker.db.close()
