"""The files drawn from a document: valid, readable, honest, for a company of any size."""

from __future__ import annotations

import csv
import io
import re
import uuid
from datetime import UTC, date, datetime, timedelta

import pytest

pytest.importorskip("fastapi")

from apiservice_fixtures import *  # noqa: F403
from psycopg.types.json import Jsonb
from test_agent_changes import World

from api.agent import naming, render, snapshot
from api.agent.render import arabic, fonts, words

NOW = datetime(2026, 12, 22, 9, 0, tzinfo=UTC)
SIZES = ("empty", "one", "sixty")
WRITTEN = {"research_report", "risk_heatmap", "dashboard", "supplier_email"}  # these have files of their own: test_agent_research.py and test_agent_interactive.py
EVERY = [(kind, fmt) for kind, info in snapshot.KINDS.items() if kind not in WRITTEN for fmt in info.formats]
LONG = "Société Générale de Fabrication de Composants Électroniques et Connecteurs Industriels du Sud-Ouest S.A.R.L."
NAMES = ["Formosa Microcircuits", LONG, "=HYPERLINK(\"http://evil.test\")", "台積電 Taiwan Semiconductor", "شركة الخليج للبوليمر", "Kowalski & Sons <Łódź>",
         "Đà Nẵng Cơ Khí", "Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamtengesellschaft", "+44 Trading", "@cme", "-Minus Ltd", "🚢 Harbour"]  # fmt: skip
PLACES = ["CHN", "TWN", "JPN", "KOR", "DEU", "FRA", "ITA", "NLD", "USA", "MEX", "VNM", "IND", "TUR", "POL", "ESP"]
KINDS = ["logistics", "geopolitical", "sanctions", "trade_policy", "labour", "cyber", "natural_hazard"]


def add_supplier(world: World, name: str, i: int, **more) -> uuid.UUID:
    attrs = {"makes": ["Microcontrollers", "Printed circuit boards", "Capacitors"][i % 3], "sole_source": i % 3 == 0, "next_delivery_currency": "USD",
             "next_delivery_due": (date(2026, 12, 20) + timedelta(days=i)).isoformat(), "next_delivery_value": 40000.0 * (i + 1),
             "chokepoints": ["taiwan_strait", "suez"]}  # fmt: skip
    row = {"annual_spend": 4_200_000 / (i + 1), "spend_currency": "EUR" if i % 5 == 4 else "USD", "city": "Hsinchu", "attrs": Jsonb(attrs), **more}
    return world.db.execute(
        "INSERT INTO biz.entities (workspace_id, kind, name, source_id, mapping_id, source_row_key, source_row_hash, countries,"
        f" {', '.join(row)}) VALUES (%s, 'supplier', %s, %s, %s, %s, 'h', '{{TWN}}', {', '.join(['%s'] * len(row))}) RETURNING id",
        (world.ws, name, world.source, world.mapping, f"{name}-{i}", *row.values()),
    ).fetchone()["id"]  # fmt: skip


def add_risk(world: World, supplier: uuid.UUID, name: str, i: int, score: float, *, then: float | None = None) -> uuid.UUID:
    rid, category, place = uuid.uuid4(), KINDS[i % len(KINDS)], PLACES[(i // len(KINDS)) % len(PLACES)]
    factors = {"explain": {"matched": {"match_type": "country", "match_value": place}},
               "reason": f"{name} is your only source of microcontrollers (20% of your spend), and a $380k delivery is due 23 Dec through Taiwan Strait."}  # fmt: skip
    impact = max(0.9 - (i % 5) * 0.15, score / 100)
    world.db.execute(
        "INSERT INTO biz.risks (id, workspace_id, entity_id, fingerprint, category, title, explanation, likelihood, impact, factors, countries,"
        " advice, advice_source, first_seen_at, last_seen_at, last_scored_at, engine_version) VALUES (%s, %s, %s, %s, %s, 'T',"
        " %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, '1.4.0')",
        (rid, world.ws, supplier, str(rid), category, f"2 recent news reports about conflict mention the Taiwan Strait, which route {name} passes.",
         score / 100 / impact, impact, Jsonb(factors), [place], f"Ask {name} for a written plan.\nHold two weeks of stock.",
         "groq" if i % 2 else "template", NOW - timedelta(days=1 if then is None else 30), NOW, NOW),
    )  # fmt: skip
    if then is not None:
        world.history(rid, then, NOW - timedelta(days=20))
    world.db.execute(
        "INSERT INTO biz.risk_evidence (workspace_id, risk_id, kind, event_source, event_raw_id, match_type, match_value, match_confidence,"
        " signal, recency, contribution, snapshot, first_linked_at, last_linked_at) VALUES (%s, %s, 'event', 'gdelt', %s, 'country', %s, 1, 1, 1, 1,"
        " %s, %s, %s)", (world.ws, rid, str(rid), place, Jsonb({"title": "=Port strike spreads", "url": "https://news.example.test/1", "type": "news",
                                                                "published_at": "2026-12-21T20:59:16.108482Z"}), NOW, NOW))  # fmt: skip
    return rid


def fill(world: World, size: str) -> None:
    """``empty``: no supplier; ``one``: one of each; ``sixty``: 60 risks at every level, and awkward names."""
    if size == "empty":
        return
    count = 1 if size == "one" else 60
    suppliers = [(add_supplier(world, name, i), name) for i, name in enumerate(NAMES[: 1 if size == "one" else len(NAMES)])]
    for i in range(count):
        supplier, name = suppliers[i % len(suppliers)]
        score = 91 - i * 1.5
        rid = add_risk(world, supplier, name, i, score, then=None if i % 7 == 3 else max(1, min(99, score + (i % 5 - 2) * 6)))
        if i % 9 == 0:
            world.db.execute("INSERT INTO biz.mitigation_tasks (workspace_id, risk_id, title, assignee_name, due_date, status, progress)"
                             " VALUES (%s, %s, %s, 'Bilal Khan', %s, 'in_progress', 40)", (world.ws, str(rid), f"Ask {name} for a plan", date(2026, 12, 20)))  # fmt: skip
    regulation = world.db.execute(
        "INSERT INTO biz.compliance_regulations (workspace_id, code, title, status, gap_severity, notes) VALUES (%s, 'EU 2023/1115',"
        " 'Deforestation-free products', 'at_risk', NULL, '=cmd') RETURNING id", (world.ws,)).fetchone()["id"]  # fmt: skip
    world.db.execute("INSERT INTO biz.compliance_tasks (workspace_id, regulation_id, title, due_date) VALUES (%s, %s, 'Collect statements', '2026-12-01')",
                     (world.ws, regulation))  # fmt: skip
    side = {"risk_count": 3, "story_count": 2, "max_score": 37.0, "portfolio_score": 26.4}
    changes = [{"entity_id": str(s), "entity_name": n, "category": "logistics", "title": "x", "baseline_score": None, "scenario_score": 75.8, "delta": 75.8}
               for s, n in suppliers]  # fmt: skip
    world.db.execute("INSERT INTO biz.scenarios (workspace_id, name, inputs, status, results, completed_at) VALUES (%s, %s, %s, 'completed', %s, %s)",
                     (world.ws, "Suez Canal closes", Jsonb({"shocks": [{"type": "event", "category": "logistics", "severity": 0.9, "chokepoints": ["suez"]}]}),
                      Jsonb({"baseline": side, "scenario": {**side, "portfolio_score": 51.9, "max_score": 75.8}, "changes": changes}), NOW))  # fmt: skip


def snapshots(world: World, **more) -> dict[str, dict]:
    with world.pool.workspace_tx(world.ws, world.user) as conn:
        return {kind: snapshot.build(conn, world.ws, kind, title=info.title, prepared_by="Sana Malik", now=NOW, timezone="Asia/Karachi", **more)
                for kind, info in snapshot.KINDS.items() if kind not in WRITTEN}  # fmt: skip


@pytest.fixture(params=SIZES)
def company(request, client, owner_db, settings):
    world = World(client, owner_db, str(settings.database_url))
    fill(world, request.param)
    yield request.param, snapshots(world)
    world.pool.close()
    owner_db.execute("SET session_replication_role = origin")


# --- reading the files back ---------------------------------------------------------------------------------


def pdf_pages(data: bytes) -> list[str]:
    from pypdf import PdfReader

    return [page.extract_text() for page in PdfReader(io.BytesIO(data)).pages]


def text_of(data: bytes, fmt: str) -> str:
    if fmt == "pdf":
        return "\n".join(pdf_pages(data))
    if fmt == "csv":
        return data.decode("utf-8-sig")
    if fmt == "xlsx":
        from openpyxl import load_workbook

        return "\n".join(str(c.value) for s in load_workbook(io.BytesIO(data)) for row in s.iter_rows() for c in row if c.value is not None)
    if fmt == "docx":
        from docx import Document

        doc = Document(io.BytesIO(data))
        return "\n".join([p.text for p in doc.paragraphs] + [c.text for t in doc.tables for r in t.rows for c in r.cells])
    return "\n".join(t for slide in slides(data) for t in shape_texts(slide))


def slides(data: bytes) -> list:
    from pptx import Presentation

    return list(Presentation(io.BytesIO(data)).slides)


def shape_texts(slide) -> list[str]:
    out = [s.text_frame.text for s in slide.shapes if s.has_text_frame]
    return out + [c.text for s in slide.shapes if s.has_table for r in s.table.rows for c in r.cells]


CODES = re.compile(r"\b[0-9a-f]{8}-[0-9a-f]{4}-|\d{4}-\d\d-\d\dT|/v1/|\bgdelt\b|natural_hazard|trade_policy|not_started|in_progress|at_risk|\bNone, \b|\bnull\b|\bnan\b")


def test_every_kind_and_format_at_every_size(company):
    size, snaps = company
    for kind, fmt in EVERY:
        data = render.render(snaps[kind], fmt)
        assert data.startswith({"pdf": b"%PDF", "csv": b"\xef\xbb\xbf"}.get(fmt, b"PK")), (size, kind, fmt)
        text = text_of(data, fmt)
        assert "Kestrel" not in text and not CODES.search(text), (size, kind, fmt, CODES.search(text))
        if fmt == "pdf":
            assert snaps[kind]["title"] in text and "\ufffd" not in text


def test_a_company_with_nothing_yet(client, owner_db, settings):
    world = World(client, owner_db, str(settings.database_url))
    snaps = snapshots(world)
    world.pool.close()
    owner_db.execute("SET session_replication_role = origin")
    lines = {kind: snapshot.summary(s) for kind, s in snaps.items()}
    assert lines == {"executive_brief": "No open risks", "board_deck": "No open risks", "risk_register": "No open risks", "mitigation_plan": "No open risks",
                     "supplier_report": "No suppliers have been added yet", "compliance_report": "No regulations are tracked yet",
                     "scenario_report": "No scenarios have been run yet",
                     "continuity_plan": "No suppliers have been added yet", "financial_exposure": "No suppliers have been added yet",
                     "incident_playbook": "There is no open risk to write a playbook for",
                     "supplier_comparison": "A comparison takes two suppliers or more, and you have none yet"}  # fmt: skip
    assert snaps["compliance_report"]["compliance"]["index"] is None and snaps["board_deck"]["changes"] is None
    assert "No regulations are tracked yet" in text_of(render.render(snaps["compliance_report"], "docx"), "docx")
    assert "Add your suppliers" in text_of(render.render(snaps["executive_brief"], "pdf"), "pdf")


def test_the_board_deck_is_short_and_says_what_it_shows(company):
    size, snaps = company
    deck = slides(render.render(snaps["board_deck"], "pptx"))
    assert len(deck) == {"empty": 3, "one": 8, "sixty": 9}[size]  # nothing to show, no slide
    titles = [slide.shapes.title.text_frame.text for slide in deck]
    assert titles[0] == "Board risk update" and len(set(titles)) == len(titles)
    # the deck ends with the reports behind its risks, when there are any
    end = ["Sources and method"] if size == "empty" else ["Sources and method", "The reports behind each risk"]
    assert titles[-len(end):] == end
    for slide in deck[1:]:
        assert len([t for t in shape_texts(slide) if t.strip()]) > 3, titles
    assert len(pdf_pages(render.render(snaps["board_deck"], "pdf"))) == len(deck)
    if size != "empty":
        assert sum(s.has_chart for slide in deck for s in slide.shapes) == 1 and sum(s.has_table for slide in deck for s in slide.shapes) >= 2


def test_nothing_runs_off_a_slide(company):
    from pptx.util import Pt

    from api.agent.render.paint import H, W

    _, snaps = company
    for kind in ("board_deck", "executive_brief", "scenario_report"):
        for slide in slides(render.render(snaps[kind], "pptx")):
            for s in slide.shapes:
                assert s.left >= 0 and s.top >= 0 and s.left + s.width <= Pt(W) + 1 and s.top + s.height <= Pt(H) + 1, (kind, s.name, s.has_text_frame and s.text_frame.text)


def test_the_brief_is_one_or_two_pages(company):
    _, snaps = company
    pages = pdf_pages(render.render(snaps["executive_brief"], "pdf"))
    assert len(pages) <= 2 and f"Page 1 of {len(pages)}" in pages[0]


def test_pdfs_carry_their_font(company):
    from pypdf import PdfReader

    _, snaps = company
    for kind in ("board_deck", "supplier_report"):
        used = {}
        for page in PdfReader(io.BytesIO(render.render(snaps[kind], "pdf"))).pages:
            for font in page["/Resources"].get("/Font", {}).values():
                font = font.get_object()
                used[font["/BaseFont"]] = "/FontDescriptor" in font and "/FontFile2" in font["/FontDescriptor"].get_object()
        embedded = [name for name, inside in used.items() if inside]
        assert embedded and all("Inter" in name or "NotoSansArabic" in name for name in embedded)  # Arabic has its own
        # only the readers' own Chinese font may be missing, and Helvetica, which reportlab always declares
        assert all(name in ("/Helvetica", "/STSong-Light") for name in used if name not in embedded), used


def test_spreadsheets_are_typed_and_run_nothing(company):
    from openpyxl import load_workbook

    size, snaps = company
    book = load_workbook(io.BytesIO(render.render(snaps["risk_register"], "xlsx")))
    assert book.sheetnames == ["Risks", "Suppliers", "About"]
    sheet = book["Risks"]
    head = {c.value: c.column for c in sheet[1]}
    if size == "empty":
        assert sheet["A2"].value == "No open risks today."
        return
    assert sheet.freeze_panes == "C2" and sheet.auto_filter.ref.startswith("A1:")
    cell = {name: sheet.cell(2, column) for name, column in head.items()}
    assert cell["Score"].value == 91 and isinstance(cell["First seen"].value, datetime) and cell["Level"].value == "Critical"
    assert cell["Level"].fill.start_color.rgb == "FF" + words.TINT["critical"][1:] and 0 < cell["Likelihood"].value <= 1
    assert cell["Latest report"].value == "=Port strike spreads" and cell["Latest report"].hyperlink.target == "https://news.example.test/1"
    for name in ("risk_register", "supplier_report", "mitigation_plan", "compliance_report", "scenario_report", "executive_brief"):
        for s in load_workbook(io.BytesIO(render.render(snaps[name], "xlsx"))):
            assert not [c.coordinate for row in s.iter_rows() for c in row if c.data_type == "f"], (name, s.title)
    rows = list(csv.reader(io.StringIO(render.render(snaps["risk_register"], "csv").decode("utf-8-sig"))))
    assert len(rows) == snaps["risk_register"]["totals"]["risks"] + 1
    assert not [c for row in rows for c in row if c[:1] in "=+-@" and c]
    if size == "sixty":
        assert any(c.startswith("'=HYPERLINK") for row in rows for c in row)


def test_every_figure_comes_from_the_rows(client, owner_db, settings):
    """Money is added up within one currency only, and counts are of every row, not of those listed."""
    world = World(client, owner_db, str(settings.database_url))
    fill(world, "sixty")
    deck = snapshots(world)["board_deck"]
    spend = owner_db.execute("SELECT spend_currency AS c, sum(annual_spend) AS n FROM biz.entities GROUP BY 1 ORDER BY 1").fetchall()
    world.pool.close()
    owner_db.execute("SET session_replication_role = origin")
    assert {r["currency"]: round(r["total"], 2) for r in deck["supplier_totals"]["spend"]} == {r["c"]: float(r["n"]) for r in spend}
    figures = words.figures(deck)
    assert [f.value for f in figures[:3]] == ["60", "91", "12 of 12"]
    assert " + €" in figures[3].value and figures[3].value.startswith("$")
    assert sum(map(sum, deck["grid"])) == 60 and len(deck["risks"]) == 10 and len(deck["suppliers"]) == 8
    assert deck["supplier_totals"]["largest"] is None  # no "largest" across currencies


def test_the_words(client, owner_db, settings):
    world = World(client, owner_db, str(settings.database_url))
    fill(world, "sixty")
    snaps = snapshots(world, note="For the board\nPlease read before Monday")
    world.pool.close()
    owner_db.execute("SET session_replication_role = origin")
    deck = snaps["board_deck"]
    assert words.takeaway(deck) == "Eight of 60 open risks are critical, led by shipping in China"
    assert words.byline(deck) == "Kestrel · 22 December 2026 · Prepared by Sana Malik".replace("Kestrel", deck["company"])
    top = deck["risks"][0]
    assert top["why"].endswith("a $380K delivery is due 23 Dec through the Taiwan Strait.")
    assert top["what"].endswith(f"which shipments from {NAMES[0]} pass through.")
    steps = [step for step, _ in words.actions(deck)]
    assert len(steps) == len(set(steps)) == 5
    for fmt in ("pdf", "docx"):
        text = text_of(render.render(snaps["executive_brief"], fmt), fmt)
        assert "For the board" in text and "Please read before Monday" in text
    assert "Suggested steps are worded by AI" in " ".join(words.method(deck))


def test_filenames_are_readable_and_safe():
    snap = {"kind": "board_deck", "title": "Q1: Board/risk update?", "company": 'Kestrel "Components" & Co.', "date": "2026-12-22"}
    assert render.filename(snap, "pptx") == "Q1 Board risk update - Kestrel Components & Co - 2026-12-22.pptx"
    assert render.filename(snap | {"title": "Résumé des risques"}, "pdf").startswith("Résumé des risques - ")
    assert set(render.MIME) == set(render.FORMAT_NAMES) == {"pdf", "docx", "pptx", "xlsx", "csv", "png"}
    with pytest.raises(ValueError, match="not made as csv"):
        render.render(snap, "csv")


@pytest.mark.parametrize(("text", "drawn"), [
    ("Łódź – “Kraków” €", "Łódź – “Kraków” €"), ("ﬁne ①", "fine 1"), ("شركة", "شركة"), ("שלום", "shlvm"), ("삼성", "삼성"), ("🚢 Harbour", "Harbour"),
    ("a\u200bb\u00adc\tx\ny", "abc x y"), ("टाटा", "ttaattaa"), ("💥", ""),
])  # fmt: skip
def test_a_letter_outside_the_font_is_never_a_box(text, drawn):
    known = fonts.characters()
    assert fonts.clean(text) == drawn
    assert all(ord(c) in known or fonts._CJK.match(c) or arabic.PRESENT.match(c) for c in fonts.clean(text))  # Arabic has a font of its own
    assert "<font" in fonts.markup("台積電 TSMC") and fonts.markup("A & <B>") == "A &amp; &lt;B&gt;"


def test_the_compliance_index_is_the_apps(client, owner_db, settings):
    from api.routes import compliance

    assert snapshot.STATUS_WEIGHTS == compliance.STATUS_WEIGHTS
    assert naming.STATUS_LABELS.keys() == {"open", "acknowledged", "mitigating", "resolved", "dismissed"}


def test_one_scenario_is_said_on_one_slide(company):
    size, snaps = company
    deck = slides(render.render(snaps["scenario_report"], "pptx"))
    assert len(deck) == 2  # the cover, then the one slide
    if size != "empty":
        said = "\n".join(shape_texts(deck[1]))
        assert "No risk" in said and "Suppliers and sites hit harder" in said and words.INDEX_NOTE in said


def test_the_small_print_is_never_alone_on_a_page(company):
    size, snaps = company
    for kind in ("mitigation_plan", "risk_register", "supplier_report"):
        pages = pdf_pages(render.render(snaps[kind], "pdf"))
        assert len(pages) == 1 or pages[-1].index("About these figures") > 100 if "About these figures" in pages[-1] else True, (size, kind)


def test_the_map_and_the_steps_say_what_they_show(company):
    size, snaps = company
    deck = snaps["board_deck"]
    if size == "empty":
        return
    titles = [s.shapes.title.text_frame.text for s in slides(render.render(deck, "pptx"))]
    assert words.map_takeaway(deck) in titles and words.steps_title(len(words.actions(deck, 5)), deck["totals"]["risks"]) in titles
    hurt = sum(sum(row) for row in deck["grid"][3:])
    assert size != "sixty" or f"of {deck['totals']['risks']} open risks" in words.map_takeaway(deck) and hurt


def test_the_same_scenario_run_twice_is_said_once(client, owner_db, settings):
    world = World(client, owner_db, str(settings.database_url))
    fill(world, "one")
    owner_db.execute("INSERT INTO biz.scenarios (workspace_id, name, inputs, status, results, completed_at)"
                     " SELECT workspace_id, name, inputs, status, results, completed_at FROM biz.scenarios")  # fmt: skip
    report = snapshots(world)["scenario_report"]
    world.pool.close()
    owner_db.execute("SET session_replication_role = origin")
    assert len(report["scenarios"]["items"]) == report["scenarios"]["total"] == 1
