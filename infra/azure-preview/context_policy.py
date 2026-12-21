"""Audit the exact branch-root Docker context in legacy and BuildKit."""

from __future__ import annotations

import argparse
import hashlib
import re
import subprocess
import sys
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[2]
MANIFEST = "infra/azure-preview/context-files.txt"
DOCKERFILE = "infra/azure-preview/Dockerfile"
PROBE = "infra/azure-preview/ContextAudit.Dockerfile"
BINARY = {"engine/data/cities15000.tsv.gz", "web/public/globe/day.jpg",
          "web/public/globe/night.jpg", "web/public/globe/water.png"}
BLOCK = re.compile(
    r"(?i)^(?:tests?|fixtures?|secrets?|credentials?|customers?|members?|member[-_]?data|customer[-_]?uploads?|"
    r"node_modules|.*\.(?:pem|key|pfx|p12|jks|log|sqlite|sqlitedb|docx|pdf|xlsx|csv|zip))$"
)
SECRET = re.compile(
    r"-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----|github_pat_[A-Za-z0-9_]{32,}|gh[pousr]_[A-Za-z0-9_]{24,}|"
    r"(?i:AccountKey)=[A-Za-z0-9+/=]{40,}|\bsk-(?:proj-)?[A-Za-z0-9_-]{30,}|"
    r"\beyJ[A-Za-z0-9_-]{18,}\.[A-Za-z0-9_-]{18,}\.[A-Za-z0-9_-]{18,}"
)
EMAIL = re.compile(r"(?<![\w.-])[a-z0-9_%+.-]+@[a-z0-9.-]+\.[a-z]{2,}", re.I)
LICENSE = re.compile(r"^web/public/(?:globe/ATTRIBUTION\.md|map/(?:ATTRIBUTION\.md|EUPL-1\.2\.txt)|"
                     r"landing/assets/(?:Inter|Schibsted-Grotesk|cobe)\.LICENSE\.txt)$")
EXAMPLES = {"example.com", "example.net", "example.org", "example.invalid", "example.test",
            "riskpredict-demo.invalid"}


class ContextError(RuntimeError):
    pass


def git(*args: str) -> bytes:
    return subprocess.run(
        ["git", "--no-replace-objects", *args], cwd=ROOT, stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL, check=True,
    ).stdout


def reviewed_paths(data: bytes) -> list[str]:
    lines = data.decode("ascii").splitlines()
    if not lines or lines != sorted(set(lines)):
        raise ContextError("Reviewed context paths must be unique and sorted.")
    for name in lines:
        p = PurePosixPath(name)
        if name != ".dockerignore" and (
            p.is_absolute() or p.as_posix() != name or not re.fullmatch(r"[A-Za-z0-9_./-]+", name)
            or any(s.startswith(".") or BLOCK.fullmatch(s) for s in p.parts)
            or p.parts[0] not in {"api", "worker", "engine", "jobs", "infra", "web", "docs"}
        ):
            raise ContextError("Unsafe or non-runtime path in reviewed context.")
    return lines


def ignore_file(names: list[str]) -> str:
    paths = [PurePosixPath(name) for name in names]
    lines = [
        "# Preview branch only: generated from infra/azure-preview/context-files.txt.",
        "# Default deny; compatible with root-only legacy Docker and BuildKit.",
        "# Re-open each reviewed directory, then deny its unreviewed children again.",
        "# Render with: python3 infra/azure-preview/context_policy.py render",
        "*",
    ]

    def visit(parent: PurePosixPath, children: list[PurePosixPath]) -> None:
        for p in sorted({parent / f.parts[len(parent.parts)] for f in children}):
            lines.append("!" + p.as_posix())
            below = [f for f in children if p in f.parents]
            if below:
                lines.append(p.as_posix() + "/*")
                visit(p, below)

    visit(PurePosixPath("."), paths)
    return "\n".join(lines) + "\n"


def audit_content(path: str, data: bytes) -> None:
    if len(data) > 2 * 1024 * 1024:
        raise ContextError(f"Unreviewed size at {path}.")
    if path in BINARY or re.fullmatch(r"web/public/landing/assets/[a-zA-Z0-9._-]+\.woff2", path):
        return  # Exact reviewed static paths, still content-hashed.
    try:
        value = data.decode("utf-8")
    except UnicodeError:
        raise ContextError(f"unreviewed nontext payload at {path}") from None
    if "\x00" in value:
        raise ContextError(f"unreviewed nontext payload at {path}")
    if SECRET.search(value):
        raise ContextError(f"possible credential at {path}; no matching value printed")
    if not LICENSE.fullmatch(path) and any(e.rsplit("@", 1)[1].lower() not in EXAMPLES for e in EMAIL.findall(value)):
        raise ContextError(f"possible non-fixture email at {path}; no matching value printed")


def approved_files(rev: str) -> dict[str, bytes]:
    if not re.fullmatch(r"[a-f0-9]{40}", rev) or git("rev-parse", f"{rev}^{{commit}}").decode().strip() != rev:
        raise ContextError("Supply the full reviewed Git commit SHA.")
    paths = reviewed_paths(git("show", f"{rev}:{MANIFEST}"))
    required = {".dockerignore", DOCKERFILE, PROBE, "web/package.json", "web/package-lock.json",
                "docs/contracts/openapi.yaml", "infra/azure-preview/migrations.sha256",
                "infra/azure-preview/worker-requirements.txt", "api/requirements.txt", "engine/requirements.txt",
                "api/agent_documents/requirements.txt", "jobs/requirements.txt", "jobs/requirements-analyse.txt",
                "jobs/entrypoint.sh", "worker/requirements.txt", "api/preview_app.py", "worker/agent_jobs.py"}
    if not required.issubset(paths):
        raise ContextError("The reviewed context omits required build inputs.")
    entries = {}
    for record in git("ls-tree", "-r", "-z", "--full-tree", rev).split(b"\0"):
        if record:
            meta, name = record.split(b"\t", 1)
            entries[name.decode("utf-8")] = meta.split()
    if f"{DOCKERFILE}.dockerignore" in entries or f"{PROBE}.dockerignore" in entries:
        raise ContextError("Preview Dockerfiles must use the portable root ignore policy.")
    files = {}
    for p in paths:
        mode, kind, oid = entries.get(p, (b"", b"", b""))
        if kind != b"blob" or mode not in (b"100644", b"100755"):
            raise ContextError(f"Missing or unsafe committed file at {p}.")
        files[p] = git("cat-file", "blob", oid.decode())
        audit_content(p, files[p])
    if files[".dockerignore"] != ignore_file(paths).encode():
        raise ContextError("Root .dockerignore differs from the reviewed path list.")
    migrations = {line.split("  ", 1)[1]: line[:64] for line in
                  files["infra/azure-preview/migrations.sha256"].decode().splitlines()}
    sql = {Path(p).name: hashlib.sha256(v).hexdigest() for p, v in files.items() if p.startswith("infra/migrations/")}
    if sql != migrations:
        raise ContextError("Context SQL files differ from the immutable migration manifest.")
    return files


def digest(files: dict[str, bytes]) -> str:
    listing = "".join(f"{hashlib.sha256(v).hexdigest()}  {p}\n" for p, v in sorted(files.items()))
    return hashlib.sha256(listing.encode()).hexdigest()


def check_copy(folder: Path, files: dict[str, bytes]) -> str:
    found = {}
    for local in folder.rglob("*"):
        if local.is_symlink() or (not local.is_file() and not local.is_dir()):
            raise ContextError("Unexpected symlink or nonregular file in the Docker context.")
        if local.is_file():
            found[local.relative_to(folder).as_posix()] = local
    if set(found) != set(files):
        raise ContextError(
            f"Docker build context paths differ: {len(set(found) - set(files))} unexpected, "
            f"{len(set(files) - set(found))} missing."
        )
    for p, local in found.items():
        if local.read_bytes() != files[p]:
            raise ContextError(f"Docker context source bytes changed: {p}.")
    return digest(files)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["render", "check-tree", "check-copy"])
    parser.add_argument("--commit")
    parser.add_argument("--copy", type=Path)
    args = parser.parse_args()
    try:
        if args.command == "render":
            print(ignore_file(reviewed_paths((ROOT / MANIFEST).read_bytes())), end="")
            return 0
        files = approved_files(args.commit or "")
        if args.command == "check-copy":
            if args.copy is None or not args.copy.is_dir():
                raise ContextError("Supply the audited directory copied from the CI-only image.")
            check_copy(args.copy, files)
        print(f"{len(files)} exact reviewed Docker inputs, file-set SHA256 {digest(files)}.")
        return 0
    except (ContextError, subprocess.CalledProcessError, UnicodeError, OSError, ValueError) as exc:
        print(str(exc) if isinstance(exc, ContextError) else "Could not verify exact preview build inputs.", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
