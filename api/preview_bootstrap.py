"""Manual-only schema bootstrap for the single isolated Azure Agent demo database.

This is never an API route, readiness probe, scheduled tick, or container default.
It does not create/grant an identity or migrate production. The Azure operator
must first confirm the user approval, exact image digest and ephemeral admin identity.
"""
from __future__ import annotations

import argparse
import hashlib
import hmac
import os
import re
import sys
from pathlib import Path
from uuid import UUID

import psycopg
from psycopg import sql
from psycopg.conninfo import make_conninfo

from api.core.preview_postgres import (
    PREVIEW_HOST, PREVIEW_PORT, TOKEN_SCOPE, PreviewDbConfigError,
    _private_hostaddr, require_isolated_libpq_env,
)
from jobs.migrate import BOOTSTRAP, LOCK_ID, migration_files

ROOT = Path(__file__).resolve().parent.parent
MANIFEST = ROOT / "infra" / "azure-preview" / "migrations.sha256"
SQL = ROOT / "infra" / "migrations"
DATABASE = "riskpredict_agent_preview"
ROLE = "riskpredict-preview-bootstrap-mi"
OWNER = "riskpredict-preview-owner"
EXPECTED_LAST = "1004_agent_private.sql"
ALLOW = "apply-verified-preview-schema-v1"
_RECORD = re.compile(r"([0-9a-f]{64})  ([0-9]{3,4}_[a-z0-9_]+\.sql)")


class BootstrapError(RuntimeError):
    """Safe operator-facing errors; do not include credentials or payloads."""


def uuid_value(env, name):
    try:
        value = env[name]
        parsed = UUID(value)
        if not parsed.int or value != str(parsed):
            raise ValueError
        return value
    except (KeyError, ValueError):
        raise BootstrapError(f"{name} must be an explicit and canonical nonzero UUID.") from None


def preflight_env(env):
    if env.get("AGENT_PREVIEW_BOOTSTRAP") != ALLOW:
        raise BootstrapError("Manual bootstrap approval marker is absent.")
    if (
        env.get("AGENT_PREVIEW_DB_HOST") != PREVIEW_HOST
        or env.get("AGENT_PREVIEW_DB_NAME") != DATABASE
        or env.get("AGENT_PREVIEW_BOOTSTRAP_ROLE") != ROLE
    ):
        raise BootstrapError("Bootstrap requires this preview's exact private server, database and temporary SQL role.")
    forbidden = (
        "DATABASE_URL_APP", "DATABASE_URL_FEEDS", "DATABASE_URL_OWNER", "AGENT_PREVIEW_DATABASE_URL",
        "AGENT_PREVIEW_DB_USER", "AGENT_PREVIEW_DB_IDENTITY_CLIENT_ID", "JWT_SIGNING_KEY", "TOKEN_ENCRYPTION_KEYS",
        "SMTP_PASSWORD", "AZURE_OPENAI_API_KEY", "AZURE_CLIENT_SECRET", "AZURE_CLIENT_CERTIFICATE_PATH",
        "AZURE_FEDERATED_TOKEN_FILE",
    )
    if any(k in env for k in forbidden):
        raise BootstrapError("Remove runtime credentials, DSNs and workload identity bindings from the admin job.")
    try:
        require_isolated_libpq_env(env)
    except PreviewDbConfigError:
        raise BootstrapError("Remove libpq environment overrides from the isolated admin job.") from None
    admin = uuid_value(env, "AGENT_PREVIEW_BOOTSTRAP_IDENTITY_CLIENT_ID")
    api = uuid_value(env, "AGENT_PREVIEW_APPROVED_API_CLIENT_ID")
    jobs = uuid_value(env, "AGENT_PREVIEW_APPROVED_JOBS_CLIENT_ID")
    if len({admin, api, jobs}) != 3:
        raise BootstrapError("The temporary admin identity must differ from both approved workload identities.")
    return admin


def verified_schema(manifest: Path, directory: Path, expected_digest: str) -> int:
    payload = manifest.read_bytes()
    if not hmac.compare_digest(hashlib.sha256(payload).hexdigest(), expected_digest):
        raise BootstrapError("The staged migration manifest does not match the operator-reviewed digest.")
    expected = {}
    for line in payload.decode("ascii").splitlines():
        match = _RECORD.fullmatch(line)
        if not match or match[2] in expected:
            raise BootstrapError("The reviewed manifest has an invalid or duplicate SQL entry.")
        expected[match[2]] = match[1]
    files = sorted(directory.glob("*.sql"))
    if not files or files[-1].name != EXPECTED_LAST or set(expected) != {x.name for x in files}:
        raise BootstrapError("The staged migration file set is incomplete or contains unexpected SQL.")
    for file in files:
        if file.is_symlink() or not file.is_file():
            raise BootstrapError("Staged migrations must be regular files, not links.")
        if not hmac.compare_digest(hashlib.sha256(file.read_bytes()).hexdigest(), expected[file.name]):
            raise BootstrapError("A staged SQL file differs from the operator-reviewed manifest.")
    return len(files)


def require_private_admin(conn):
    can_bootstrap = conn.execute(
        """SELECT current_database()=%s AND session_user=%s AND current_user=%s
           AND pg_has_role(session_user,'azure_pg_admin','MEMBER')
           AND EXISTS(SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl)""",
        (DATABASE, ROLE, ROLE),
    ).fetchone()[0]
    if not can_bootstrap:
        raise BootstrapError("PostgreSQL did not verify the dedicated temporary Entra admin role and TLS on the preview database.")


def require_owner_roles(conn):
    roles = [OWNER, "rp_app", "rp_feeds", "rp_definer"]
    found = conn.execute(
        """SELECT count(*) FROM pg_roles WHERE rolname = ANY(%s::name[])
           AND NOT (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)""",
        (roles,),
    ).fetchone()[0]
    if found != len(roles):
        raise BootstrapError("Prepare the preview schema owner and base NOLOGIN roles without elevated flags.")
    allowed = conn.execute(
        """SELECT pg_has_role(session_user,%s,'SET')
           AND pg_has_role(%s,'rp_definer','SET')
           AND pg_has_role(%s,'rp_definer','USAGE')
           AND has_database_privilege(%s,current_database(),'CREATE')""",
        (OWNER, OWNER, OWNER, OWNER),
    ).fetchone()[0]
    if not allowed:
        raise BootstrapError("The dedicated owner lacks its required preview-only database or role binding.")


def require_clean_ownership(conn):
    safe = conn.execute(
        """WITH scoped_namespaces AS (
             SELECT oid,nspowner,nspacl FROM pg_namespace WHERE nspname IN ('biz','feeds')
           ), scoped_objects AS (
             SELECT nspowner AS owner,nspacl AS acl FROM scoped_namespaces UNION ALL
             SELECT relowner,relacl FROM pg_class WHERE relnamespace IN(SELECT oid FROM scoped_namespaces) UNION ALL
             SELECT proowner,proacl FROM pg_proc WHERE pronamespace IN(SELECT oid FROM scoped_namespaces) UNION ALL
             SELECT typowner,typacl FROM pg_type WHERE typnamespace IN(SELECT oid FROM scoped_namespaces)
           ), scoped_grants AS (
             SELECT a.grantor,a.grantee FROM scoped_objects o CROSS JOIN LATERAL aclexplode(o.acl) a UNION ALL
             SELECT a.grantor,a.grantee FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
               WHERE d.defaclnamespace IN(SELECT oid FROM scoped_namespaces)
           )
           SELECT NOT EXISTS(SELECT 1 FROM scoped_objects
               WHERE owner NOT IN(to_regrole(%s)::oid,to_regrole('rp_definer')::oid))
           AND NOT EXISTS(SELECT 1 FROM scoped_grants
               WHERE to_regrole(session_user)::oid IN(grantor,grantee))
           AND NOT EXISTS(SELECT 1 FROM pg_default_acl
               WHERE defaclnamespace IN(SELECT oid FROM scoped_namespaces)
                 AND defaclrole NOT IN(to_regrole(%s)::oid,to_regrole('rp_definer')::oid))""",
        (OWNER, OWNER),
    ).fetchone()[0]
    if not safe:
        raise BootstrapError("Preview ownership/ACL gate failed; the migration transaction was not committed.")


def apply_as_owner(conn, directory: Path = SQL):
    """Single rollback boundary; assume the caller verified exact SQL and Entra identity."""
    files = migration_files(directory)
    applied_now = []
    with conn.transaction():
        require_owner_roles(conn)
        conn.execute(sql.SQL("SET LOCAL ROLE {}").format(sql.Identifier(OWNER)))
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (LOCK_ID,))
        conn.execute(BOOTSTRAP)
        versions = {row[0] for row in conn.execute("SELECT version FROM feeds.schema_migrations").fetchall()}
        for path in files:
            if path.stem in versions:
                continue
            conn.execute(path.read_text(encoding="utf-8"))
            conn.execute("INSERT INTO feeds.schema_migrations (version) VALUES (%s)", (path.stem,))
            applied_now.append(path.stem)
        require_clean_ownership(conn)
    return applied_now


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument("--manifest-only", action="store_true", help="verify immutable SQL without network")
    action.add_argument("--apply-verified-schema", action="store_true", help="run the approved one-shot preview migration")
    parser.add_argument("--manifest-sha256", required=True, help="reviewed SHA-256 of the immutable SQL manifest")
    args = parser.parse_args(argv)
    if not re.fullmatch("[0-9a-f]{64}", args.manifest_sha256):
        parser.error("A lowercase SHA-256 migration manifest digest is required.")
    try:
        count = verified_schema(MANIFEST, SQL, args.manifest_sha256)
        if args.manifest_only:
            print(f"Verified {count} staged preview migrations; no database accessed.")
            return 0
        admin = preflight_env(os.environ)
        address = _private_hostaddr(PREVIEW_HOST)
        from azure.identity import ManagedIdentityCredential

        with ManagedIdentityCredential(
            client_id=admin, connection_timeout=3, read_timeout=3, retry_total=0, logging_enable=False,
        ) as cred:
            token = cred.get_token(TOKEN_SCOPE)
            dsn = make_conninfo(
                host=PREVIEW_HOST, hostaddr=address, port=PREVIEW_PORT, dbname=DATABASE, user=ROLE,
                password=token.token, sslmode="verify-full", sslrootcert="system", ssl_min_protocol_version="TLSv1.2",
                sslcertmode="disable", gssencmode="disable", passfile=os.devnull, require_auth="!none",
                connect_timeout=6, options="-c statement_timeout=40s -c lock_timeout=6s",
                application_name="riskpredict-preview-bootstrap",
            )
            with psycopg.connect(dsn, autocommit=True) as conn:
                require_private_admin(conn)
                applied = apply_as_owner(conn)
        print(f"Verified {count} staged migrations; applied {len(applied)} to the isolated preview.")
        return 0
    except BootstrapError as exc:
        print(str(exc), file=sys.stderr)
    except Exception:
        # Azure SDK/libpq exceptions may carry internal metadata. No body, hostname
        # material, SQL, DSN, token, exception text or traceback is printed here.
        print("Preview bootstrap stopped. Verify private DNS, identity, role grants and migration status before retry.", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
