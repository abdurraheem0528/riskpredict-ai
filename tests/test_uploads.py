"""Uploaded files (api/core/uploads.py): reading CSV and .xlsx with the standard library, and
turning checked invoices and purchase orders into one row per supplier."""

from __future__ import annotations

import io
import zipfile
from datetime import date

import pytest

from api.core import uploads
from api.core.errors import Problem


def xlsx(sheet_xml: str, shared: list[str] | None = None, styles: str | None = None, date1904: bool = False) -> bytes:
    ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    rel = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("[Content_Types].xml", "<Types/>")
        pr = '<workbookPr date1904="1"/>' if date1904 else ""
        z.writestr("xl/workbook.xml", f'<workbook {ns} {rel}>{pr}<sheets><sheet name="Suppliers" sheetId="1" r:id="rId1"/></sheets></workbook>')
        z.writestr("xl/_rels/workbook.xml.rels",
                   '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                   '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>')  # fmt: skip
        z.writestr("xl/worksheets/sheet1.xml", f"<worksheet {ns}><sheetData>{sheet_xml}</sheetData></worksheet>")
        if shared is not None:
            z.writestr("xl/sharedStrings.xml", f"<sst {ns}>" + "".join(f"<si><t>{s}</t></si>" for s in shared) + "</sst>")
        if styles is not None:
            z.writestr("xl/styles.xml", f"<styleSheet {ns}>{styles}</styleSheet>")
    return buf.getvalue()


def test_csv_with_a_byte_order_mark_and_semicolons():
    data = "﻿Supplier;Country;Annual spend (USD)\nFormosa Precision;Taiwan;1200000\n\n;;\n".encode()
    assert uploads.read_spreadsheet(data, "suppliers.csv") == [
        ["Supplier", "Country", "Annual spend (USD)"],
        ["Formosa Precision", "Taiwan", "1200000"],
    ]


def test_csv_saved_by_excel_on_windows_is_read_as_cp1252():
    data = "Supplier,City\nCafé Lumière,Lyon\n".encode("cp1252")
    assert uploads.read_spreadsheet(data, "x.csv")[1] == ["Café Lumière", "Lyon"]


def test_trailing_blank_columns_are_dropped_and_short_rows_padded():
    data = b"Supplier,Country,,\nA,DEU,,\nB\n"
    assert uploads.read_spreadsheet(data, "x.csv") == [["Supplier", "Country"], ["A", "DEU"], ["B", ""]]


def test_xlsx_shared_strings_numbers_booleans_and_dates():
    styles = ('<numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/></numFmts>'
              '<cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/></cellXfs>')  # fmt: skip
    sheet = ('<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c>'
             '<c r="D1" t="inlineStr"><is><t>Only supplier</t></is></c><c r="E1" t="s"><v>3</v></c></row>'
             '<row r="2"><c r="A2" t="s"><v>4</v></c><c r="B2"><v>1200000.0</v></c><c r="C2" s="1"><v>46387</v></c>'
             '<c r="D2" t="b"><v>1</v></c><c r="E2" s="2"><v>46390</v></c></row>'
             '<row r="4"><c r="A4" t="s"><v>5</v></c><c r="B4"><v>0.25</v></c></row>')  # fmt: skip
    data = xlsx(sheet, ["Supplier", "Spend", "Next delivery due", "Received", "Formosa", "Hanbit"], styles)
    assert uploads.read_spreadsheet(data, "book.xlsx") == [
        ["Supplier", "Spend", "Next delivery due", "Only supplier", "Received"],
        ["Formosa", "1200000", "2026-12-31", "TRUE", "2027-01-03"],
        ["", "", "", "", ""],
        ["Hanbit", "0.25", "", "", ""],
    ]


def test_xlsx_on_the_1904_date_system():
    styles = '<cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs>'
    data = xlsx('<row r="1"><c r="A1" t="str"><v>Due</v></c></row><row r="2"><c r="A2" s="1"><v>0</v></c></row>',
                styles=styles, date1904=True)  # fmt: skip
    assert uploads.read_spreadsheet(data, "b.xlsx")[1] == ["1904-01-01"]


@pytest.mark.parametrize(
    "data, name, says",
    [
        (b"", "x.csv", "empty"),
        (b"Supplier\n", "x.csv", "no rows"),
        (b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1rest", "old.xls", ".xls"),
        (b"%PDF-1.7", "invoice.pdf", "Documents"),
        (b"PK\x03\x04not a zip", "x.xlsx", "could not be read"),
    ],
)
def test_files_that_cannot_be_read_say_what_to_do(data, name, says):
    with pytest.raises(Problem) as exc:
        uploads.read_spreadsheet(data, name)
    assert exc.value.status == 422 and says in exc.value.detail


def test_xlsx_with_a_doctype_is_refused():
    data = xlsx('<row r="1"><c r="A1" t="str"><v>x</v></c></row>')
    buf = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(data)) as src, zipfile.ZipFile(buf, "w") as dst:
        for item in src.infolist():
            raw = src.read(item)
            if item.filename == "xl/workbook.xml":
                raw = b'<!DOCTYPE x [<!ENTITY a "aaaa">]>' + raw
            dst.writestr(item, raw)
    with pytest.raises(Problem):
        uploads.read_spreadsheet(buf.getvalue(), "x.xlsx")


def doc(**kw) -> dict:
    base = {"type": "invoice", "supplier": "Formosa Precision Co., Ltd.", "supplier_country": "Taiwan",
            "supplier_city": "Kaohsiung", "total": 100.0, "currency": "USD"}  # fmt: skip
    return uploads.clean_document({**base, **kw}, "f.pdf")


def test_clean_document_keeps_only_what_can_be_trusted():
    d = uploads.clean_document({"type": "receipt", "supplier": "  Hanbit   Materials ", "issue_date": "13/12/2026",
                                "delivery_date": "2027-01-04", "total": "1.234,50", "currency": "usd",
                                "items": "x" * 300}, "scan.jpg")  # fmt: skip
    assert d["type"] == "other" and d["supplier"] == "Hanbit Materials" and d["file_name"] == "scan.jpg"
    assert d["issue_date"] == "" and d["delivery_date"] == "2027-01-04"
    assert d["total"] == 1234.5 and d["currency"] == "USD" and len(d["items"]) == 160
    assert uploads.clean_document({"total": "12,000", "currency": "XYZ"}, "f")["total"] == 12000.0
    assert uploads.clean_document({"total": -5, "currency": "XYZ"}, "f") | {} == uploads.clean_document(
        {"total": None, "currency": ""}, "f")  # fmt: skip


def test_documents_become_one_row_per_supplier():
    today = date(2026, 12, 13)
    docs = [
        doc(number="INV-1041", total=120000, items="ceramic capacitors"),
        doc(supplier="FORMOSA PRECISION", number="INV-1042", total=80000, items="capacitors; PCB connectors"),
        doc(type="purchase_order", number="PO-77", total=380000, delivery_date="2026-12-23", items="PCB connectors"),
        doc(type="purchase_order", number="PO-70", total=50000, delivery_date="2026-12-01"),
        doc(supplier="Hanbit Materials", supplier_country="South Korea", supplier_city="Ulsan", type="purchase_order",
            number="PO-81", total=64000, currency="EUR", delivery_date="2027-01-20"),
    ]
    grid = uploads.documents_grid(docs, today)
    assert grid[0] == uploads.DOCUMENT_HEADER
    formosa, hanbit = grid[1], grid[2]
    assert formosa == ["Formosa Precision Co., Ltd.", "Taiwan", "Kaohsiung", "ceramic capacitors, capacitors, PCB connectors",
                       "200000", "USD", "2026-12-23", "380000",
                       "From 2 invoices, 2 purchase orders: INV-1041, INV-1042, PO-77, PO-70"]  # fmt: skip
    # no invoice: spend comes from its purchase orders
    assert hanbit[4:8] == ["64000", "EUR", "2027-01-20", "64000"]


def test_the_header_maps_itself():
    """The heuristics read every documents column as the field it is meant for."""
    pytest.importorskip("pycountry")
    from api.core import mapping

    cols = [{"index": i, "name": n, "samples": []} for i, n in enumerate(uploads.DOCUMENT_HEADER)]
    got = {c["column"]: c["field"] for c in mapping.heuristic_suggest(cols)["columns"]}
    assert got == {"Supplier": "name", "Country": "country", "City": "city", "What they make": "makes",
                   "Spend": "annual_spend", "Spend currency": "spend_currency", "Next delivery due": "next_delivery_due",
                   "Next delivery value": "next_delivery_value", "Notes": "notes"}  # fmt: skip


def test_page_images_are_checked_before_they_are_sent():
    ok = uploads.Page("a.pdf", "data:image/jpeg;base64," + "A" * 100)
    uploads.check_pages([ok])
    for bad in ([], [ok] * 4, [uploads.Page("a.pdf", "https://example.test/x.jpg")],
                [uploads.Page("a.pdf", "data:image/jpeg;base64," + "A" * 2_100_000)]):  # fmt: skip
        with pytest.raises(Problem):
            uploads.check_pages(bad)
