-- 095: work in the person's own words, its runs, and what the Agent tells them by itself (api/agent/jobs.py, notices.py).
--
--   biz.agent_tasks   a third kind, 'job'; a watch may also carry work to do when it fires
--   biz.agent_runs    one attempt at a job: waiting, running with its steps, and how it ended
--   biz.agent_updates which developments a person wants to hear about, and when they last got a summary
--   biz.agent_told    what they have been told already, so nothing is said twice
--
-- All private to their person, like 093. It only adds: the kind check is widened, nothing is taken away.

ALTER TABLE biz.agent_tasks DROP CONSTRAINT agent_tasks_kind_check;
ALTER TABLE biz.agent_tasks ADD CONSTRAINT agent_tasks_kind_check CHECK (kind IN ('report', 'watch', 'job'));
ALTER TABLE biz.agent_tasks
    ADD COLUMN instruction     text CHECK (length(instruction) BETWEEN 1 AND 1000),
    ADD COLUMN research        boolean NOT NULL DEFAULT false,
    ADD COLUMN only_new        boolean NOT NULL DEFAULT false,
    -- What the person allowed beforehand. Carried out only when they are on Auto.
    ADD COLUMN post_channel_id uuid,
    ADD COLUMN give_tasks      boolean NOT NULL DEFAULT false,
    -- The job's own conversation, made on the first run.
    ADD COLUMN chat_id         uuid REFERENCES biz.chats (id) ON DELETE SET NULL;
ALTER TABLE biz.agent_tasks ADD CONSTRAINT agent_tasks_job_check CHECK (
    kind <> 'job' OR (instruction IS NOT NULL AND target IS NULL AND document_kind IS NULL
        AND (cadence IS NULL) = (local_time IS NULL) AND (cadence IS NULL OR timezone IS NOT NULL)
        AND (cadence IS NOT NULL OR next_run_at IS NULL) AND (cadence <> 'weekly' OR weekday IS NOT NULL)
        AND (cadence <> 'monthly' OR month_day IS NOT NULL) AND (cadence <> 'once' OR on_date IS NOT NULL)));

CREATE TABLE biz.agent_runs (
    id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id     uuid        NOT NULL,
    user_id          uuid        NOT NULL,
    task_id          uuid        NOT NULL,
    state            text        NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'done', 'failed', 'stopped')),
    trigger          text        NOT NULL CHECK (trigger IN ('hand', 'schedule', 'watch')),
    due_at           timestamptz NOT NULL,  -- the moment it was for; one run each
    cause            text        CHECK (length(cause) <= 300),  -- what a watch said when it started this
    steps            jsonb       NOT NULL DEFAULT '[]',
    answer           text        CHECK (length(answer) <= 4000),
    error            text        CHECK (length(error) <= 300),
    message_id       uuid,                  -- the reply in the job's conversation
    document_id      uuid        REFERENCES biz.agent_documents (id) ON DELETE SET NULL,
    stop_asked       boolean     NOT NULL DEFAULT false,
    created_at       timestamptz NOT NULL DEFAULT now(),
    started_at       timestamptz,
    beat_at          timestamptz,           -- the last sign of life
    finished_at      timestamptz,
    UNIQUE (task_id, due_at),
    FOREIGN KEY (workspace_id, user_id, task_id) REFERENCES biz.agent_tasks (workspace_id, user_id, id) ON DELETE CASCADE
);
-- One run of a job at a time.
CREATE UNIQUE INDEX agent_runs_one_idx ON biz.agent_runs (task_id) WHERE state IN ('queued', 'running');
CREATE INDEX agent_runs_task_idx ON biz.agent_runs (workspace_id, user_id, task_id, created_at DESC);

CREATE TABLE biz.agent_updates (
    workspace_id uuid        NOT NULL,
    user_id      uuid        NOT NULL,
    critical     text        NOT NULL DEFAULT 'now' CHECK (critical IN ('now', 'daily', 'weekly', 'never')),
    high         text        NOT NULL DEFAULT 'now' CHECK (high IN ('now', 'daily', 'weekly', 'never')),
    medium       text        NOT NULL DEFAULT 'daily' CHECK (medium IN ('now', 'daily', 'weekly', 'never')),
    low          text        NOT NULL DEFAULT 'never' CHECK (low IN ('now', 'daily', 'weekly', 'never')),
    started_at   timestamptz,           -- what was open then is not news
    daily_at     timestamptz,
    weekly_at    timestamptz,
    PRIMARY KEY (workspace_id, user_id),
    FOREIGN KEY (workspace_id, user_id) REFERENCES biz.memberships (workspace_id, user_id) ON DELETE CASCADE
);

CREATE TABLE biz.agent_told (
    workspace_id uuid        NOT NULL,
    user_id      uuid        NOT NULL,
    story        text        NOT NULL CHECK (length(story) <= 300),  -- one kind of risk at one place
    rank         smallint    NOT NULL CHECK (rank BETWEEN 0 AND 3),  -- the highest level they heard about
    told_at      timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, user_id, story),
    FOREIGN KEY (workspace_id, user_id) REFERENCES biz.memberships (workspace_id, user_id) ON DELETE CASCADE
);

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['agent_runs', 'agent_updates', 'agent_told'] LOOP
        EXECUTE format('ALTER TABLE biz.%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE biz.%I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('CREATE POLICY owner ON biz.%I'
            ' USING (workspace_id = biz.current_workspace_id() AND user_id = biz.current_user_id())'
            ' WITH CHECK (workspace_id = biz.current_workspace_id() AND user_id = biz.current_user_id())', t);
    END LOOP;
END
$$;

GRANT SELECT, INSERT, UPDATE ON biz.agent_runs, biz.agent_updates, biz.agent_told TO rp_app;
