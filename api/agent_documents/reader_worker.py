"""One-shot parser. No integrations, Office automation, or macro execution."""

import csv
import io
import json
import resource
import subprocess
import sys
import zipfile
from pathlib import Path

MAX = 4194304
BYTE_BUDGET = 12 * 1024 * 1024


def read(ext, data):
    if not 0 < len(data) <= MAX:
        raise ValueError()
    out = {"status": "extracted", "citations": [], "notes": [], "truncated": False}

    def add(locator, value):
        text = " ".join(str(value).split())
        if not text:
            return True
        if len(out["citations"]) >= 40:
            out["truncated"] = True
            return False
        if len(text) > 320:
            out["truncated"] = True
        out["citations"].append({"locator": str(locator)[:160], "text": text[:320]})
        return True

    if ext in {"csv", "txt"}:
        raw = data.decode("utf-8-sig")
        if "\0" in raw:
            raise ValueError()
        if ext == "txt":
            for i, line in enumerate(io.StringIO(raw), 1):
                if not add(f"Line {i}", line):
                    break
        else:
            for i, row in enumerate(csv.reader(io.StringIO(raw), strict=True), 1):
                if not add(f"Row {i}", " | ".join(row[:16])):
                    break
                if len(row) > 16:
                    out["truncated"] = True
    elif ext == "pdf":
        from pypdf import PdfReader

        if not data.startswith(b"%PDF-"):
            raise ValueError()
        doc = PdfReader(io.BytesIO(data), strict=True)
        if doc.is_encrypted or len(doc.pages) > 150:
            raise ValueError()
        for i, page in enumerate(doc.pages[:12], 1):
            text = (page.extract_text() or "").strip()
            if text:
                add(f"Page {i}", text)
        if len(doc.pages) > 12:
            out["truncated"] = True
    elif ext in {"docx", "xlsx"}:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            members = z.infolist()
            if len(members) > 256 or sum(x.file_size for x in members) > BYTE_BUDGET:
                raise ValueError()
            if any(
                x.flag_bits & 1
                or x.filename.startswith("/")
                or ".." in x.filename.split("/")
                or x.filename.lower().endswith("vbaproject.bin")
                for x in members
            ):
                raise ValueError()
            if len({x.filename for x in members}) != len(members):
                raise ValueError()
            if ext == "docx":
                from defusedxml.ElementTree import fromstring

                ns = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
                root = fromstring(z.read("word/document.xml"))
                for i, p in enumerate(root.iter(ns + "p"), 1):
                    if not add(f"Paragraph {i}", "".join(t.text or "" for t in p.iter(ns + "t"))):
                        break
            else:
                import openpyxl

                book = openpyxl.load_workbook(io.BytesIO(data), read_only=True, keep_links=False, data_only=False)
                try:
                    for sheet in book.worksheets[:6]:
                        for row in sheet.iter_rows(
                            min_row=1, max_row=min(200, sheet.max_row or 200), max_col=min(16, sheet.max_column or 16)
                        ):
                            for cell in row:
                                if (
                                    cell.value is not None
                                    and cell.data_type != "f"
                                    and not add(f"{sheet.title}!{cell.coordinate}", cell.value)
                                ):
                                    break
                            if len(out["citations"]) >= 40:
                                break
                        if len(out["citations"]) >= 40 or (sheet.max_row or 0) > 200 or (sheet.max_column or 0) > 16:
                            out["truncated"] = True
                        if len(out["citations"]) >= 40:
                            break
                    if len(book.worksheets) > 6:
                        out["truncated"] = True
                    out["notes"].append("Formula cells are not evaluated or reported.")
                finally:
                    book.close()
    elif ext in {"jpg", "jpeg", "png"}:
        from PIL import Image

        with Image.open(io.BytesIO(data)) as im:
            if im.format != ("PNG" if ext == "png" else "JPEG") or im.width * im.height > 20000000:
                raise ValueError()
            im.verify()
        # Fixed local utility only. No file paths/flags originate from document data.
        if Path("/usr/bin/tesseract").is_file():
            try:
                r = subprocess.run(
                    ["/usr/bin/tesseract", "stdin", "stdout", "-l", "eng", "--psm", "6"],
                    input=data,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL,
                    timeout=3,
                    check=True,
                    env={"LANG": "C.UTF-8", "OMP_THREAD_LIMIT": "1"},
                )
                text = r.stdout[:20000].decode("utf-8", "replace")
                if len(r.stdout) > 20000:
                    out["truncated"] = True
                for i, line in enumerate(text.splitlines(), 1):
                    if not add(f"Image OCR line {i}", line):
                        break
                if out["citations"]:
                    out["notes"].append("Machine-read image text; verify the quoted lines against the image.")
            except (OSError, subprocess.SubprocessError):
                pass
        if not out["citations"]:
            out["notes"].append("Image accepted; reliable image text could not be extracted.")
    else:
        raise ValueError()
    if not out["citations"]:
        out["status"] = "needs_clarification"
        out["notes"].append("Provide a text-bearing copy or excerpt; no readable text was extracted.")
    return out


if __name__ == "__main__":
    resource.setrlimit(resource.RLIMIT_CPU, (5, 5))
    resource.setrlimit(resource.RLIMIT_AS, (768 * 1024 * 1024,) * 2)
    resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))
    resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))
    print(json.dumps(read(sys.argv[1], sys.stdin.buffer.read(MAX + 1)), ensure_ascii=False))
