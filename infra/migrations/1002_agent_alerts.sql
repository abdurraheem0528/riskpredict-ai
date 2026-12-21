-- Private in-app watches only; no delivery credentials, webhooks or shared-workspace notifications.
ALTER TABLE biz.agent_tasks DROP CONSTRAINT agent_tasks_kind_check, DROP CONSTRAINT agent_tasks_check;
ALTER TABLE biz.agent_tasks ADD COLUMN entity_id uuid, ADD COLUMN source_id uuid, ADD COLUMN stale_after_hours integer;
ALTER TABLE biz.agent_tasks ADD CONSTRAINT agent_tasks_kind_and_target CHECK (
    (kind='risk_brief' AND num_nonnulls(risk_id,threshold,entity_id,source_id,stale_after_hours)=0) OR
    (kind='score_watch' AND risk_id IS NOT NULL AND threshold IS NOT NULL AND threshold BETWEEN 0 AND 100
        AND num_nonnulls(risk_id,threshold,entity_id,source_id,stale_after_hours)=2) OR
    (kind IN ('supplier_watch','route_watch') AND entity_id IS NOT NULL AND threshold BETWEEN 0 AND 100
        AND threshold IS NOT NULL AND num_nonnulls(risk_id,threshold,entity_id,source_id,stale_after_hours)=2) OR
    (kind='source_stale_watch' AND source_id IS NOT NULL AND stale_after_hours BETWEEN 1 AND 720
        AND stale_after_hours IS NOT NULL AND num_nonnulls(risk_id,threshold,entity_id,source_id,stale_after_hours)=2)
);
CREATE TABLE biz.agent_alert_settings (
    workspace_id uuid NOT NULL, owner_id uuid NOT NULL, enabled boolean NOT NULL DEFAULT true,
    timezone text NOT NULL DEFAULT 'UTC', quiet_start_minute integer, quiet_end_minute integer,
    CHECK ((quiet_start_minute IS NULL AND quiet_end_minute IS NULL) OR
           (quiet_start_minute IS NOT NULL AND quiet_end_minute IS NOT NULL AND
           quiet_start_minute BETWEEN 0 AND 1439 AND quiet_end_minute BETWEEN 0 AND 1439
           AND quiet_start_minute<>quiet_end_minute)),
    PRIMARY KEY(workspace_id,owner_id),
    FOREIGN KEY(workspace_id,owner_id) REFERENCES biz.memberships(workspace_id,user_id) ON DELETE CASCADE
);
CREATE TABLE biz.agent_alert_inbox (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, owner_id uuid NOT NULL,
    task_id uuid NOT NULL, run_id uuid NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now(), available_at timestamptz NOT NULL,
    read_at timestamptz, dismissed_at timestamptz,
    FOREIGN KEY(workspace_id,owner_id,task_id,run_id)
        REFERENCES biz.agent_runs(workspace_id,owner_id,task_id,id) ON DELETE CASCADE
);
CREATE INDEX agent_inbox_available ON biz.agent_alert_inbox(workspace_id,owner_id,available_at DESC)
    WHERE dismissed_at IS NULL;
DO $$
DECLARE name text;
BEGIN
    FOREACH name IN ARRAY ARRAY['agent_alert_settings','agent_alert_inbox'] LOOP
        EXECUTE format('ALTER TABLE biz.%I ENABLE ROW LEVEL SECURITY',name);
        EXECUTE format('ALTER TABLE biz.%I FORCE ROW LEVEL SECURITY',name);
        EXECUTE format('CREATE POLICY private_alerts ON biz.%I USING
            (workspace_id=biz.current_workspace_id() AND owner_id=biz.current_user_id()) WITH CHECK
            (workspace_id=biz.current_workspace_id() AND owner_id=biz.current_user_id())',name);
        EXECUTE format('REVOKE ALL ON biz.%I FROM rp_app',name);
        EXECUTE format('GRANT SELECT,INSERT,UPDATE ON biz.%I TO rp_app',name);
    END LOOP;
END $$;
