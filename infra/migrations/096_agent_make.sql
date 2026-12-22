-- 096: documents people shape (docs/agent.md; api/agent/{look,templates}.py).
--
--   biz.agent_looks      the workspace's logo, accent colour and printed name. Every member reads it; the API lets
--                        only an admin change it.
--   biz.agent_templates  the shape of a document, kept under a name: private, or shared with the workspace.
--
-- The parts of a document are kept in each version's snapshot (biz.agent_document_versions, 093), so nothing there
-- changes. Both tables have forced RLS and explicit grants; no SECURITY DEFINER function is added.

CREATE TABLE biz.agent_looks (
    workspace_id uuid        PRIMARY KEY REFERENCES biz.workspaces (id) ON DELETE CASCADE,
    name         text        CHECK (length(name) BETWEEN 1 AND 80),
    accent       text        CHECK (accent ~ '^#[0-9A-F]{6}$'),
    logo         bytea       CHECK (octet_length(logo) <= 200000),  -- a PNG the server wrote, never the file sent
    logo_w       integer     CHECK (logo_w > 0),
    logo_h       integer     CHECK (logo_h > 0),
    updated_by   uuid,
    updated_at   timestamptz NOT NULL DEFAULT now(),
    CHECK ((logo IS NULL) = (logo_w IS NULL) AND (logo IS NULL) = (logo_h IS NULL))
);

CREATE TABLE biz.agent_templates (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid        NOT NULL,
    user_id      uuid        NOT NULL,
    name         text        NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
    kind         text        NOT NULL CHECK (length(kind) BETWEEN 1 AND 40),
    shared       boolean     NOT NULL DEFAULT false,
    parts        jsonb       NOT NULL,  -- api/agent/shape.py: part types, headings and the person's own words; no data
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (workspace_id, user_id) REFERENCES biz.memberships (workspace_id, user_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX agent_templates_name_idx ON biz.agent_templates (workspace_id, user_id, lower(name));
CREATE INDEX agent_templates_shared_idx ON biz.agent_templates (workspace_id) WHERE shared;

ALTER TABLE biz.agent_looks ENABLE ROW LEVEL SECURITY;
ALTER TABLE biz.agent_looks FORCE ROW LEVEL SECURITY;
CREATE POLICY member ON biz.agent_looks
    USING (workspace_id = biz.current_workspace_id() AND biz.current_user_id() IS NOT NULL)
    WITH CHECK (workspace_id = biz.current_workspace_id() AND biz.current_user_id() IS NOT NULL);

ALTER TABLE biz.agent_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE biz.agent_templates FORCE ROW LEVEL SECURITY;
CREATE POLICY visible ON biz.agent_templates FOR SELECT
    USING (workspace_id = biz.current_workspace_id() AND (user_id = biz.current_user_id() OR shared));
CREATE POLICY add_own ON biz.agent_templates FOR INSERT
    WITH CHECK (workspace_id = biz.current_workspace_id() AND user_id = biz.current_user_id());
CREATE POLICY change_own ON biz.agent_templates FOR UPDATE
    USING (workspace_id = biz.current_workspace_id() AND user_id = biz.current_user_id())
    WITH CHECK (workspace_id = biz.current_workspace_id() AND user_id = biz.current_user_id());
CREATE POLICY delete_own ON biz.agent_templates FOR DELETE
    USING (workspace_id = biz.current_workspace_id() AND user_id = biz.current_user_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON biz.agent_looks, biz.agent_templates TO rp_app;
