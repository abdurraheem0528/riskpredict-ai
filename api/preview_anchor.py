"""Manual operator-only PG17 preview role anchors; never a service entrypoint."""

from __future__ import annotations

import argparse
import logging
import os
import re
import sys
import time
from urllib.parse import urlsplit

import jwt
import psycopg
from psycopg import sql
from psycopg.conninfo import make_conninfo

from api import preview_initialize as init

# Documented Azure Identity first-party Azure CLI public client; no custom app or tenant fallback.
CLIENT = "04b07795-8ddb-461a-bbee-02f9e1bf7b46"
MARKER = "prepare-reviewed-preview-role-anchors-v1"
TTY_MARKER = "operator-attests-private-nonrecorded-tty-v1"
APP_GROUP = "rp_app"
DEFINER_GROUP = "rp_definer"
NOLOGIN = (init.OWNER, APP_GROUP, DEFINER_GROUP, init.STABLE)
SAFE_KEYS = {"AGENT_PREVIEW_ANCHOR", "AGENT_PREVIEW_ANCHOR_TTY"}
APPROVED_PROMPTS = {
    ("microsoft.com", "/devicelogin"),
    ("www.microsoft.com", "/devicelogin"),
    ("login.microsoftonline.com", "/common/oauth2/deviceauth"),
}


class AnchorError(RuntimeError):
    """Only fixed text, only safe nonsecret conditions."""


def scope_from_env(env, reviewed_digest):
    if env.get("AGENT_PREVIEW_ANCHOR") != MARKER or env.get("AGENT_PREVIEW_ANCHOR_TTY") != TTY_MARKER:
        raise AnchorError("Explicit operator approval and attested private, unrecorded console are required.")
    if any(k.startswith("AGENT_PREVIEW_ANCHOR") and k not in SAFE_KEYS for k in env):
        raise AnchorError("Unrecognized operator anchor setting.")
    ambient_auth = {
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
        "REQUESTS_CA_BUNDLE",
        "CURL_CA_BUNDLE",
        "SSL_CERT_FILE",
        "SSL_CERT_DIR",
        "AZURE_AUTHORITY_HOST",
        "AZURE_CLIENT_ID",
    }
    if {key.upper() for key in env}.intersection(ambient_auth):
        raise AnchorError("The private operator refuses ambient proxy, CA and authority overrides.")
    if "AGENT_PREVIEW_INITIALIZE" in env or "AGENT_PREVIEW_BOOTSTRAP" in env:
        raise AnchorError("Use a separate one-shot anchor console, without an initializer or migration approval.")
    # Reuse the same reviewed identity binding; this does not invoke the initializer.
    scope = init.parse_scope({**env, "AGENT_PREVIEW_INITIALIZE": init.MARKER}, reviewed_digest)
    if not scope.durable_operator_role or not scope.durable_operator_object:
        raise AnchorError("An exact reviewed durable human operator is required.")
    return scope


def approved_code_prompt(tty, uri, code, _expires_on):
    parsed = urlsplit(uri)
    if (
        parsed.scheme != "https"
        or (parsed.netloc, parsed.path) not in APPROVED_PROMPTS
        or parsed.query
        or parsed.fragment
        or not re.fullmatch(r"[A-Z0-9-]{6,16}", code)
        or not tty.isatty()
    ):
        raise AnchorError("Microsoft's device prompt did not match the allowed private interaction.")
    # This is the user's interactive terminal, never process stdout/stderr or a tool/user-message relay.
    tty.write(f"Open {uri} yourself and enter this one-time code: {code}\n")
    tty.flush()


def require_human_claims(token, scope, *, now=None):
    try:
        header = jwt.get_unverified_header(token)
        claims = jwt.decode(token, options={"verify_signature": False}, algorithms=["RS256"])
        issuer = {f"https://sts.windows.net/{scope.tenant}/", f"https://login.microsoftonline.com/{scope.tenant}/v2.0"}
        apps = [claims[k] for k in ("appid", "azp") if k in claims]
        if (
            header.get("alg") != "RS256"
            or not header.get("kid")
            or claims.get("iss") not in issuer
            or claims.get("tid") != scope.tenant
            or claims.get("oid") != scope.durable_operator_object
            or claims.get("aud") not in (init.AUD, init.AUD + "/")
            or claims.get("idtyp") == "app"
            or not isinstance(claims.get("scp"), str)
            or not claims["scp"].strip()
            or not apps
            or any(app != CLIENT for app in apps)
            or type(claims.get("exp")) is not int
            or claims["exp"] <= (time.time() if now is None else now) + 60
        ):
            raise ValueError
    except (jwt.PyJWTError, TypeError, ValueError):
        raise AnchorError(
            "Device sign-in did not match the approved Microsoft client, tenant and human database operator."
        ) from None


def control_dsn(scope, token):
    init.binding.require_isolated_libpq_env()
    return make_conninfo(
        host=init.HOST,
        hostaddr=init.binding._private_hostaddr(init.HOST),
        port=init.binding.PREVIEW_PORT,
        dbname="postgres",
        user=scope.durable_operator_role,
        password=token,
        sslmode="verify-full",
        sslrootcert="system",
        ssl_min_protocol_version="TLSv1.2",
        sslcertmode="disable",
        gssencmode="disable",
        require_auth="!none",
        passfile=os.devnull,
        connect_timeout=6,
        options="-c statement_timeout=30000 -c lock_timeout=6000",
        application_name="riskpredict-preview-anchor",
    )


def require_human_session(conn, scope):
    role = scope.durable_operator_role
    ok = conn.execute(
        """SELECT current_database()='postgres' AND session_user=%s AND current_user=%s
           AND current_setting('server_version_num')::int BETWEEN 170000 AND 179999
           AND pg_has_role(session_user,'azure_pg_admin','MEMBER')
           AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname=session_user AND rolcanlogin
              AND rolcreaterole AND NOT (rolsuper OR rolbypassrls OR rolreplication))
           AND EXISTS(SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl)""",
        (role, role),
    ).fetchone()[0]
    if not ok:
        raise AnchorError("Private TLS, exact SQL session and PostgreSQL 17 Azure administrator did not attest.")
    names = [role, init.TEMP, *NOLOGIN]
    mappings = {}
    for name, kind, oid, tenant, mfa, admin in conn.execute(
        "SELECT * FROM pg_catalog.pgaadauth_list_principals(false) WHERE rolename=ANY(%s::name[])", (names,)
    ).fetchall():
        mappings.setdefault(name, []).append((kind, oid, tenant, mfa, admin))
    proof = mappings.get(role, [])
    if len(proof) != 1 or proof[0][:3] != ("user", scope.durable_operator_object, scope.tenant) or proof[0][4] != 1:
        raise AnchorError("The signed-in SQL role is not the exact approved Azure PostgreSQL 17 human administrator.")
    if mappings.get(init.TEMP) != [("service", scope.bootstrap_object, scope.tenant, 0, 1)]:
        raise AnchorError(
            "The exact approved temporary bootstrap identity is not already mapped; no identity is created here."
        )
    return mappings


def admin_from_system(conn, operator, target):
    return (
        conn.execute(
            """SELECT count(*) FROM pg_auth_members m JOIN pg_roles o ON o.oid=m.member
           JOIN pg_roles g ON g.oid=m.grantor JOIN pg_roles parent ON parent.oid=m.roleid
           WHERE o.rolname=%s AND parent.rolname=%s AND g.rolsuper
             AND m.admin_option AND NOT m.inherit_option AND NOT m.set_option""",
            (operator, target),
        ).fetchone()[0]
        == 1
    )


def checked_edges(conn, operator):
    stable_edges = init.grants_to(conn, init.STABLE)
    expected_stable = {(r, operator, True, False, False) for r in (APP_GROUP, DEFINER_GROUP)}
    owner_parent = (DEFINER_GROUP, init.STABLE, False, True, True)
    if (
        stable_edges - expected_stable
        or init.grants_to(conn, init.OWNER) - {owner_parent}
        or any(init.grants_to(conn, r) for r in (APP_GROUP, DEFINER_GROUP))
    ):
        raise AnchorError("An existing role contains an unexpected privilege path; no role is repurposed.")
    durable = init.grants_to(conn, operator)
    temp = init.grants_to(conn, init.TEMP)
    allowed_temp = {(r, operator, False, False, True) for r in (init.STABLE, init.OWNER)}
    # Existing role grants outside our four exact role names are not changed.
    if {g for g in temp if g[0] in NOLOGIN} - allowed_temp:
        raise AnchorError("Temporary login already has unsupported privileges on a preview anchor role.")
    handover = (init.OWNER, operator, False, False, True)
    if any(e[0] in NOLOGIN and e != handover and (not e[2] or e[3] or e[4]) for e in durable):
        raise AnchorError("Durable operator has an unsupported membership on an existing anchor role.")
    return expected_stable - stable_edges, allowed_temp - temp, handover if handover not in durable else None


def prepare(conn, scope, *, apply, approved=None, session_guard=require_human_session):
    # The helper is fixture-testable SQL; CLI always supplies real Azure/TLS metadata attestation.
    operator = scope.durable_operator_role
    with conn.transaction():
        if not apply:
            conn.execute("SET TRANSACTION READ ONLY")
        mappings = session_guard(conn, scope)
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (init.LOCK,))
        for role in NOLOGIN:
            existing = init.flags(conn, role)
            if mappings.get(role) or (
                existing is not None and (existing != (False,) * 6 or not admin_from_system(conn, operator, role))
            ):
                raise AnchorError("Existing role is not the unprivileged role with a verified durable creator.")
        stable, temp, own = checked_edges(conn, operator)
        missing = [r for r in NOLOGIN if init.flags(conn, r) is None]
        # Helper checks the fixed database catalog only, never opens user DB tables.
        init.db_state(conn)
        counts = len(missing), len(stable) + len(temp) + bool(own)
        if not apply:
            return counts
        if approved is not None and approved != counts:
            raise AnchorError("Role preflight changed. Review it again before writing.")
        for role in missing:
            conn.execute(
                sql.SQL("CREATE ROLE {} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS").format(
                    sql.Identifier(role)
                )
            )
            if not admin_from_system(conn, operator, role):
                raise AnchorError("Provider did not create a durable, system-granted ADMIN edge; rolled back.")
        for base, _, _, _, _ in sorted(stable):
            conn.execute(
                sql.SQL("GRANT {} TO {} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE").format(
                    sql.Identifier(base), sql.Identifier(init.STABLE)
                )
            )
        for target, _, _, _, _ in sorted(temp):
            conn.execute(
                sql.SQL("GRANT {} TO {} WITH ADMIN FALSE, INHERIT FALSE, SET TRUE").format(
                    sql.Identifier(target), sql.Identifier(init.TEMP)
                )
            )
        if own:
            conn.execute(
                sql.SQL("GRANT {} TO {} WITH ADMIN FALSE, INHERIT FALSE, SET TRUE").format(
                    sql.Identifier(init.OWNER), sql.Identifier(operator)
                )
            )
        stable_after, temp_after, owner_after = checked_edges(conn, operator)
        if stable_after or temp_after or owner_after or not all(admin_from_system(conn, operator, r) for r in NOLOGIN):
            raise AnchorError("Final PostgreSQL grant chain differs from the reviewed state; rolled back.")
        return counts


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_mutually_exclusive_group(required=True)
    actions.add_argument(
        "--check-only", action="store_true", help="offline scope/manifest check; does not authenticate"
    )
    actions.add_argument("--prepare-approved-anchors", action="store_true")
    parser.add_argument("--scope-sha256", required=True)
    parser.add_argument("--manifest-sha256", required=True)
    args = parser.parse_args(argv)
    try:
        scope = scope_from_env(os.environ, args.scope_sha256)
        init.migration.verified_schema(init.migration.MANIFEST, init.migration.SQL, args.manifest_sha256)
        if args.check_only:
            print("Reviewed preview scope and manifest matched offline. No credential or DNS attempted.")
            return 0
        with open("/dev/tty", "r", encoding="utf-8") as tty_in, open("/dev/tty", "w", encoding="utf-8") as tty:
            if not tty.isatty() or not tty_in.isatty():
                raise AnchorError("A real operator-only TTY is required.")
            tty.write(
                "Use only your private, non-recorded console. Type CONTINUE PREVIEW to initiate Microsoft sign-in: "
            )
            tty.flush()
            if tty_in.readline(80).strip() != "CONTINUE PREVIEW":
                raise AnchorError("Operator did not initiate sign-in.")
            init.binding._private_hostaddr(init.HOST)
            # Never use persistent credential caching, an SDK default prompt, or process logs.
            logging.disable(logging.CRITICAL)
            from azure.identity import AzureAuthorityHosts, DeviceCodeCredential

            with DeviceCodeCredential(
                client_id=CLIENT,
                tenant_id=scope.tenant,
                authority=AzureAuthorityHosts.AZURE_PUBLIC_CLOUD,
                timeout=120,
                disable_automatic_authentication=True,
                logging_enable=False,
                prompt_callback=lambda uri, code, end: approved_code_prompt(tty, uri, code, end),
            ) as credential:
                credential.authenticate(scopes=[init.binding.TOKEN_SCOPE])
                token = credential.get_token(init.binding.TOKEN_SCOPE).token
                require_human_claims(token, scope)
                # The server verifies the signed token and role mapping over private verify-full TLS.
                with psycopg.connect(control_dsn(scope, token), autocommit=True) as conn:
                    roles, edges = prepare(conn, scope, apply=False)
                    if args.prepare_approved_anchors:
                        tty.write(
                            f"Reviewed preview only: {roles} missing roles and {edges} missing grant edges. "
                            "Type PREPARE PREVIEW ANCHORS to authorize only those changes: "
                        )
                        tty.flush()
                        if tty_in.readline(80).strip() != "PREPARE PREVIEW ANCHORS":
                            raise AnchorError("Operator did not approve SQL anchor changes.")
                        prepare(conn, scope, apply=True, approved=(roles, edges))
            print(
                "Preview role-anchor check completed. No database, migration, deployment or user identity was created."
            )
        return 0
    except (AnchorError, init.InitError, init.migration.BootstrapError, init.binding.PreviewDbConfigError) as exc:
        print(str(exc), file=sys.stderr)
    except Exception:  # noqa: BLE001 -- never print provider errors, codes, tokens, or DSNs.
        print(
            "Stopped before completion. Verify the private terminal, tenant policy and exact Azure database permissions.",
            file=sys.stderr,
        )
    return 2


if __name__ == "__main__":
    sys.exit(main())
