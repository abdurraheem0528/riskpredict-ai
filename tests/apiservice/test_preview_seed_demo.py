"""Demo seed uses real RLS/auth with disposable test accounts only, no provider or mail."""
import secrets

import pytest

from api.auth import hash_password
from api import preview_seed_demo as demo
from apiservice_fixtures import *
from apiservice_helpers import hdr


@pytest.mark.parametrize("override", [
    {"AGENT_PREVIEW_DEMO_SETUP": ""},
    {"AGENT_PREVIEW_DB_MODE": "legacy"},
    {"AGENT_PREVIEW_DB_HOST": "production.invalid"},
    {"AGENT_PREVIEW_DB_NAME": "some_other_preview"},
    {"AGENT_PREVIEW_DB_USER": demo.BOOTSTRAP_ROLE},
    {"DATABASE_URL_APP": ""},
    {"AGENT_PREVIEW_DEMO_PASSWORD": ""},
    {"JWT_SIGNING_KEY": ""},
    {"PGSERVICE": ""},
])
def test_seed_rejects_wrong_target_and_any_legacy_secret(override):
    values = {
        "AGENT_PREVIEW_DEMO_SETUP": demo.MARKER,
        "AGENT_PREVIEW_DB_MODE": "managed_identity",
        "AGENT_PREVIEW_DB_HOST": demo.PREVIEW_HOST,
        "AGENT_PREVIEW_DB_NAME": demo.DATABASE,
        "AGENT_PREVIEW_DB_USER": demo.PREVIEW_ROLES["api"],
    }
    demo.confirm_config(values)
    with pytest.raises((demo.SeedError, ValueError)):
        demo.confirm_config(values | override)


def test_seed_never_uses_echo_or_creates_session_before_normal_sign_in(client, owner_db, monkeypatch):
    from api.routes import auth

    with pytest.raises(demo.SeedError, match="private interactive console"):
        with monkeypatch.context() as m:
            m.setattr(demo.sys.stdin, "isatty", lambda: False)
            m.setattr(demo.getpass, "getpass", lambda *_: pytest.fail("password must not be requested"))
            demo.read_private_password_hash()

    def no_delivery(*_args, **_kwargs):
        pytest.fail("No account verification or login mail may be sent during seed")

    monkeypatch.setattr(auth, "send_account_code", no_delivery)
    # Random per-test only. Never print, use external SMTP, or seed a known app password.
    password = secrets.token_urlsafe(24)
    with client.rp.db.tx() as conn:
        with pytest.raises(demo.SeedError, match="elevated role or an unverified private connection"):
            demo.verify_runtime(conn)
    with client.rp.db.tx() as conn:
        assert demo.seed_demo(conn, lambda: hash_password(password))
    with client.rp.db.tx() as conn:
        assert not demo.seed_demo(conn, lambda: pytest.fail("a repeat must not rehash or reset the password"))
    row = owner_db.execute(
        "SELECT last_sign_in_at, password_hash FROM biz.users WHERE id=%s", (demo.USER_ID,)
    ).fetchone()
    assert row["last_sign_in_at"] is None and row["password_hash"].startswith("$argon2id$") and password not in row["password_hash"]
    assert owner_db.execute("SELECT count(*) n FROM biz.sessions").fetchone()["n"] == 0
    assert owner_db.execute("SELECT count(*) n FROM biz.signup_codes").fetchone()["n"] == 0
    res = client.post("/v1/auth/sign-in", json={"email":demo.EMAIL,"password":password})
    assert res.status_code == 200
    access = res.json()
    me = client.get("/v1/me", headers=hdr(access))
    assert me.status_code == 200
    assert me.json()["user"]["email"] == demo.EMAIL
    member = me.json()["memberships"]
    assert len(member) == 1 and member[0]["workspace"]["id"] == str(demo.WORKSPACE_ID) and member[0]["role"] == "owner"
    assert owner_db.execute("SELECT count(*) n FROM biz.sessions").fetchone()["n"] == 1


def test_terminal_echo_fallback_is_a_hard_stop(monkeypatch):
    import warnings

    monkeypatch.setattr(demo.sys.stdin, "isatty", lambda: True)
    monkeypatch.setattr(demo.sys.stderr, "isatty", lambda: True)
    monkeypatch.setattr(demo, "hash_password", lambda *_: pytest.fail("echo fallback must never yield a password"))

    def echo_warning(_):
        warnings.warn("fallback", demo.getpass.GetPassWarning)
        pytest.fail("raising the warning must stop before fallback reads")

    monkeypatch.setattr(demo.getpass, "getpass", echo_warning)
    with pytest.raises(demo.SeedError, match="non-echo console"):
        demo.read_private_password_hash()
