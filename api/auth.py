"""Our own auth (contracts decision 6).

* Passwords: argon2id, m=19456 KiB, t=2, p=1 (PHC string in ``biz.users``).
* Access token: HS256 JWT, 15 minutes; claims ``sub``, ``sid``, ``iat``, ``exp``,
  ``iss`` = riskpredict-api, ``aud`` = riskpredict-web.
* Refresh token: 32 random bytes (43 base64url chars), 30 days, stored as
  sha256 only, rotated on every use; presenting a rotated one revokes its family.
* TOTP MFA (RFC 6238): HMAC-SHA1, 6 digits, 30-second step, stdlib only.
* Password reset codes: 6-digit numeric code, stored as sha256 only.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import re
import secrets
import struct
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from urllib.parse import quote
from uuid import UUID

import jwt
from argon2 import PasswordHasher, Type
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError

from api.core import crypto
from api.core.errors import unauthenticated

ISSUER = "riskpredict-api"
AUDIENCE = "riskpredict-web"
ACCESS_TTL = timedelta(minutes=15)
REFRESH_TTL = timedelta(days=30)

_hasher = PasswordHasher(time_cost=2, memory_cost=19456, parallelism=1, hash_len=32, salt_len=16, type=Type.ID)
# Verified against when the email is unknown, so both paths take the same time.
_DUMMY_HASH = _hasher.hash("riskpredict-dummy-password-for-timing")


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(stored_hash: str | None, password: str) -> bool:
    try:
        return _hasher.verify(stored_hash or _DUMMY_HASH, password) and stored_hash is not None
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False


def needs_rehash(stored_hash: str) -> bool:
    try:
        return _hasher.check_needs_rehash(stored_hash)
    except InvalidHashError:
        return True


@dataclass(frozen=True)
class AccessClaims:
    user_id: UUID
    session_id: UUID


def issue_access(key: bytes, user_id: UUID, session_id: UUID, now: datetime) -> tuple[str, datetime]:
    exp = now + ACCESS_TTL
    token = jwt.encode(
        {
            "sub": str(user_id),
            "sid": str(session_id),
            "iat": int(now.timestamp()),
            "exp": int(exp.timestamp()),
            "iss": ISSUER,
            "aud": AUDIENCE,
        },
        key,
        algorithm="HS256",
    )
    return token, exp.replace(microsecond=0)


def verify_access(key: bytes, token: str) -> AccessClaims:
    try:
        claims = jwt.decode(
            token, key, algorithms=["HS256"], audience=AUDIENCE, issuer=ISSUER,
            options={"require": ["sub", "sid", "exp", "iat", "iss", "aud"]},
        )  # fmt: skip
        return AccessClaims(UUID(claims["sub"]), UUID(claims["sid"]))
    except jwt.ExpiredSignatureError:
        raise unauthenticated("the access token expired; refresh it", code="token_expired") from None
    except (jwt.InvalidTokenError, ValueError, KeyError):
        raise unauthenticated("invalid access token") from None


def new_refresh_token() -> tuple[str, bytes]:
    token = crypto.random_token(32)
    return token, crypto.sha256(token)


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


# --- RFC 6238 TOTP & password reset helpers (stdlib only) ----------------------


def generate_totp_secret() -> str:
    """160-bit random secret encoded as unpadded Base32 (RFC 4648)."""
    return base64.b32encode(secrets.token_bytes(20)).decode("ascii").rstrip("=")


def _decode_b32(secret: str) -> bytes:
    cleaned = secret.strip().replace(" ", "").upper()
    pad = "=" * (-len(cleaned) % 8)
    return base64.b32decode(cleaned + pad, casefold=True)


def totp_code(secret: str, at: int | None = None) -> str:
    """Compute a 6-digit RFC 6238 TOTP code (HMAC-SHA1, 30s period)."""
    ts = int(time.time()) if at is None else int(at)
    counter = ts // 30
    key = _decode_b32(secret)
    digest = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    code_int = (struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF) % 1_000_000
    return f"{code_int:06d}"


def verify_totp(secret: str, code: str, window: int = 1) -> bool:
    """Verify a 6-digit TOTP code within +/- ``window`` 30-second steps."""
    cleaned = (code or "").strip().replace(" ", "").replace("-", "")
    if len(cleaned) != 6 or not cleaned.isdigit():
        return False
    now = int(time.time())
    try:
        for delta in range(-window, window + 1):
            if hmac.compare_digest(totp_code(secret, at=now + delta * 30), cleaned):
                return True
    except (ValueError, binascii.Error):
        return False
    return False


def totp_uri(secret: str, email: str, issuer: str = "RiskPredict AI") -> str:
    """Build an ``otpauth://totp/...`` provisioning URI for authenticator apps."""
    enc_issuer = quote(issuer, safe="")
    enc_email = quote(email, safe="")
    return f"otpauth://totp/{enc_issuer}:{enc_email}?secret={secret}&issuer={enc_issuer}&algorithm=SHA1&digits=6&period=30"


def new_reset_code() -> tuple[str, bytes]:
    """Generate a 6-digit numeric password reset code and its 32-byte SHA-256 hash."""
    code = f"{secrets.randbelow(1_000_000):06d}"
    return code, crypto.sha256(code)


# Saved recovery codes are high-entropy single-use credentials, separate from TOTP.
_RECOVERY = re.compile(r"[A-Za-z0-9_-]{24}")


def recovery_digest(value: str) -> bytes | None:
    code = value.strip()
    return crypto.sha256("mfa-recovery:" + code) if _RECOVERY.fullmatch(code) else None


def new_mfa_recovery_codes() -> tuple[list[str], list[bytes]]:
    """Return plaintext once at enrollment; the caller stores only the digests."""
    codes = [secrets.token_urlsafe(18) for _ in range(8)]
    return codes, [crypto.sha256("mfa-recovery:" + code) for code in codes]
