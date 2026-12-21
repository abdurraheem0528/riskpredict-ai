-- All data entered via explicit preview actions. Existing chats are never scanned or imported on migration.
CREATE TABLE biz.agent_saved_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, owner_id uuid NOT NULL,
    request_id uuid NOT NULL, create_sig text NOT NULL, title text NOT NULL CHECK(length(title) BETWEEN 1 AND 120),
    folder text NOT NULL DEFAULT '' CHECK(length(folder)<=80), pinned boolean NOT NULL DEFAULT false,
    messages jsonb NOT NULL CHECK(jsonb_typeof(messages)='array' AND jsonb_array_length(messages)<=200
        AND octet_length(messages::text)<=450000),
    search_idx tsvector GENERATED ALWAYS AS
        (to_tsvector('simple'::regconfig,title) ||
         jsonb_to_tsvector('simple'::regconfig,jsonb_path_query_array(messages,'$[*].text'),'["string"]')) STORED,
    origin text NOT NULL CHECK(origin IN ('user_selected','selected_server_chat','private_branch')),
    origin_chat_id uuid, parent_id uuid, parent_turn_index int,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(workspace_id,owner_id,request_id),
    FOREIGN KEY(workspace_id,owner_id) REFERENCES biz.memberships(workspace_id,user_id) ON DELETE CASCADE
);
CREATE INDEX agent_saved_session_search ON biz.agent_saved_sessions USING gin(search_idx);
CREATE INDEX agent_saved_session_owner ON biz.agent_saved_sessions(workspace_id,owner_id,pinned DESC,updated_at DESC);
ALTER TABLE biz.agent_saved_sessions ADD UNIQUE(workspace_id,owner_id,id);
CREATE TABLE biz.agent_session_appends (
    workspace_id uuid NOT NULL,owner_id uuid NOT NULL,session_id uuid NOT NULL,request_id uuid NOT NULL,
    signature text NOT NULL,turn_count int NOT NULL,
    PRIMARY KEY(session_id,request_id),
    FOREIGN KEY(workspace_id,owner_id,session_id) REFERENCES biz.agent_saved_sessions(workspace_id,owner_id,id) ON DELETE CASCADE
);
CREATE TABLE biz.agent_memory_settings (
    workspace_id uuid NOT NULL, owner_id uuid NOT NULL, recall_enabled boolean NOT NULL DEFAULT false,
    PRIMARY KEY(workspace_id,owner_id),
    FOREIGN KEY(workspace_id,owner_id) REFERENCES biz.memberships(workspace_id,user_id) ON DELETE CASCADE
);
CREATE TABLE biz.agent_personal_memory (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, owner_id uuid NOT NULL,
    request_id uuid NOT NULL, create_sig text NOT NULL,
    category text NOT NULL CHECK(category IN ('preference','responsibility','report_format','decision')),
    text text NOT NULL CHECK(length(text) BETWEEN 1 AND 600),
    source_label text NOT NULL CHECK(length(source_label) BETWEEN 1 AND 80),
    created_at timestamptz NOT NULL DEFAULT now(), confirmed_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(workspace_id,owner_id,request_id),
    FOREIGN KEY(workspace_id,owner_id) REFERENCES biz.memberships(workspace_id,user_id) ON DELETE CASCADE
);
CREATE INDEX agent_personal_memory_owner ON biz.agent_personal_memory(workspace_id,owner_id,confirmed_at DESC);
DO $$
DECLARE name text;
BEGIN
    FOREACH name IN ARRAY ARRAY['agent_saved_sessions','agent_session_appends','agent_memory_settings','agent_personal_memory'] LOOP
        EXECUTE format('ALTER TABLE biz.%I ENABLE ROW LEVEL SECURITY',name);
        EXECUTE format('ALTER TABLE biz.%I FORCE ROW LEVEL SECURITY',name);
        EXECUTE format('CREATE POLICY private_user ON biz.%I USING
            (workspace_id=biz.current_workspace_id() AND owner_id=biz.current_user_id()) WITH CHECK
            (workspace_id=biz.current_workspace_id() AND owner_id=biz.current_user_id())',name);
        EXECUTE format('REVOKE ALL ON biz.%I FROM rp_app',name);
        EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON biz.%I TO rp_app',name);
    END LOOP;
END $$;
