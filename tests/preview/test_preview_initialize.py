"""Guarded initializer checks; actual role/ACL SQL only on the synthetic loopback fixture."""

import hashlib
import json
import time
from uuid import UUID

import jwt
import psycopg
import pytest
from psycopg import sql
from test_bootstrap_ownership import FIXTURE, fixture_fields, open_fixture

from api import preview_initialize as init
from api.core.preview_postgres import PreviewDbConfigError

SUPERUSER = "synthetic"
DURABLE = "local-existing-entra-admin"
AZURE = "azure_pg_admin"
TMP_LOGIN = init.TEMP
IDS = tuple(str(UUID(int=i)) for i in range(1, 8))
OP_OID = str(UUID(int=8))
BASIC = {
    "AGENT_PREVIEW_INITIALIZE": init.MARKER,
    "AGENT_PREVIEW_DB_HOST": init.HOST,
    "AGENT_PREVIEW_DB_NAME": init.DB,
    "AGENT_PREVIEW_BOOTSTRAP_ROLE": TMP_LOGIN,
    **{"AGENT_PREVIEW_INIT_" + field: value for field, value in zip(init.FIELDS, IDS, strict=True)},
}


def digest(operator=None, object_id=None):
    parts = [init.HOST, init.DB, TMP_LOGIN, init.STABLE, *IDS, operator, object_id]
    return hashlib.sha256(json.dumps(parts, separators=(",", ":")).encode()).hexdigest()


@pytest.mark.parametrize(
    "wrong",
    [
        {"AGENT_PREVIEW_INITIALIZE": ""},
        {"AGENT_PREVIEW_DB_HOST": "bad.invalid"},
        {"AGENT_PREVIEW_DB_NAME": "postgres"},
        {"AGENT_PREVIEW_BOOTSTRAP_ROLE": "postgres"},
        {"DATABASE_URL_APP": ""},
        {"JWT_SIGNING_KEY": ""},
        {"SMTP_PASSWORD": ""},
        {"AGENT_PREVIEW_INIT_UNKNOWN": "extra"},
        {"AGENT_PREVIEW_INIT_API_OBJECT_ID": IDS[3]},
    ],
)
def test_environment_is_exact_and_binds_distinct_reviewed_principal_objects(wrong):
    scope = init.parse_scope(BASIC, digest())
    assert scope.api_object == IDS[4] and scope.jobs_object == IDS[6]
    with pytest.raises((init.InitError, init.migration.BootstrapError)):
        init.parse_scope({**BASIC, **wrong}, digest())
    with pytest.raises(PreviewDbConfigError):
        init.parse_scope({**BASIC, "PGSERVICE": ""}, digest())
    with pytest.raises(init.InitError):
        init.parse_scope(BASIC, "f" * 64)


def test_token_claims_are_guards_in_addition_to_not_instead_of_server_auth():
    scope = init.parse_scope(BASIC, digest())
    now = int(time.time())
    payload = {
        "appid": scope.bootstrap_client,
        "oid": scope.bootstrap_object,
        "tid": scope.tenant,
        "aud": init.AUD,
        "exp": now + 240,
    }
    signed = lambda claims: jwt.encode(claims, "a" * 40, algorithm="HS256")
    init.matching_token(signed(payload), scope, clock=now)
    for extra in (
        {"oid": scope.api_object},
        {"tid": IDS[5]},
        {"azp": scope.jobs_client},
        {"aud": "https://other.invalid"},
        {"exp": now + 10},
    ):
        with pytest.raises(init.InitError):
            init.matching_token(signed({**payload, **extra}), scope, clock=now)


def test_microsoft_helper_passes_principal_object_not_client_id():
    class Dummy:
        def execute(self, command, values):
            assert (
                command == "SELECT * FROM pg_catalog.pgaadauth_create_principal_with_oid(%s,%s,'service',false,false)"
            )
            assert values == (init.API, IDS[4])
            return self

        def fetchall(self):
            return []

    init.create_runtime_principal(Dummy(), init.API, IDS[4])


def sql_role(conn, command, *roles):
    return conn.execute(sql.SQL(command).format(*(sql.Identifier(x) for x in roles)))


def stage_operator(conn):
    roles = (AZURE, DURABLE, TMP_LOGIN, init.STABLE, "rp_app", "rp_definer")
    assert not conn.execute("SELECT 1 FROM pg_database WHERE datname=%s", (init.DB,)).fetchone()
    for role in roles:
        old = init.flags(conn, role)
        if old is not None:
            assert role in ("rp_app", "rp_definer") and old == (False,) * 6
            continue
        if role in (DURABLE, TMP_LOGIN):
            sql_role(conn, "CREATE ROLE {} LOGIN CREATEDB CREATEROLE PASSWORD 'local-fixture-only'", role)
        else:
            sql_role(conn, "CREATE ROLE {} NOLOGIN", role)
    for actor in (DURABLE, TMP_LOGIN):
        sql_role(conn, "GRANT {} TO {}", AZURE, actor)
    for base in ("rp_app", "rp_definer"):
        sql_role(conn, "GRANT {} TO {} WITH ADMIN true, INHERIT false, SET false", base, DURABLE)
    sql_role(conn, "GRANT {} TO {} WITH ADMIN false, INHERIT false, SET true", init.STABLE, TMP_LOGIN)


def test_guarded_initializer_rejects_temp_dependent_grants_and_survives_admin_removal(monkeypatch):
    fields = fixture_fields()
    # The CI fixture itself is disposable; create the exact preview DB name only on its known loopback DSN.
    scope = init.parse_scope(
        {
            **BASIC,
            "AGENT_PREVIEW_INIT_DURABLE_OPERATOR_ROLE": DURABLE,
            "AGENT_PREVIEW_INIT_DURABLE_OPERATOR_OBJECT_ID": OP_OID,
        },
        digest(DURABLE, OP_OID),
    )
    mapped = {
        TMP_LOGIN: [("service", scope.bootstrap_object, scope.tenant, 0, 1)],
        DURABLE: [("user", scope.durable_operator_object, scope.tenant, 0, 1)],
    }

    def mock_mapping(conn, member, oid):
        assert (member, oid) in {(init.API, scope.api_object), (init.JOBS, scope.jobs_object)}
        sql_role(conn, "CREATE ROLE {} LOGIN PASSWORD 'local-fixture-only'", member)
        mapped[member] = [("service", oid, scope.tenant, 0, 0)]

    monkeypatch.setattr(init, "principals", lambda _conn: mapped)
    monkeypatch.setattr(init, "create_runtime_principal", mock_mapping)
    with open_fixture(fields, database=FIXTURE) as admin:
        before = {r[0] for r in admin.execute("SELECT rolname FROM pg_roles").fetchall()}
        stage_operator(admin)
        try:

            def target():
                return open_fixture(fields, role=TMP_LOGIN)

            # Establish the exact PostgreSQL anti-pattern: an otherwise correct edge whose
            # grantor is the temporary CREATEROLE login. It must fail before any mutation.
            for base in ("rp_app", "rp_definer"):
                sql_role(admin, "GRANT {} TO {} WITH ADMIN true, INHERIT false, SET false", base, TMP_LOGIN)
            with open_fixture(fields, database=FIXTURE, role=TMP_LOGIN) as control:
                for base in ("rp_app", "rp_definer"):
                    sql_role(control, "GRANT {} TO {} WITH ADMIN true, INHERIT false, SET false", base, init.STABLE)
                with pytest.raises(init.InitError, match="unverified or temporary grantor"):
                    init.initialize(control, target, scope, apply=True)
                assert init.db_state(control) == "absent" and init.flags(control, init.API) is None
            for base in ("rp_app", "rp_definer"):
                sql_role(admin, "REVOKE {} FROM {} CASCADE", base, TMP_LOGIN)
            with open_fixture(fields, database=FIXTURE, role=DURABLE) as op:
                for base in ("rp_app", "rp_definer"):
                    sql_role(op, "GRANT {} TO {} WITH ADMIN true, INHERIT false, SET false", base, init.STABLE)
            with open_fixture(fields, database=FIXTURE, role=TMP_LOGIN) as control:
                assert init.initialize(control, target, scope, apply=False) == "absent"
                assert init.initialize(control, target, scope, apply=True) == "complete"
                assert init.initialize(control, target, scope, apply=True) == "complete"
            with open_fixture(fields, role=TMP_LOGIN) as migration:
                assert init.migration.apply_as_owner(migration)
            # Operator revocation is deliberately separate from the initializer.
            with open_fixture(fields) as owner:
                sql_role(owner, "REVOKE CONNECT ON DATABASE {} FROM {}", init.DB, TMP_LOGIN)
                assert init.grants_to(owner, init.API) == {("rp_app", init.STABLE, False, True, False)}
                assert init.grants_to(owner, init.JOBS) == {("rp_app", init.STABLE, False, True, False)}
            sql_role(admin, "DROP ROLE {}", TMP_LOGIN)
            for role in (init.API, init.JOBS):
                with open_fixture(fields, role=role) as runtime:
                    assert runtime.execute("SELECT count(*) FROM biz.risks").fetchone()[0] == 0
                    assert runtime.execute("SELECT current_user").fetchone()[0] == role
                    assert not runtime.execute(
                        "SELECT has_database_privilege(current_user,current_database(),'CREATE')"
                    ).fetchone()[0]
                    assert init.grants_to(runtime, role) == {("rp_app", init.STABLE, False, True, False)}
                    assert init.grants_to(runtime, init.OWNER) == {("rp_definer", init.STABLE, False, True, True)}
            assert init.flags(admin, TMP_LOGIN) is None
            with pytest.raises(psycopg.OperationalError, match=(
                r'role "riskpredict-preview-bootstrap-mi" does not exist|'
                r'password authentication failed for user "riskpredict-preview-bootstrap-mi"'
            )):
                open_fixture(fields, role=TMP_LOGIN)
        finally:
            if admin.execute("SELECT 1 FROM pg_database WHERE datname=%s", (init.DB,)).fetchone():
                sql_role(admin, "DROP DATABASE {}", init.DB)
            for role in (
                init.API,
                init.JOBS,
                TMP_LOGIN,
                init.OWNER,
                init.STABLE,
                DURABLE,
                "rp_app",
                "rp_definer",
                "rp_feeds",
                AZURE,
            ):
                if role not in before and init.flags(admin, role) is not None:
                    sql_role(admin, "DROP ROLE {}", role)
