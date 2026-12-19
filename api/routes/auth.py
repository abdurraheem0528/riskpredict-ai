"""Sign-up, sign-in, refresh, sign-out, password reset, MFA, /v1/me and /v1/auth/profile."""

from __future__ import annotations

import hashlib
import hmac
import os
import re
import uuid
from datetime import timedelta
from email.errors import MessageError
from email.headerregistry import Address
from typing import Literal

import psycopg
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import APIRouter, BackgroundTasks, Request, Response
from pydantic import BaseModel, Field, field_validator

from api import auth
from api.account_mail import require_sender, send_account_code
from api.context import StateDep, UserCtx, audit, client_ip
from api.core import serialize as ser
from api.core.db import set_user, set_workspace
from api.core.errors import Problem, bad_request, conflict, invalid, unauthenticated

router = APIRouter(tags=["auth"])

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
LOCK_AFTER = 10
LOCK_FOR = timedelta(minutes=15)
RESET_CODE_TTL = timedelta(minutes=15)

PortalRole = Literal["risk_manager", "compliance_officer", "executive", "system_admin", "analyst"]


def _email(v: str) -> str:
    v = v.strip()
    if not EMAIL_RE.match(v) or len(v) > 254:
        raise ValueError("not a valid email address")
    return v


def _signup_email(v: str) -> str:
    v = _email(v)
    try:
        addr = Address(addr_spec=v)
    except (ValueError, MessageError, IndexError) as exc:
        raise ValueError("enter a single email address") from exc
    if not v.isascii() or addr.addr_spec != v:
        raise ValueError("enter a single email address")
    return v


class SignUp(BaseModel):
    email: str
    verification_code: str = Field(pattern=r"^[0-9]{6}$")
    password: str = Field(min_length=12, max_length=128)
    display_name: str | None = Field(default=None, max_length=120)
    workspace_name: str = Field(min_length=1, max_length=120)
    portal_role: PortalRole = "risk_manager"

    _e = field_validator("email")(lambda cls, v: _signup_email(v))


class SignIn(BaseModel):
    email: str = Field(max_length=254)
    password: str = Field(max_length=128)
    mfa_code: str | None = Field(default=None, max_length=32)


class RefreshBody(BaseModel):
    refresh_token: str = Field(min_length=1, max_length=200)


class SignOutBody(RefreshBody):
    everywhere: bool = False


class MePatch(BaseModel):
    display_name: str | None = Field(default=None, max_length=120)
    current_password: str | None = Field(default=None, max_length=128)
    new_password: str | None = Field(default=None, min_length=12, max_length=128)


class SignupEmailBody(BaseModel):
    email: str = Field(max_length=254)
    _e = field_validator("email")(lambda cls, v: _signup_email(v))


class EmailBody(BaseModel):
    email: str = Field(max_length=254)
    _e = field_validator("email")(lambda cls, v: _email(v))


class ResetPasswordBody(BaseModel):
    email: str = Field(max_length=254)
    code: str = Field(min_length=1, max_length=16)
    new_password: str = Field(min_length=12, max_length=128)


class MfaCodeBody(BaseModel):
    code: str = Field(min_length=1, max_length=16)
    issue_recovery_codes: bool = False


class MfaDisableBody(BaseModel):
    code: str | None = Field(default=None, max_length=16)
    password: str | None = Field(default=None, max_length=128)


def _mfa_keys(st) -> list[bytes]:
    """Derive AES-256-GCM keys from TOKEN_ENCRYPTION_KEYS, falling back to JWT_SIGNING_KEY."""
    keys: list[bytes] = []
    for _, raw in st.settings.token_keys:
        keys.append(hmac.new(raw, b"riskpredict:mfa:v1", hashlib.sha256).digest())
    if st.settings.jwt_signing_key:
        keys.append(hmac.new(st.settings.jwt_signing_key, b"riskpredict:mfa:v1", hashlib.sha256).digest())
    if not keys:
        raise Problem(503, "internal", "the API has no encryption key configured")
    return keys


def _mfa_aad(user_id: uuid.UUID) -> bytes:
    return f"riskpredict:mfa:{user_id}".encode()


def _encrypt_mfa_secret(st, user_id: uuid.UUID, secret: str) -> bytes:
    key = _mfa_keys(st)[0]
    nonce = os.urandom(12)
    ct = AESGCM(key).encrypt(nonce, secret.encode("ascii"), _mfa_aad(user_id))
    return nonce + ct


def _decrypt_mfa_secret(st, user_id: uuid.UUID, blob: bytes) -> str:
    raw = bytes(blob)
    if len(raw) < 12 + 16:
        raise Problem(500, "internal", "stored MFA secret is malformed")
    nonce, ct = raw[:12], raw[12:]
    aad = _mfa_aad(user_id)
    for key in _mfa_keys(st):
        try:
            return AESGCM(key).decrypt(nonce, ct, aad).decode("ascii")
        except InvalidTag:
            continue
    raise Problem(500, "internal", "stored MFA secret could not be decrypted")


def _tokens(st, user_id: uuid.UUID, session_id: uuid.UUID, refresh: str, refresh_expires) -> dict:
    now = auth.utcnow()
    access, access_exp = auth.issue_access(st.settings.jwt_signing_key, user_id, session_id, now)
    return {
        "token_type": "Bearer",
        "access_token": access,
        "access_token_expires_at": ser.ts(access_exp),
        "refresh_token": refresh,
        "refresh_token_expires_at": ser.ts(refresh_expires),
    }


def _new_session(conn: psycopg.Connection, user_id, family_id, user_agent: str | None) -> tuple[uuid.UUID, str, object]:
    sid = uuid.uuid4()
    token, digest = auth.new_refresh_token()
    expires = (auth.utcnow() + auth.REFRESH_TTL).replace(microsecond=0)
    conn.execute(
        "INSERT INTO biz.sessions (id, user_id, family_id, refresh_token_hash, expires_at, user_agent)"
        " VALUES (%s, %s, %s, %s, %s, %s)",
        (sid, user_id, family_id, digest, expires, (user_agent or "")[:400] or None),
    )
    return sid, token, expires


def _require_key(st) -> None:
    if not st.settings.jwt_signing_key:
        raise Problem(503, "internal", "the API has no JWT signing key configured")


def _signup_proof(st, email: str, code: str) -> tuple[bytes, bytes]:
    # Keep both the mailbox and its low-entropy code opaque in storage.
    mailbox = st.limiter.key_hash("signup-mailbox:" + email.lower())
    digest = st.limiter.key_hash(f"signup-code:{email.lower()}:{code}")
    return mailbox, digest


def _check_available(conn, email: str) -> None:
    if conn.execute("SELECT 1 FROM biz.auth_user_by_email(%s)", (email,)).fetchone():
        raise conflict("an account with this email already exists", code="email_taken")


@router.post("/v1/auth/sign-up/code", status_code=204)
def request_signup_code(body: SignupEmailBody, request: Request, st: StateDep) -> Response:
    _require_key(st)
    email = body.email
    st.limiter.hit(f"signup-send-ip:{client_ip(request)}", 12, 3600)
    st.limiter.hit(f"signup-send:{email.lower()}", 5, 3600)
    st.limiter.hit(f"signup-cooldown:{email.lower()}", 1, 60)
    require_sender()
    code, _ = auth.new_reset_code()
    with st.db.tx() as conn:
        _check_available(conn, email)
        conn.execute("SELECT biz.auth_issue_signup_code(%s, %s)", _signup_proof(st, email, code))
    send_account_code(email, code, "signup")
    return Response(status_code=204)


@router.post("/v1/auth/sign-up", status_code=201)
def sign_up(body: SignUp, request: Request, st: StateDep) -> dict:
    _require_key(st)
    st.limiter.hit(f"signup:{client_ip(request)}", 10, 3600)
    with st.db.tx() as conn:
        _check_available(conn, body.email)
        verified = conn.execute(
            "SELECT biz.auth_consume_signup_code(%s, %s) AS ok",
            _signup_proof(st, body.email, body.verification_code),
        ).fetchone()["ok"]
    # Raise outside the transaction so failed attempts count across instances.
    if not verified:
        raise bad_request("That code is incorrect or expired. Check your latest email or request a new code.")
    password_hash = auth.hash_password(body.password)
    uid, ws, family = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    try:
        with st.db.tx() as conn:
            set_user(conn, uid)
            urow = conn.execute(
                "INSERT INTO biz.users (id, email, password_hash, display_name, last_sign_in_at)"
                " VALUES (%s, %s, %s, %s, now()) RETURNING *",
                (uid, body.email, password_hash, body.display_name),
            ).fetchone()
            sid, token, expires = _new_session(conn, uid, family, request.headers.get("user-agent"))
            set_workspace(conn, ws)
            conn.execute("INSERT INTO biz.workspaces (id, name) VALUES (%s, %s)", (ws, body.workspace_name.strip()))
            conn.execute(
                "INSERT INTO biz.memberships (workspace_id, user_id, role, portal_role) VALUES (%s, %s, 'owner', %s)",
                (ws, uid, body.portal_role),
            )
            audit(conn, ws, uid, "workspace.created", "workspace", str(ws))
    except psycopg.errors.UniqueViolation:
        raise conflict("an account with this email already exists", code="email_taken") from None
    return {**_tokens(st, uid, sid, token, expires), "user": ser.user(urow), "workspace_id": str(ws)}


@router.post("/v1/auth/sign-in")
def sign_in(body: SignIn, request: Request, st: StateDep) -> dict:
    _require_key(st)
    email = body.email.strip()
    st.limiter.hit(f"signin-ip:{client_ip(request)}", 20, 60)
    st.limiter.hit(f"signin-acct:{email.lower()}", 10, 60)
    with st.db.tx() as conn:
        found = conn.execute("SELECT * FROM biz.auth_user_by_email(%s)", (email,)).fetchone()
    now = auth.utcnow()
    if found is None:
        auth.verify_password(None, body.password)  # same work as a real check
        raise unauthenticated("wrong email or password", code="invalid_credentials")
    if found["locked_until"] and found["locked_until"] > now:
        raise unauthenticated("too many failed sign-ins; try again in 15 minutes", code="account_locked")
    ok = auth.verify_password(found["password_hash"], body.password) and not found["disabled"]
    uid = found["user_id"]
    with st.db.tx() as conn:
        set_user(conn, uid)
        if not ok:
            conn.execute(
                "UPDATE biz.users SET"
                " failed_sign_in_count = CASE WHEN failed_sign_in_count + 1 >= %(n)s THEN 0 ELSE failed_sign_in_count + 1 END,"
                " locked_until = CASE WHEN failed_sign_in_count + 1 >= %(n)s THEN now() + %(lock)s ELSE locked_until END,"
                " updated_at = now() WHERE id = %(uid)s",
                {"n": LOCK_AFTER, "lock": LOCK_FOR, "uid": uid},
            )
        else:
            # The primary credential has already been verified. Recovery consumption and
            # session creation share a transaction, so a code can authorize at most one session.
            conn.execute("SELECT id FROM biz.users WHERE id = %s FOR UPDATE", (uid,))
            mfa = conn.execute(
                "SELECT secret_enc, enabled FROM biz.mfa_settings WHERE user_id = %s FOR UPDATE", (uid,)
            ).fetchone()
            if mfa is not None and mfa["enabled"]:
                if not (body.mfa_code and body.mfa_code.strip()):
                    raise unauthenticated("multi-factor authentication code required", code="mfa_required")
                secret = _decrypt_mfa_secret(st, uid, mfa["secret_enc"])
                if not auth.verify_totp(secret, body.mfa_code):
                    digest = auth.recovery_digest(body.mfa_code)
                    used = None if digest is None else conn.execute(
                        "UPDATE biz.mfa_settings SET recovery_hashes = array_remove(recovery_hashes, %s::bytea),"
                        " updated_at = now() WHERE user_id = %s AND enabled"
                        " AND %s::bytea = ANY(recovery_hashes) RETURNING user_id",
                        (digest, uid, digest),
                    ).fetchone()
                    if used is None:
                        raise unauthenticated("invalid multi-factor authentication code", code="invalid_mfa_code")
            new_hash = auth.hash_password(body.password) if auth.needs_rehash(found["password_hash"]) else None
            urow = conn.execute(
                "UPDATE biz.users SET failed_sign_in_count = 0, locked_until = NULL, last_sign_in_at = now(),"
                " password_hash = coalesce(%s, password_hash), updated_at = now() WHERE id = %s RETURNING *",
                (new_hash, uid),
            ).fetchone()
            conn.execute("DELETE FROM biz.sessions WHERE user_id = %s AND expires_at < now()", (uid,))
            sid, token, expires = _new_session(conn, uid, uuid.uuid4(), request.headers.get("user-agent"))
            ws = conn.execute(
                "SELECT workspace_id FROM biz.memberships WHERE user_id = %s ORDER BY created_at DESC, workspace_id LIMIT 1",
                (uid,),
            ).fetchone()
    if not ok:
        raise unauthenticated("wrong email or password", code="invalid_credentials")
    return {
        **_tokens(st, uid, sid, token, expires),
        "user": ser.user(urow),
        "workspace_id": str(ws["workspace_id"]) if ws else None,
    }


@router.post("/v1/auth/refresh")
def refresh(body: RefreshBody, request: Request, st: StateDep) -> dict:
    _require_key(st)
    st.limiter.hit(f"refresh:{client_ip(request)}", 60, 60)
    digest = auth.crypto.sha256(body.refresh_token)
    outcome = "ok"
    with st.db.tx() as conn:
        row = conn.execute("SELECT * FROM biz.auth_session_by_refresh_hash(%s)", (digest,)).fetchone()
        if row is None:
            raise unauthenticated("unknown refresh token")
        uid = row["user_id"]
        set_user(conn, uid)
        if row["revoked_at"] is not None:
            raise unauthenticated("this session was signed out")
        if row["rotated_at"] is None and row["expires_at"] <= auth.utcnow():
            raise unauthenticated("the refresh token expired; sign in again", code="token_expired")
        rotated = None
        if row["rotated_at"] is None:
            rotated = conn.execute(
                "UPDATE biz.sessions SET rotated_at = now(), last_used_at = now()"
                " WHERE id = %s AND rotated_at IS NULL AND revoked_at IS NULL RETURNING id",
                (row["session_id"],),
            ).fetchone()
        if rotated is None:
            # Already rotated: someone replayed an old token. Revoke the family, commit, then refuse.
            conn.execute(
                "UPDATE biz.sessions SET revoked_at = now(), revoked_reason = 'reuse_detected'"
                " WHERE family_id = %s AND revoked_at IS NULL",
                (row["family_id"],),
            )
            outcome = "reused"
        else:
            disabled = conn.execute("SELECT disabled_at FROM biz.users WHERE id = %s", (uid,)).fetchone()
            if disabled is None or disabled["disabled_at"] is not None:
                raise unauthenticated("this account is disabled")
            sid, token, expires = _new_session(conn, uid, row["family_id"], request.headers.get("user-agent"))
            # Keep the family's rotated rows for a week, for reuse detection; then drop them.
            conn.execute(
                "DELETE FROM biz.sessions WHERE family_id = %s AND rotated_at < now() - interval '7 days'",
                (row["family_id"],),
            )
    if outcome == "reused":
        raise unauthenticated("this refresh token was already used; every device in this sign-in was signed out",
                              code="refresh_reused")  # fmt: skip
    return _tokens(st, uid, sid, token, expires)


@router.post("/v1/auth/sign-out", status_code=204)
def sign_out(body: SignOutBody, st: StateDep) -> Response:
    digest = auth.crypto.sha256(body.refresh_token)
    with st.db.tx() as conn:
        row = conn.execute("SELECT * FROM biz.auth_session_by_refresh_hash(%s)", (digest,)).fetchone()
        if row is not None:
            set_user(conn, row["user_id"])
            if body.everywhere:
                conn.execute(
                    "UPDATE biz.sessions SET revoked_at = now(), revoked_reason = 'sign_out'"
                    " WHERE user_id = %s AND revoked_at IS NULL",
                    (row["user_id"],),
                )
            else:
                conn.execute(
                    "UPDATE biz.sessions SET revoked_at = now(), revoked_reason = 'sign_out'"
                    " WHERE family_id = %s AND revoked_at IS NULL",
                    (row["family_id"],),
                )
    return Response(status_code=204)


def _me(conn, uid) -> dict:
    urow = conn.execute("SELECT * FROM biz.users WHERE id = %s", (uid,)).fetchone()
    rows = conn.execute(
        "SELECT w.*, m.role FROM biz.memberships m JOIN biz.workspaces w ON w.id = m.workspace_id"
        " WHERE m.user_id = %s ORDER BY w.created_at, w.id",
        (uid,),
    ).fetchall()
    return {"user": ser.user(urow), "memberships": [{"workspace": ser.workspace(r), "role": r["role"]} for r in rows]}


@router.get("/v1/me")
def get_me(ctx: UserCtx) -> dict:
    with ctx.user_tx() as conn:
        return _me(conn, ctx.user_id)


@router.patch("/v1/me")
def update_me(body: MePatch, ctx: UserCtx) -> dict:
    if body.new_password is not None and not body.current_password:
        raise invalid([{"field": "/current_password", "message": "required with new_password"}])
    new_hash = None
    if body.new_password is not None:
        with ctx.user_tx() as conn:
            cur = conn.execute("SELECT password_hash FROM biz.users WHERE id = %s", (ctx.user_id,)).fetchone()
        if not auth.verify_password(cur["password_hash"], body.current_password or ""):
            raise invalid([{"field": "/current_password", "message": "wrong password"}])
        new_hash = auth.hash_password(body.new_password)
    with ctx.user_tx() as conn:
        fields = body.model_fields_set
        if "display_name" in fields:
            conn.execute(
                "UPDATE biz.users SET display_name = %s, updated_at = now() WHERE id = %s",
                ((body.display_name or "").strip() or None, ctx.user_id),
            )
        if new_hash:
            conn.execute("UPDATE biz.users SET password_hash = %s, updated_at = now() WHERE id = %s", (new_hash, ctx.user_id))
            # Revoke every other sign-in (other families); keep this one.
            conn.execute(
                "UPDATE biz.sessions SET revoked_at = now(), revoked_reason = 'password_changed'"
                " WHERE user_id = %s AND revoked_at IS NULL"
                " AND family_id <> (SELECT family_id FROM biz.sessions WHERE id = %s)",
                (ctx.user_id, ctx.principal.session_id),
            )
        urow = conn.execute("SELECT * FROM biz.users WHERE id = %s", (ctx.user_id,)).fetchone()
    return ser.user(urow)


# --- profile, password reset & MFA ---------------------------------------------


@router.get("/v1/auth/profile")
def get_profile(ctx: UserCtx) -> dict:
    with ctx.user_tx() as conn:
        urow = conn.execute("SELECT * FROM biz.users WHERE id = %s", (ctx.user_id,)).fetchone()
        mfa_row = conn.execute("SELECT enabled FROM biz.mfa_settings WHERE user_id = %s", (ctx.user_id,)).fetchone()
        rows = conn.execute(
            "SELECT m.workspace_id, w.name AS workspace_name, m.role, m.portal_role"
            " FROM biz.memberships m JOIN biz.workspaces w ON w.id = m.workspace_id"
            " WHERE m.user_id = %s ORDER BY w.created_at, w.id",
            (ctx.user_id,),
        ).fetchall()
    return {
        "user": {
            "id": str(urow["id"]),
            "email": urow["email"],
            "display_name": urow["display_name"],
            "mfa_enabled": bool(mfa_row and mfa_row["enabled"]),
        },
        "memberships": [
            {
                "workspace_id": str(r["workspace_id"]),
                "workspace_name": r["workspace_name"],
                "role": r["role"],
                "portal_role": r["portal_role"],
            }
            for r in rows
        ],
    }


def _send_reset_email(recipient: str, code: str) -> None:
    send_account_code(recipient, code, "reset")


@router.post("/v1/auth/forgot-password")
def forgot_password(body: EmailBody, request: Request, st: StateDep, tasks: BackgroundTasks) -> dict:
    email = body.email.strip()
    st.limiter.hit(f"forgot-ip:{client_ip(request)}", 10, 3600)
    st.limiter.hit(f"forgot-acct:{email.lower()}", 5, 3600)
    require_sender()
    with st.db.tx() as conn:
        found = conn.execute("SELECT user_id, disabled FROM biz.auth_user_by_email(%s)", (email,)).fetchone()
        if found is not None and not found["disabled"]:
            uid = found["user_id"]
            set_user(conn, uid)
            account = conn.execute("SELECT email FROM biz.users WHERE id = %s", (uid,)).fetchone()
            code, code_hash = auth.new_reset_code()
            expires_at = auth.utcnow() + RESET_CODE_TTL
            conn.execute("SELECT biz.auth_create_reset_token(%s, %s, %s)", (uid, code_hash, expires_at))
            tasks.add_task(_send_reset_email, account["email"], code)
    return {"sent": True}


@router.post("/v1/auth/reset-password")
def reset_password(body: ResetPasswordBody, request: Request, st: StateDep) -> dict:
    email = body.email.strip()
    st.limiter.hit(f"reset-ip:{client_ip(request)}", 20, 3600)
    st.limiter.hit(f"reset-acct:{email.lower()}", 10, 3600)
    code_hash = auth.crypto.sha256(body.code.strip())
    new_hash = auth.hash_password(body.new_password)
    with st.db.tx() as conn:
        row = conn.execute(
            "SELECT biz.auth_consume_reset_token(%s, %s, %s) AS user_id",
            (email, code_hash, new_hash),
        ).fetchone()
    if row is None or row["user_id"] is None:
        raise bad_request("invalid or expired reset code", code="invalid_reset_code")
    return {"ok": True}


@router.post("/v1/auth/mfa/setup")
def mfa_setup(ctx: UserCtx, response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    secret = auth.generate_totp_secret()
    secret_enc = _encrypt_mfa_secret(ctx.state, ctx.user_id, secret)
    with ctx.user_tx() as conn:
        urow = conn.execute("SELECT email FROM biz.users WHERE id = %s FOR UPDATE", (ctx.user_id,)).fetchone()
        pending = conn.execute(
            "INSERT INTO biz.mfa_settings (user_id, secret_enc, enabled, verified_at, updated_at)"
            " VALUES (%s, %s, false, NULL, now())"
            " ON CONFLICT (user_id) DO UPDATE"
            " SET secret_enc = EXCLUDED.secret_enc, verified_at = NULL, recovery_hashes = '{}', updated_at = now()"
            " WHERE NOT mfa_settings.enabled RETURNING user_id",
            (ctx.user_id, secret_enc),
        ).fetchone()
        if pending is None:
            raise conflict("Two-factor authentication is already enabled", code="mfa_already_enabled")
    return {
        "secret": secret,
        "otpauth_uri": auth.totp_uri(secret, urow["email"]),
        "enabled": False,
    }


@router.post("/v1/auth/mfa/verify")
def mfa_verify(body: MfaCodeBody, ctx: UserCtx, response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    with ctx.user_tx() as conn:
        conn.execute("SELECT id FROM biz.users WHERE id = %s FOR UPDATE", (ctx.user_id,))
        row = conn.execute("SELECT secret_enc, enabled FROM biz.mfa_settings WHERE user_id = %s FOR UPDATE", (ctx.user_id,)).fetchone()
        if row is None:
            raise bad_request("MFA setup has not been started", code="mfa_not_configured")
        if row["enabled"]:
            raise conflict("Two-factor authentication is already enabled", code="mfa_already_enabled")
        secret = _decrypt_mfa_secret(ctx.state, ctx.user_id, row["secret_enc"])
        if not auth.verify_totp(secret, body.code):
            raise bad_request("invalid authenticator code", code="invalid_mfa_code")
        codes, hashes = auth.new_mfa_recovery_codes() if body.issue_recovery_codes else ([], [])
        conn.execute(
            "UPDATE biz.mfa_settings SET enabled = true, recovery_hashes = %s::bytea[],"
            " verified_at = now(), updated_at = now() WHERE user_id = %s",
            (hashes, ctx.user_id),
        )
    return {"enabled": True, **({"recovery_codes": codes} if codes else {})}


@router.post("/v1/auth/mfa/disable")
def mfa_disable(ctx: UserCtx, body: MfaDisableBody | None = None) -> dict:
    if body is None or not (body.password or body.code):
        raise unauthenticated("Confirm your password or authenticator code", code="mfa_confirmation_required")
    with ctx.user_tx() as conn:
        conn.execute("SELECT id FROM biz.users WHERE id = %s FOR UPDATE", (ctx.user_id,))
        if body is not None and body.code:
            row = conn.execute("SELECT secret_enc FROM biz.mfa_settings WHERE user_id = %s", (ctx.user_id,)).fetchone()
            if row is not None:
                secret = _decrypt_mfa_secret(ctx.state, ctx.user_id, row["secret_enc"])
                if not auth.verify_totp(secret, body.code):
                    raise bad_request("invalid authenticator code", code="invalid_mfa_code")
        if body is not None and body.password:
            cur = conn.execute("SELECT password_hash FROM biz.users WHERE id = %s", (ctx.user_id,)).fetchone()
            if cur is None or not auth.verify_password(cur["password_hash"], body.password):
                raise unauthenticated("wrong password", code="invalid_credentials")
        conn.execute("DELETE FROM biz.mfa_settings WHERE user_id = %s", (ctx.user_id,))
    return {"enabled": False}
