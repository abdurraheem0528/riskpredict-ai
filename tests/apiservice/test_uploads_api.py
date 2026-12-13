"""Uploaded files as a source (migration 080): a spreadsheet, and invoices read by the vision
model, become sources whose mapping is confirmed like any connected tool's table."""

from __future__ import annotations

import base64
import json

import pytest

pytest.importorskip("fastapi")  # the repository-wide CI job does not install the API

import httpx  # noqa: E402
from apiservice_fixtures import *  # noqa: E402,F401,F403  (fixtures)
from apiservice_helpers import groq_reply, hdr, sign_up  # noqa: E402

GROQ = "api.groq.com/openai/v1/chat/completions"
PNG = "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"\x00" * 64).decode()

CSV = (
    "﻿Supplier;Country;City;Annual spend;Currency\r\n"
    "Formosa Semi;Taiwan;Hsinchu;1250000;USD\r\n"
    "Hanbit Parts;South Korea;Busan;300000;USD\r\n"
).encode("utf-8")

DOCUMENTS = {
    "documents": [
        {"type": "invoice", "number": "INV-1042", "supplier": "Formosa Semiconductor Co., Ltd.",
         "supplier_country": "Taiwan", "supplier_city": "Hsinchu", "issue_date": "2026-11-02",
         "delivery_date": "", "items": "MCU chips", "total": 48000, "currency": "USD"},
        {"type": "purchase_order", "number": "PO-77", "supplier": "Formosa Semiconductor",
         "supplier_country": "Taiwan", "supplier_city": "", "issue_date": "2026-12-01",
         "delivery_date": "2099-01-20", "items": "MCU chips", "total": 52000, "currency": "USD"},
    ]
}  # fmt: skip


def groq(fake, documents=DOCUMENTS, vision_status: int = 200):
    """The vision model answers with ``documents``; every other Groq call is rate limited, so
    mapping falls back to the header heuristics and advice uses its template."""
    seen = []

    def handler(req):
        body = json.loads(req.content)
        if body["model"] != "test-vision-model":
            return httpx.Response(429, json={"error": {"message": "rate limited"}})
        seen.append(body)
        if vision_status != 200:
            return httpx.Response(vision_status, json={"error": {"message": "down"}})
        return httpx.Response(200, json=groq_reply(documents))

    fake.on("POST", GROQ, handler)
    return seen


def upload_csv(client, me, data: bytes = CSV, name: str = "Suppliers.csv"):
    return client.post("/v1/uploads/spreadsheet", headers={**hdr(me), "Content-Type": "application/octet-stream"},
                       params={"file_name": name}, content=data)  # fmt: skip


def test_a_spreadsheet_becomes_a_source_and_its_entities(client, owner_db, fake_http):
    groq(fake_http)
    me = sign_up(client)
    providers = client.get("/v1/connections/providers", headers=hdr(me)).json()["items"]
    assert providers[-1] == {"id": "upload", "name": "Upload files", "kind": "upload", "available": True}

    r = upload_csv(client, me)
    assert r.status_code == 201, r.text
    src = r.json()
    assert src["kind"] == "upload" and src["name"] == "Suppliers" and src["row_count"] == 2
    assert src["status"] == "mapping_suggested"
    assert [c["name"] for c in src["columns"]] == ["Supplier", "Country", "City", "Annual spend", "Currency"]
    conn = client.get(f"/v1/connections/{src['connection_id']}", headers=hdr(me)).json()
    assert conn["provider"] == "upload" and conn["status"] == "active" and conn["display_name"] == "Uploaded files"

    m = client.get(f"/v1/sources/{src['id']}/mapping", headers=hdr(me)).json()
    assert m["suggested"]["model"] == "heuristic"
    spec = m["suggested"]["spec"]
    assert {c["column"]: c["field"] for c in spec["columns"]}["Supplier"] == "name"
    pv = client.post(f"/v1/sources/{src['id']}/mapping/preview", headers=hdr(me), json=spec)
    assert pv.status_code == 200 and pv.json()["rows_read"] == 2, pv.text
    assert client.post(f"/v1/sources/{src['id']}/mapping/confirm", headers=hdr(me), json=spec).status_code == 200
    ents = client.get("/v1/entities", headers=hdr(me)).json()["items"]
    assert sorted((e["name"], e["countries"]) for e in ents) == [("Formosa Semi", ["TWN"]), ("Hanbit Parts", ["KOR"])]

    # A second upload reuses the one upload connection; adding it as a picked table is refused.
    again = upload_csv(client, me, name="More suppliers.csv").json()
    assert again["connection_id"] == src["connection_id"]
    assert owner_db.execute("SELECT count(*) AS n FROM biz.connections WHERE provider = 'upload'").fetchone()["n"] == 1
    r = client.post("/v1/sources", headers=hdr(me), json={"connection_id": src["connection_id"], "external_id": again["external_id"]})
    assert r.status_code == 409

    # Deleting a source deletes its stored rows.
    assert client.delete(f"/v1/sources/{again['id']}", headers=hdr(me)).status_code == 204
    assert owner_db.execute("SELECT count(*) AS n FROM biz.uploads").fetchone()["n"] == 1


def test_files_that_cannot_be_read_say_what_to_do(client, fake_http):
    groq(fake_http)
    me = sign_up(client)
    for data, name, words in [
        (b"\xd0\xcf\x11\xe0" + b"\x00" * 100, "old.xls", "older Excel"),
        (b"%PDF-1.7 ...", "invoice.pdf", "Documents"),
        (b"Supplier,Country\r\n", "header-only.csv", "no rows"),
    ]:
        r = upload_csv(client, me, data, name)
        assert r.status_code == 422 and r.json()["code"] == "validation_failed", name
        assert words.lower() in r.json()["detail"].lower(), (name, r.json()["detail"])


def test_viewers_cannot_upload(client, owner_db, fake_http):
    groq(fake_http)
    me = sign_up(client)
    owner_db.execute("UPDATE biz.memberships SET role = 'viewer' WHERE workspace_id = %s", (me["workspace_id"],))
    assert upload_csv(client, me).status_code == 403
    r = client.post("/v1/uploads/documents/read", headers=hdr(me), json={"pages": [{"file_name": "a.pdf", "image": PNG}]})
    assert r.status_code == 403


def test_invoices_are_read_checked_and_saved_as_one_row_per_supplier(client, owner_db, fake_http):
    seen = groq(fake_http)
    me = sign_up(client, workspace="Northwind Robotics")
    r = client.post("/v1/uploads/documents/read", headers=hdr(me),
                    json={"pages": [{"file_name": "formosa.pdf", "image": PNG}, {"file_name": "formosa.pdf", "image": PNG}]})  # fmt: skip
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["model"] == "test-vision-model" and len(body["documents"]) == 2
    first = body["documents"][0]
    assert first["supplier"] == "Formosa Semiconductor Co., Ltd." and first["total"] == 48000 and first["currency"] == "USD"
    # Both page images went in one request, with the buyer named so it is never read as the supplier.
    [sent] = seen
    parts = sent["messages"][1]["content"]
    assert [p["type"] for p in parts] == ["text", "image_url", "image_url"] and "Northwind Robotics" in parts[0]["text"]
    assert sent["response_format"] == {"type": "json_object"}
    assert owner_db.execute("SELECT count(*) AS n FROM biz.uploads").fetchone()["n"] == 0  # nothing stored yet

    # The person fixes the city the model missed, then saves.
    docs = body["documents"]
    docs[1]["supplier_city"] = "Hsinchu"
    missing = client.post("/v1/uploads/documents", headers=hdr(me),
                          json={"name": "November invoices", "documents": [{**docs[0], "supplier": ""}]})  # fmt: skip
    assert missing.status_code == 422 and missing.json()["errors"][0]["field"] == "/documents/0/supplier"
    r = client.post("/v1/uploads/documents", headers=hdr(me),
                    json={"name": "November invoices", "files": [{"name": "formosa.pdf", "pages": 2}],
                          "documents": docs, "model": body["model"]})  # fmt: skip
    assert r.status_code == 201, r.text
    src = r.json()
    assert src["kind"] == "upload" and src["row_count"] == 1 and src["name"] == "November invoices"
    stored = owner_db.execute("SELECT method, grid, model FROM biz.uploads").fetchone()
    assert stored["method"] == "documents" and stored["model"] == "test-vision-model"
    header, row = stored["grid"]
    assert header[0] == "Supplier" and row[0].startswith("Formosa Semiconductor")
    assert row[4] == "48000" and row[6] == "2099-01-20" and row[7] == "52000"

    spec = client.get(f"/v1/sources/{src['id']}/mapping", headers=hdr(me)).json()["suggested"]["spec"]
    assert client.post(f"/v1/sources/{src['id']}/mapping/confirm", headers=hdr(me), json=spec).status_code == 200
    [ent] = client.get("/v1/entities", headers=hdr(me)).json()["items"]
    assert ent["countries"] == ["TWN"] and ent["exposure"]["annual_spend"] == "48000.00"


def test_the_reader_being_down_is_a_clean_503(client, fake_http):
    groq(fake_http, vision_status=500)
    me = sign_up(client)
    r = client.post("/v1/uploads/documents/read", headers=hdr(me), json={"pages": [{"file_name": "a.pdf", "image": PNG}]})
    assert r.status_code == 503 and r.json()["code"] == "upstream_unavailable"
    too_many = client.post("/v1/uploads/documents/read", headers=hdr(me),
                           json={"pages": [{"file_name": "a.pdf", "image": PNG}] * 4})  # fmt: skip
    assert too_many.status_code == 422
