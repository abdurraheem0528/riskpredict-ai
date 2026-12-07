-- 070: the AI assistant (contracts README "Assistant"; api/assistant/).
--
--   biz.workspaces.interests  the risk categories a workspace follows; NULL = everything
--                             (every existing workspace keeps NULL). The briefing and the
--                             assistant bring up only these by default; GET /v1/risks and the
--                             engine are unchanged and still score every category.
--   biz.chats                 one conversation, private to the user who started it
--   biz.chat_messages         its messages (cascade with the chat)
--   biz.briefings             the cached opening briefing, one row per workspace
--
-- Nothing is seeded (decision 1). Every table has workspace_id, forced RLS, a policy and
-- explicit grants to rp_app; no SECURITY DEFINER function is added (database-roles.md).

ALTER TABLE biz.workspaces ADD COLUMN interests text[]
    CHECK (interests IS NULL OR (
        cardinality(interests) BETWEEN 1 AND 9
        AND array_position(interests, NULL) IS NULL
        AND interests <@ ARRAY['natural_hazard', 'logistics', 'geopolitical', 'sanctions', 'trade_policy', 'cyber',
                               'financial', 'labour', 'other']::text[]));

-- --- chats ------------------------------------------------------------------------
CREATE TABLE biz.chats (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid        NOT NULL REFERENCES biz.workspaces (id) ON DELETE CASCADE,
    user_id      uuid        NOT NULL REFERENCES biz.users (id) ON DELETE CASCADE,
    title        text        NOT NULL CHECK (length(title) BETWEEN 1 AND 120),  -- the first question, cut short
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (workspace_id, id)
);
CREATE INDEX chats_user_idx ON biz.chats (workspace_id, user_id, updated_at DESC, id DESC);
CREATE INDEX chats_updated_idx ON biz.chats (workspace_id, updated_at);

CREATE TABLE biz.chat_messages (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid        NOT NULL,
    chat_id      uuid        NOT NULL,
    role         text        NOT NULL CHECK (role IN ('user', 'assistant')),
    text         text        NOT NULL CHECK (length(text) <= 4000),
    cards        jsonb       NOT NULL DEFAULT '[]',   -- AssistantCard[] in openapi.yaml, built by the server
    focus        jsonb,                               -- AssistantFocus, derived from the cards
    model        text,                                -- the Groq model that worded an assistant reply
    -- assistant replies: 'groq' (the model's text passed the grounding check) or 'template'
    -- (it did not, or the turn ran out of time: the text was built from the cards)
    source       text        CHECK (source IN ('groq', 'template')),
    created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (workspace_id, chat_id) REFERENCES biz.chats (workspace_id, id) ON DELETE CASCADE,
    CHECK ((role = 'user') = (source IS NULL))
);
CREATE INDEX chat_messages_chat_idx ON biz.chat_messages (workspace_id, chat_id, created_at, id);

-- --- briefing cache -----------------------------------------------------------------
-- stamp: a hash of the open stories' keys and scores, the interests and the workspace name;
-- a briefing is worded again (Groq) only when it changes.
CREATE TABLE biz.briefings (
    workspace_id uuid        PRIMARY KEY REFERENCES biz.workspaces (id) ON DELETE CASCADE,
    stamp        text        NOT NULL CHECK (length(stamp) BETWEEN 1 AND 128),
    payload      jsonb       NOT NULL,                -- AssistantBriefing in openapi.yaml
    source       text        NOT NULL CHECK (source IN ('groq', 'template')),
    model        text,
    generated_at timestamptz NOT NULL DEFAULT now()
);

-- --- row-level security -----------------------------------------------------------------
ALTER TABLE biz.chats ENABLE ROW LEVEL SECURITY;
ALTER TABLE biz.chats FORCE ROW LEVEL SECURITY;
ALTER TABLE biz.chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE biz.chat_messages FORCE ROW LEVEL SECURITY;
ALTER TABLE biz.briefings ENABLE ROW LEVEL SECURITY;
ALTER TABLE biz.briefings FORCE ROW LEVEL SECURITY;

-- Chats are private to their user: both settings must match.
CREATE POLICY owner ON biz.chats
    USING (workspace_id = biz.current_workspace_id() AND user_id = biz.current_user_id())
    WITH CHECK (workspace_id = biz.current_workspace_id() AND user_id = biz.current_user_id());
CREATE POLICY owner ON biz.chat_messages
    USING (workspace_id = biz.current_workspace_id()
           AND EXISTS (SELECT 1 FROM biz.chats c WHERE c.workspace_id = chat_messages.workspace_id
                       AND c.id = chat_messages.chat_id AND c.user_id = biz.current_user_id()))
    WITH CHECK (workspace_id = biz.current_workspace_id()
                AND EXISTS (SELECT 1 FROM biz.chats c WHERE c.workspace_id = chat_messages.workspace_id
                            AND c.id = chat_messages.chat_id AND c.user_id = biz.current_user_id()));
-- Retention (worker housekeeping, which runs with a workspace and no user): it may delete
-- a chat only once nobody has written to it for 90 days, and it can read nothing.
CREATE POLICY prune ON biz.chats FOR DELETE
    USING (workspace_id = biz.current_workspace_id() AND biz.current_user_id() IS NULL
           AND updated_at < now() - interval '90 days');

CREATE POLICY tenant ON biz.briefings
    USING (workspace_id = biz.current_workspace_id()) WITH CHECK (workspace_id = biz.current_workspace_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON biz.chats TO rp_app;
GRANT SELECT, INSERT, DELETE ON biz.chat_messages TO rp_app;
GRANT SELECT, INSERT, UPDATE ON biz.briefings TO rp_app;
