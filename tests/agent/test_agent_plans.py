"""The four documents for a bad day: the continuity plan, the incident playbook, the supplier comparison and the
financial exposure workbook."""

# ruff: noqa: F811 (the imported fixture is used by name)
from __future__ import annotations

import base64
import io
import re

import pytest

pytest.importorskip("fastapi")
openpyxl = pytest.importorskip("openpyxl")
pypdf = pytest.importorskip("pypdf")

from apiservice_fixtures import *  # noqa: E402, F403
from apiservice_helpers import hdr, sign_up  # noqa: E402
from test_agent_documents import join, make, world  # noqa: E402, F401

from api.agent import kit_make, plans  # noqa: E402

URL = "/v1/agent/documents"
KINDS = {"continuity_plan": ["docx", "pdf"], "incident_playbook": ["pdf", "docx"],
         "supplier_comparison": ["xlsx"], "financial_exposure": ["xlsx"]}  # fmt: skip
ARABIC, CHINESE = "شركة الخليج للصناعات الإلكترونية المحدودة", "深圳市华强北精密电子元器件制造有限公司"


def download(client, auth, doc, fmt: str) -> bytes:
    r = client.get(f"{URL}/{doc['id']}/download?format={fmt}", headers=hdr(auth))
    assert r.status_code == 200, r.text
    return r.content


def pdf_text(data: bytes) -> tuple[int, str]:
    pages = pypdf.PdfReader(io.BytesIO(data)).pages
    return len(pages), " ".join(" ".join(p.extract_text() for p in pages).split())


def book(client, auth, doc):
    return openpyxl.load_workbook(io.BytesIO(download(client, auth, doc, "xlsx")))


def cells(sheet) -> str:
    return " | ".join(str(c.value) for row in sheet.iter_rows() for c in row if c.value is not None)


def calculate(sheet, ref: str):
    """What Excel would show, for the few functions the What-if sheet uses."""

    def value(name: str):
        got = sheet[name].value
        return run(got) if isinstance(got, str) and got.startswith("=") else got

    def span(first: str, last: str) -> list:
        return [value(c.coordinate) for row in sheet[f"{first}:{last}"] for c in row]

    def sumifs(total, *pairs):
        keep = [all(pairs[i][n] == pairs[i + 1] for i in range(0, len(pairs), 2)) for n in range(len(total))]
        return sum(t or 0 for t, k in zip(total, keep, strict=True) if k)

    def run(formula: str):
        code = formula[1:].replace("$", "")
        code = re.sub(r"([A-Z]+\d+):([A-Z]+\d+)", r"span('\1','\2')", code)
        code = re.sub(r"(?<!['A-Z])\b([A-Z]+\d+)\b", r"value('\1')", code)
        code = re.sub(r"(?<![<>=])=(?!=)", "==", code).replace("SUMIFS", "sumifs").replace("IF(", "when(")
        return eval(code, {"value": value, "span": span, "sumifs": sumifs, "when": lambda c, a, b: a if c else b})  # noqa: S307

    return value(ref)


def test_each_in_every_format_with_a_line_about_it(client, owner_db, world):
    _twelve(owner_db, world["workspace_id"], 1)
    for kind, formats in KINDS.items():
        doc = make(client, world, kind=kind)
        assert doc["formats"] == formats and doc["summary"], kind
        for fmt in formats:
            assert len(download(client, world, doc, fmt)) > 3000, (kind, fmt)
    pages, text = pdf_text(download(client, world, make(client, world, kind="continuity_plan"), "pdf"))
    assert 2 <= pages <= 6
    for said in ("Formosa Microcircuits", "First hour", "Review"):
        assert said.casefold() in text.casefold(), said


def test_your_only_sources_come_first_then_importance_then_spend():
    def supplier(name, sole, rated, share):
        return {"name": name, "id": name, "sole": sole, "rated": rated, "share": share, "score": 0}

    listed = [supplier("big", False, "low", 0.9), supplier("key", False, "critical", 0.1),
              supplier("only small", True, "low", 0.05), supplier("only key", True, "high", 0.01),
              supplier("unsaid", None, "critical", 0.2)]  # fmt: skip
    assert [s["name"] for s in sorted(listed, key=plans._dependence)] == ["only key", "only small", "unsaid", "key", "big"]
    assert [s["name"] for s in plans.critical(listed)] == ["key", "only small", "only key", "unsaid"]


def test_a_role_nobody_has_is_an_open_line_said_first(client, owner_db, world):
    join(client, owner_db, world, "viewer", "executive")
    _, text = pdf_text(download(client, world, make(client, world, kind="continuity_plan"), "pdf"))
    for role in ("Compliance officer", "Analyst", "System admin"):
        assert role in text
    assert plans.open_roles([{"role": "risk_manager"}, {"role": "executive"}]) == ["Compliance officer", "Analyst", "System admin"]


def test_view_only_can_make_them(client, owner_db, world):
    _twelve(owner_db, world["workspace_id"], 1)
    viewer = join(client, owner_db, world, "viewer", "executive")
    for kind in KINDS:
        assert make(client, viewer, kind=kind)["kind"] == kind


def test_a_playbook_keeps_its_last_version_when_the_risk_has_closed(client, owner_db, world):
    top = client.get("/v1/risks?group=story&category=logistics,sanctions,trade_policy", headers=hdr(world)).json()["items"]
    doc = make(client, world, kind="incident_playbook", about={"risk_id": top[-1]["id"]})
    assert top[-1]["score"] <= top[0]["score"] and doc["title"] == "Incident response playbook"
    assert client.post(f"{URL}/{doc['id']}/refresh", headers=hdr(world)).json()["summary"] == doc["summary"]
    owner_db.execute("UPDATE biz.risks SET status = 'resolved' WHERE workspace_id = %s", (world["workspace_id"],))
    r = client.post(f"{URL}/{doc['id']}/refresh", headers=hdr(world))
    assert r.status_code == 422 and "not open" in r.json()["detail"], r.text
    assert client.get(f"{URL}/{doc['id']}", headers=hdr(world)).json()["version"] == 2
    none = make(client, world, kind="incident_playbook")
    assert none["summary"].startswith("There is no open risk")
    assert "nothing to write steps for" in pdf_text(download(client, world, none, "pdf"))[1]
    for kind in ("continuity_plan", "financial_exposure"):
        make(client, world, kind=kind)


def test_about_something_of_another_workspace(client, world):
    other = sign_up(client, workspace="Elsewhere")
    theirs = make(client, world, kind="incident_playbook")
    r = client.post(URL, json={"kind": "incident_playbook", "about": {"risk_id": theirs["id"]}}, headers=hdr(other))
    assert r.status_code == 422
    r = client.post(URL, json={"kind": "board_deck", "about": {"risk_id": theirs["id"]}}, headers=hdr(world))
    assert r.status_code == 422


def test_with_no_suppliers_and_with_one(client, owner_db, world):
    empty = sign_up(client, workspace="Empty")
    for kind in ("continuity_plan", "financial_exposure"):
        doc = make(client, empty, kind=kind)
        assert doc["summary"] == "No suppliers have been added yet"
        for fmt in doc["formats"]:
            download(client, empty, doc, fmt)
    doc = make(client, empty, kind="supplier_comparison")
    assert "you have none yet" in doc["summary"] and "two suppliers or more" in cells(book(client, empty, doc)["Side by side"])
    assert make(client, world, kind="continuity_plan")["summary"].startswith("1 supplier,")
    assert "No second source in your list" in pdf_text(download(client, world, make(client, world, kind="continuity_plan"), "pdf"))[1]
    assert "you have one" in make(client, world, kind="supplier_comparison")["summary"]


def _twelve(owner_db, ws: str, how_many: int = 11) -> None:
    """More suppliers like Atlas's one: long, Arabic and Chinese names, two currencies, some without a spend."""
    row = owner_db.execute("SELECT * FROM biz.entities WHERE workspace_id = %s AND kind = 'supplier'", (ws,)).fetchone()
    names = [ARABIC, CHINESE, "The Very Long Named Precision Components " * 3, *[f"Supplier {i}" for i in range(8)]]
    for i, name in enumerate(names[:how_many]):
        owner_db.execute(
            "INSERT INTO biz.entities (workspace_id, kind, name, source_id, mapping_id, source_row_key, source_row_hash,"
            " countries, ports, criticality, annual_spend, spend_currency) VALUES (%s, 'supplier', %s, %s, %s, %s, %s,"
            " %s, %s, 'medium', %s, %s)",
            (ws, name.strip(), row["source_id"], row["mapping_id"], f"x{i}", f"x{i}", row["countries"], row["ports"],
             None if i % 4 == 3 else 100000 * (i + 1), "EUR" if i % 3 == 0 else "USD"))  # fmt: skip


def test_twelve_suppliers_with_a_logo_and_the_what_if_formulas(client, owner_db, world):
    _twelve(owner_db, world["workspace_id"])
    png = base64.b64encode(_png()).decode()
    r = client.put("/v1/agent/look", json={"logo": png}, headers=hdr(world))
    assert r.status_code == 200, r.text
    pages, text = pdf_text(download(client, world, make(client, world, kind="continuity_plan"), "pdf"))
    assert pages <= 6 and "Supplier 7" in text

    compared = book(client, world, make(client, world, kind="supplier_comparison"))
    assert compared.sheetnames == ["Side by side", "Risks by supplier", "What is missing", "About"]
    assert compared["Side by side"].freeze_panes

    money = book(client, world, make(client, world, kind="financial_exposure"))
    assert money.sheetnames == ["Summary", "By supplier", "By country", "By kind of risk", "Deliveries due", "What if", "About"]
    assert all(money[n]._charts for n in ("By supplier", "By country", "By kind of risk"))
    sheet = money["What if"]
    spend = {(r["spend_currency"], r["name"]): float(r["annual_spend"]) for r in owner_db.execute(
        "SELECT name, annual_spend, spend_currency FROM biz.entities WHERE workspace_id = %s AND kind = 'supplier'"
        " AND annual_spend IS NOT NULL", (world["workspace_id"],)).fetchall()}  # fmt: skip
    currency, share, months, extra = (sheet[c].value for c in ("B4", "B5", "B6", "B7"))
    reached = calculate(sheet, "B9")
    assert 0 < reached <= sum(v for (c, _), v in spend.items() if c == currency)
    rows = [at for at in range(18, sheet.max_row + 1) if str(sheet.cell(at, 4).value).startswith("=")]
    assert sum(calculate(sheet, f"D{at}") for at in rows) == pytest.approx(reached * share * months / 12)
    assert sum(calculate(sheet, f"E{at}") for at in rows) == pytest.approx(reached * share * months / 12 * extra)
    sheet["B5"] = 1
    assert sum(calculate(sheet, f"D{at}") for at in rows) == pytest.approx(reached * months / 12)
    assert "not counted" in cells(money["Summary"])


def _png() -> bytes:
    from PIL import Image

    out = io.BytesIO()
    Image.new("RGB", (240, 80), (20, 80, 140)).save(out, "PNG")
    return out.getvalue()


def test_a_part_can_be_left_out_of_the_playbook(client, world):
    doc = make(client, world, kind="incident_playbook")
    doc = client.get(f"{URL}/{doc['id']}", headers=hdr(world)).json()
    part = next(p for p in doc["parts"] if p["type"] == "messages")
    assert kit_make.find_part("the messages", doc["parts"])["id"] == part["id"]
    before = pdf_text(download(client, world, doc, "pdf"))[1]
    r = client.post(f"{URL}/{doc['id']}/changes", json={"changes": [{"do": "remove", "part": part["id"]}]}, headers=hdr(world))
    assert r.status_code == 200, r.text
    after = client.get(f"{URL}/{doc['id']}", headers=hdr(world)).json()
    text = pdf_text(download(client, world, after, "pdf"))[1]
    assert after["version"] == 2 and part["name"] in before and part["name"] not in text


def test_the_workbook_preview_is_the_owners_alone(client, owner_db, world):
    doc = make(client, world, kind="financial_exposure")
    r = client.get(f"{URL}/{doc['id']}/sheets", headers=hdr(world))
    assert r.status_code == 200 and r.json()["sheets"][0]["name"] == "Summary", r.text
    colleague = join(client, owner_db, world, "editor")
    assert client.get(f"{URL}/{doc['id']}/sheets", headers=hdr(colleague)).status_code == 404
