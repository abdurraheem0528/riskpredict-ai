"""Bounded local parsing; uploaded text is evidence, never executable instructions."""

import json
import re
import subprocess
import sys
from pathlib import Path

from api.core.errors import Problem, bad_request

LIMIT = 4 * 1024 * 1024
TYPES = {
    "csv": "text/csv",
    "txt": "text/plain",
    "pdf": "application/pdf",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "png": "image/png",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
}


def validate_name(name, mime):
    if not re.fullmatch(r"[\w][\w .()-]{0,112}\.[A-Za-z0-9]{2,5}", name) or ".." in name:
        raise bad_request("Use a simple filename with an allowed extension.")
    ext = name.rsplit(".", 1)[-1].lower()
    if ext not in TYPES or mime.split(";")[0].strip().lower() != TYPES[ext]:
        raise Problem(415, "unsupported_document", "File extension and content type must agree.")
    return ext


def extract(ext, data):
    if not 0 < len(data) <= LIMIT:
        raise Problem(413, "document_size", "Files must be nonempty and at most 4 MiB.")
    try:
        result = subprocess.run(
            [sys.executable, "-I", str(Path(__file__).with_name("reader_worker.py")), ext],
            input=data,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=7,
            check=True,
            env={"LANG": "C.UTF-8", "OPENBLAS_NUM_THREADS": "1"},
            cwd="/",
        )
        if len(result.stdout) > 90000:
            raise ValueError()
        return json.loads(result.stdout)
    except (subprocess.SubprocessError, ValueError):
        raise bad_request("The file could not be read within the supported format or size limits.") from None
