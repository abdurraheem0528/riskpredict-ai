"""Files attached to a chat (api/agent/files.py, reader_worker.py): read well, refused helpfully, private, never stored."""

from __future__ import annotations

import io
import zipfile

import pytest

pytest.importorskip("fastapi")

from agent_tasks_world import matches  # noqa: E402
from apiservice_fixtures import *  # noqa: E402,F401,F403  (fixtures)
from apiservice_helpers import hdr, sign_up  # noqa: E402

from api.agent import files  # noqa: E402
from api.core.errors import Problem  # noqa: E402


def pdf(pages: list[list], encrypt=None) -> bytes:
    from reportlab.lib.styles import getSampleStyleSheet
    from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table

    style, out, story = getSampleStyleSheet()["BodyText"], io.BytesIO(), []
    for page in pages:
        story += [Paragraph(x, style) if isinstance(x, str) else Table(x) for x in page] or [Spacer(1, 10)]
        story.append(PageBreak())
    SimpleDocTemplate(out, encrypt=encrypt).build(story)
    return out.getvalue()


def xlsx(sheets: dict[str, list[list]], formats: dict[str, str] | None = None) -> bytes:
    from openpyxl import Workbook

    book, out = Workbook(), io.BytesIO()
    book.remove(book.active)
    for name, rows in sheets.items():
        sheet = book.create_sheet(name)
        for row in rows:
            sheet.append(row)
        for column, fmt in (formats or {}).items():
            for cell in sheet[column][1:]:
                cell.number_format = fmt
    book.save(out)
    return out.getvalue()


def zipped(entries: dict[str, bytes]) -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in entries.items():
            z.writestr(name, data)
    return out.getvalue()


def text_of(read: files.Read) -> str:
    return "\n".join(p["text"] for p in read.parts)


def refusal(name: str, data: bytes) -> str:
    with pytest.raises(Problem) as exc:
        files.read(name, data)
    assert exc.value.status == 422
    return exc.value.detail


# --- reading -----------------------------------------------------------------------------------------


def test_a_pdf_keeps_whole_pages_and_table_rows():
    long = " ".join(f"Clause {i} covers late delivery of part {i}." for i in range(120))
    table = [["Item", "Amount"], ["Microcontroller M4", "$37,200.00"], ["Total", "$39,300.00"]]
    r = files.read("invoice.pdf", pdf([["Invoice INV-4471", table], [long]]))
    assert r.kind == "pdf" and not r.partial and r.parts[0]["at"] == "Page 1"
    assert "Microcontroller M4 | $37,200.00\nTotal | $39,300.00" in r.parts[0]["text"]
    second = " ".join(p["text"] for p in r.parts if p["at"] == "Page 2")
    assert "Clause 0 covers" in second and "Clause 119 covers late delivery of part 119." in second.replace("\n", " ")
    assert all(len(p["text"]) <= 1500 for p in r.parts)


def test_a_long_pdf_says_where_reading_stopped():
    r = files.read("long.pdf", pdf([[f"This is page {i}."] for i in range(1, 64)]))
    assert r.partial and r.parts[0] == {"at": files.ABOUT, "text": "This PDF has 63 pages. I read it up to page 60."}
    assert "This is page 60." in text_of(r) and "This is page 61." not in text_of(r)


def test_pages_without_text_are_named_and_a_scan_points_to_sources():
    r = files.read("mixed.pdf", pdf([["First"], [], ["Third"]]))
    assert r.parts[0] == {"at": files.ABOUT, "text": "Page 2 has no text I can read (it may be pictures)."}
    assert "Sources, under Invoices and purchase orders" in refusal("scan.pdf", pdf([[], []]))


def test_a_sheet_repeats_its_header_and_adds_up_its_columns():
    rows = [["Supplier", "Country", "Annual spend", "Currency", "Share"]]
    rows += [[f"Supplier {i}", "Taiwan", 1000 * i, "EUR" if i == 7 else "USD", 0.25] for i in range(1, 101)]
    rows += [["Total", None, 5050000]]
    r = files.read("suppliers.xlsx", xlsx({"Suppliers": rows, "Notes": [["Terms", "Net 30"]]}, {"C": '"$"#,##0', "E": "0%"}))
    body = [p for p in r.parts if p["at"].startswith("Suppliers, row")]
    assert len(body) > 2 and body[0]["at"].startswith("Suppliers, rows 2 to ")
    assert all(p["text"].startswith("Supplier | Country | Annual spend | Currency | Share\n") for p in body)
    assert "Supplier 100 | Taiwan | $100,000 | USD | 25%" in body[-1]["text"]
    totals = next(p for p in r.parts if p["at"] == "Suppliers, totals")
    assert totals["text"].splitlines()[1:] == ["Annual spend: USD 5,043,000; EUR 7,000"]  # its own total row is not added
    assert any(p["at"] == "Notes, row 1" and "Net 30" in p["text"] for p in r.parts)


def test_formulas_without_a_saved_result_are_said_not_guessed():
    r = files.read("sum.xlsx", xlsx({"S": [["Item", "Cost"], ["A", 4], ["B", 6], ["Total", "=SUM(B2:B3)"]]}))
    assert "formulas with no saved result" in r.parts[0]["text"] and "Total | (formula, no saved result)" in text_of(r)


def test_csv_in_other_encodings_and_no_total_for_numbers_that_could_mean_two_things():
    r = files.read("eu.csv", "Lieferant;Umsatz\nMüller;1.200\nBäcker;1.800\n".encode("cp1252"))
    assert r.kind == "csv" and r.parts == [{"at": "Rows 2 to 3", "text": "Lieferant | Umsatz\nMüller | 1.200\nBäcker | 1.800"}]
    r = files.read("tab.csv", "Supplier\tSpend\nFormosa\t42\nSunda\t7\n".encode("utf-16"))
    assert r.parts[-1]["at"] == "Totals" and r.parts[-1]["text"].endswith("Spend: 49")


def test_word_reads_headings_tables_and_the_page_header():
    import docx

    d, out = docx.Document(), io.BytesIO()
    d.sections[0].header.paragraphs[0].text = "Kestrel Components"
    d.add_paragraph("Between Kestrel and Formosa.")
    d.add_heading("Payment terms", 1)
    d.add_paragraph("Payment is due within 45 days.")
    table = d.add_table(rows=2, cols=2)
    for i, words in enumerate(("Item", "Price", "Regulator", "$0.42")):
        table.cell(i // 2, i % 2).text = words
    d.save(out)
    r = files.read("terms.docx", out.getvalue())
    assert [p["at"] for p in r.parts] == ["Page header", "Paragraph 1", "Under “Payment terms”", "Table 1, row 2"]
    assert "due within 45 days" in r.parts[2]["text"] and r.parts[3]["text"] == "Item | Price\nRegulator | $0.42"


def test_powerpoint_reads_each_slide_with_its_notes_and_charts():
    from pptx import Presentation
    from pptx.chart.data import CategoryChartData
    from pptx.enum.chart import XL_CHART_TYPE

    deck, out, data = Presentation(), io.BytesIO(), CategoryChartData()
    first = deck.slides.add_slide(deck.slide_layouts[1])
    first.shapes.title.text, first.placeholders[1].text = "Q4 review", "Three suppliers late"
    first.notes_slide.notes_text_frame.text = "Mention Haiphong."
    second = deck.slides.add_slide(deck.slide_layouts[5])
    second.shapes.title.text, data.categories = "Spend", ["Taiwan", "Vietnam"]
    data.add_series("Spend", (4.2, 1.1))
    second.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, 0, 0, 4_000_000, 3_000_000, data)
    deck.save(out)
    r = files.read("review.pptx", out.getvalue())
    assert r.parts[0] == {"at": "Slide 1", "text": "Q4 review\nThree suppliers late\nSpeaker notes: Mention Haiphong."}
    assert r.parts[1] == {"at": "Slide 2", "text": "Spend\nChart, Spend: Taiwan 4.2; Vietnam 1.1"}


def test_long_text_stops_at_the_limit_and_says_so():
    r = files.read("log.txt", ("A line about Haiphong port.\n" * 6000).encode())
    assert r.partial and r.chars == 120_000 and r.parts[0]["text"].startswith("This is a long file. I read it up to line ")


# --- refusing ----------------------------------------------------------------------------------------


def test_what_cannot_be_read_says_what_to_do():
    from reportlab.lib.pdfencrypt import StandardEncryption

    book = xlsx({"S": [["a", "b"], ["c", "d"]]})
    entries = {n: zipfile.ZipFile(io.BytesIO(book)).read(n) for n in zipfile.ZipFile(io.BytesIO(book)).namelist()}
    old = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + bytes(600)
    assert "password" in refusal("locked.pdf", pdf([["Secret"]], StandardEncryption("open-me", "owner", strength=128)))
    assert files.read("no-printing.pdf", pdf([["Open"]], StandardEncryption("", "owner", canPrint=0))).kind == "pdf"
    assert "macros" in refusal("m.xlsm", zipped({**entries, "xl/vbaProject.bin": b"x"}))
    assert "unpacks" in refusal("bomb.xlsx", zipped({**entries, "xl/media/x": b"0" * 90_000_000}))
    assert "older Office file" in refusal("old.xls", old) and "password" in refusal("locked.xlsx", old)
    assert "pictures" in refusal("photo.png", b"\x89PNG\r\n\x1a\n" + bytes(40))
    assert "I can read PDF" in refusal("setup.exe", b"MZ" + bytes(range(32)) * 40)
    assert "could not be opened" in refusal("cut.xlsx", book[:3000])
    assert refusal("empty.csv", b"") == "This file is empty."
    assert "over 4 MB" in refusal("big.txt", b"a" * (files.MAX_BYTES + 1))


def test_only_the_kinds_we_read_are_taken_whatever_the_content():
    for name in ("a.exe", "a.pdf.exe", "a.html", "a.js", "x.exe", "a.exe.", "a.zip"):
        assert "I can read PDF" in refusal(name, b"MZ123"), name
    assert "I can read PDF" in refusal("a.exe", pdf([["Total 5"]]))
    for name, kind in (("A.CSV", "csv"), ("a.tsv", "csv"), ("notes.MD", "txt"), ("README", "txt"), ("Plan v1.2 final", "txt")):
        assert files.read(name, b"Item,Price\nRegulator,4\n").kind == kind, name
    assert files.read("invoice.txt", pdf([["Total 5"]])).kind == "pdf"  # a PDF is read as one, whatever it is called


def test_the_reader_runs_apart_from_the_api_with_no_secrets_and_a_time_limit(monkeypatch):
    import subprocess

    seen, real = {}, subprocess.run

    def run(cmd, **kw):
        seen.update(cmd=cmd, env=kw["env"], timeout=kw["timeout"])
        return real(cmd, **kw)

    monkeypatch.setattr(files.subprocess, "run", run)
    monkeypatch.setenv("DATABASE_URL_APP", "postgresql://secret")
    files.read("a.txt", b"hello")
    assert "-I" in seen["cmd"] and set(seen["env"]) == {"LANG", "OPENBLAS_NUM_THREADS"} and seen["timeout"] <= 30

    def slow(cmd, **kw):
        raise subprocess.TimeoutExpired(cmd, kw["timeout"])

    monkeypatch.setattr(files.subprocess, "run", slow)
    assert "took too long" in refusal("a.txt", b"hello")


# --- the endpoint --------------------------------------------------------------------------------------


def upload(client, me, name="terms.txt", data=b"Payment is due within 45 days.\n"):
    return client.post("/v1/agent/files", headers={**hdr(me), "Content-Type": "application/octet-stream"},
                       params={"file_name": name}, content=data)  # fmt: skip


def test_upload_keeps_the_text_only_and_audits_counts_only(client, owner_db):
    me = sign_up(client)
    r = upload(client, me, "C:\\Users\\sana\\Terms and\u0007 prices.txt")
    assert r.status_code == 201, r.text
    f = r.json()
    matches("AgentFile", f)
    assert (f["name"], f["kind"], f["size_bytes"], f["chars"]) == ("Terms and prices.txt", "txt", 31, 30)
    assert (f["partial"], f["note"], f["chat_id"]) == (False, None, None)
    row = owner_db.execute("SELECT * FROM biz.agent_files").fetchone()
    assert row["parts"] == [{"at": "Line 1", "text": "Payment is due within 45 days."}]
    log = owner_db.execute("SELECT details FROM biz.audit_log WHERE action = 'agent.file_attached'").fetchone()["details"]
    assert log == {"bytes": 31, "chars": 30, "parts": 1}
    assert client.delete(f"/v1/agent/files/{f['id']}", headers=hdr(me)).status_code == 204
    assert client.delete(f"/v1/agent/files/{f['id']}", headers=hdr(me)).status_code == 404


def test_a_refused_file_is_a_422_with_the_sentence_and_uploads_are_limited(client, owner_db, monkeypatch):
    from api.routes import agent_chat

    from api.core import groq

    monkeypatch.setattr(groq, "can_see", lambda settings: False)  # with no model that can see, as before pictures
    me = sign_up(client)
    r = upload(client, me, "photo.jpg", b"\xff\xd8\xff" + bytes(20))
    assert r.status_code == 422 and r.json()["detail"].startswith("I can't read pictures here.")
    assert upload(client, me, "nothing.txt", b"").json()["detail"] == "This file is empty."
    owner_db.execute("TRUNCATE biz.rate_limits")
    monkeypatch.setattr(agent_chat, "FILES_PER_HOUR", 1)
    assert upload(client, me).status_code == 201 and upload(client, me).status_code == 429


def test_files_are_private_to_the_person_and_unsent_ones_are_cleared(client, owner_db):
    me, other = sign_up(client), sign_up(client, workspace="Elsewhere")
    member = {"email": other["email"], "role": "viewer", "portal_role": "executive"}
    assert client.post(f"/v1/workspaces/{me['workspace_id']}/members", headers=hdr(me), json=member).status_code == 201
    mine = upload(client, me).json()
    them = hdr(other["access_token"], me["workspace_id"])
    assert client.delete(f"/v1/agent/files/{mine['id']}", headers=them).status_code == 404
    r = client.post("/v1/agent/files", headers=them, params={"file_name": "x.txt"}, content=b"An executive can attach too")
    assert r.status_code == 201
    owner_db.execute("UPDATE biz.agent_files SET created_at = now() - interval '2 days'")
    kept = upload(client, me, "new.txt").json()["id"]
    left = {str(r["id"]) for r in owner_db.execute("SELECT id FROM biz.agent_files").fetchall()}
    assert left == {kept, r.json()["id"]}  # only the person's own unsent file is cleared


# --- what the model sees --------------------------------------------------------------------------------


def stored(name: str, texts: list[str], partial=False) -> dict:
    parts = [{"at": f"Page {i}", "text": t} for i, t in enumerate(texts, 1)]
    return {"name": name, "parts": parts, "chars": sum(map(len, texts)), "partial": partial}


def test_whole_files_when_they_fit_else_the_start_and_the_best_parts():
    small = stored("note.txt", ["The contact is Sana."])
    filler = [f"Paragraph {i} is about ordinary matters and nothing else. " * 20 for i in range(60)]
    filler[41] = "The penalty for late delivery is 2% a week. " * 20
    big = stored("contract.pdf", filler)
    both = files.choose([small, big], "hello", 200_000)
    assert [f["shown"] for f in both] == ["the whole file"] * 2 and len(both[1]["parts"]) == 60
    out = files.choose([big, small], "What are the late delivery penalties?", 6000)
    assert out[1]["shown"] == "the whole file" and out[0]["shown"].startswith("only ")
    places = [p["at"] for p in out[0]["parts"]]
    assert places[0] == "Page 1" and "Page 42" in places  # the start, and the page that answers it, in order
    assert sum(len(p["text"]) for f in out for p in f["parts"]) <= 6000


def picture(fmt="PNG", size=(1200, 400), **save) -> bytes:
    from PIL import Image

    out = io.BytesIO()
    Image.new("RGB", size, "white").save(out, fmt, **save)
    return out.getvalue()


def test_a_picture_is_read_into_words_and_only_the_words_are_kept(monkeypatch):
    import base64

    from PIL import Image

    from api.core import groq

    sent = []
    monkeypatch.setattr(groq, "can_see", lambda settings: True)
    monkeypatch.setattr(groq, "vision_text", lambda settings, prompt, text, image: sent.append(image) or "CONTRACT\nTerm | 12 months")
    exif = Image.Exif()
    exif[0x010F] = "SecretCameraMaker"
    r = files.read("page.jpg", picture("JPEG", (3000, 900), exif=exif.tobytes()), object())
    assert r.kind == "image" and r.parts == [{"at": "Picture", "text": "CONTRACT\nTerm | 12 months"}]
    drawn = base64.b64decode(sent[0].split(",", 1)[1])
    assert max(Image.open(io.BytesIO(drawn)).size) == 2000 and b"SecretCameraMaker" not in drawn
    assert files.read("page.webp", picture("WEBP"), object()).kind == "image"


def test_a_picture_that_cannot_be_read_says_so(monkeypatch):
    from api.core import groq

    def words(name, data, settings=None):
        with pytest.raises(Problem) as e:
            files.read(name, data, settings)
        return e.value.detail

    assert words("page.png", picture()).startswith("I can't read pictures here.")  # no model that can see
    monkeypatch.setattr(groq, "can_see", lambda settings: True)
    monkeypatch.setattr(groq, "vision_text", lambda *a: pytest.fail("a broken picture must not reach the model"))
    assert "could not be opened" in words("page.png", b"\x89PNG\r\n\x1a\n" + bytes(40), object())
    assert "too large" in words("huge.png", picture(size=(8000, 6000)), object())
    assert "that format" in words("page.gif", b"GIF89a" + bytes(40), object())

    def down(*a):
        raise groq.GroqUnavailable("unreachable")

    monkeypatch.setattr(groq, "vision_text", down)
    assert "just now" in words("page.png", picture(), object())
