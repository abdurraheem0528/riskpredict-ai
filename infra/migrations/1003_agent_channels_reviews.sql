-- Preview-only collaboration. No email, external connector, or execution/dispatch table.
CREATE TABLE biz.agent_channels (
    id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES biz.workspaces ON DELETE CASCADE,
    created_by uuid NOT NULL REFERENCES biz.users ON DELETE CASCADE,
    name text NOT NULL CHECK (name ~ '^[a-z0-9][a-z0-9-]{1,58}[a-z0-9]$'),
    visibility text NOT NULL CHECK(visibility IN ('workspace','restricted')),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(workspace_id,name), UNIQUE(workspace_id,id), UNIQUE(workspace_id,id,created_by)
);
CREATE TABLE biz.agent_channel_members (
    workspace_id uuid NOT NULL, channel_id uuid NOT NULL, manager_id uuid NOT NULL, user_id uuid NOT NULL,
    channel_role text NOT NULL CHECK(channel_role IN ('read','post')),
    PRIMARY KEY (workspace_id,channel_id,user_id),
    FOREIGN KEY (workspace_id,channel_id,manager_id) REFERENCES biz.agent_channels(workspace_id,id,created_by) ON DELETE CASCADE,
    FOREIGN KEY (workspace_id,user_id) REFERENCES biz.memberships(workspace_id,user_id) ON DELETE CASCADE
);
CREATE TABLE biz.agent_channel_posts (
    id uuid PRIMARY KEY, workspace_id uuid NOT NULL, channel_id uuid NOT NULL, author_id uuid NOT NULL REFERENCES biz.users ON DELETE CASCADE,
    body text NOT NULL CHECK (length(body) BETWEEN 1 AND 2000), parent_id uuid,
    mentions uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(mentions)<=12), pinned boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE(workspace_id,channel_id,id),
    FOREIGN KEY(workspace_id,channel_id) REFERENCES biz.agent_channels(workspace_id,id) ON DELETE CASCADE,
    FOREIGN KEY(workspace_id,channel_id,parent_id) REFERENCES biz.agent_channel_posts(workspace_id,channel_id,id) ON DELETE CASCADE
);
CREATE INDEX agent_channel_posts_order ON biz.agent_channel_posts(workspace_id,channel_id,created_at,id);
CREATE TABLE biz.agent_channel_reads (
    workspace_id uuid NOT NULL,channel_id uuid NOT NULL,user_id uuid NOT NULL,last_read timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(workspace_id,channel_id,user_id),
    FOREIGN KEY(workspace_id,channel_id) REFERENCES biz.agent_channels(workspace_id,id) ON DELETE CASCADE,
    FOREIGN KEY(workspace_id,user_id) REFERENCES biz.memberships(workspace_id,user_id) ON DELETE CASCADE
);
CREATE TABLE biz.agent_draft_reviews (
    id uuid PRIMARY KEY,workspace_id uuid NOT NULL,channel_id uuid NOT NULL,
    requested_by uuid NOT NULL REFERENCES biz.users ON DELETE CASCADE, reviewer_id uuid NOT NULL REFERENCES biz.users ON DELETE CASCADE,
    kind text NOT NULL CHECK(kind IN ('report_draft','mitigation_note','scenario_note','supplier_message_draft')),
    title text NOT NULL CHECK(length(title) BETWEEN 1 AND 160),draft_text text NOT NULL CHECK(length(draft_text) BETWEEN 1 AND 4000),
    created_at timestamptz NOT NULL DEFAULT now(),expires_at timestamptz NOT NULL DEFAULT(now()+interval '24 hours'),
    CHECK(reviewer_id<>requested_by), UNIQUE(workspace_id,id,reviewer_id),
    FOREIGN KEY(workspace_id,channel_id) REFERENCES biz.agent_channels(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX agent_review_inbox ON biz.agent_draft_reviews(workspace_id,reviewer_id,created_at DESC);
CREATE TABLE biz.agent_draft_decisions (
    workspace_id uuid NOT NULL,review_id uuid NOT NULL,reviewer_id uuid NOT NULL,
    decision text NOT NULL CHECK(decision IN ('approved','rejected')),reason text NOT NULL DEFAULT '' CHECK(length(reason)<=400),
    decided_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(workspace_id,review_id),
    FOREIGN KEY(workspace_id,review_id,reviewer_id) REFERENCES biz.agent_draft_reviews(workspace_id,id,reviewer_id) ON DELETE CASCADE
);
CREATE TRIGGER agent_reviews_immutable BEFORE UPDATE ON biz.agent_draft_reviews FOR EACH ROW EXECUTE FUNCTION biz.reject_update();
CREATE TRIGGER agent_decisions_immutable BEFORE UPDATE ON biz.agent_draft_decisions FOR EACH ROW EXECUTE FUNCTION biz.reject_update();

ALTER TABLE biz.agent_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE biz.agent_channels FORCE ROW LEVEL SECURITY;
ALTER TABLE biz.agent_channel_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE biz.agent_channel_members FORCE ROW LEVEL SECURITY;
-- This policy does not recurse through channels. The FK binds manager_id to the creator.
CREATE POLICY roster ON biz.agent_channel_members USING(workspace_id=biz.current_workspace_id() AND
 (user_id=biz.current_user_id() OR manager_id=biz.current_user_id()))
 WITH CHECK(workspace_id=biz.current_workspace_id() AND manager_id=biz.current_user_id());
CREATE POLICY channel_read ON biz.agent_channels FOR SELECT USING(workspace_id=biz.current_workspace_id() AND
 EXISTS(SELECT 1 FROM biz.memberships m WHERE m.workspace_id=agent_channels.workspace_id AND m.user_id=biz.current_user_id())
 AND(visibility='workspace' OR created_by=biz.current_user_id() OR EXISTS(SELECT 1 FROM biz.agent_channel_members m
  WHERE m.workspace_id=agent_channels.workspace_id AND m.channel_id=agent_channels.id AND m.user_id=biz.current_user_id())));
CREATE POLICY channel_create ON biz.agent_channels FOR INSERT WITH CHECK(workspace_id=biz.current_workspace_id() AND created_by=biz.current_user_id());
ALTER TABLE biz.agent_channel_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE biz.agent_channel_posts FORCE ROW LEVEL SECURITY;
CREATE POLICY channel_posts_read ON biz.agent_channel_posts FOR SELECT USING(workspace_id=biz.current_workspace_id() AND
 EXISTS(SELECT 1 FROM biz.agent_channels c WHERE c.workspace_id=agent_channel_posts.workspace_id AND c.id=agent_channel_posts.channel_id));
CREATE POLICY channel_posts_insert ON biz.agent_channel_posts FOR INSERT WITH CHECK (
  workspace_id=biz.current_workspace_id() AND author_id=biz.current_user_id()
  AND EXISTS(SELECT 1 FROM biz.memberships m WHERE m.workspace_id=agent_channel_posts.workspace_id
    AND m.user_id=biz.current_user_id() AND m.role IN ('owner','admin','editor') AND m.portal_role<>'executive')
  AND EXISTS(SELECT 1 FROM biz.agent_channels c WHERE c.workspace_id=agent_channel_posts.workspace_id AND c.id=agent_channel_posts.channel_id
    AND (c.visibility='workspace' OR c.created_by=biz.current_user_id() OR EXISTS(SELECT 1 FROM biz.agent_channel_members cm
    WHERE cm.workspace_id=c.workspace_id AND cm.channel_id=c.id AND cm.user_id=biz.current_user_id() AND cm.channel_role='post'))));
CREATE POLICY channel_posts_pin ON biz.agent_channel_posts FOR UPDATE USING (
  workspace_id=biz.current_workspace_id() AND EXISTS(SELECT 1 FROM biz.agent_channels c WHERE c.workspace_id=agent_channel_posts.workspace_id
     AND c.id=agent_channel_posts.channel_id AND c.created_by=biz.current_user_id()));
ALTER TABLE biz.agent_channel_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE biz.agent_channel_reads FORCE ROW LEVEL SECURITY;
CREATE POLICY channel_reads ON biz.agent_channel_reads USING(workspace_id=biz.current_workspace_id() AND user_id=biz.current_user_id()
 AND EXISTS(SELECT 1 FROM biz.agent_channels c WHERE c.workspace_id=agent_channel_reads.workspace_id AND c.id=agent_channel_reads.channel_id));
ALTER TABLE biz.agent_draft_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE biz.agent_draft_reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY draft_read ON biz.agent_draft_reviews FOR SELECT USING(workspace_id=biz.current_workspace_id() AND
 biz.current_user_id() IN(requested_by, reviewer_id) AND EXISTS(SELECT 1 FROM biz.agent_channels c WHERE c.workspace_id=agent_draft_reviews.workspace_id AND c.id=agent_draft_reviews.channel_id));
CREATE POLICY draft_submit ON biz.agent_draft_reviews FOR INSERT WITH CHECK(workspace_id=biz.current_workspace_id() AND requested_by=biz.current_user_id()
 AND EXISTS(SELECT 1 FROM biz.agent_channels c WHERE c.workspace_id=agent_draft_reviews.workspace_id AND c.id=agent_draft_reviews.channel_id));
ALTER TABLE biz.agent_draft_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE biz.agent_draft_decisions FORCE ROW LEVEL SECURITY;
CREATE POLICY decisions_read ON biz.agent_draft_decisions FOR SELECT USING(workspace_id=biz.current_workspace_id() AND
 EXISTS(SELECT 1 FROM biz.agent_draft_reviews r WHERE r.workspace_id=agent_draft_decisions.workspace_id AND r.id=agent_draft_decisions.review_id));
CREATE POLICY decisions_submit ON biz.agent_draft_decisions FOR INSERT WITH CHECK(workspace_id=biz.current_workspace_id() AND reviewer_id=biz.current_user_id()
 AND EXISTS(SELECT 1 FROM biz.agent_draft_reviews r WHERE r.workspace_id=agent_draft_decisions.workspace_id AND r.id=agent_draft_decisions.review_id AND r.expires_at>now()));
GRANT SELECT,INSERT ON biz.agent_channels,biz.agent_channel_posts,biz.agent_draft_reviews,biz.agent_draft_decisions TO rp_app;
GRANT UPDATE(pinned) ON biz.agent_channel_posts TO rp_app;
GRANT SELECT,INSERT,DELETE ON biz.agent_channel_members TO rp_app;
GRANT UPDATE(channel_role) ON biz.agent_channel_members TO rp_app;
GRANT SELECT,INSERT,UPDATE(last_read) ON biz.agent_channel_reads TO rp_app;
