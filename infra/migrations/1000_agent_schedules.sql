-- Preview-only tenant and owner isolated Agent schedules, occurrences and resumable progress.
CREATE TABLE biz.agent_tasks (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL, owner_id uuid NOT NULL, request_id uuid NOT NULL,
    title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
    kind text NOT NULL CHECK (kind IN ('risk_brief','score_watch')),
    cadence text NOT NULL CHECK (cadence IN ('once','daily','weekly')),
    timezone text NOT NULL, first_run_at timestamptz NOT NULL, next_run_at timestamptz,
    risk_id uuid, threshold int, last_above boolean,
    state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','paused','cancelled')),
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((kind='risk_brief' AND risk_id IS NULL AND threshold IS NULL)
        OR (kind='score_watch' AND risk_id IS NOT NULL AND threshold IS NOT NULL AND threshold BETWEEN 0 AND 100)),
    UNIQUE(workspace_id,owner_id,id), UNIQUE(workspace_id,owner_id,request_id),
    FOREIGN KEY(workspace_id,owner_id) REFERENCES biz.memberships(workspace_id,user_id) ON DELETE CASCADE
);
CREATE INDEX agent_tasks_due ON biz.agent_tasks(workspace_id,owner_id,next_run_at) WHERE state='active';
CREATE TABLE biz.agent_runs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL, owner_id uuid NOT NULL, task_id uuid NOT NULL,
    occurrence_key text NOT NULL, scheduled_for timestamptz NOT NULL,
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','completed','failed','cancelled')),
    attempts int NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
    lease uuid, lease_until timestamptz, result jsonb, error_code text,
    created_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz,
    UNIQUE(workspace_id,owner_id,task_id,id), UNIQUE(task_id,occurrence_key),
    FOREIGN KEY(workspace_id,owner_id,task_id) REFERENCES biz.agent_tasks(workspace_id,owner_id,id) ON DELETE CASCADE
);
CREATE INDEX agent_runs_active ON biz.agent_runs(workspace_id,owner_id,created_at)
   WHERE status IN ('queued','running');
CREATE TABLE biz.agent_run_events (
    cursor bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    workspace_id uuid NOT NULL, owner_id uuid NOT NULL, task_id uuid NOT NULL, run_id uuid NOT NULL,
    event text NOT NULL CHECK (event IN ('queued','started','completed','failed','cancelled','retry')),
    at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY(workspace_id,owner_id,task_id,run_id)
        REFERENCES biz.agent_runs(workspace_id,owner_id,task_id,id) ON DELETE CASCADE
);
CREATE INDEX agent_events_by_run ON biz.agent_run_events(run_id,cursor);
DO $$
DECLARE name text;
BEGIN
    FOREACH name IN ARRAY ARRAY['agent_tasks','agent_runs','agent_run_events'] LOOP
        EXECUTE format('ALTER TABLE biz.%I ENABLE ROW LEVEL SECURITY', name);
        EXECUTE format('ALTER TABLE biz.%I FORCE ROW LEVEL SECURITY', name);
        EXECUTE format('CREATE POLICY private_agent ON biz.%I USING
            (workspace_id = biz.current_workspace_id() AND owner_id = biz.current_user_id())
            WITH CHECK (workspace_id = biz.current_workspace_id() AND owner_id = biz.current_user_id())',name);
        -- Undo any broader privileges inherited from default privileges.
        EXECUTE format('REVOKE ALL ON biz.%I FROM rp_app',name);
    END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON biz.agent_tasks,biz.agent_runs TO rp_app;
GRANT SELECT, INSERT ON biz.agent_run_events TO rp_app;
GRANT USAGE ON SEQUENCE biz.agent_run_events_cursor_seq TO rp_app;
