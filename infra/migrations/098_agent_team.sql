-- 098: channels where the Agent works with the team, and a memory with three places (api/agent/channels.py, memory.py).
--
--   biz.agent_channels   + purpose, builtin (the channel every workspace has), members_at
--   biz.agent_posts      + state (the Agent still working), mentions
--   biz.agent_notes      + heading, where it was said
--   biz.agent_shared_notes   what the company, or one channel, asked the Agent to remember
--
-- Adds only; no SECURITY DEFINER function; nothing is seeded (the default channel is made when a workspace's
-- channels are first listed).

ALTER TABLE biz.agent_channels ADD COLUMN purpose text NOT NULL DEFAULT '' CHECK (length(purpose) <= 200);
ALTER TABLE biz.agent_channels ADD COLUMN builtin boolean NOT NULL DEFAULT false;
-- When the list of people was last chosen. Someone who joined the workspace after it was not chosen by it.
ALTER TABLE biz.agent_channels ADD COLUMN members_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE biz.agent_channels ADD CONSTRAINT agent_channels_builtin CHECK
    (NOT builtin OR (name = 'riskpredict-ai' AND visibility = 'workspace' AND created_by IS NULL));
GRANT UPDATE (purpose, members_at) ON biz.agent_channels TO rp_app;

-- Who is on a channel. Someone who left the workspace and came back is a new member: an earlier place on a
-- private channel, or having made it, does not let them in again. These two run as whoever asks.
CREATE FUNCTION biz.agent_on_channel(p_workspace uuid, p_visibility text, p_created_by uuid, p_created_at timestamptz,
                                     p_members uuid[], p_members_at timestamptz, p_user uuid)
    RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS (SELECT 1 FROM biz.memberships m WHERE m.workspace_id = p_workspace AND m.user_id = p_user
                   AND (p_visibility = 'workspace'
                        OR (m.user_id = p_created_by AND m.created_at <= p_created_at)
                        OR (m.user_id = ANY (p_members) AND m.created_at <= p_members_at)))
$$;

-- Who may rename, open, close or delete one: whoever made it; a workspace admin, for a channel everyone is on;
-- and, once its maker has left, the people on a private one. Never the channel every workspace has.
CREATE FUNCTION biz.agent_manages_channel(p_workspace uuid, p_visibility text, p_created_by uuid, p_created_at timestamptz,
                                          p_members uuid[], p_members_at timestamptz, p_builtin boolean, p_user uuid)
    RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT NOT p_builtin
       AND biz.agent_on_channel(p_workspace, p_visibility, p_created_by, p_created_at, p_members, p_members_at, p_user)
       AND (
            EXISTS (SELECT 1 FROM biz.memberships m WHERE m.workspace_id = p_workspace AND m.user_id = p_user
                    AND ((m.user_id = p_created_by AND m.created_at <= p_created_at)
                         OR (p_visibility = 'workspace' AND m.role IN ('owner', 'admin'))))
            OR (p_visibility = 'private' AND NOT EXISTS (
                    SELECT 1 FROM biz.memberships m WHERE m.workspace_id = p_workspace AND m.user_id = p_created_by
                    AND m.created_at <= p_created_at)))
$$;
GRANT EXECUTE ON FUNCTION biz.agent_on_channel(uuid, text, uuid, timestamptz, uuid[], timestamptz, uuid),
    biz.agent_manages_channel(uuid, text, uuid, timestamptz, uuid[], timestamptz, boolean, uuid) TO rp_app;

DROP POLICY visible ON biz.agent_channels;
CREATE POLICY visible ON biz.agent_channels FOR SELECT
    USING (workspace_id = biz.current_workspace_id() AND biz.current_user_id() IS NOT NULL
           AND (visibility = 'workspace' OR biz.agent_on_channel(workspace_id, visibility, created_by, created_at,
                member_ids, members_at, biz.current_user_id())));
DROP POLICY create_own ON biz.agent_channels;
CREATE POLICY create_own ON biz.agent_channels FOR INSERT
    WITH CHECK (workspace_id = biz.current_workspace_id() AND created_by = biz.current_user_id() AND NOT builtin);
CREATE POLICY create_default ON biz.agent_channels FOR INSERT
    WITH CHECK (workspace_id = biz.current_workspace_id() AND biz.current_user_id() IS NOT NULL
                AND builtin AND created_by IS NULL);
DROP POLICY change_own ON biz.agent_channels;
CREATE POLICY change_own ON biz.agent_channels FOR UPDATE
    USING (workspace_id = biz.current_workspace_id() AND biz.agent_manages_channel(workspace_id, visibility, created_by,
           created_at, member_ids, members_at, builtin, biz.current_user_id()))
    WITH CHECK (workspace_id = biz.current_workspace_id() AND NOT builtin);
DROP POLICY delete_own ON biz.agent_channels;
CREATE POLICY delete_own ON biz.agent_channels FOR DELETE
    USING (workspace_id = biz.current_workspace_id() AND biz.agent_manages_channel(workspace_id, visibility, created_by,
           created_at, member_ids, members_at, builtin, biz.current_user_id()));

-- --- posts --------------------------------------------------------------------------------------------------------
ALTER TABLE biz.agent_posts ADD COLUMN state text NOT NULL DEFAULT 'done' CHECK (state IN ('done', 'working'));
ALTER TABLE biz.agent_posts ADD COLUMN mentions uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(mentions) <= 200);
-- The Agent's answer is written into the post that said it was working, and a confirmed card is marked on it.
-- An answer still being worked on goes when the person it is for is taken off the channel: it would never be saved.
CREATE POLICY unfinished ON biz.agent_posts FOR DELETE
    USING (workspace_id = biz.current_workspace_id() AND from_agent AND state = 'working'
           AND EXISTS (SELECT 1 FROM biz.agent_channels c WHERE c.workspace_id = agent_posts.workspace_id
                       AND c.id = agent_posts.channel_id));
GRANT UPDATE (body, cards, document, state, created_at) ON biz.agent_posts TO rp_app;
-- What a person wrote is never rewritten: only the asker's own unfinished answer is filled in, and only the
-- Agent's posts carry cards.
-- "UPDATE OF": naming the column at all is enough, changed or not.
CREATE FUNCTION biz.agent_post_kept() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT (OLD.from_agent AND OLD.state = 'working' AND OLD.author_id = biz.current_user_id()) THEN
        RAISE insufficient_privilege USING MESSAGE = 'a post cannot be rewritten';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER agent_post_kept BEFORE UPDATE OF body, state, created_at, document ON biz.agent_posts
    FOR EACH ROW EXECUTE FUNCTION biz.agent_post_kept();
CREATE FUNCTION biz.agent_post_cards() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT OLD.from_agent THEN
        RAISE insufficient_privilege USING MESSAGE = 'only the Agent''s posts carry cards';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER agent_post_cards BEFORE UPDATE OF cards ON biz.agent_posts FOR EACH ROW EXECUTE FUNCTION biz.agent_post_cards();

-- An approval whose approver is gone from the channel can be given to someone else, by whoever asked for it or
-- by someone who manages the channel. The trigger is the rule: policies for UPDATE are OR'ed, so the approver's own
-- policy must not become a way to hand an approval on.
CREATE FUNCTION biz.agent_may_reassign(p_workspace uuid, p_channel uuid, p_approver uuid, p_requester uuid, p_user uuid)
    RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS (SELECT 1 FROM biz.agent_channels c WHERE c.workspace_id = p_workspace AND c.id = p_channel
        AND NOT biz.agent_on_channel(c.workspace_id, c.visibility, c.created_by, c.created_at, c.member_ids,
                                     c.members_at, p_approver)
        AND (p_requester = p_user OR biz.agent_manages_channel(c.workspace_id, c.visibility, c.created_by, c.created_at,
                                                               c.member_ids, c.members_at, c.builtin, p_user)))
$$;
GRANT EXECUTE ON FUNCTION biz.agent_may_reassign(uuid, uuid, uuid, uuid, uuid) TO rp_app;
CREATE FUNCTION biz.agent_approval_kept() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.decision IS NOT NULL OR NEW.decision IS NOT NULL OR NOT coalesce(biz.agent_may_reassign(
            OLD.workspace_id, OLD.channel_id, OLD.approver_id, OLD.requested_by, biz.current_user_id()), false) THEN
        RAISE insufficient_privilege USING MESSAGE = 'this approval cannot be given to someone else';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER agent_approval_kept BEFORE UPDATE OF approver_id, approver_name ON biz.agent_approvals
    FOR EACH ROW EXECUTE FUNCTION biz.agent_approval_kept();
CREATE POLICY reassign ON biz.agent_approvals FOR UPDATE
    USING (workspace_id = biz.current_workspace_id() AND decision IS NULL
           AND biz.agent_may_reassign(workspace_id, channel_id, approver_id, requested_by, biz.current_user_id()))
    WITH CHECK (workspace_id = biz.current_workspace_id() AND decision IS NULL);
GRANT UPDATE (approver_id, approver_name) ON biz.agent_approvals TO rp_app;

-- --- memory -------------------------------------------------------------------------------------------------------
ALTER TABLE biz.agent_notes ADD COLUMN heading text NOT NULL DEFAULT ''
    CHECK (heading IN ('', 'reports', 'responsibilities', 'following', 'talking', 'decisions'));
ALTER TABLE biz.agent_notes ADD COLUMN from_chat_id uuid REFERENCES biz.chats (id) ON DELETE SET NULL;

CREATE TABLE biz.agent_shared_notes (
    id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id    uuid        NOT NULL REFERENCES biz.workspaces (id) ON DELETE CASCADE,
    channel_id      uuid,       -- NULL: the company's
    heading         text        NOT NULL DEFAULT '' CHECK (heading IN
        ('', 'objectives', 'suppliers', 'risk_tolerance', 'policies', 'mitigation', 'reporting')),
    text            text        NOT NULL CHECK (length(text) BETWEEN 1 AND 400),
    added_by        uuid        REFERENCES biz.users (id) ON DELETE SET NULL,
    added_name      text        NOT NULL CHECK (length(added_name) BETWEEN 1 AND 200),  -- kept after they leave
    from_chat_id    uuid        REFERENCES biz.chats (id) ON DELETE SET NULL,
    from_channel_id uuid        REFERENCES biz.agent_channels (id) ON DELETE SET NULL,
    created_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (workspace_id, channel_id) REFERENCES biz.agent_channels (workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX agent_shared_notes_idx ON biz.agent_shared_notes (workspace_id, channel_id, created_at DESC);
ALTER TABLE biz.agent_shared_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE biz.agent_shared_notes FORCE ROW LEVEL SECURITY;

-- Everyone reads the company's; a channel's follow the channel. Editors and above change the company's (an
-- executive account is view only); the people on a channel change its own.
CREATE POLICY visible ON biz.agent_shared_notes FOR SELECT
    USING (workspace_id = biz.current_workspace_id() AND biz.current_user_id() IS NOT NULL
           AND (channel_id IS NULL OR EXISTS (SELECT 1 FROM biz.agent_channels c
                WHERE c.workspace_id = agent_shared_notes.workspace_id AND c.id = agent_shared_notes.channel_id)));
CREATE FUNCTION biz.agent_may_note(p_workspace uuid, p_channel uuid, p_user uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT CASE WHEN p_channel IS NULL THEN
        EXISTS (SELECT 1 FROM biz.memberships m WHERE m.workspace_id = p_workspace AND m.user_id = p_user
                AND m.role IN ('owner', 'admin', 'editor') AND m.portal_role IS DISTINCT FROM 'executive')
    ELSE EXISTS (SELECT 1 FROM biz.agent_channels c WHERE c.workspace_id = p_workspace AND c.id = p_channel)
    END
$$;
GRANT EXECUTE ON FUNCTION biz.agent_may_note(uuid, uuid, uuid) TO rp_app;
CREATE POLICY add_own ON biz.agent_shared_notes FOR INSERT
    WITH CHECK (workspace_id = biz.current_workspace_id() AND added_by = biz.current_user_id()
                AND biz.agent_may_note(workspace_id, channel_id, biz.current_user_id()));
CREATE POLICY change ON biz.agent_shared_notes FOR UPDATE
    USING (workspace_id = biz.current_workspace_id() AND biz.agent_may_note(workspace_id, channel_id, biz.current_user_id()))
    WITH CHECK (workspace_id = biz.current_workspace_id() AND biz.agent_may_note(workspace_id, channel_id, biz.current_user_id()));
CREATE POLICY remove ON biz.agent_shared_notes FOR DELETE
    USING (workspace_id = biz.current_workspace_id() AND biz.agent_may_note(workspace_id, channel_id, biz.current_user_id()));
GRANT SELECT, INSERT, DELETE ON biz.agent_shared_notes TO rp_app;
GRANT UPDATE (heading, text) ON biz.agent_shared_notes TO rp_app;

-- Nothing in biz may be run by everyone: rp_app keeps the grants above, and a trigger needs none.
DO $$
DECLARE f regprocedure;
BEGIN
    FOR f IN SELECT oid::regprocedure FROM pg_proc WHERE pronamespace = 'biz'::regnamespace AND proname LIKE 'agent\_%' LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    END LOOP;
END
$$;
