-- The same per-user row policy as the authenticator settings. Only digests are stored.
ALTER TABLE biz.mfa_settings ADD COLUMN recovery_hashes bytea[] NOT NULL DEFAULT '{}';
