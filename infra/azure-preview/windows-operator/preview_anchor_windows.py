"""One-shot Windows operator for the exact reviewed preview; no device code or cloud default."""
from __future__ import annotations

import argparse
import hashlib
import hmac
import importlib
import importlib.metadata
import ipaddress
import logging
import os
from pathlib import Path
import platform
import re
import socket
import sys

BASE = Path(__file__).resolve().parent
SOURCE = BASE / "source"
SOURCE_MANIFEST_SHA = "f4547b44e7c5a6d504568678c3c217fd81cd7cbba0b2ffcf04b82c333cceb940"
ROOTS = BASE / "azure-postgres-roots.pem"
ROOTS_SHA = "33b4db8964a79c60a2fcedd9a8c86179c2be615482ce48028027312c6748ec27"
LOCK_SHA = "18357a4d0e3c5fce5ff280923285bb261f76837bc4eeac16bacf9322bb37fb65"
RELEASE = "6f0a14f3019f2403f4f82f4d3255867b1ce92423"
CLIENT = "04b07795-8ddb-461a-bbee-02f9e1bf7b46"
CALLBACK = "http://localhost:8400"
LIVE_MARKERS = {
    "AGENT_PREVIEW_WINDOWS_OPERATOR": "verified-private-windows-session-v1",
    "AGENT_PREVIEW_WINDOWS_CONSENT": "existing-first-party-postgresql-consent-verified-v1",
}


class WindowsAnchorError(RuntimeError):
    """Only fixed operator-safe output."""


def verify_hash(path, expected):
    if path.is_symlink() or not path.is_file() or not hmac.compare_digest(
        hashlib.sha256(path.read_bytes()).hexdigest(), expected
    ):
        raise WindowsAnchorError("Reviewed package bytes differ; stop before importing the operator.")


def load_reviewed():
    manifest = BASE / "source-manifest.sha256"
    verify_hash(manifest, SOURCE_MANIFEST_SHA)
    verify_hash(ROOTS, ROOTS_SHA)
    verify_hash(BASE / "requirements-win314.lock", LOCK_SHA)
    expected_names = set()
    for line in manifest.read_text(encoding="ascii").splitlines():
        try:
            sig, name = line.split("  ", 1)
        except ValueError:
            raise WindowsAnchorError("Source manifest is malformed.") from None
        if not re.fullmatch(r"[0-9a-f]{64}", sig) or not re.fullmatch(r"(?:api|jobs|infra)/[a-zA-Z0-9._/-]+", name):
            raise WindowsAnchorError("Unreviewed source member.")
        if ".." in name.split("/") or name in expected_names:
            raise WindowsAnchorError("Unsafe or duplicate source path.")
        expected_names.add(name)
        verify_hash(SOURCE / name, sig)
    actual_names = {p.relative_to(SOURCE).as_posix() for p in SOURCE.rglob("*") if p.is_file()}
    if actual_names != expected_names:
        raise WindowsAnchorError("Unknown files exist in the reviewed source folder.")
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(SOURCE))
    anchor = importlib.import_module("api.preview_anchor")
    if anchor.CLIENT != CLIENT:
        raise WindowsAnchorError("First-party client differs from the reviewed module.")
    return anchor


def loopback_only():
    answers = socket.getaddrinfo("localhost", 8400, socket.AF_UNSPEC, socket.SOCK_STREAM)
    addresses = {ipaddress.ip_address(result[4][0]) for result in answers}
    if not addresses or not all(a.is_loopback for a in addresses) or ipaddress.ip_address("127.0.0.1") not in addresses:
        raise WindowsAnchorError("Microsoft callback requires localhost resolving exclusively to loopback.")


def require_live_operator(env):
    if sys.platform != "win32" or platform.machine().lower() not in ("amd64", "x86_64") or sys.version_info[:3] != (3,14,11):
        raise WindowsAnchorError("The live command requires reviewed Windows x64 and Python 3.14.11.")
    if not all(env.get(k)==v for k,v in LIVE_MARKERS.items()):
        raise WindowsAnchorError("Private Windows browser or existing first-party delegated PostgreSQL consent is unverified.")
    if importlib.metadata.version("azure-identity") != "1.25.1" or importlib.metadata.version("psycopg-binary") != "3.3.9":
        raise WindowsAnchorError("Operator package versions differ from the reviewed lock.")
    if any(k in env for k in ("BROWSER","PYTHONHOME","PYTHONPATH","SSLKEYLOGFILE","MSAL_PII_LOGGING_ENABLED")):
        raise WindowsAnchorError("Refuses runtime, browser or sensitive logging overrides.")


def validated_dsn(anchor, scope, token):
    # Keep every fixed private host, pinned DNS address, TLS/auth, role and database guard from the
    # published operator. Replace only libpq's root path with the reviewed explicit Azure CA bundle.
    from psycopg.conninfo import conninfo_to_dict, make_conninfo

    parts = conninfo_to_dict(anchor.control_dsn(scope,token))
    if (
        parts.get("sslmode") != "verify-full" or parts.get("sslrootcert") != "system"
        or parts.get("host") != anchor.init.HOST or parts.get("dbname") != "postgres"
        or parts.get("user") != scope.durable_operator_role or "service" in parts
    ):
        raise WindowsAnchorError("Published private PostgreSQL connection guard did not match.")
    return make_conninfo(**{**parts,"sslrootcert":str(ROOTS)})


def run_private(anchor, scope, read_console, write_console):
    if not read_console.isatty() or not write_console.isatty():
        raise WindowsAnchorError("The actual one-user private Windows console is required.")
    write_console.write("Continue only in your own unrecorded Windows browser and only with existing permissions. "
                        "If Microsoft asks for any new permission, close it. Type OPEN MICROSOFT SIGN-IN: ")
    write_console.flush()
    if read_console.readline(80).strip()!="OPEN MICROSOFT SIGN-IN":
        raise WindowsAnchorError("The operator did not initiate Microsoft sign-in.")
    loopback_only()
    anchor.init.binding._private_hostaddr(anchor.init.HOST)
    logging.disable(logging.CRITICAL)
    from azure.identity import AzureAuthorityHosts, InteractiveBrowserCredential
    import psycopg

    # Official SDK launches the first-party browser and exchanges the authorization code with PKCE.
    # No persistent cache, no app secrets, no request/response/support logs, and no device-code fallback.
    with InteractiveBrowserCredential(
        tenant_id=scope.tenant,client_id=CLIENT,authority=AzureAuthorityHosts.AZURE_PUBLIC_CLOUD,
        redirect_uri=CALLBACK,timeout=150,disable_automatic_authentication=True,
        logging_enable=False,enable_support_logging=False
    ) as credential:
        credential.authenticate(scopes=[anchor.init.binding.TOKEN_SCOPE])
        token=credential.get_token(anchor.init.binding.TOKEN_SCOPE).token
        anchor.require_human_claims(token,scope)
        with psycopg.connect(validated_dsn(anchor,scope,token),autocommit=True) as conn:
            roles, edges=anchor.prepare(conn,scope,apply=False)
            write_console.write(f"Verified isolated preview only: {roles} roles and {edges} grant edges to prepare. "
                                "Type PREPARE PREVIEW ANCHORS to approve this SQL: ")
            write_console.flush()
            if read_console.readline(80).strip()!="PREPARE PREVIEW ANCHORS":
                raise WindowsAnchorError("The operator did not approve role changes.")
            anchor.prepare(conn,scope,apply=True,approved=(roles,edges))


def main(argv=None):
    parser=argparse.ArgumentParser(description=__doc__)
    modes=parser.add_mutually_exclusive_group(required=True)
    modes.add_argument("--check-only",action="store_true",help="verify static package and scope; never resolve or authenticate")
    modes.add_argument("--prepare-approved-anchors",action="store_true")
    parser.add_argument("--scope-sha256",required=True)
    parser.add_argument("--manifest-sha256",required=True)
    args=parser.parse_args(argv)
    try:
        anchor=load_reviewed()
        scope=anchor.scope_from_env(os.environ,args.scope_sha256)
        anchor.init.migration.verified_schema(anchor.init.migration.MANIFEST,anchor.init.migration.SQL,args.manifest_sha256)
        if args.check_only:
            print("Offline source, roots, scope and migration manifest checks passed. No sign-in or network attempted.")
            return 0
        require_live_operator(os.environ)
        # Real console devices are not stdout, powershell capture, an automation transcript or a pipe.
        with open("CONIN$","r",encoding="utf-8") as reader, open("CONOUT$","w",encoding="utf-8") as writer:
            run_private(anchor,scope,reader,writer)
        print("Reviewed preview roles prepared. No database, migration, deployment or Azure identity was created.")
        return 0
    except WindowsAnchorError as exc:
        print(str(exc),file=sys.stderr)
    except KeyboardInterrupt:
        print("Operator cancelled. No credential or provider details will be shown.",file=sys.stderr)
    except Exception:
        # SDK/psycopg errors may contain private account details, codes or URLs. Never relay them.
        print("Stopped. Verify the reviewed package, private browser, existing consent, network and SQL role. No fallback.",file=sys.stderr)
    return 2


if __name__=="__main__":
    raise SystemExit(main())
