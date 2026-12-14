-- One outstanding proof per mailbox. No password, email, workspace or session
-- is persisted for a pending registration. Both inputs are keyed digests.
CREATE TABLE biz.signup_codes (
    mailbox bytea PRIMARY KEY CHECK (octet_length(mailbox) = 32),
    digest bytea NOT NULL CHECK (octet_length(digest) = 32),
    expires_at timestamptz NOT NULL,
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5)
);
CREATE INDEX signup_codes_expiry_idx ON biz.signup_codes (expires_at);
ALTER TABLE biz.signup_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE biz.signup_codes FORCE ROW LEVEL SECURITY;
REVOKE ALL ON biz.signup_codes FROM PUBLIC, rp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON biz.signup_codes TO rp_definer;
CREATE POLICY definer_all ON biz.signup_codes TO rp_definer USING (true) WITH CHECK (true);
CREATE POLICY deny_app ON biz.signup_codes TO rp_app USING (false) WITH CHECK (false);

CREATE FUNCTION biz.auth_issue_signup_code(p_mailbox bytea, p_digest bytea)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    DELETE FROM biz.signup_codes WHERE expires_at <= now();
    INSERT INTO biz.signup_codes(mailbox, digest, expires_at)
    VALUES (p_mailbox, p_digest, now() + interval '15 minutes')
    ON CONFLICT (mailbox) DO UPDATE
        SET digest = excluded.digest, expires_at = excluded.expires_at, attempts = 0;
END
$$;

CREATE FUNCTION biz.auth_consume_signup_code(p_mailbox bytea, p_digest bytea)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    stored bytea;
BEGIN
    SELECT digest INTO stored FROM biz.signup_codes
    WHERE mailbox = p_mailbox AND expires_at > now() AND attempts < 5 FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    IF stored = p_digest THEN
        DELETE FROM biz.signup_codes WHERE mailbox = p_mailbox;
        RETURN true;
    END IF;
    UPDATE biz.signup_codes SET attempts = attempts + 1 WHERE mailbox = p_mailbox;
    RETURN false;
END
$$;

DO $$
BEGIN
    IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)
       AND NOT pg_has_role(current_user, 'rp_definer', 'SET') THEN
        EXECUTE format('GRANT rp_definer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
    END IF;
END
$$;
GRANT CREATE ON SCHEMA biz TO rp_definer;
ALTER FUNCTION biz.auth_issue_signup_code(bytea, bytea) OWNER TO rp_definer;
ALTER FUNCTION biz.auth_consume_signup_code(bytea, bytea) OWNER TO rp_definer;
REVOKE CREATE ON SCHEMA biz FROM rp_definer;
REVOKE EXECUTE ON FUNCTION biz.auth_issue_signup_code(bytea, bytea),
    biz.auth_consume_signup_code(bytea, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION biz.auth_issue_signup_code(bytea, bytea),
    biz.auth_consume_signup_code(bytea, bytea) TO rp_app;
