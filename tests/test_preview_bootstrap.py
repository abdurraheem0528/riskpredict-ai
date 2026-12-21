import hashlib
import socket

import pytest

from api import preview_bootstrap as b

ADM = "3dbdc19f-1631-4a74-900a-7d0e10ac4925"
API = "3507f820-2106-424c-95b5-9bb9ebf5c026"
JOB = "c0587b03-6cdd-4832-9f2b-9e980e625511"
CONFIG = {
    "AGENT_PREVIEW_BOOTSTRAP": b.ALLOW,
    "AGENT_PREVIEW_BOOTSTRAP_ROLE": b.ROLE,
    "AGENT_PREVIEW_DB_HOST": b.PREVIEW_HOST,
    "AGENT_PREVIEW_DB_NAME": b.DATABASE,
    "AGENT_PREVIEW_BOOTSTRAP_IDENTITY_CLIENT_ID": ADM,
    "AGENT_PREVIEW_APPROVED_API_CLIENT_ID": API,
    "AGENT_PREVIEW_APPROVED_JOBS_CLIENT_ID": JOB,
}


@pytest.mark.parametrize(("key", "value"), [
    ("AGENT_PREVIEW_BOOTSTRAP", ""),
    ("AGENT_PREVIEW_DB_HOST", "example.invalid"),
    ("AGENT_PREVIEW_DB_NAME", "production"),
    ("AGENT_PREVIEW_BOOTSTRAP_ROLE", "azure_pg_admin"),
    ("AGENT_PREVIEW_BOOTSTRAP_IDENTITY_CLIENT_ID", API),
    ("AGENT_PREVIEW_BOOTSTRAP_IDENTITY_CLIENT_ID", JOB),
    ("AGENT_PREVIEW_APPROVED_JOBS_CLIENT_ID", API),
    ("DATABASE_URL_OWNER", "postgresql://fixture.invalid/db"),
    ("JWT_SIGNING_KEY", ""),
    ("AZURE_CLIENT_SECRET", ""),
    ("PGOPTIONS", "-c role=unexpected"),
    ("PGSERVICE", ""),
    ("PGSERVICEFILE", ""),
    ("AGENT_PREVIEW_DB_USER", "riskpredict-preview-api-mi"),
])
def test_bootstrap_rejects_mismatched_scope_and_runtime_identities(key, value):
    assert b.preflight_env(CONFIG) == ADM
    with pytest.raises(b.BootstrapError):
        b.preflight_env({**CONFIG, key: value})


def test_operator_manifest_check_never_opens_network(monkeypatch):
    monkeypatch.setattr(socket.socket, "connect", lambda *_: pytest.fail("unexpected network"))
    manifest = b.MANIFEST.read_bytes()
    assert b.main(["--manifest-only", "--manifest-sha256", hashlib.sha256(manifest).hexdigest()]) == 0
    monkeypatch.setenv("AGENT_PREVIEW_BOOTSTRAP", "")
    assert b.main(["--apply-verified-schema", "--manifest-sha256", hashlib.sha256(manifest).hexdigest()]) == 2


def test_changed_migration_or_unreviewed_manifest_fails(tmp_path):
    manifest = tmp_path / "manifest"
    sql = tmp_path / "sql"
    sql.mkdir()
    only = sql / b.EXPECTED_LAST
    only.write_text("SELECT 1;")
    data = f"{hashlib.sha256(only.read_bytes()).hexdigest()}  {only.name}\n".encode()
    manifest.write_bytes(data)
    good = hashlib.sha256(data).hexdigest()
    assert b.verified_schema(manifest, sql, good) == 1
    with pytest.raises(b.BootstrapError):
        b.verified_schema(manifest, sql, "a" * 64)
    only.write_text("SELECT 2;")
    with pytest.raises(b.BootstrapError):
        b.verified_schema(manifest, sql, good)
