"""One-shot synthetic demo setup for the private Agent preview, with normal app sign-in.

This tool is never triggered by HTTP, startup, a migration, a scheduled job or
an Entra request header. An authorized user must enter a new password in a
private TTY with echo disabled. The password is not accepted from an argument,
environment variable, URL, log or pipe. No session or verification email is created.
"""
from __future__ import annotations

import argparse
import getpass
import hmac
import os
import sys
import warnings
from uuid import UUID

from api.auth import hash_password
from api.context import audit
from api.core.db import Database, has_migration, set_user, set_workspace
from api.core.preview_postgres import PREVIEW_ROLES, PreviewPostgres, require_isolated_libpq_env
from api.preview_bootstrap import DATABASE, OWNER, PREVIEW_HOST, ROLE as BOOTSTRAP_ROLE

MARKER = "create-synthetic-demo-account-once-v1"
EMAIL = "risk-manager@riskpredict-demo.invalid"
DISPLAY_NAME = "Preview Risk Manager"
WORKSPACE = "RiskPredict demo (synthetic)"
USER_ID = UUID("e5535856-116b-4ff9-8c17-dae28fedbee9")
WORKSPACE_ID = UUID("3a3e7147-760e-4590-a8a6-f5138e6bd4dc")
SCHEMA = "1004_agent_private"


class SeedError(RuntimeError):
    """Static operator-facing message; never contain a secret or provider error."""


def confirm_config(env):
    if env.get("AGENT_PREVIEW_DEMO_SETUP") != MARKER:
        raise SeedError("Missing the explicit one-shot demo setup approval marker.")
    required = {
        "AGENT_PREVIEW_DB_MODE": "managed_identity",
        "AGENT_PREVIEW_DB_HOST": PREVIEW_HOST,
        "AGENT_PREVIEW_DB_NAME": DATABASE,
        "AGENT_PREVIEW_DB_USER": PREVIEW_ROLES["api"],
    }
    if any(env.get(k) != v for k, v in required.items()):
        raise SeedError("Demo setup requires the exact private database and ordinary preview API identity.")
    forbidden = (
        "DATABASE_URL_APP", "DATABASE_URL_OWNER", "DATABASE_URL_FEEDS", "AGENT_PREVIEW_DATABASE_URL",
        "AGENT_PREVIEW_BOOTSTRAP", "AGENT_PREVIEW_BOOTSTRAP_IDENTITY_CLIENT_ID",
        "JWT_SIGNING_KEY", "TOKEN_ENCRYPTION_KEYS", "AGENT_PREVIEW_DEMO_PASSWORD",
        "PREVIEW_DEMO_PASSWORD", "SMTP_PASSWORD",
    )
    if any(k in env for k in forbidden):
        raise SeedError("Remove admin, legacy DSN, app-signing, mail and password values from the demo setup process.")
    require_isolated_libpq_env(env)


def verify_runtime(conn):
    if not conn.execute(
        """SELECT current_database()=%s
           AND session_user=%s AND current_user=%s
           AND EXISTS (SELECT 1 FROM pg_roles
                       WHERE rolname=current_user AND rolcanlogin
                         AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication))
           AND pg_has_role(current_user,'rp_app','USAGE')
           AND NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=ANY(%s::name[])
                            AND pg_has_role(current_user,oid,'MEMBER'))
           AND NOT has_database_privilege(current_user,current_database(),'CREATE')
           AND EXISTS (SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl) AS ok""",
        (DATABASE, PREVIEW_ROLES["api"], PREVIEW_ROLES["api"],
         [OWNER, BOOTSTRAP_ROLE, "rp_definer", "azure_pg_admin", PREVIEW_ROLES["jobs"]]),
    ).fetchone()["ok"]:
        raise SeedError("Demo setup refuses an elevated role or an unverified private connection.")
    if not has_migration(conn, SCHEMA):
        raise SeedError("Run the verified preview migrations before setting up the demo account.")


def _demo_state(conn):
    # Use the very same transaction-local identity as the ordinary application signup.
    # The reserved rows are looked up explicitly, not from a workspace directory or from prod.
    set_user(conn, USER_ID)
    set_workspace(conn, WORKSPACE_ID)
    alias = conn.execute("SELECT user_id,disabled FROM biz.auth_user_by_email(%s)", (EMAIL,)).fetchone()
    workspace = conn.execute("SELECT id,name FROM biz.workspaces WHERE id=%s", (WORKSPACE_ID,)).fetchone()
    owner = conn.execute(
        """SELECT u.email,m.role,m.portal_role
           FROM biz.users u JOIN biz.memberships m ON m.user_id=u.id
           WHERE u.id=%s AND m.workspace_id=%s""",
        (USER_ID, WORKSPACE_ID),
    ).fetchone()
    if alias is None and workspace is None and owner is None:
        return False
    if (
        alias is None or alias["user_id"] != USER_ID or alias["disabled"] or
        workspace is None or workspace["name"] != WORKSPACE or
        owner is None or owner["email"] != EMAIL or owner["role"] != "owner" or owner["portal_role"] != "risk_manager"
    ):
        raise SeedError("Reserved demo records exist but do not match the expected synthetic account. Nothing was changed.")
    return True


def seed_demo(conn, derive_hash):
    """Run inside a verified transaction. Hash provider is not invoked after the first setup."""
    conn.execute("SET LOCAL statement_timeout='8s'")
    conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 44167))", (str(WORKSPACE_ID),))
    if _demo_state(conn):
        return False
    value = derive_hash()
    if not isinstance(value, str) or not value.startswith("$argon2id$"):
        raise SeedError("The demo account requires the existing Argon2id password policy.")
    conn.execute(
        "INSERT INTO biz.users (id,email,password_hash,display_name) VALUES (%s,%s,%s,%s)",
        (USER_ID, EMAIL, value, DISPLAY_NAME),
    )
    conn.execute("INSERT INTO biz.workspaces (id,name) VALUES (%s,%s)", (WORKSPACE_ID, WORKSPACE))
    conn.execute(
        """INSERT INTO biz.memberships (workspace_id,user_id,role,portal_role)
           VALUES (%s,%s,'owner','risk_manager')""",
        (WORKSPACE_ID, USER_ID),
    )
    audit(conn, WORKSPACE_ID, USER_ID, "workspace.created", "workspace", str(WORKSPACE_ID))
    if not _demo_state(conn):
        raise SeedError("Unable to verify the new private demo account. The transaction was not committed.")
    return True


def _confirm_tty():
    if not sys.stdin.isatty() or not sys.stderr.isatty():
        raise SeedError("Open the authorized private interactive console. No password is accepted from a pipe.")


def read_private_password_hash():
    _confirm_tty()
    value = again = None
    try:
        with warnings.catch_warnings():
            # getpass warns before trying a fallback that may echo. Turn it into a hard stop.
            warnings.simplefilter("error", getpass.GetPassWarning)
            value = getpass.getpass("New preview-only password: ")
            again = getpass.getpass("Confirm preview-only password: ")
        if not hmac.compare_digest(value.encode("utf-8"), again.encode("utf-8")):
            raise SeedError("The two entries differ. No password or account was saved.")
        if not 16 <= len(value) <= 128 or not value.strip() or any(not c.isprintable() for c in value):
            raise SeedError("Use 16–128 printable characters for a new preview-only password.")
        return hash_password(value)
    except (EOFError, getpass.GetPassWarning, KeyboardInterrupt):
        raise SeedError("Password setup stopped; a working private non-echo console is required.") from None
    finally:
        value = again = None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--check-config", action="store_true", help="validate the exact preview scope without network or input")
    mode.add_argument("--create-demo-once", action="store_true", help="privately initialize one synthetic workspace account")
    args = parser.parse_args(argv)
    db = identity = None
    try:
        confirm_config(os.environ)
        identity = PreviewPostgres.from_env("api")  # validates explicit UAMI; no network until the pool opens
        if args.check_config:
            print("Private preview demo configuration is valid. No database accessed.")
            return 0
        _confirm_tty()
        db = Database("", max_size=1, application_name="riskpredict-preview-demo-setup",
                      connection_class=identity.connection_class, close_credential=identity.close)
        with db.tx() as conn:
            verify_runtime(conn)
            if _demo_state(conn):
                print("Synthetic preview account already exists. Nothing was changed.")
                return 0
        # Do not hold a database connection/lock open while the user types.
        staged_hash = read_private_password_hash()
        try:
            with db.tx() as conn:
                verify_runtime(conn)
                new = seed_demo(conn, lambda: staged_hash)
        finally:
            staged_hash = None
        print("Synthetic preview account created. Use normal sign-in." if new else "Synthetic preview account already exists.")
        return 0
    except SeedError as exc:
        print(str(exc), file=sys.stderr)
    except Exception:
        print("Private demo account setup stopped; verify the exact preview identity and database.", file=sys.stderr)
    finally:
        if db is not None:
            db.close()
        elif identity is not None:
            identity.close()
    return 2


if __name__ == "__main__":
    sys.exit(main())
