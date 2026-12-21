"""Real transaction/ACL test; only the disposable ci-agent-preview Postgres service is accepted."""

import hashlib
import os
from pathlib import Path
from shutil import copyfile
from tempfile import TemporaryDirectory

import psycopg
import pytest
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict

from api.preview_bootstrap import DATABASE, MANIFEST, OWNER, ROLE, SQL, BootstrapError, apply_as_owner, verified_schema

FIXTURE = "risk_agent_test"
OPERATOR = "synthetic"
WORKLOADS = ("local-preview-api", "local-preview-jobs")
BASE_ROLES = ("rp_app", "rp_feeds", "rp_definer")
USER_FLAGS = sql.SQL("NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS")
REVIEWED_MANIFEST = "785814038eecdf5f48f6ebb56c9aaa38823990252f5f23e0a86d6160069fbbc1"


def fixture_fields():
    dsn = os.environ.get("TEST_DATABASE_URL")
    if not dsn or any(key in os.environ for key in ("PGSERVICE", "PGSERVICEFILE", "PGOPTIONS")):
        pytest.skip("Dedicated preview fixture not enabled.")
    fields = conninfo_to_dict(dsn)
    if (
        set(fields) - {"host", "port", "user", "password", "dbname"}
        or fields.get("host") != "127.0.0.1"
        or fields.get("user") != OPERATOR
        or fields.get("password") != "local-fixture-only"
        or fields.get("dbname") != FIXTURE
    ):
        pytest.skip("Only the dedicated CI synthetic loopback fixture is accepted.")
    return fields


def open_fixture(fields, *, database=DATABASE, role=OPERATOR):
    return psycopg.connect(
        host="127.0.0.1",
        hostaddr="127.0.0.1",
        port=fields.get("port", "5432"),
        dbname=database,
        user=role,
        password=fields["password"],
        autocommit=True,
        connect_timeout=4,
        sslmode="disable",
        passfile=os.devnull,
        gssencmode="disable",
        options="-c lock_timeout=3000 -c statement_timeout=25000",
    )


def prepare(c, created_roles):
    c.execute(sql.SQL("REVOKE ALL ON DATABASE {} FROM PUBLIC").format(sql.Identifier(DATABASE)))
    for role in (*BASE_ROLES, OWNER, ROLE, *WORKLOADS):
        existing = c.execute(
            """SELECT NOT (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)
                 FROM pg_roles WHERE rolname=%s""",
            (role,),
        ).fetchone()
        if existing:
            assert role in BASE_ROLES and existing[0], "Unexpected test role collision."
            continue
        can_login = role in (ROLE, *WORKLOADS)
        permission = sql.SQL("LOGIN PASSWORD 'local-fixture-only'") if can_login else sql.SQL("NOLOGIN")
        c.execute(sql.SQL("CREATE ROLE {} {} {}").format(sql.Identifier(role), permission, USER_FLAGS))
        created_roles.append(role)
        if can_login:
            c.execute(
                sql.SQL("GRANT CONNECT ON DATABASE {} TO {}").format(sql.Identifier(DATABASE), sql.Identifier(role))
            )
    c.execute(sql.SQL("GRANT CREATE ON DATABASE {} TO {}").format(sql.Identifier(DATABASE), sql.Identifier(OWNER)))
    c.execute(
        sql.SQL("GRANT {} TO {} WITH INHERIT FALSE, SET TRUE").format(sql.Identifier(OWNER), sql.Identifier(ROLE))
    )
    c.execute(sql.SQL("GRANT rp_definer TO {} WITH INHERIT TRUE, SET TRUE").format(sql.Identifier(OWNER)))
    for role in WORKLOADS:
        c.execute(sql.SQL("GRANT rp_app TO {} WITH INHERIT TRUE, SET FALSE").format(sql.Identifier(role)))


def assert_pristine(c):
    assert c.execute("SELECT to_regnamespace('biz'),to_regnamespace('feeds')").fetchone() == (None, None)
    assert c.execute("SELECT count(*) FROM pg_default_acl").fetchone()[0] == 0


def synthetic_failure(fields, code, text):
    with TemporaryDirectory(prefix="agent-bootstrap-fixture-") as where:
        target = Path(where)
        for p in SQL.glob("*.sql"):
            copyfile(p, target / p.name)
        (target / "1005_synthetic_injected_failure.sql").write_text(text, encoding="utf-8")
        with open_fixture(fields, role=ROLE) as runner:
            error = BootstrapError if code is None else psycopg.Error
            with pytest.raises(error) as exc:
                apply_as_owner(runner, target)
            if code is None:
                assert "ownership/ACL" in str(exc.value)
            else:
                assert exc.value.sqlstate == code
            assert runner.execute("SELECT current_user,session_user").fetchone() == (ROLE, ROLE)
        with open_fixture(fields) as owner:
            assert_pristine(owner)


def assert_grants(c):
    security_functions = c.execute(
        """SELECT p.proname,r.rolname,
        has_function_privilege('rp_app',p.oid,'EXECUTE'),
        has_function_privilege('rp_feeds',p.oid,'EXECUTE'),
        NOT EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
                   WHERE a.grantee=0 AND a.privilege_type='EXECUTE'),
        'search_path=pg_catalog, pg_temp'=ANY(p.proconfig)
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner
      WHERE n.nspname='biz' AND p.prosecdef ORDER BY p.proname"""
    ).fetchall()
    assert len(security_functions) >= 12
    assert all(row[1:] == ("rp_definer", True, False, True, True) for row in security_functions), security_functions
    residue = c.execute(
        """SELECT count(*) FROM pg_shdepend WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database())
              AND refobjid=to_regrole(%s)::oid""",
        (ROLE,),
    ).fetchone()[0]
    assert residue == 0
    for role in WORKLOADS:
        permissions = c.execute(
            """SELECT pg_has_role(%s,'rp_app','USAGE'),pg_has_role(%s,%s,'MEMBER'),
               pg_has_role(%s,'rp_definer','MEMBER'),pg_has_role(%s,'rp_feeds','MEMBER'),
               has_database_privilege(%s,current_database(),'CREATE')""",
            (role, role, OWNER, role, role, role),
        ).fetchone()
        assert permissions == (True, False, False, False, False), (role, permissions)


def test_preview_role_rollback_no_public_definer_and_ephemeral_login_cleanup():
    fields = fixture_fields()
    assert hashlib.sha256(MANIFEST.read_bytes()).hexdigest() == REVIEWED_MANIFEST
    migration_count = verified_schema(MANIFEST, SQL, REVIEWED_MANIFEST)
    created_roles = []
    with open_fixture(fields, database=FIXTURE) as operator:
        current = operator.execute("SELECT current_database(),current_user").fetchone()
        assert current == (FIXTURE, OPERATOR)
        assert operator.execute("SELECT 1 FROM pg_database WHERE datname=%s", (DATABASE,)).fetchone() is None
        assert not operator.execute(
            "SELECT 1 FROM pg_roles WHERE rolname=ANY(%s::name[])", ([OWNER, ROLE, *WORKLOADS],)
        ).fetchone()
        operator.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(DATABASE)))
        try:
            prepare(operator, created_roles)
            synthetic_failure(fields, "22012", "CREATE TABLE biz.synthetic_late_fail (n int); SELECT 1/0;")
            synthetic_failure(
                fields, None, sql.SQL("GRANT SELECT ON biz.risks TO {}").format(sql.Identifier(ROLE)).as_string(None)
            )
            with open_fixture(fields, role=ROLE) as runner:
                outcome = apply_as_owner(runner)
                assert len(outcome) == migration_count and outcome[-1] == "1004_agent_private"
                assert apply_as_owner(runner) == []
                assert runner.execute("SELECT current_user,session_user").fetchone() == (ROLE, ROLE)
            with open_fixture(fields) as c:
                assert_grants(c)
                c.execute(
                    sql.SQL("REVOKE CONNECT ON DATABASE {} FROM {}").format(
                        sql.Identifier(DATABASE), sql.Identifier(ROLE)
                    )
                )
                c.execute(sql.SQL("REVOKE {} FROM {}").format(sql.Identifier(OWNER), sql.Identifier(ROLE)))
                c.execute(sql.SQL("DROP ROLE {}").format(sql.Identifier(ROLE)))
                created_roles.remove(ROLE)
                assert c.execute("SELECT to_regrole(%s)", (ROLE,)).fetchone()[0] is None
                assert c.execute("SELECT count(*) FROM feeds.schema_migrations").fetchone()[0] == migration_count
            with open_fixture(fields, role=WORKLOADS[0]) as app:
                assert app.execute("SELECT count(*) FROM biz.risks").fetchone()[0] == 0
                assert app.execute("SELECT pg_has_role(current_user,'rp_definer','SET')").fetchone()[0] is False
        finally:
            operator.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(DATABASE)))
            for role in reversed(created_roles):
                operator.execute(sql.SQL("DROP ROLE {}").format(sql.Identifier(role)))
