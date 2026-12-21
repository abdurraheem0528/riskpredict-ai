"""Independent rendering smoke: five common formats + genuine chart PNG, no live accounts."""

import csv
import io

import pytest

from api.agent_documents.render import render

DOC = {
    "title": "Synthetic supplier review",
    "scope": "Synthetic records",
    "as_of": "2026-01-12T00:00:00Z",
    "assumption": "Unconfirmed exposure",
    "kind": "risk_heatmap",
    "note": "=1+1",
    "items": [
        {"title": "Example delay", "summary": "Port inspection", "source": "Risk 001", "likelihood": 0.8, "impact": 0.5}
    ],
    "citations": [{"source": "example.csv / Row 1", "text": "Transit"}],
}


@pytest.mark.parametrize("fmt", ["csv", "xlsx", "docx", "pptx", "pdf", "png"])
def test_each_file_reopens_in_its_own_reader(fmt):
    data = render(DOC, fmt)
    stream = io.BytesIO(data)
    if fmt == "csv":
        rows = list(csv.reader(io.StringIO(data.decode("utf-8-sig"))))
        assert ["Author's note", "'=1+1"] in rows and ["Example delay", "Port inspection", "Risk 001"] in rows
    elif fmt == "xlsx":
        from openpyxl import load_workbook

        sheet = load_workbook(stream).active
        assert sheet["B4"].data_type == "s" and sheet["B4"].value == "=1+1"
        assert sheet["A7"].value == "Example delay"
    elif fmt == "docx":
        from docx import Document

        parts = [p.text for p in Document(stream).paragraphs]
        assert DOC["title"] in parts and "Risk 001" in parts
    elif fmt == "pptx":
        from pptx import Presentation

        slides = Presentation(stream).slides
        assert slides[0].shapes[0].text == DOC["title"]
        assert "Risk 001" in " ".join(shape.text for slide in slides for shape in slide.shapes)
    elif fmt == "pdf":
        from pypdf import PdfReader

        combined = " ".join(p.extract_text() for p in PdfReader(stream).pages)
        assert DOC["title"] in combined and "Risk 001" in combined
    else:
        from PIL import Image

        im = Image.open(stream)
        assert im.format == "PNG" and im.size == (1100, 820)
