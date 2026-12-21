"""Operator-only initializer for the exact private Agent preview database. Never imports an API app."""

from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import os
import re
import sys
import time
from dataclasses import dataclass

import jwt
import psycopg
from psycopg import sql
from psycopg.conninfo import make_conninfo

from api import preview_bootstrap as migration
from api.core import preview_postgres as binding

MARKER = "initialize-isolated-agent-preview-v1"
STABLE = "riskpredict-preview-role-grantor"
DB = migration.DATABASE
HOST = binding.PREVIEW_HOST
TEMP = migration.ROLE
OWNER = migration.OWNER
API = binding.PREVIEW_ROLES["api"]
JOBS = binding.PREVIEW_ROLES["jobs"]
AUD = "https://ossrdbms-aad.database.windows.net"
LOCK = 0x5250494E
FIELDS = (
    "TENANT_ID",
    "BOOTSTRAP_CLIENT_ID",
    "BOOTSTRAP_OBJECT_ID",
    "API_CLIENT_ID",
    "API_OBJECT_ID",
    "JOBS_CLIENT_ID",
    "JOBS_OBJECT_ID",
)
BASE_ROLES = (OWNER, "rp_app", "rp_definer", "rp_feeds", STABLE)
MEMBERSHIPS = (("rp_definer", OWNER, True), ("rp_app", API, False), ("rp_app", JOBS, False))
ACTUAL_ACL = {(OWNER, OWNER, k, False) for k in ("CONNECT", "CREATE", "TEMPORARY")} | {(OWNER, TEMP, "CONNECT", False)}
COMPLETE_ACL = ACTUAL_ACL | {(OWNER, "rp_app", "CONNECT", False)}
DIGEST = re.compile(r"[0-9a-f]{64}\Z")


class InitError(RuntimeError):
    """Only fixed, operator-safe error text."""


@dataclass(frozen=True)
class Scope:
    tenant: str
    bootstrap_client: str
    bootstrap_object: str
    api_client: str
    api_object: str
    jobs_client: str
    jobs_object: str
    durable_operator_role: str | None = None
    durable_operator_object: str | None = None


def parse_scope(env, reviewed_scope_digest: str) -> Scope:
    if env.get("AGENT_PREVIEW_INITIALIZE") != MARKER:
        raise InitError("Explicit initialization approval marker is missing.")
    if (
        env.get("AGENT_PREVIEW_DB_HOST") != HOST
        or env.get("AGENT_PREVIEW_DB_NAME") != DB
        or env.get("AGENT_PREVIEW_BOOTSTRAP_ROLE") != TEMP
    ):
        raise InitError("Initialization only permits the fixed preview endpoint, database and temporary role.")
    binding.require_isolated_libpq_env(env)
    forbidden = {
        "DATABASE_URL_APP",
        "DATABASE_URL_OWNER",
        "DATABASE_URL_FEEDS",
        "AGENT_PREVIEW_DATABASE_URL",
        "AGENT_PREVIEW_DB_USER",
        "AGENT_PREVIEW_DB_IDENTITY_CLIENT_ID",
        "JWT_SIGNING_KEY",
        "TOKEN_ENCRYPTION_KEYS",
        "SMTP_PASSWORD",
        "AZURE_OPENAI_API_KEY",
        "AZURE_CLIENT_SECRET",
        "AZURE_CLIENT_CERTIFICATE_PATH",
        "AZURE_FEDERATED_TOKEN_FILE",
    }
    if forbidden.intersection(env):
        raise InitError("Remove runtime DSNs/identities and alternative credentials from this one-shot job.")
    keys = {"AGENT_PREVIEW_INIT_" + k for k in (*FIELDS, "DURABLE_OPERATOR_ROLE", "DURABLE_OPERATOR_OBJECT_ID")}
    if any(k.startswith("AGENT_PREVIEW_INIT_") and k not in keys for k in env):
        raise InitError("Unrecognized initializer setting.")
    ids = [migration.uuid_value(env, "AGENT_PREVIEW_INIT_" + k) for k in FIELDS]
    if len(set(ids)) != len(ids):
        raise InitError("Tenant and all three client/object ID pairs must be distinct.")
    operator_role = env.get("AGENT_PREVIEW_INIT_DURABLE_OPERATOR_ROLE")
    operator_object = None
    if operator_role or "AGENT_PREVIEW_INIT_DURABLE_OPERATOR_OBJECT_ID" in env:
        operator_object = migration.uuid_value(env, "AGENT_PREVIEW_INIT_DURABLE_OPERATOR_OBJECT_ID")
        if (
            not operator_role
            or len(operator_role.encode()) > 63
            or not all(ch.isprintable() for ch in operator_role)
            or operator_role.strip() != operator_role
            or operator_role in (*BASE_ROLES, TEMP, API, JOBS, "azure_pg_admin", "azuresu")
            or operator_object in ids
        ):
            raise InitError("The approved durable operator must be an existing, distinct Entra administrator.")
    actual = hashlib.sha256(
        json.dumps([HOST, DB, TEMP, STABLE, *ids, operator_role, operator_object], separators=(",", ":")).encode()
    ).hexdigest()
    if not DIGEST.fullmatch(reviewed_scope_digest) or not hmac.compare_digest(actual, reviewed_scope_digest):
        raise InitError("Identity bindings differ from the reviewed scope digest.")
    return Scope(*ids, operator_role, operator_object)


def matching_token(token, scope, *, clock=None):
    # The decoded values are assertions, not authentication. Azure PostgreSQL verifies the signed
    # token and selected role over certificate-verified TLS before any query or mutation.
    try:
        claims = jwt.decode(token, options={"verify_signature": False}, algorithms=["RS256"])
        audiences = claims.get("aud")
        app_ids = [claims[k] for k in ("appid", "azp") if k in claims]
        if (
            not (audiences in (AUD, AUD + "/") or audiences in ([AUD], [AUD + "/"]))
            or claims.get("oid") != scope.bootstrap_object
            or claims.get("tid") != scope.tenant
            or not app_ids
            or any(v != scope.bootstrap_client for v in app_ids)
            or type(claims.get("exp")) is not int
            or claims["exp"] <= (time.time() if clock is None else clock) + 60
        ):
            raise ValueError
    except (jwt.PyJWTError, TypeError, ValueError):
        raise InitError(
            "Fresh token identity, audience, tenant or expiry does not match the approved bootstrap principal."
        ) from None


def conninfo(database, token):
    if database not in ("postgres", DB):
        raise InitError("Unexpected initializer database.")
    binding.require_isolated_libpq_env()
    return make_conninfo(
        host=HOST,
        hostaddr=binding._private_hostaddr(HOST),
        port=binding.PREVIEW_PORT,
        dbname=database,
        user=TEMP,
        password=token,
        sslmode="verify-full",
        sslrootcert="system",
        ssl_min_protocol_version="TLSv1.2",
        sslcertmode="disable",
        gssencmode="disable",
        require_auth="!none",
        passfile=os.devnull,
        connect_timeout=6,
        options="-c statement_timeout=40000 -c lock_timeout=6000",
        application_name="riskpredict-preview-init",
    )


def require_connection(conn, database):
    ok = conn.execute(
        """SELECT current_database()=%s AND session_user=%s AND current_user=%s
           AND current_setting('server_version_num')::int BETWEEN 170000 AND 179999
           AND pg_has_role(session_user,'azure_pg_admin','MEMBER')
           AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname=session_user AND rolcreatedb AND rolcreaterole AND NOT rolsuper)
           AND EXISTS(SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl)""",
        (database, TEMP, TEMP),
    ).fetchone()[0]
    if not ok:
        raise InitError(
            "Required PostgreSQL 17, TLS, exact temporary login and Azure admin privileges were not verified."
        )


def principals(conn):
    counts = {}
    # Microsoft's helper returns admin and non-admin Entra rows with these documented names.
    for role, kind, oid, tid, mfa, admin in conn.execute(
        "SELECT * FROM pg_catalog.pgaadauth_list_principals(false)"
    ).fetchall():
        counts.setdefault(role, []).append((kind, oid, tid, mfa, admin))
    return counts


def flags(conn, role):
    return conn.execute(
        """SELECT rolcanlogin,rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls
           FROM pg_roles WHERE rolname=%s""",
        (role,),
    ).fetchone()


def grants_to(conn, role):
    return set(
        conn.execute(
            """SELECT parent.rolname, grantor.rolname,a.admin_option,a.inherit_option,a.set_option
           FROM pg_auth_members a JOIN pg_roles parent ON parent.oid=a.roleid
           JOIN pg_roles child ON child.oid=a.member JOIN pg_roles grantor ON grantor.oid=a.grantor
           WHERE child.rolname=%s""",
            (role,),
        ).fetchall()
    )


def require_stable_authority(conn, scope, mappings):
    for role in (STABLE, "rp_app", "rp_definer"):
        if flags(conn, role) != (False,) * 6:
            raise InitError(
                "No verified durable role authority; a temporary CREATEDB/CREATEROLE login alone is insufficient."
            )
    operator = scope.durable_operator_role
    if operator:
        expected = mappings.get(operator, [])
        if (
            len(expected) != 1
            or expected[0][0] not in ("user", "service")
            or expected[0][1:3] != (scope.durable_operator_object, scope.tenant)
            or expected[0][-1] != 1
            or not conn.execute("SELECT pg_has_role(%s,'azure_pg_admin','MEMBER')", (operator,)).fetchone()[0]
        ):
            raise InitError("The existing Entra administrator does not match the approved durable operator.")
    for base in ("rp_app", "rp_definer"):
        # Different role grants can be issued by different grantors. Prove each exact chain independent of TEMP.
        anchors = conn.execute(
            """SELECT grantor.rolname,grantor.rolsuper FROM pg_auth_members a
            JOIN pg_roles parent ON parent.oid=a.roleid JOIN pg_roles child ON child.oid=a.member
            JOIN pg_roles grantor ON grantor.oid=a.grantor WHERE child.rolname=%s AND parent.rolname=%s
                AND a.admin_option AND NOT a.inherit_option AND NOT a.set_option""",
            (STABLE, base),
        ).fetchall()
        if len(anchors) != 1:
            raise InitError("The stable grantor must have only explicit durable ADMIN edges.")
        grantor, root = anchors[0]
        if not root:
            anchored = (
                operator
                and grantor == operator
                and conn.execute(
                    """SELECT EXISTS(SELECT 1 FROM pg_auth_members a
                JOIN pg_roles parent ON parent.oid=a.roleid JOIN pg_roles child ON child.oid=a.member
                JOIN pg_roles grantor ON grantor.oid=a.grantor WHERE child.rolname=%s AND parent.rolname=%s
                  AND a.admin_option AND grantor.rolsuper)""",
                    (operator, base),
                ).fetchone()[0]
            )
            if not anchored:
                raise InitError("The stable grant depends on an unverified or temporary grantor.")
    if (
        len(grants_to(conn, STABLE)) != 2
        or not conn.execute("SELECT pg_has_role(session_user,%s,'SET')", (STABLE,)).fetchone()[0]
    ):
        raise InitError("Stable grantor requires exact group authority and a temporary operator SET edge.")


def assert_membership(conn, member, expect=None):
    actual = grants_to(conn, member)
    if actual and actual != ({expect} if expect else set()):
        raise InitError("Existing role has an unexpected membership or grantor.")
    return bool(actual)


def check_roles(conn, scope):
    mappings = principals(conn)
    require_stable_authority(conn, scope, mappings)
    if mappings.get(TEMP) != [("service", scope.bootstrap_object, scope.tenant, 0, 1)]:
        raise InitError("Azure catalog does not attest the exact approved bootstrap object as administrator.")
    for role in BASE_ROLES:
        state = flags(conn, role)
        if mappings.get(role) or (state is not None and state != (False,) * 6):
            raise InitError("Conflicting base role or Entra mapping; no existing role is repurposed.")
        if role not in (OWNER, STABLE) and grants_to(conn, role):
            raise InitError("Base privileges unexpectedly inherit another role.")
    for member, oid in ((API, scope.api_object), (JOBS, scope.jobs_object)):
        wanted = ("service", oid, scope.tenant, 0, 0)
        observed = mappings.get(member)
        # Reject any secondary SQL alias for a runtime object, even if nominal role is absent.
        if any(alias != member and any(item[1] == oid for item in vals) for alias, vals in mappings.items()):
            raise InitError("A runtime object already maps to a different SQL role.")
        if observed is None:
            if flags(conn, member) is not None:
                raise InitError("An existing SQL role lacks the approved Entra mapping.")
        elif observed != [wanted] or flags(conn, member) != (True, False, False, False, False, False):
            raise InitError("Runtime role mapping or privileges differ from the exact approved object.")
    for base, member, can_set in MEMBERSHIPS:
        assert_membership(conn, member, (base, STABLE, False, True, can_set))


def set_role(conn, role):
    conn.execute(sql.SQL("SET LOCAL ROLE {}").format(sql.Identifier(role)))


def create_runtime_principal(conn, member, oid):
    conn.execute(
        "SELECT * FROM pg_catalog.pgaadauth_create_principal_with_oid(%s,%s,'service',false,false)", (member, oid)
    ).fetchall()


def prepare_roles(conn, scope):
    with conn.transaction():
        for role in (OWNER, "rp_feeds"):
            if flags(conn, role) is None:
                conn.execute(
                    sql.SQL(
                        "CREATE ROLE {} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS"
                    ).format(sql.Identifier(role))
                )
        if not conn.execute("SELECT pg_has_role(session_user,%s,'SET')", (OWNER,)).fetchone()[0]:
            conn.execute(
                sql.SQL("GRANT {} TO {} WITH INHERIT FALSE, SET TRUE").format(
                    sql.Identifier(OWNER), sql.Identifier(TEMP)
                )
            )
        known = principals(conn)
        for member, oid in ((API, scope.api_object), (JOBS, scope.jobs_object)):
            if member not in known:
                create_runtime_principal(conn, member, oid)
        set_role(conn, STABLE)
        for base, member, can_set in MEMBERSHIPS:
            wanted = (base, STABLE, False, True, can_set)
            if not assert_membership(conn, member, wanted):
                conn.execute(
                    sql.SQL("GRANT {} TO {} WITH ADMIN FALSE, INHERIT TRUE, SET {}").format(
                        sql.Identifier(base), sql.Identifier(member), sql.SQL("TRUE" if can_set else "FALSE")
                    )
                )
            if not assert_membership(conn, member, wanted):
                raise InitError("Stable grantor did not leave the expected durable membership.")
        conn.execute("RESET ROLE")
        check_roles(conn, scope)


def db_state(conn):
    row = conn.execute(
        """SELECT d.datallowconn,r.rolname,d.datacl IS NULL,d.datistemplate FROM pg_database d
           JOIN pg_roles r ON r.oid=d.datdba WHERE d.datname=%s""",
        (DB,),
    ).fetchone()
    if not row:
        return "absent"
    allows, owner, default_acl, template = row
    if owner != OWNER or template:
        raise InitError("Existing database has unexpected ownership or is a template.")
    if not allows and default_acl:
        return "closed_new"
    direct = set(
        conn.execute(
            """SELECT giver.rolname,receiver.rolname,a.privilege_type,a.is_grantable
           FROM pg_database d CROSS JOIN LATERAL aclexplode(d.datacl) a
           LEFT JOIN pg_roles giver ON giver.oid=a.grantor
           LEFT JOIN pg_roles receiver ON receiver.oid=a.grantee WHERE d.datname=%s""",
            (DB,),
        ).fetchall()
    )
    if allows and direct == ACTUAL_ACL:
        return "console_only"
    if allows and direct == COMPLETE_ACL:
        return "complete"
    raise InitError("Existing database connection privileges differ from guarded states.")


def verify_schema_state(target):
    names = {
        row[0]
        for row in target.execute(
            """SELECT nspname FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'"""
        ).fetchall()
    }
    if names.difference({"public", "biz", "feeds"}):
        raise InitError("Existing database contains an unrecognized schema.")
    if names.intersection({"biz", "feeds"}):
        if not target.execute("SELECT to_regclass('feeds.schema_migrations') IS NOT NULL").fetchone()[0]:
            raise InitError("Unrecognized partially migrated database.")
        actual = {x[0] for x in target.execute("SELECT version FROM feeds.schema_migrations").fetchall()}
        if actual != {p.stem for p in migration.SQL.glob("*.sql")} or "biz" not in names:
            raise InitError("Existing schema does not match the complete staged migrations.")
        migration.require_clean_ownership(target)
    if target.execute(
        """SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
           WHERE n.nspname='public'"""
    ).fetchone()[0]:
        raise InitError("Existing database contains unexpected objects in public.")


def initialize(control, open_target, scope, *, apply):
    # Session lock spans separate three phases (CREATE DATABASE cannot use a transaction).
    control.execute("SELECT pg_advisory_lock(%s)", (LOCK,))
    try:
        check_roles(control, scope)
        state = db_state(control)
        if state in ("console_only", "complete"):
            with open_target() as target, target.transaction():
                set_role(target, OWNER)
                verify_schema_state(target)
                if (
                    state == "complete"
                    and target.execute("SELECT has_schema_privilege('rp_app','public','CREATE')").fetchone()[0]
                ):
                    raise InitError("Existing preview public schema permits runtime object creation.")
        if not apply:
            return state
        prepare_roles(control, scope)
        if state == "absent":
            control.execute(
                sql.SQL("CREATE DATABASE {} WITH OWNER {} TEMPLATE template0 ALLOW_CONNECTIONS false").format(
                    sql.Identifier(DB), sql.Identifier(OWNER)
                )
            )
            state = db_state(control)
        if state == "closed_new":
            with control.transaction():
                set_role(control, OWNER)
                control.execute(sql.SQL("REVOKE ALL ON DATABASE {} FROM PUBLIC").format(sql.Identifier(DB)))
                control.execute(
                    sql.SQL("GRANT CONNECT ON DATABASE {} TO {}").format(sql.Identifier(DB), sql.Identifier(TEMP))
                )
                control.execute(sql.SQL("ALTER DATABASE {} ALLOW_CONNECTIONS true").format(sql.Identifier(DB)))
            state = db_state(control)
        if state == "console_only":
            with open_target() as target, target.transaction():
                set_role(target, OWNER)
                verify_schema_state(target)
                target.execute("REVOKE CREATE ON SCHEMA public FROM PUBLIC")
                if target.execute("SELECT has_schema_privilege('rp_app','public','CREATE')").fetchone()[0]:
                    raise InitError("Runtime still has schema CREATE after restricting PUBLIC.")
                target.execute(sql.SQL("GRANT CONNECT ON DATABASE {} TO rp_app").format(sql.Identifier(DB)))
        if db_state(control) != "complete":
            raise InitError("Final runtime database privileges were not verified.")
        check_roles(control, scope)
        return "complete"
    finally:
        control.execute("SELECT pg_advisory_unlock(%s)", (LOCK,))


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    run = parser.add_mutually_exclusive_group(required=True)
    run.add_argument("--check-only", action="store_true")
    run.add_argument("--initialize-verified-preview", action="store_true")
    parser.add_argument("--scope-sha256", required=True)
    parser.add_argument("--manifest-sha256", required=True)
    args = parser.parse_args(argv)
    try:
        scope = parse_scope(os.environ, args.scope_sha256)
        migration.verified_schema(migration.MANIFEST, migration.SQL, args.manifest_sha256)
        # Validate the DNS boundary before reaching any provider-facing credential source.
        binding._private_hostaddr(HOST)
        from azure.identity import ManagedIdentityCredential

        with ManagedIdentityCredential(
            client_id=scope.bootstrap_client,
            connection_timeout=3,
            read_timeout=3,
            retry_total=0,
            logging_enable=False,
        ) as credential:
            token = credential.get_token(binding.TOKEN_SCOPE).token
            matching_token(token, scope)

            def opened(database):
                c = psycopg.connect(conninfo(database, token), autocommit=True)
                try:
                    require_connection(c, database)
                except BaseException:
                    c.close()
                    raise
                return c

            with opened("postgres") as control:
                state = initialize(control, lambda: opened(DB), scope, apply=args.initialize_verified_preview)
        print(f"Preview SQL initialization state: {state}. No migration or deploy was run.")
        return 0
    except (InitError, migration.BootstrapError, binding.PreviewDbConfigError) as exc:
        print(str(exc), file=sys.stderr)
    except Exception:  # noqa: BLE001 -- do not expose Azure/libpq failure details.
        print(
            "Initialization stopped. Check exact private authentication, durable grants and the recorded phases; no fallback.",
            file=sys.stderr,
        )
    return 2


if __name__ == "__main__":
    sys.exit(main())
