"""Operator anchor is offline/synthetic only here; no Microsoft sign-in or target connection runs."""

import base64
import io
import json
import sys
from types import SimpleNamespace

import pytest
from psycopg import sql
from test_bootstrap_ownership import FIXTURE, fixture_fields, open_fixture
from test_preview_initialize import BASIC, DURABLE, OP_OID, digest

from api import preview_anchor as anchor

ENV = {k: v for k, v in BASIC.items() if k != "AGENT_PREVIEW_INITIALIZE"} | {
    "AGENT_PREVIEW_INIT_DURABLE_OPERATOR_ROLE": DURABLE,
    "AGENT_PREVIEW_INIT_DURABLE_OPERATOR_OBJECT_ID": OP_OID,
    "AGENT_PREVIEW_ANCHOR": anchor.MARKER,
    "AGENT_PREVIEW_ANCHOR_TTY": anchor.TTY_MARKER,
}
REVIEWED = digest(DURABLE, OP_OID)


class Terminal(io.StringIO):
    def isatty(self):
        return True


def fake_token(claims):
    def b64(payload):
        return base64.urlsafe_b64encode(json.dumps(payload).encode()).rstrip(b"=").decode()

    # This fixture is unsigned for claim-parser tests. Azure itself must verify a real signature.
    return b64({"alg": "RS256", "kid": "fixture-only"}) + "." + b64(claims) + ".ZmFrZQ"


def standard_claims(scope):
    return {
        "iss": f"https://sts.windows.net/{scope.tenant}/",
        "tid": scope.tenant,
        "oid": scope.durable_operator_object,
        "aud": anchor.init.AUD,
        "appid": anchor.CLIENT,
        "scp": "user_impersonation",
        "exp": 3000,
    }


def test_exact_scope_requires_separate_authorization_and_human_subject():
    assert anchor.scope_from_env(ENV, REVIEWED).durable_operator_object == OP_OID
    for changed in (
        {"AGENT_PREVIEW_ANCHOR_TTY": ""},
        {"AGENT_PREVIEW_ANCHOR": "later"},
        {"AGENT_PREVIEW_INITIALIZE": anchor.init.MARKER},
        {"AGENT_PREVIEW_ANCHOR_DEBUG": "1"},
        {"AGENT_PREVIEW_INIT_DURABLE_OPERATOR_ROLE": "someone-else"},
    ):
        with pytest.raises((anchor.AnchorError, anchor.init.InitError)):
            anchor.scope_from_env({**ENV, **changed}, REVIEWED)


def test_human_claim_parser_rejects_other_identity_and_application_tokens():
    scope = anchor.scope_from_env(ENV, REVIEWED)
    claims = standard_claims(scope)
    anchor.require_human_claims(fake_token(claims), scope, now=2000)
    for changed in (
        {"oid": scope.bootstrap_object},
        {"tid": scope.api_client},
        {"azp": scope.jobs_client},
        {"idtyp": "app"},
        {"scp": ""},
        {"exp": 2030},
        {"iss": "https://other.invalid"},
    ):
        with pytest.raises(anchor.AnchorError):
            anchor.require_human_claims(fake_token({**claims, **changed}), scope, now=2000)


def test_device_prompt_writes_only_mock_interactive_terminal_and_rejects_non_microsoft(capsys):
    tty = Terminal()
    anchor.approved_code_prompt(tty, "https://microsoft.com/devicelogin", "Z123Q456", None)
    assert "Z123Q456" in tty.getvalue()
    assert capsys.readouterr().out == "" and capsys.readouterr().err == ""
    with pytest.raises(anchor.AnchorError):
        anchor.approved_code_prompt(tty, "https://microsoft.com.other.invalid/devicelogin", "Z123Q456", None)
    with pytest.raises(anchor.AnchorError):
        anchor.approved_code_prompt(io.StringIO(), "https://microsoft.com/devicelogin", "Z123Q456", None)


def test_unattended_process_refuses_before_sdk_or_db(monkeypatch, capsys):
    monkeypatch.setattr(anchor.os, "environ", ENV)
    monkeypatch.setattr(anchor.init.migration, "verified_schema", lambda *_: 24)
    monkeypatch.setattr(anchor, "open", lambda *_args, **_kwargs: io.StringIO(), raising=False)
    monkeypatch.setattr(anchor.psycopg, "connect", lambda *_args, **_kwargs: pytest.fail("no DB"))
    monkeypatch.setitem(
        sys.modules, "azure.identity", SimpleNamespace(DeviceCodeCredential=lambda **_: pytest.fail("no SDK"))
    )
    assert anchor.main(["--prepare-approved-anchors", "--scope-sha256", REVIEWED, "--manifest-sha256", "0" * 64]) == 2
    assert "TTY" in capsys.readouterr().err


def test_check_only_never_opens_tty_resolves_dns_or_gets_credentials(monkeypatch, capsys):
    monkeypatch.setattr(anchor.os, "environ", ENV)
    monkeypatch.setattr(anchor.init.migration, "verified_schema", lambda *_: 24)
    monkeypatch.setattr(anchor, "open", lambda *_args, **_kwargs: pytest.fail("no TTY"), raising=False)
    monkeypatch.setattr(anchor.init.binding, "_private_hostaddr", lambda *_: pytest.fail("no DNS"))
    monkeypatch.setattr(anchor.psycopg, "connect", lambda *_args, **_kwargs: pytest.fail("no DB"))
    monkeypatch.setitem(
        sys.modules, "azure.identity", SimpleNamespace(DeviceCodeCredential=lambda **_: pytest.fail("no SDK"))
    )
    assert anchor.main(["--check-only", "--scope-sha256", REVIEWED, "--manifest-sha256", "0" * 64]) == 0
    assert "offline" in capsys.readouterr().out


def ident(conn, q, *parts):
    return conn.execute(sql.SQL(q).format(*(sql.Identifier(name) for name in parts)))


def test_real_role_creator_anchor_and_rollback_on_late_fault(monkeypatch):
    fields = fixture_fields()
    scope = anchor.scope_from_env(ENV, REVIEWED)
    # APIs may already have used cluster-wide names. Use unique fixture substitutes
    # only for group constants when needed; production CLI cannot override any role.
    with open_fixture(fields, database=FIXTURE) as admin:
        assert not admin.execute("SELECT 1 FROM pg_database WHERE datname=%s", (anchor.init.DB,)).fetchone()
        if any(anchor.init.flags(admin, r) is not None for r in (anchor.APP_GROUP, anchor.DEFINER_GROUP)):
            monkeypatch.setattr(anchor, "APP_GROUP", "local_anchor_fixture_app")
            monkeypatch.setattr(anchor, "DEFINER_GROUP", "local_anchor_fixture_definer")
            monkeypatch.setattr(
                anchor, "NOLOGIN", (anchor.init.OWNER, anchor.APP_GROUP, anchor.DEFINER_GROUP, anchor.init.STABLE)
            )
        assert all(anchor.init.flags(admin, role) is None for role in (DURABLE, anchor.init.TEMP, *anchor.NOLOGIN))
        for role in (DURABLE, anchor.init.TEMP):
            ident(admin, "CREATE ROLE {} LOGIN CREATEROLE PASSWORD 'local-fixture-only'", role)

        def fake_human(conn, actual_scope):
            assert actual_scope == scope
            assert conn.execute("SELECT current_user").fetchone()[0] == DURABLE
            return {}

        try:
            with open_fixture(fields, database=FIXTURE, role=DURABLE) as operator:
                assert anchor.prepare(operator, scope, apply=False, session_guard=fake_human) == (4, 5)
                with pytest.raises(anchor.AnchorError, match="preflight changed"):
                    anchor.prepare(operator, scope, apply=True, approved=(0, 0), session_guard=fake_human)
                original = anchor.checked_edges
                checks = 0

                def fail_late(conn, actor):
                    nonlocal checks
                    checks += 1
                    if checks == 2:
                        assert anchor.init.flags(conn, anchor.init.OWNER) is not None
                        raise anchor.AnchorError("synthetic postcondition failure")
                    return original(conn, actor)

                with monkeypatch.context() as scoped:
                    scoped.setattr(anchor, "checked_edges", fail_late)
                    with pytest.raises(anchor.AnchorError, match="synthetic postcondition failure"):
                        anchor.prepare(operator, scope, apply=True, session_guard=fake_human)
                assert all(anchor.init.flags(operator, r) is None for r in anchor.NOLOGIN)
                assert anchor.prepare(operator, scope, apply=True, session_guard=fake_human) == (4, 5)
                assert anchor.prepare(operator, scope, apply=True, session_guard=fake_human) == (0, 0)
                for role in anchor.NOLOGIN:
                    assert anchor.admin_from_system(operator, DURABLE, role)
                assert operator.execute("SELECT pg_has_role(current_user,%s,'SET')", (anchor.init.OWNER,)).fetchone()[0]
            ident(admin, "DROP ROLE {}", anchor.init.TEMP)
            assert anchor.init.grants_to(admin, anchor.init.STABLE) == {
                (anchor.APP_GROUP, DURABLE, True, False, False),
                (anchor.DEFINER_GROUP, DURABLE, True, False, False),
            }
            assert anchor.init.db_state(admin) == "absent"
        finally:
            for role in (
                anchor.init.TEMP,
                anchor.init.STABLE,
                anchor.init.OWNER,
                anchor.APP_GROUP,
                anchor.DEFINER_GROUP,
                DURABLE,
            ):
                if anchor.init.flags(admin, role) is not None:
                    ident(admin, "DROP ROLE {}", role)
