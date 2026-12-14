-- 090: role-based portals, MFA, password reset tokens, compliance, mitigation tasks,
-- risk comments, notification templates and workspace security policies.
--
-- Nothing is seeded. Every table in `biz` has forced RLS, explicit policies and
-- minimal grants to `rp_app` (never PUBLIC). Cross-tenant / pre-session lookups
-- live in narrow SECURITY DEFINER functions owned by `rp_definer`.

-- --- portal role on memberships ------------------------------------------------
ALTER TABLE biz.memberships
    ADD COLUMN portal_role text NOT NULL DEFAULT 'risk_manager'
    CHECK (portal_role IN ('risk_manager', 'compliance_officer', 'executive', 'system_admin', 'analyst'));

-- --- password reset tokens (definer-only, like biz.rate_limits in 050) ---------
CREATE TABLE biz.password_reset_tokens (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid        NOT NULL REFERENCES biz.users (id) ON DELETE CASCADE,
    code_hash  bytea       NOT NULL CHECK (octet_length(code_hash) = 32),
    expires_at timestamptz NOT NULL,
    used_at    timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX password_reset_tokens_user_idx ON biz.password_reset_tokens (user_id, created_at DESC);

ALTER TABLE biz.password_reset_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE biz.password_reset_tokens FORCE ROW LEVEL SECURITY;
CREATE POLICY definer_all ON biz.password_reset_tokens TO rp_definer USING (true) WITH CHECK (true);
CREATE POLICY deny_app ON biz.password_reset_tokens TO rp_app USING (false) WITH CHECK (false);
GRANT SELECT, INSERT, UPDATE, DELETE ON biz.password_reset_tokens TO rp_definer;

-- --- per-user MFA settings -----------------------------------------------------
CREATE TABLE biz.mfa_settings (
    user_id     uuid        PRIMARY KEY REFERENCES biz.users (id) ON DELETE CASCADE,
    secret_enc  bytea       NOT NULL,
    enabled     boolean     NOT NULL DEFAULT false,
    verified_at timestamptz,
    updated_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE biz.mfa_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE biz.mfa_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY self ON biz.mfa_settings
    USING (user_id = biz.current_user_id()) WITH CHECK (user_id = biz.current_user_id());
CREATE POLICY definer_read ON biz.mfa_settings FOR SELECT TO rp_definer USING (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON biz.mfa_settings TO rp_app;
GRANT SELECT ON biz.mfa_settings TO rp_definer;

-- --- workspace security policies -----------------------------------------------
CREATE TABLE biz.security_policies (
    workspace_id            uuid        PRIMARY KEY REFERENCES biz.workspaces (id) ON DELETE CASCADE,
    mfa_enforced_roles      text[]      NOT NULL DEFAULT '{}',
    session_timeout_minutes integer     NOT NULL DEFAULT 60 CHECK (session_timeout_minutes BETWEEN 5 AND 120),
    password_min_length     integer     NOT NULL DEFAULT 12 CHECK (password_min_length BETWEEN 12 AND 64),
    retention_days          integer     NOT NULL DEFAULT 365 CHECK (retention_days BETWEEN 30 AND 3650),
    high_threshold          real        NOT NULL DEFAULT 60 CHECK (high_threshold BETWEEN 0 AND 100),
    critical_threshold      real        NOT NULL DEFAULT 80 CHECK (critical_threshold BETWEEN 0 AND 100),
    updated_at              timestamptz NOT NULL DEFAULT now()
);

-- --- compliance regulations ----------------------------------------------------
CREATE TABLE biz.compliance_regulations (
    id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id    uuid        NOT NULL REFERENCES biz.workspaces (id) ON DELETE CASCADE,
    code            text        NOT NULL,
    title           text        NOT NULL,
    jurisdiction    text        NOT NULL DEFAULT 'Global',
    category        text        NOT NULL DEFAULT 'regulatory',
    status          text        NOT NULL DEFAULT 'compliant'
        CHECK (status IN ('compliant', 'at_risk', 'non_compliant', 'review')),
    gap_severity    text        CHECK (gap_severity IS NULL OR gap_severity IN ('low', 'medium', 'high', 'critical')),
    linked_risk_ids text[]      NOT NULL DEFAULT '{}',
    notes           text,
    effective_date  date,
    updated_at      timestamptz NOT NULL DEFAULT now(),
    created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX compliance_regulations_ws_idx ON biz.compliance_regulations (workspace_id, created_at DESC);

-- --- compliance tasks ----------------------------------------------------------
CREATE TABLE biz.compliance_tasks (
    id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  uuid        NOT NULL REFERENCES biz.workspaces (id) ON DELETE CASCADE,
    regulation_id uuid        REFERENCES biz.compliance_regulations (id) ON DELETE SET NULL,
    title         text        NOT NULL,
    description   text,
    assignee_name text,
    priority      text        NOT NULL DEFAULT 'medium'
        CHECK (priority IN ('low', 'medium', 'high', 'critical')),
    status        text        NOT NULL DEFAULT 'not_started'
        CHECK (status IN ('not_started', 'in_progress', 'blocked', 'complete')),
    due_date      date,
    evidence_note text,
    created_by    uuid        REFERENCES biz.users (id) ON DELETE SET NULL,
    updated_at    timestamptz NOT NULL DEFAULT now(),
    created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX compliance_tasks_ws_idx ON biz.compliance_tasks (workspace_id, status, due_date);

-- --- compliance documents ------------------------------------------------------
CREATE TABLE biz.compliance_documents (
    id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id     uuid        NOT NULL REFERENCES biz.workspaces (id) ON DELETE CASCADE,
    regulation_ref   text        NOT NULL,
    title            text        NOT NULL,
    doc_type         text        NOT NULL DEFAULT 'policy',
    version          integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
    file_name        text        NOT NULL,
    file_size_bytes  integer     NOT NULL DEFAULT 0 CHECK (file_size_bytes >= 0),
    uploaded_by      uuid        REFERENCES biz.users (id) ON DELETE SET NULL,
    uploaded_by_name text,
    effective_date   date,
    created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX compliance_documents_ws_idx ON biz.compliance_documents (workspace_id, created_at DESC);

-- --- mitigation tasks ----------------------------------------------------------
CREATE TABLE biz.mitigation_tasks (
    id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  uuid        NOT NULL REFERENCES biz.workspaces (id) ON DELETE CASCADE,
    risk_id       text        NOT NULL,
    title         text        NOT NULL,
    description   text,
    assignee_name text,
    due_date      date,
    status        text        NOT NULL DEFAULT 'not_started'
        CHECK (status IN ('not_started', 'in_progress', 'blocked', 'complete')),
    progress      integer     NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
    created_by    uuid        REFERENCES biz.users (id) ON DELETE SET NULL,
    updated_at    timestamptz NOT NULL DEFAULT now(),
    created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mitigation_tasks_ws_risk_idx ON biz.mitigation_tasks (workspace_id, risk_id);

-- --- risk comments -------------------------------------------------------------
CREATE TABLE biz.risk_comments (
    id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id   uuid        NOT NULL REFERENCES biz.workspaces (id) ON DELETE CASCADE,
    risk_id        text        NOT NULL,
    author_user_id uuid        REFERENCES biz.users (id) ON DELETE SET NULL,
    author_name    text        NOT NULL,
    body           text        NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
    created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX risk_comments_ws_risk_idx ON biz.risk_comments (workspace_id, risk_id, created_at);

-- --- notification templates ----------------------------------------------------
CREATE TABLE biz.notification_templates (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid        NOT NULL REFERENCES biz.workspaces (id) ON DELETE CASCADE,
    channel      text        NOT NULL CHECK (channel IN ('email', 'sms', 'in_app')),
    name         text        NOT NULL,
    subject      text        NOT NULL,
    body         text        NOT NULL,
    version      integer     NOT NULL DEFAULT 1,
    updated_at   timestamptz NOT NULL DEFAULT now(),
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notification_templates_ws_idx ON biz.notification_templates (workspace_id, channel);

-- --- tenant RLS + rp_app grants for workspace-scoped tables --------------------
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'security_policies', 'compliance_regulations', 'compliance_tasks',
        'compliance_documents', 'mitigation_tasks', 'risk_comments',
        'notification_templates'
    ] LOOP
        EXECUTE format('ALTER TABLE biz.%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE biz.%I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format(
            'CREATE POLICY tenant ON biz.%I USING (workspace_id = biz.current_workspace_id()) '
            'WITH CHECK (workspace_id = biz.current_workspace_id())', t);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON biz.%I TO rp_app', t);
    END LOOP;
END
$$;

-- --- rp_definer write policies needed by reset & admin helpers -----------------
-- rp_definer has NOBYPASSRLS, so it needs explicit UPDATE grants and policies on
-- biz.users and biz.sessions to change passwords, disable accounts, and revoke sessions.
GRANT UPDATE ON biz.users, biz.sessions TO rp_definer;
CREATE POLICY definer_update ON biz.users    FOR UPDATE TO rp_definer USING (true) WITH CHECK (true);
CREATE POLICY definer_update ON biz.sessions FOR UPDATE TO rp_definer USING (true) WITH CHECK (true);

-- --- SECURITY DEFINER helpers --------------------------------------------------
CREATE FUNCTION biz.auth_mfa_for_user(p_user_id uuid)
    RETURNS TABLE (secret_enc bytea, enabled boolean)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path = pg_catalog, pg_temp
    AS $$
        SELECT m.secret_enc, m.enabled
        FROM biz.mfa_settings m
        WHERE m.user_id = p_user_id
    $$;

CREATE FUNCTION biz.auth_create_reset_token(p_user_id uuid, p_code_hash bytea, p_expires_at timestamptz)
    RETURNS void
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER
    SET search_path = pg_catalog, pg_temp
    AS $$
BEGIN
    IF p_user_id IS NULL OR p_code_hash IS NULL OR octet_length(p_code_hash) <> 32 OR p_expires_at IS NULL THEN
        RAISE EXCEPTION 'invalid reset token arguments' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    DELETE FROM biz.password_reset_tokens
    WHERE user_id = p_user_id AND (used_at IS NULL OR expires_at < now());
    INSERT INTO biz.password_reset_tokens (user_id, code_hash, expires_at)
    VALUES (p_user_id, p_code_hash, p_expires_at);
END
$$;

CREATE FUNCTION biz.auth_consume_reset_token(p_email text, p_code_hash bytea, p_new_password_hash text)
    RETURNS uuid
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER
    SET search_path = pg_catalog, pg_temp
    AS $$
DECLARE
    v_user_id  uuid;
    v_token_id uuid;
BEGIN
    IF p_email IS NULL OR p_code_hash IS NULL OR octet_length(p_code_hash) <> 32
       OR p_new_password_hash IS NULL OR p_new_password_hash NOT LIKE '$argon2id$%' THEN
        RETURN NULL;
    END IF;
    SELECT u.id INTO v_user_id
    FROM biz.users u
    WHERE lower(u.email) = lower(p_email) AND u.disabled_at IS NULL;
    IF v_user_id IS NULL THEN
        RETURN NULL;
    END IF;
    SELECT t.id INTO v_token_id
    FROM biz.password_reset_tokens t
    WHERE t.user_id = v_user_id
      AND t.code_hash = p_code_hash
      AND t.used_at IS NULL
      AND t.expires_at > now()
    ORDER BY t.created_at DESC
    LIMIT 1
    FOR UPDATE;
    IF v_token_id IS NULL THEN
        RETURN NULL;
    END IF;
    UPDATE biz.password_reset_tokens SET used_at = now() WHERE id = v_token_id;
    UPDATE biz.users
    SET password_hash = p_new_password_hash,
        failed_sign_in_count = 0,
        locked_until = NULL,
        updated_at = now()
    WHERE id = v_user_id;
    UPDATE biz.sessions
    SET revoked_at = now(), revoked_reason = 'password_changed'
    WHERE user_id = v_user_id AND revoked_at IS NULL;
    RETURN v_user_id;
END
$$;

CREATE FUNCTION biz.admin_set_user_disabled(p_user_id uuid, p_disabled boolean)
    RETURNS void
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER
    SET search_path = pg_catalog, pg_temp
    AS $$
BEGIN
    IF p_user_id IS NULL OR p_disabled IS NULL THEN
        RAISE EXCEPTION 'invalid arguments' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    UPDATE biz.users
    SET disabled_at = CASE WHEN p_disabled THEN now() ELSE NULL END,
        updated_at = now()
    WHERE id = p_user_id;
    IF p_disabled THEN
        UPDATE biz.sessions
        SET revoked_at = now(), revoked_reason = 'admin'
        WHERE user_id = p_user_id AND revoked_at IS NULL;
    END IF;
END
$$;

-- Hand the functions to rp_definer, following 007 and 050.
DO $$
BEGIN
    IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)
       AND NOT pg_has_role(current_user, 'rp_definer', 'SET') THEN
        EXECUTE format('GRANT rp_definer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
    END IF;
END
$$;
GRANT CREATE ON SCHEMA biz TO rp_definer;
ALTER FUNCTION biz.auth_mfa_for_user(uuid) OWNER TO rp_definer;
ALTER FUNCTION biz.auth_create_reset_token(uuid, bytea, timestamptz) OWNER TO rp_definer;
ALTER FUNCTION biz.auth_consume_reset_token(text, bytea, text) OWNER TO rp_definer;
ALTER FUNCTION biz.admin_set_user_disabled(uuid, boolean) OWNER TO rp_definer;
REVOKE CREATE ON SCHEMA biz FROM rp_definer;

REVOKE EXECUTE ON FUNCTION
    biz.auth_mfa_for_user(uuid),
    biz.auth_create_reset_token(uuid, bytea, timestamptz),
    biz.auth_consume_reset_token(text, bytea, text),
    biz.admin_set_user_disabled(uuid, boolean)
    FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
    biz.auth_mfa_for_user(uuid),
    biz.auth_create_reset_token(uuid, bytea, timestamptz),
    biz.auth_consume_reset_token(text, bytea, text),
    biz.admin_set_user_disabled(uuid, boolean)
    TO rp_app;
