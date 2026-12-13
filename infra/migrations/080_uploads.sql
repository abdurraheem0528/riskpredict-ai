-- 080: uploaded files as a source (contracts README "Uploads"; api/routes/uploads.py).
--
-- A small business often has no tool to connect: its suppliers live in a spreadsheet on a
-- laptop, or in the invoices and purchase orders it receives. It can upload them instead.
--
--   biz.connections.provider 'upload'  one per workspace, made on the first upload; always
--                                      active (nothing to sign in to). Disconnecting it
--                                      deletes every upload, source and entity read from them.
--   biz.sources.kind 'upload'          external_id is the biz.uploads id
--   biz.uploads                        the rows read from the files, as a grid of text cells
--                                      (header first). The files themselves are never stored:
--                                      a spreadsheet is parsed in the request, and a document's
--                                      page images go to the vision model and are dropped.
--
-- Mapping, preview, confirm and sync read the stored grid like any other tool's table, so
-- nothing downstream changes. Forced RLS, a policy and explicit grants to rp_app, as for every
-- biz table (database-roles.md); no SECURITY DEFINER function is added.

-- Unnamed CHECK constraints from 006 are found by their text, not by a guessed name.
DO $$
DECLARE
    c record;
BEGIN
    FOR c IN
        SELECT conname FROM pg_constraint
        WHERE conrelid = 'biz.connections'::regclass AND contype = 'c'
          AND (pg_get_constraintdef(oid) LIKE '%composio:[a-z0-9_]{1,60}%'
               OR pg_get_constraintdef(oid) LIKE '%composio_connected_account_id IS NOT NULL%')
    LOOP
        EXECUTE format('ALTER TABLE biz.connections DROP CONSTRAINT %I', c.conname);
    END LOOP;
    FOR c IN
        SELECT conname FROM pg_constraint
        WHERE conrelid = 'biz.sources'::regclass AND contype = 'c'
          AND pg_get_constraintdef(oid) LIKE '%composio_table%'
    LOOP
        EXECUTE format('ALTER TABLE biz.sources DROP CONSTRAINT %I', c.conname);
    END LOOP;
END
$$;

ALTER TABLE biz.connections
    ADD CONSTRAINT connections_provider_check
        CHECK (provider IN ('google_sheets', 'upload') OR provider ~ '^composio:[a-z0-9_]{1,60}$'),
    -- an active Composio connection has its connected account (as in 006); upload and Google have none
    ADD CONSTRAINT connections_active_composio_check
        CHECK (status <> 'active' OR provider NOT LIKE 'composio:%' OR composio_connected_account_id IS NOT NULL),
    ADD CONSTRAINT connections_upload_check
        CHECK (provider <> 'upload' OR (composio_connected_account_id IS NULL AND refresh_token_ciphertext IS NULL));
CREATE UNIQUE INDEX connections_one_upload_idx ON biz.connections (workspace_id) WHERE provider = 'upload';

ALTER TABLE biz.sources
    ADD CONSTRAINT sources_kind_check CHECK (kind IN ('google_sheet', 'composio_table', 'upload'));

CREATE TABLE biz.uploads (
    id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  uuid        NOT NULL,
    connection_id uuid        NOT NULL,
    method        text        NOT NULL CHECK (method IN ('spreadsheet', 'documents')),
    name          text        NOT NULL CHECK (length(name) BETWEEN 1 AND 300),
    files         jsonb       NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(files) = 'array'),  -- [{"name":..., "pages":n}]
    grid          jsonb       NOT NULL CHECK (jsonb_typeof(grid) = 'array'),             -- [[cell, ...], ...], header first
    model         text,                                                                -- the vision model that read documents
    created_by    uuid        REFERENCES biz.users (id) ON DELETE SET NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (workspace_id, id),
    FOREIGN KEY (workspace_id, connection_id) REFERENCES biz.connections (workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX uploads_connection_idx ON biz.uploads (workspace_id, connection_id);

ALTER TABLE biz.uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE biz.uploads FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON biz.uploads
    USING (workspace_id = biz.current_workspace_id()) WITH CHECK (workspace_id = biz.current_workspace_id());

GRANT SELECT, INSERT, DELETE ON biz.uploads TO rp_app;
