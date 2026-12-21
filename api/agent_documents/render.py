"""Generate real openable files from a frozen, bounded snapshot. No URLs are fetched."""

import csv
import io
import re
from xml.sax.saxutils import escape

MIME = {
    "png": "image/png",
    "pdf": "application/pdf",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "csv": "text/csv",
}
TITLES = {
    "executive_brief": "Executive risk brief",
    "supplier_report": "Supplier exposure report",
    "compliance_report": "Compliance watch report",
    "board_slides": "Board risk update",
    "risk_register": "Risk register",
    "scenario_comparison": "Scenario comparison",
    "supplier_comparison": "Supplier comparison",
    "financial_exposure": "Financial exposure analysis",
    "mitigation_plan": "Mitigation plan",
    "continuity_plan": "Business continuity plan",
    "incident_playbook": "Incident response playbook",
    "supplier_draft": "Supplier communication draft",
    "risk_heatmap": "Risk heatmap",
    "dashboard": "Workspace risk overview",
}


def safe(s):
    return re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", str(s))


def spreadsheet(value):
    value = safe(value)
    return "'" + value if value.lstrip().startswith(("=", "+", "-", "@")) else value


def sections(doc):
    yield doc["title"], [f"As of {doc['as_of']}", "Scope: " + doc["scope"]]
    if doc.get("note"):
        yield "Author's note", [doc["note"]]
    for row in doc["items"]:
        yield row["title"], [row["summary"], row["source"]]
    if not doc["items"]:
        yield (
            "No matching records",
            ["No matching workspace records were available at export. No estimates were substituted."],
        )
    if doc["citations"]:
        yield "Uploaded evidence", [x["source"] + ": " + x["text"] for x in doc["citations"]]
    yield "How to read this", [doc["assumption"]]


def render(doc, fmt):
    out = io.BytesIO()
    if fmt in ("csv", "xlsx"):
        rows = [
            ["Title", doc["title"]],
            ["As of", doc["as_of"]],
            ["Scope", doc["scope"]],
            ["Author's note", doc.get("note", "")],
            [],
            ["Item", "Summary", "Source"],
        ]
        rows += [[x["title"], x["summary"], x["source"]] for x in doc["items"]]
        if not doc["items"]:
            rows += [["No matching workspace records."]]
        rows += [[], ["Uploaded evidence", "Text"]] + [[x["source"], x["text"]] for x in doc["citations"]]
        rows += [[], ["Assumption", doc["assumption"]]]
        if fmt == "csv":
            s = io.StringIO(newline="")
            w = csv.writer(s)
            w.writerows([[spreadsheet(v) for v in row] for row in rows])
            return s.getvalue().encode("utf-8-sig")
        from openpyxl import Workbook
        from openpyxl.styles import Alignment, Font
        from openpyxl.utils import get_column_letter

        book = Workbook()
        ws = book.active
        ws.title = "Report"
        ws.freeze_panes = "A7"
        for row in rows:
            ws.append([safe(v) for v in row])
            for cell in ws[ws.max_row]:
                if cell.value is not None:
                    cell.data_type = "s"
                cell.alignment = Alignment(wrap_text=True, vertical="top")
        for i, width in enumerate([38, 85, 65], 1):
            ws.column_dimensions[get_column_letter(i)].width = width
        ws["A1"].font = Font(bold=True, color="17423B")
        book.save(out)
    elif fmt == "docx":
        from docx import Document

        docx = Document()
        for i, (title, lines) in enumerate(sections(doc)):
            docx.add_heading(safe(title), level=0 if i == 0 else 2)
            for line in lines:
                docx.add_paragraph(safe(line))
        docx.save(out)
    elif fmt == "pdf":
        from reportlab.lib.pagesizes import A4
        from reportlab.lib.styles import getSampleStyleSheet
        from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer

        styles = getSampleStyleSheet()
        story = []
        for i, (title, lines) in enumerate(sections(doc)):
            story.append(Paragraph(escape(safe(title)), styles["Title" if i == 0 else "Heading2"]))
            for line in lines:
                story.append(Paragraph(escape(safe(line)), styles["BodyText"]))
            story.append(Spacer(1, 9))
        SimpleDocTemplate(
            out, pagesize=A4, title=safe(doc["title"]), author="RiskPredict", leftMargin=46, rightMargin=46
        ).build(story)
    elif fmt == "pptx":
        import textwrap

        from pptx import Presentation
        from pptx.dml.color import RGBColor
        from pptx.util import Inches, Pt

        prs = Presentation()
        prs.slide_width = Inches(13.33)
        prs.slide_height = Inches(7.5)
        for title, lines in sections(doc):
            wrapped = [part for line in lines for part in textwrap.wrap(safe(line), width=82)] or [""]
            for offset in range(0, len(wrapped), 9):
                slide = prs.slides.add_slide(prs.slide_layouts[6])
                box = slide.shapes.add_textbox(Inches(0.7), Inches(0.5), Inches(12), Inches(1.55))
                box.text_frame.word_wrap = True
                p = box.text_frame.paragraphs[0]
                p.text = safe(title)
                p.font.size = Pt(28)
                p.font.bold = True
                p.font.color.rgb = RGBColor(24, 62, 57)
                body = slide.shapes.add_textbox(Inches(0.8), Inches(2.1), Inches(11.8), Inches(5)).text_frame
                body.word_wrap = True
                for i, line in enumerate(wrapped[offset : offset + 9]):
                    p = body.paragraphs[0] if i == 0 else body.add_paragraph()
                    p.text = line
                    p.font.size = Pt(17)
        prs.save(out)
    elif fmt == "png":
        from PIL import Image, ImageDraw, ImageFont

        image = Image.new("RGB", (1100, 820), "#f8faf9")
        draw = ImageDraw.Draw(image)
        title_font = ImageFont.load_default(size=32)
        label = ImageFont.load_default(size=20)
        draw.text((46, 26), "Risk likelihood and impact", font=title_font, fill="#143b34")
        draw.text(
            (46, 83), f"As of {doc['as_of']}  |  Top {len(doc['items'])} matching records", font=label, fill="#22443e"
        )
        grid = [[0 for i in range(5)] for j in range(5)]
        colors = ["#e9efee", "#c4e4da", "#8dc8b2", "#4b9b82", "#246d5f"]
        for item in doc["items"]:
            if "likelihood" not in item or "impact" not in item:
                continue
            col = min(4, max(0, int(item["likelihood"] * 5)))
            row = min(4, max(0, int(item["impact"] * 5)))
            grid[row][col] += 1
        for i in range(5):
            for j in range(5):
                x = 160 + i * 156
                y = 150 + (4 - j) * 102
                n = grid[j][i]
                draw.rectangle((x, y, x + 149, y + 95), fill=colors[min(n, 4)])
                draw.text((x + 68, y + 31), str(n), font=label, fill="#ffffff" if n >= 4 else "#143b34")
            draw.text((170 + i * 156, 675), f"{i * 20}-{(i + 1) * 20}%", font=label, fill="#22443e")
            draw.text((20, 181 + (4 - i) * 102), f"{i * 20}-{(i + 1) * 20}%", font=label, fill="#22443e")
        draw.text(
            (160, 715),
            "Horizontal: likelihood     Vertical: impact     Each cell shows a count.",
            font=label,
            fill="#22443e",
        )
        draw.text(
            (46, 775),
            "Only workspace records are shown. A risk is not confirmation of an incident.",
            font=label,
            fill="#22443e",
        )
        image.save(out, format="PNG")
    else:
        raise ValueError("unsupported output")
    return out.getvalue()
