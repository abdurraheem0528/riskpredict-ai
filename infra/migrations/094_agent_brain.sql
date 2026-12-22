-- 094_agent_brain.sql: the record of an answer, kept with it.
--
-- What the Agent looked at to write a reply, in words ("Open risks", "4 web pages", "The file invoice.pdf"), shown under
-- the reply. The whole record of a request (what changed, who confirmed it, how it ended) is biz.agent_activity (093),
-- whose rows only their person can read. This column follows biz.chat_messages' own policy and grants (070).

ALTER TABLE biz.chat_messages ADD COLUMN trace jsonb NOT NULL DEFAULT '[]';
