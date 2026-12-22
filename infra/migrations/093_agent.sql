-- 093: the Agent (docs/agent.md; api/agent/).
--
--   biz.agent_documents, _versions  briefs, decks and registers a person made; each version is frozen
--   biz.agent_tasks, _results       scheduled reports and watches, and what each run found
--   biz.agent_files                 the text of files attached to a chat (never the file itself)
--   biz.agent_notes, _prefs         what a person asked the Agent to remember, how much it may do by itself, and when they were last here
--   biz.agent_activity              what was asked, what was looked at, what changed, who confirmed it, and how it ended
--   biz.agent_channels, _posts,     team channels, shared documents and approvals
--       _approvals, _channel_reads
--
-- Documents, tasks, files and notes are private to the person who made them: their policies check
-- app.workspace_id and app.user_id, like biz.chats (070). Channels are shared: a workspace channel with
-- every member, a private one with the people on it. Every table has forced RLS and explicit grants;
-- no SECURITY DEFINER function is added. Nothing is seeded.

-- --- chats: pinning, and confirming a proposal once ------------------------------------------
ALTER TABLE biz.chats ADD COLUMN pinned boolean NOT NULL DEFAULT false;
-- A pinned chat is kept: the worker's 90-day clean-up skips it.
DROP POLICY prune ON biz.chats;
CREATE POLICY prune ON biz.chats FOR DELETE
    USING (workspace_id = biz.current_workspace_id() AND biz.current_user_id() IS NULL
           AND NOT pinned AND updated_at < now() - interval '90 days');
-- A chat the Agent began, or added to while nobody was looking, until it is opened.
ALTER TABLE biz.chats ADD COLUMN unread boolean NOT NULL DEFAULT false;
-- The names in a reply that open something (AssistantLink[] in openapi.yaml), found by the server.
ALTER TABLE biz.chat_messages ADD COLUMN links jsonb NOT NULL DEFAULT '[]';
-- Confirming a proposal card records that it was done, on the card (policy "owner" already limits it).
GRANT UPDATE (cards) ON biz.chat_messages TO rp_app;

-- --- documents ---------------------------------------------------------------------------------
CREATE TABLE biz.agent_documents (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid        NOT NULL,
    user_id      uuid        NOT NULL,
    kind         text        NOT NULL CHECK (kind IN (
        'executive_brief', 'board_deck', 'risk_register', 'supplier_report', 'mitigation_plan',
        'compliance_report', 'scenario_report')),
    title        text        NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
    note         text        NOT NULL DEFAULT '' CHECK (length(note) <= 1000),
    summary      text        NOT NULL DEFAULT '' CHECK (length(summary) <= 300),  -- one line from the data
    version      integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
    origin       text        NOT NULL CHECK (origin IN ('chat', 'form', 'task')),
    as_of        timestamptz NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (workspace_id, user_id, id),
    FOREIGN KEY (workspace_id, user_id) REFERENCES biz.memberships (workspace_id, user_id) ON DELETE CASCADE
);
CREATE INDEX agent_documents_user_idx ON biz.agent_documents (workspace_id, user_id, updated_at DESC, id);

CREATE TABLE biz.agent_document_versions (
    workspace_id uuid        NOT NULL,
    user_id      uuid        NOT NULL,
    document_id  uuid        NOT NULL,
    version      integer     NOT NULL CHECK (version >= 1),
    snapshot     jsonb       NOT NULL,  -- api/agent/snapshot.py: the data the files are drawn from
    as_of        timestamptz NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (document_id, version),
    FOREIGN KEY (workspace_id, user_id, document_id)
        REFERENCES biz.agent_documents (workspace_id, user_id, id) ON DELETE CASCADE
);

-- --- scheduled reports and watches ----------------------------------------------------------------
CREATE TABLE biz.agent_tasks (
    id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  uuid        NOT NULL,
    user_id       uuid        NOT NULL,
    title         text        NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
    kind          text        NOT NULL CHECK (kind IN ('report', 'watch')),
    state         text        NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'paused', 'done')),
    -- report: which document, and when (wall-clock time in the person's time zone)
    document_kind text,
    document_id   uuid        REFERENCES biz.agent_documents (id) ON DELETE SET NULL,  -- each run adds a version
    cadence       text        CHECK (cadence IN ('once', 'daily', 'weekdays', 'weekly', 'monthly')),
    timezone      text        CHECK (length(timezone) <= 64),
    local_time    time,
    weekday       smallint    CHECK (weekday BETWEEN 0 AND 6),    -- 0 = Monday
    month_day     smallint    CHECK (month_day BETWEEN 1 AND 31),  -- a shorter month uses its last day
    on_date       date,
    next_run_at   timestamptz,                                     -- NULL unless active
    -- watch: what, and the limit it is measured against
    target        text        CHECK (target IN ('any_risk', 'risk', 'supplier', 'route', 'source')),
    target_id     uuid,
    target_name   text        CHECK (length(target_name) <= 300),
    threshold     smallint    CHECK (threshold BETWEEN 1 AND 100),
    stale_hours   smallint    CHECK (stale_hours BETWEEN 1 AND 720),
    current_value real,                                            -- score, or hours since the last sync
    above         boolean,                                         -- NULL until the first check
    checked_at    timestamptz,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (workspace_id, user_id, id),
    FOREIGN KEY (workspace_id, user_id) REFERENCES biz.memberships (workspace_id, user_id) ON DELETE CASCADE,
    CHECK (kind <> 'report' OR (document_kind IS NOT NULL AND cadence IS NOT NULL AND timezone IS NOT NULL
        AND local_time IS NOT NULL AND target IS NULL AND (cadence <> 'weekly' OR weekday IS NOT NULL)
        AND (cadence <> 'monthly' OR month_day IS NOT NULL) AND (cadence <> 'once' OR on_date IS NOT NULL))),
    CHECK (kind <> 'watch' OR (target IS NOT NULL AND cadence IS NULL AND next_run_at IS NULL
        AND (target = 'any_risk') = (target_id IS NULL)
        AND (target = 'source') = (stale_hours IS NOT NULL) AND (target = 'source') = (threshold IS NULL)))
);
CREATE INDEX agent_tasks_user_idx ON biz.agent_tasks (workspace_id, user_id, created_at DESC);

CREATE TABLE biz.agent_results (
    id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id     uuid        NOT NULL,
    user_id          uuid        NOT NULL,
    task_id          uuid        NOT NULL,
    due_at           timestamptz NOT NULL,  -- the occurrence; one result each
    status           text        NOT NULL CHECK (status IN ('done', 'failed')),
    headline         text        NOT NULL CHECK (length(headline) BETWEEN 1 AND 300),
    detail           text        CHECK (length(detail) <= 1000),
    document_id      uuid        REFERENCES biz.agent_documents (id) ON DELETE SET NULL,
    document_version integer,
    risk_id          uuid,
    created_at       timestamptz NOT NULL DEFAULT now(),
    read_at          timestamptz,
    UNIQUE (task_id, due_at),
    FOREIGN KEY (workspace_id, user_id, task_id) REFERENCES biz.agent_tasks (workspace_id, user_id, id) ON DELETE CASCADE
);
CREATE INDEX agent_results_user_idx ON biz.agent_results (workspace_id, user_id, created_at DESC);

-- --- files attached to a chat ------------------------------------------------------------------------
CREATE TABLE biz.agent_files (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid        NOT NULL,
    user_id      uuid        NOT NULL,
    chat_id      uuid,                      -- NULL until the message it belongs to is sent
    name         text        NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
    kind         text        NOT NULL CHECK (kind IN ('pdf', 'docx', 'xlsx', 'pptx', 'csv', 'txt')),
    size_bytes   integer     NOT NULL CHECK (size_bytes > 0),
    parts        jsonb       NOT NULL,      -- [{"at": "Page 2", "text": "..."}]
    chars        integer     NOT NULL CHECK (chars >= 0),
    partial      boolean     NOT NULL DEFAULT false,  -- longer than what is kept
    created_at   timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (workspace_id, user_id) REFERENCES biz.memberships (workspace_id, user_id) ON DELETE CASCADE,
    FOREIGN KEY (workspace_id, chat_id) REFERENCES biz.chats (workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX agent_files_chat_idx ON biz.agent_files (workspace_id, chat_id, created_at);
CREATE INDEX agent_files_user_idx ON biz.agent_files (workspace_id, user_id, created_at);

-- --- memory --------------------------------------------------------------------------------------------
CREATE TABLE biz.agent_notes (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid        NOT NULL,
    user_id      uuid        NOT NULL,
    text         text        NOT NULL CHECK (length(text) BETWEEN 1 AND 400),
    created_at   timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (workspace_id, user_id) REFERENCES biz.memberships (workspace_id, user_id) ON DELETE CASCADE
);
CREATE INDEX agent_notes_user_idx ON biz.agent_notes (workspace_id, user_id, created_at DESC);

CREATE TABLE biz.agent_prefs (
    workspace_id uuid        NOT NULL,
    user_id      uuid        NOT NULL,
    memory_on    boolean     NOT NULL DEFAULT true,
    -- ask: it looks and advises. assist: it prepares, the person confirms. auto: tasks also do what the person allowed beforehand.
    mode         text        NOT NULL DEFAULT 'assist' CHECK (mode IN ('ask', 'assist', 'auto')),
    seen_at      timestamptz,               -- this visit
    prev_seen_at timestamptz,               -- the visit before it: "since you were last here"
    opening      jsonb,                     -- what the Agent said when it was last opened: a chat can begin with it
    PRIMARY KEY (workspace_id, user_id),
    FOREIGN KEY (workspace_id, user_id) REFERENCES biz.memberships (workspace_id, user_id) ON DELETE CASCADE
);

-- --- activity ------------------------------------------------------------------------------------------
-- One row for each question, task run or channel answer. Private to the person who asked.
CREATE TABLE biz.agent_activity (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid        NOT NULL,
    user_id      uuid        NOT NULL,
    source       text        NOT NULL CHECK (source IN ('chat', 'task', 'channel')),
    request      text        NOT NULL CHECK (length(request) <= 300),
    looked_at    text[]      NOT NULL DEFAULT '{}',  -- in words: "Open risks", "3 web pages"
    changed      text[]      NOT NULL DEFAULT '{}',  -- in words: "Made the board deck", "Added a task for Bilal"
    outcome      text        NOT NULL CHECK (outcome IN ('done', 'waiting', 'declined', 'failed')),
    approved_by  text        CHECK (length(approved_by) <= 200),  -- who confirmed what others see; NULL when nothing needed it
    chat_id      uuid        REFERENCES biz.chats (id) ON DELETE SET NULL,
    message_id   uuid,       -- the reply
    task_id      uuid        REFERENCES biz.agent_tasks (id) ON DELETE SET NULL,
    channel_id   uuid,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (workspace_id, user_id) REFERENCES biz.memberships (workspace_id, user_id) ON DELETE CASCADE
);
CREATE INDEX agent_activity_user_idx ON biz.agent_activity (workspace_id, user_id, created_at DESC, id);
CREATE INDEX agent_activity_message_idx ON biz.agent_activity (message_id) WHERE message_id IS NOT NULL;

-- --- channels ------------------------------------------------------------------------------------------
CREATE TABLE biz.agent_channels (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid        NOT NULL REFERENCES biz.workspaces (id) ON DELETE CASCADE,
    name         text        NOT NULL CHECK (length(name) BETWEEN 2 AND 40 AND name ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    visibility   text        NOT NULL CHECK (visibility IN ('workspace', 'private')),
    member_ids   uuid[]      NOT NULL DEFAULT '{}' CHECK (cardinality(member_ids) <= 200),  -- private: who else sees it
    created_by   uuid        REFERENCES biz.users (id) ON DELETE SET NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (workspace_id, name),
    UNIQUE (workspace_id, id)
);

CREATE TABLE biz.agent_posts (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid        NOT NULL,
    channel_id   uuid        NOT NULL,
    author_id    uuid        REFERENCES biz.users (id) ON DELETE SET NULL,  -- for an Agent post: who asked it
    author_name  text        NOT NULL CHECK (length(author_name) BETWEEN 1 AND 200),
    from_agent   boolean     NOT NULL DEFAULT false,
    body         text        NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
    reply_to     uuid,
    cards        jsonb       NOT NULL DEFAULT '[]',
    document     jsonb,      -- a shared document: a frozen copy, so it stays readable to the channel
    pinned       boolean     NOT NULL DEFAULT false,
    created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (workspace_id, channel_id, id),
    FOREIGN KEY (workspace_id, channel_id) REFERENCES biz.agent_channels (workspace_id, id) ON DELETE CASCADE,
    FOREIGN KEY (workspace_id, channel_id, reply_to)
        REFERENCES biz.agent_posts (workspace_id, channel_id, id) ON DELETE CASCADE
);
CREATE INDEX agent_posts_channel_idx ON biz.agent_posts (workspace_id, channel_id, created_at DESC, id DESC);

CREATE TABLE biz.agent_approvals (
    post_id       uuid        PRIMARY KEY,
    workspace_id  uuid        NOT NULL,
    channel_id    uuid        NOT NULL,
    requested_by  uuid        REFERENCES biz.users (id) ON DELETE SET NULL,
    approver_id   uuid        NOT NULL REFERENCES biz.users (id) ON DELETE CASCADE,
    approver_name text        NOT NULL CHECK (length(approver_name) BETWEEN 1 AND 200),
    decision      text        CHECK (decision IN ('approved', 'returned')),
    note          text        CHECK (length(note) <= 500),
    decided_at    timestamptz,
    created_at    timestamptz NOT NULL DEFAULT now(),
    CHECK (requested_by IS DISTINCT FROM approver_id),  -- nobody approves their own document
    CHECK ((decision IS NULL) = (decided_at IS NULL)),
    FOREIGN KEY (workspace_id, channel_id, post_id)
        REFERENCES biz.agent_posts (workspace_id, channel_id, id) ON DELETE CASCADE
);
CREATE INDEX agent_approvals_approver_idx ON biz.agent_approvals (workspace_id, approver_id) WHERE decision IS NULL;

CREATE TABLE biz.agent_channel_reads (
    workspace_id uuid        NOT NULL,
    channel_id   uuid        NOT NULL,
    user_id      uuid        NOT NULL,
    read_at      timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (channel_id, user_id),
    FOREIGN KEY (workspace_id, channel_id) REFERENCES biz.agent_channels (workspace_id, id) ON DELETE CASCADE,
    FOREIGN KEY (workspace_id, user_id) REFERENCES biz.memberships (workspace_id, user_id) ON DELETE CASCADE
);

-- --- row-level security -----------------------------------------------------------------------------------
DO $$
DECLARE
    t text;
BEGIN
    -- Private to one person in one workspace.
    FOREACH t IN ARRAY ARRAY['agent_documents', 'agent_document_versions', 'agent_tasks', 'agent_results',
                             'agent_notes', 'agent_prefs', 'agent_activity', 'agent_channel_reads'] LOOP
        EXECUTE format('ALTER TABLE biz.%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE biz.%I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('CREATE POLICY owner ON biz.%I'
            ' USING (workspace_id = biz.current_workspace_id() AND user_id = biz.current_user_id())'
            ' WITH CHECK (workspace_id = biz.current_workspace_id() AND user_id = biz.current_user_id())', t);
    END LOOP;
    FOREACH t IN ARRAY ARRAY['agent_files', 'agent_channels', 'agent_posts', 'agent_approvals'] LOOP
        EXECUTE format('ALTER TABLE biz.%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE biz.%I FORCE ROW LEVEL SECURITY', t);
    END LOOP;
END
$$;

-- A file can only be attached to the person's own chat.
CREATE POLICY owner ON biz.agent_files
    USING (workspace_id = biz.current_workspace_id() AND user_id = biz.current_user_id())
    WITH CHECK (workspace_id = biz.current_workspace_id() AND user_id = biz.current_user_id()
                AND (chat_id IS NULL OR EXISTS (SELECT 1 FROM biz.chats c WHERE c.workspace_id = agent_files.workspace_id
                     AND c.id = agent_files.chat_id AND c.user_id = biz.current_user_id())));
-- Files attached but never sent go after a day: the worker's housekeeping (a workspace, no person) can delete exactly
-- these, and read none (FOR DELETE only, like biz.chats' own prune policy in 070).
CREATE POLICY prune ON biz.agent_files FOR DELETE
    USING (workspace_id = biz.current_workspace_id() AND biz.current_user_id() IS NULL
           AND chat_id IS NULL AND created_at < now() - interval '1 day');

-- Channels: everyone in the workspace, or the people on a private one. Only its creator changes it.
CREATE POLICY visible ON biz.agent_channels FOR SELECT
    USING (workspace_id = biz.current_workspace_id() AND biz.current_user_id() IS NOT NULL
           AND (visibility = 'workspace' OR created_by = biz.current_user_id() OR biz.current_user_id() = ANY (member_ids)));
CREATE POLICY create_own ON biz.agent_channels FOR INSERT
    WITH CHECK (workspace_id = biz.current_workspace_id() AND created_by = biz.current_user_id());
CREATE POLICY change_own ON biz.agent_channels FOR UPDATE
    USING (workspace_id = biz.current_workspace_id() AND created_by = biz.current_user_id())
    WITH CHECK (workspace_id = biz.current_workspace_id() AND created_by = biz.current_user_id());
CREATE POLICY delete_own ON biz.agent_channels FOR DELETE
    USING (workspace_id = biz.current_workspace_id() AND created_by = biz.current_user_id());

-- Posts and approvals follow the channel's own policy (the subquery runs under it).
CREATE POLICY visible ON biz.agent_posts FOR SELECT
    USING (workspace_id = biz.current_workspace_id()
           AND EXISTS (SELECT 1 FROM biz.agent_channels c WHERE c.workspace_id = agent_posts.workspace_id
                       AND c.id = agent_posts.channel_id));
CREATE POLICY write_own ON biz.agent_posts FOR INSERT
    WITH CHECK (workspace_id = biz.current_workspace_id() AND author_id = biz.current_user_id()
                AND EXISTS (SELECT 1 FROM biz.agent_channels c WHERE c.workspace_id = agent_posts.workspace_id
                            AND c.id = agent_posts.channel_id));
CREATE POLICY pin ON biz.agent_posts FOR UPDATE
    USING (workspace_id = biz.current_workspace_id()
           AND EXISTS (SELECT 1 FROM biz.agent_channels c WHERE c.workspace_id = agent_posts.workspace_id
                       AND c.id = agent_posts.channel_id));
CREATE POLICY delete_own ON biz.agent_posts FOR DELETE
    USING (workspace_id = biz.current_workspace_id() AND author_id = biz.current_user_id());

CREATE POLICY visible ON biz.agent_approvals FOR SELECT
    USING (workspace_id = biz.current_workspace_id()
           AND EXISTS (SELECT 1 FROM biz.agent_channels c WHERE c.workspace_id = agent_approvals.workspace_id
                       AND c.id = agent_approvals.channel_id));
CREATE POLICY request ON biz.agent_approvals FOR INSERT
    WITH CHECK (workspace_id = biz.current_workspace_id() AND requested_by = biz.current_user_id()
                AND decision IS NULL
                AND EXISTS (SELECT 1 FROM biz.agent_channels c WHERE c.workspace_id = agent_approvals.workspace_id
                            AND c.id = agent_approvals.channel_id));
-- Only the approver decides, and only once.
CREATE POLICY decide ON biz.agent_approvals FOR UPDATE
    USING (workspace_id = biz.current_workspace_id() AND approver_id = biz.current_user_id() AND decision IS NULL)
    WITH CHECK (workspace_id = biz.current_workspace_id() AND approver_id = biz.current_user_id());

-- --- grants ----------------------------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON biz.agent_documents, biz.agent_tasks, biz.agent_notes TO rp_app;
GRANT SELECT, INSERT, DELETE ON biz.agent_document_versions TO rp_app;  -- a version is never changed
GRANT SELECT, INSERT, UPDATE ON biz.agent_results, biz.agent_prefs, biz.agent_channel_reads TO rp_app;
GRANT SELECT, INSERT ON biz.agent_activity TO rp_app;  -- a record: only how it ended can change
GRANT UPDATE (changed, outcome, approved_by, updated_at) ON biz.agent_activity TO rp_app;
GRANT SELECT, INSERT, DELETE ON biz.agent_files TO rp_app;
GRANT UPDATE (chat_id) ON biz.agent_files TO rp_app;
GRANT SELECT, INSERT, DELETE ON biz.agent_channels TO rp_app;
GRANT UPDATE (name, visibility, member_ids) ON biz.agent_channels TO rp_app;
GRANT SELECT, INSERT, DELETE ON biz.agent_posts TO rp_app;
GRANT UPDATE (pinned) ON biz.agent_posts TO rp_app;
GRANT SELECT, INSERT ON biz.agent_approvals TO rp_app;
GRANT UPDATE (decision, note, decided_at) ON biz.agent_approvals TO rp_app;
