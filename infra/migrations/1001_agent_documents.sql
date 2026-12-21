-- Preview-only personal Agent attachments and immutable Make revisions.
CREATE TABLE biz.agent_files (
    id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES biz.workspaces ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES biz.users ON DELETE CASCADE,
    chat_id uuid, filename text NOT NULL CHECK (length(filename) BETWEEN 1 AND 120),
    mime text NOT NULL, size_bytes int NOT NULL CHECK (size_bytes BETWEEN 1 AND 4194304),
    evidence jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
    FOREIGN KEY (workspace_id, chat_id) REFERENCES biz.chats(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX agent_files_owner ON biz.agent_files(workspace_id,user_id,expires_at);
CREATE TABLE biz.agent_artifacts (
    id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES biz.workspaces ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES biz.users ON DELETE CASCADE, created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(workspace_id,user_id,id)
);
CREATE INDEX agent_artifacts_owner ON biz.agent_artifacts(workspace_id,user_id,created_at DESC);
CREATE TABLE biz.agent_artifact_versions (
    artifact_id uuid NOT NULL, workspace_id uuid NOT NULL, user_id uuid NOT NULL,
    version int NOT NULL CHECK(version BETWEEN 1 AND 25), snapshot jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(artifact_id,version),
    FOREIGN KEY(workspace_id,user_id,artifact_id) REFERENCES biz.agent_artifacts(workspace_id,user_id,id) ON DELETE CASCADE
);
ALTER TABLE biz.agent_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE biz.agent_files FORCE ROW LEVEL SECURITY;
CREATE POLICY owner ON biz.agent_files
 USING (workspace_id=biz.current_workspace_id() AND user_id=biz.current_user_id())
 WITH CHECK (workspace_id=biz.current_workspace_id() AND user_id=biz.current_user_id() AND
 (chat_id IS NULL OR EXISTS (SELECT 1 FROM biz.chats c WHERE c.id=chat_id AND c.workspace_id=biz.agent_files.workspace_id AND c.user_id=biz.agent_files.user_id)));
ALTER TABLE biz.agent_artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE biz.agent_artifacts FORCE ROW LEVEL SECURITY;
CREATE POLICY owner ON biz.agent_artifacts USING (workspace_id=biz.current_workspace_id() AND user_id=biz.current_user_id())
 WITH CHECK (workspace_id=biz.current_workspace_id() AND user_id=biz.current_user_id());
ALTER TABLE biz.agent_artifact_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE biz.agent_artifact_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY owner ON biz.agent_artifact_versions USING (workspace_id=biz.current_workspace_id() AND user_id=biz.current_user_id())
 WITH CHECK (workspace_id=biz.current_workspace_id() AND user_id=biz.current_user_id());
GRANT SELECT, INSERT, DELETE ON biz.agent_files TO rp_app;
GRANT SELECT, INSERT, DELETE ON biz.agent_artifacts TO rp_app;
GRANT SELECT, INSERT ON biz.agent_artifact_versions TO rp_app;
