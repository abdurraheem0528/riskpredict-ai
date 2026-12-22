-- 097: chats a person can organise (docs/agent.md; api/agent/chats.py). Only adds: folders, a chat's folder and
-- where it was branched from, and pictures among the attached files. Forced RLS, explicit grants, no SECURITY DEFINER.

CREATE TABLE biz.agent_folders (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid        NOT NULL,
    user_id      uuid        NOT NULL,
    name         text        NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
    created_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (workspace_id, user_id, id),
    FOREIGN KEY (workspace_id, user_id) REFERENCES biz.memberships (workspace_id, user_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX agent_folders_name_idx ON biz.agent_folders (workspace_id, user_id, lower(name));

ALTER TABLE biz.agent_folders ENABLE ROW LEVEL SECURITY;
ALTER TABLE biz.agent_folders FORCE ROW LEVEL SECURITY;
CREATE POLICY owner ON biz.agent_folders
    USING (workspace_id = biz.current_workspace_id() AND user_id = biz.current_user_id())
    WITH CHECK (workspace_id = biz.current_workspace_id() AND user_id = biz.current_user_id());
GRANT SELECT, INSERT, DELETE ON biz.agent_folders TO rp_app;
GRANT UPDATE (name) ON biz.agent_folders TO rp_app;

-- A folder holds only its owner's chats; deleting it leaves them.
ALTER TABLE biz.chats ADD COLUMN folder_id uuid;
ALTER TABLE biz.chats ADD CONSTRAINT chats_folder_fk FOREIGN KEY (workspace_id, user_id, folder_id)
    REFERENCES biz.agent_folders (workspace_id, user_id, id) ON DELETE SET NULL (folder_id);
CREATE INDEX chats_folder_idx ON biz.chats (workspace_id, folder_id) WHERE folder_id IS NOT NULL;
ALTER TABLE biz.chats ADD COLUMN branched_from uuid REFERENCES biz.chats (id) ON DELETE SET NULL;

-- A chat put in a folder is kept, like a pinned one.
DROP POLICY prune ON biz.chats;
CREATE POLICY prune ON biz.chats FOR DELETE
    USING (workspace_id = biz.current_workspace_id() AND biz.current_user_id() IS NULL
           AND NOT pinned AND folder_id IS NULL AND updated_at < now() - interval '90 days');

ALTER TABLE biz.agent_files DROP CONSTRAINT agent_files_kind_check;
ALTER TABLE biz.agent_files ADD CONSTRAINT agent_files_kind_check
    CHECK (kind IN ('pdf', 'docx', 'xlsx', 'pptx', 'csv', 'txt', 'image'));
