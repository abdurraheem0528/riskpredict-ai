"""Real preview HTTP + RLS; only Blob is replaced here, never in the application."""

import csv
import io

import pytest
from apiservice_fixtures import *
from apiservice_helpers import hdr, sign_up

from api.agent_documents import blob, reader, render
from api.core.errors import Problem
from api.routes import agent_documents as routes


@pytest.fixture
def docs(client, monkeypatch):
    class MemoryOnly:
        def __init__(self):
            self.objects = {}

        def put(self, key, data):
            self.objects[key] = bytes(data)

        def delete(self, key):
            self.objects.pop(key, None)

    bs = MemoryOnly()
    monkeypatch.setattr(blob, "store", lambda: bs)
    if not any(p.endswith("/agent/files") for p in client.app.openapi()["paths"]):
        client.app.include_router(routes.router)
    return client, bs


def test_attachments_are_scoped_expire_and_do_not_become_sources(docs, owner_db):
    c, bs = docs
    a, b = sign_up(c), sign_up(c)
    ha, hb = hdr(a), hdr(b)
    path = "/v1/agent/files"
    csv_data = b"Port,Delay\nRotterdam,2 days\n"

    def send(name="route.csv", mime="text/csv", content=csv_data):
        return c.post(path, params={"filename": name}, content=content, headers={**ha, "Content-Type": mime})

    assert send("text.csv", "text/plain").status_code == 415
    assert send("../file.csv").status_code == 400
    assert send(content=b"").status_code == 400
    assert send(content=b"X" * (reader.LIMIT + 1)).status_code == 413
    r = send()
    assert r.status_code == 201, r.text
    data = r.json()
    ident = data["id"]
    url = path + "/" + ident
    assert data["evidence"]["citations"][1] == {"locator": "Row 2", "text": "Rotterdam | 2 days"}
    assert len(bs.objects) == 1 and "route.csv" not in next(iter(bs.objects))
    assert c.get(url, headers=hb).status_code == 404
    assert c.delete(url, headers=hb).status_code == 404
    assert c.get(url, headers=ha).status_code == 200
    owner_db.execute("UPDATE biz.agent_files SET expires_at=now()-interval '1 day' WHERE id=%s", (ident,))
    assert c.get(url, headers=ha).status_code == 404
    assert c.get(path, headers=ha).json() == {"files": []}
    assert c.delete(url, headers=ha).status_code == 204 and not bs.objects
    assert (
        owner_db.execute("SELECT count(*) n FROM biz.sources WHERE workspace_id=%s", (a["workspace_id"],)).fetchone()[
            "n"
        ]
        == 0
    )


def test_immutable_export_formats_and_cross_tenant(docs):
    from docx import Document
    from openpyxl import load_workbook
    from pptx import Presentation
    from pypdf import PdfReader

    c, _ = docs
    a, b = sign_up(c), sign_up(c)
    ha, hb = hdr(a), hdr(b)
    file = c.post(
        "/v1/agent/files?filename=board.txt", content=b"Route number 114", headers={**ha, "Content-Type": "text/plain"}
    ).json()
    path = "/v1/agent/artifacts"
    spec = {"kind": "risk_register", "title": "Dispatch", "file_id": file["id"], "note": "=1+1"}
    assert c.post(path, json=spec, headers=hb).status_code == 404
    created = c.post(path, json=spec, headers=ha)
    assert created.status_code == 201, created.text
    record = created.json()
    url = path + "/" + record["id"]
    assert record["version"] == 1 and record["snapshot"]["citations"] == [
        {"source": "board.txt / Line 1", "text": "Route number 114"}
    ]
    new = {"base_version": 1, "title": "Dispatch revised", "note": "Edited by reviewer."}
    assert c.post(url + "/versions", json=new, headers=ha).json()["version"] == 2
    assert c.post(url + "/versions", json=new, headers=ha).status_code == 409
    assert c.get(url, headers=hb).status_code == 404
    assert c.get(url, headers=ha).json()["versions"][1]["version"] == 1
    assert c.get(path, headers=ha).json()["artifacts"][0]["title"] == "Dispatch revised"

    def fetch(fmt):
        endpoint = url + "/versions/1/download?format=" + fmt
        assert c.get(endpoint, headers=hb).status_code == 404
        res = c.get(endpoint, headers=ha)
        assert res.status_code == 200 and res.headers["x-content-type-options"] == "nosniff"
        return io.BytesIO(res.content)

    assert "Dispatch" in PdfReader(fetch("pdf")).pages[0].extract_text()
    assert Document(fetch("docx")).paragraphs[0].text == "Dispatch"
    assert "Dispatch" in Presentation(fetch("pptx")).slides[0].shapes[0].text
    sheet = load_workbook(fetch("xlsx")).active
    assert sheet["B4"].data_type == "s" and sheet["B4"].value == "=1+1"
    assert list(csv.reader(io.StringIO(fetch("csv").read().decode("utf-8-sig"))))[3][1] == "'=1+1"
    la = c.get(url + "/versions/2/download?format=csv", headers=ha)
    assert "Dispatch revised" in la.text and "Edited by reviewer" in la.text


@pytest.mark.parametrize("kind", list(render.TITLES))
def test_all_report_scopes_show_missing_data_not_fake(docs, kind):
    c, _ = docs
    a = sign_up(c)
    r = c.post("/v1/agent/artifacts", json={"kind": kind}, headers=hdr(a))
    assert r.status_code == 201, r.text
    snap = r.json()["snapshot"]
    assert snap["items"] == [] and snap["scope"] and snap["as_of"]
    assert "No matching workspace records" in render.render(snap, "csv").decode("utf-8-sig")


def test_reader_gives_precise_locations_and_uncertainty():
    from docx import Document
    from openpyxl import Workbook
    from PIL import Image
    from reportlab.pdfgen.canvas import Canvas

    buf = io.BytesIO()
    book = Workbook()
    ws = book.active
    ws.title = "Routes"
    ws["B3"] = "Port"
    ws["A1"] = "=2+2"
    book.save(buf)
    assert reader.extract("xlsx", buf.getvalue())["citations"] == [{"locator": "Routes!B3", "text": "Port"}]
    buf = io.BytesIO()
    doc = Document()
    doc.add_paragraph("Payment clause 3")
    doc.save(buf)
    assert reader.extract("docx", buf.getvalue())["citations"][0]["locator"] == "Paragraph 1"
    buf = io.BytesIO()
    pdf = Canvas(buf)
    pdf.drawString(12, 12, "Port delay")
    pdf.save()
    assert reader.extract("pdf", buf.getvalue())["citations"] == [{"locator": "Page 1", "text": "Port delay"}]
    buf = io.BytesIO()
    Image.new("RGB", (16, 16), "white").save(buf, "PNG")
    assert reader.extract("png", buf.getvalue())["status"] == "needs_clarification"
    with pytest.raises(Problem):
        reader.extract("pdf", b"Not a PDF")
    assert reader.extract("txt", ("\n".join(f"Line {n}" for n in range(60))).encode())["truncated"]


def test_storage_fails_closed(monkeypatch):
    class Properties:
        public_access = "blob"

    class Public:
        def get_container_properties(self, **kwargs):
            return Properties()

        def upload_blob(self, *args, **kw):
            raise AssertionError("no writes to an untrusted public container")

    with pytest.raises(Problem) as err:
        blob.AzureStore(Public()).put("key", b"value")
    assert err.value.status == 503
    blob.store.cache_clear()
    monkeypatch.delenv("AGENT_BLOB_ACCOUNT", raising=False)
    with pytest.raises(Problem):
        blob.store()
