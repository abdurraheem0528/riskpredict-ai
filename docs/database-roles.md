# Database roles

Everything lives in one Neon Postgres database with two schemas:

| Schema | Holds | Written by |
|---|---|---|
| `feeds` | public feed data only (events, series, tags, anomalies, health) | GitHub Actions jobs |
| `biz` | each business's own data, isolated by row-level security | API and worker |

## Group roles (created by migration `005_roles.sql`)

All three are `NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`, and own no tables.

| Role | Used by | `feeds` | `biz` |
|---|---|---|---|
| `rp_feeds` | GitHub Actions jobs (`jobs/`) | SELECT, INSERT, UPDATE, DELETE | no access (not even `USAGE` on the schema) |
| `rp_app` | `api` and `worker` | SELECT; INSERT on `watch_terms (kind, term, scope, origin)` only | SELECT/INSERT/UPDATE/DELETE per table, always under RLS; `risk_history` and `audit_log` are SELECT + INSERT only |
| `rp_definer` | nobody logs in as it | – | owns the six `SECURITY DEFINER` functions (five lookups in `007_biz_lookups.sql`, `biz.rate_hit` in `050_serverless_state.sql`); the only role with access to `biz.rate_limits` |

The tables are owned by the role that runs the migrations (on Neon: `neondb_owner`).
`FORCE ROW LEVEL SECURITY` is set on every `biz` table, so even the owner is filtered
unless it has `BYPASSRLS`. Note that `neondb_owner` *does* have `BYPASSRLS`, which is
one more reason the API must never use it.

## Login roles (created by GitHub Actions, never by hand)

Passwords are never stored in the repository. Create the login roles **with SQL**,
not in the Neon Console, CLI or API: roles made there join `neon_superuser`, which
has `BYPASSRLS`, `CREATEROLE` and read/write on every table, so RLS would not apply.

`infra/scripts/create_login_roles.py` does this safely. It connects with the owner
connection string, reads each password from an environment variable or stdin,
creates the role as a plain `LOGIN` member of one group, and then checks it. Nothing
runs on your own computer; two workflows call it with `DATABASE_URL_OWNER`:

| Login | Group | Created by | Password lives |
|---|---|---|---|
| `riskpredict_app` | `rp_app` | **deploy** (`.github/workflows/deploy.yml`), on its first run, or whenever the Vercel project has no `DATABASE_URL_APP` (the first Vercel deploy therefore rotates a login left by an earlier platform); later runs `--check` it, and the `rotate_app_password` input sets a new one | generated inside the job (masked at once), stored only in the Vercel project's environment as part of `DATABASE_URL_APP`; the worker job reads it from there |
| `riskpredict_jobs` | `rp_feeds` | **db-roles** (`.github/workflows/db-roles.yml`), optional | the `RP_PASSWORD_RISKPREDICT_JOBS` secret, then inside `DATABASE_URL_FEEDS` |

The same script still works for self-hosting (below):

```bash
python infra/scripts/create_login_roles.py --role riskpredict_jobs:rp_feeds --role riskpredict_app:rp_app
```

* **Passwords:** Neon requires at least 60 bits of entropy and only accepts them in
  plain text inside `CREATE ROLE ... PASSWORD`, so the script sends them that way over
  TLS. It stores nothing and prints only the role name and what it did. Generate one
  with `python -c "import secrets; print(secrets.token_urlsafe(24))"` into your
  password manager; the script asks for at least 16 characters.
* **Existing roles** keep their password unless you pass `--rotate`.
* **Checks** (also on their own with `--check`): the role can log in, has no
  `SUPERUSER`/`BYPASSRLS`/`CREATEROLE`/`CREATEDB`/`REPLICATION`, is a member of its
  group and of nothing else (so not `neon_superuser`, `pg_read_all_data`,
  `pg_write_all_data`), and owns no tables. Any problem exits with status 1.
* **Other ways in:** `--password-stdin` reads one password per line in `--role` order;
  without either, it prompts when run in a terminal.

Then build the connection strings from the Neon host and database name:

| Secret / env var | Role | Used by |
|---|---|---|
| `DATABASE_URL_OWNER` (GitHub secret) | `neondb_owner` | the "Apply migrations" steps of `feeds.yml`, and the deploy, destroy (`drop_app_role`) and db-roles workflows |
| `DATABASE_URL_MIGRATE` (env var, self-hosting) | owner / superuser | this script's default variable (`--dsn-env` picks another one, as the workflows do with `DATABASE_URL_OWNER`) |
| `DATABASE_URL_FEEDS` (GitHub secret) | `riskpredict_jobs` (member of `rp_feeds`) | fetch, prune and analyse jobs; **direct** host |
| `DATABASE_URL_APP` (Vercel project env only) | `riskpredict_app` (member of `rp_app`) | `api` (Vercel) and `worker` (`worker.yml` reads it from Vercel); **pooled** host, built by Deploy |

Use the **pooled** Neon host (`-pooler`) for `DATABASE_URL_APP`; the API sets its
session context per transaction, which works through PgBouncer's transaction mode.
Deploy derives it from the owner URL by adding `-pooler` to the endpoint id, the first
label of the host (`ep-cool-dew-123456.us-east-2.aws.neon.tech` →
`ep-cool-dew-123456-pooler.us-east-2.aws.neon.tech`), with the same database and TLS
settings.

### Switching the jobs to the `rp_feeds` login (order matters)

`python -m jobs.migrate` needs owner rights (it creates schemas, roles and
functions), and a member of `rp_feeds` cannot run it: Postgres checks `CREATE` on
the schema even for `CREATE TABLE IF NOT EXISTS`. So `feeds.yml` gives the two
"Apply migrations" steps their own secret, **`DATABASE_URL_OWNER`**, and every other
step (fetch, prune, analyse) keeps **`DATABASE_URL_FEEDS`**:

```yaml
DATABASE_URL_FEEDS: ${{ secrets.DATABASE_URL_OWNER || secrets.DATABASE_URL_FEEDS }}  # migrate steps only
```

While `DATABASE_URL_OWNER` is unset the migrate steps fall back to
`DATABASE_URL_FEEDS`, so today's setup (the owner string in `DATABASE_URL_FEEDS`)
keeps working unchanged. To switch over:

1. **Let one `feeds.yml` run finish.** It still uses the owner via
   `DATABASE_URL_FEEDS`, so it applies any pending migrations (005 and later, e.g.
   `030_sanctions_entries`). Check the "Apply migrations" step log ends in
   `applied: ...` or `applied: none`.
2. **Add the owner secret:** repository *Settings → Secrets and variables →
   Actions → New repository secret*, name `DATABASE_URL_OWNER`, value the
   `neondb_owner` connection string (the one `DATABASE_URL_FEEDS` holds today).
3. **Add the jobs password** as the secret `RP_PASSWORD_RISKPREDICT_JOBS`: at least 16
   characters, e.g. 32 random letters and digits from your password manager (Neon wants
   about 60 bits of entropy). Letters, digits, `-` and `_` avoid URL-encoding later.
4. **Create the login role in Actions:** *Actions → db-roles → Run workflow*. It runs
   `create_login_roles.py --dsn-env DATABASE_URL_OWNER --role riskpredict_jobs:rp_feeds`
   with the password from the secret, and prints only the role name, what it did and the
   checks (no `SUPERUSER`, `BYPASSRLS` or `CREATEROLE`; member of `rp_feeds` only; owns
   no tables). An existing role keeps its password unless you tick `rotate`. Without the
   secret the workflow only checks.
5. **Then replace `DATABASE_URL_FEEDS`** with the `riskpredict_jobs` string, as the
   db-roles summary describes: same Neon host and database as `DATABASE_URL_OWNER`,
   `postgresql://riskpredict_jobs:<password>@<host>/<db>?sslmode=require`. Use the
   **direct** host (drop `-pooler` from its first label if it is there); the jobs open
   short connections and don't need PgBouncer.
6. **Verify.** Run `feeds.yml` by hand (*Actions → feeds → Run workflow*, sources
   `usgs`, force on). Expect: "Apply migrations" prints `applied: none` (it ran as
   the owner), "Fetch feeds" shows `usgs ok`, "Prune old rows" prints the database
   size, and the `analyse` job succeeds. Running db-roles again (it checks) should end
   in `ok: every role is a plain member of its group`.

   If "Fetch feeds" fails with `database: could not read state (InsufficientPrivilege)`,
   the login is not in `rp_feeds`; if "Apply migrations" fails the same way, the
   `DATABASE_URL_OWNER` secret is missing or misspelt (the fallback then used the
   `rp_feeds` login).

To undo, delete `DATABASE_URL_OWNER` and put the owner string back into
`DATABASE_URL_FEEDS`.

### Self-hosting (`docker compose`)

The compose Postgres user is a superuser and runs the migrations. Create the login
roles the same way, with `DATABASE_URL_MIGRATE` pointing at the compose database, and
give the `api`/`worker` services the `rp_app` login. Never give the services the
superuser connection string.

## Session context (how RLS knows the workspace)

Every `biz` policy is keyed on two transaction-local settings:

```sql
SELECT set_config('app.workspace_id', '<uuid>', true),   -- true = this transaction only
       set_config('app.user_id',      '<uuid>', true);
```

* With neither set, every `biz` table returns no rows and accepts no writes.
* With only `app.user_id`, a user sees their own `users`, `sessions` and
  `memberships` rows, plus (read-only) the workspaces they belong to.
* **Always use `set_config(..., true)` inside a transaction, never plain `SET`.** A
  session-level setting would stay on a pooled connection and leak into the next
  request.

The API derives both from the verified access token and the `X-Workspace-Id` header,
*after* checking the membership. RLS is a second line of defence against a query that
forgets its `WHERE workspace_id = ...`. It does not replace the API's own checks: any
`rp_app` connection can set any workspace id.

## The six SECURITY DEFINER functions

These are the only ways an `rp_app` connection can see across workspaces (the five
lookups, for the moments before a workspace is known) or reach a table it has no
privilege on (`rate_hit`). Each is owned by `rp_definer`, has `search_path` pinned,
and returns only what is listed.

| Function | Returns | Used for |
|---|---|---|
| `biz.auth_user_by_email(email)` | user_id, password_hash, disabled, locked_until, failed_sign_in_count | sign-in; adding a member by email |
| `biz.auth_session_by_refresh_hash(sha256)` | session_id, user_id, family_id, expires_at, rotated_at, revoked_at | `POST /v1/auth/refresh` |
| `biz.route_drive_channel(channel_id)` | workspace_id, connection_id, watch_token_hash, watch_resource_id | Drive push notifications |
| `biz.route_composio_account(connected_account_id)` | workspace_id, connection_id, provider | Composio triggers |
| `biz.worker_workspace_ids()` | workspace_id | the worker's per-workspace loop |
| `biz.rate_hit(key_hash, limit, window_seconds)` | seconds to wait (0 = allowed) | rate limits shared by every API instance; `key_hash` is an HMAC (key derived from `JWT_SIGNING_KEY`) of e.g. `signin-acct:<email>`, so no email or IP is stored in clear. `rp_app` has no privilege on `biz.rate_limits` itself |

## Tables added for the serverless API (`050_serverless_state.sql`)

| Table | Scoped by | `rp_app` | Holds |
|---|---|---|---|
| `biz.events` | `workspace_id`, forced RLS | SELECT, INSERT, DELETE (+ SELECT on its sequence, for `last_value`) | live updates for `GET /v1/events`; the worker deletes rows older than 24 h |
| `biz.worker_state` | `workspace_id`, forced RLS | SELECT, INSERT, UPDATE | `feeds_seen_at`, `score_pending`, `events_pruned_through`, `lease_until` |
| `biz.rate_limits` | none (forced RLS, a policy for `rp_definer` only) | nothing | fixed-window counters, reached only through `biz.rate_hit` |

## Tables added for the assistant (`070_assistant.sql`)

| Table | Scoped by | `rp_app` | Holds |
|---|---|---|---|
| `biz.chats` | `workspace_id` **and** `user_id`, forced RLS (policy `owner`) | SELECT, INSERT, UPDATE, DELETE | one row per chat; private to the user who started it, not to the whole workspace |
| `biz.chat_messages` | `workspace_id`, and the chat must belong to `app.user_id` (policy `owner`) | SELECT, INSERT, DELETE | questions and replies (text, cards, focus, model, `source` groq/template); deleted with their chat |
| `biz.briefings` | `workspace_id`, forced RLS (policy `tenant`) | SELECT, INSERT, UPDATE | the cached opening briefing, one row per workspace |

The same migration adds `biz.workspaces.interests` (`text[]`, `NULL` = every category; else
1–9 distinct risk categories, a CHECK constraint).

**Pruning without reading.** The worker runs with `app.workspace_id` set and no
`app.user_id`, so the `owner` policy shows it no chat. A second policy on `biz.chats`,
`prune` (`FOR DELETE` only), lets such a connection delete the chats of its workspace whose
`updated_at` is more than 90 days old, and nothing else: the worker's
`DELETE FROM biz.chats` (no `WHERE`) removes exactly the stale chats, their messages go with
them (`ON DELETE CASCADE`), and the worker never reads a chat's contents. A connection with
`app.user_id` set (the API) cannot use `prune`.

## Tables added for uploads (`080_uploads.sql`)

| Table | Scoped by | `rp_app` | Holds |
|---|---|---|---|
| `biz.uploads` | `workspace_id`, forced RLS (policy `tenant`) | SELECT, INSERT, DELETE | the rows read from an uploaded spreadsheet or from checked invoices and purchase orders, as a grid of text cells; deleted with its connection |

The same migration lets `biz.connections.provider` be `upload` (one per workspace, never a
token or a Composio account) and `biz.sources.kind` be `upload`. The two unnamed CHECK
constraints from 006 that it replaces are found by their text, then dropped.

## Tables added for the Agent (`093_agent.sql`)

Private to one person in one workspace: the policy `owner` checks `app.workspace_id` **and** `app.user_id`, as for chats.

| Table | `rp_app` | Holds |
|---|---|---|
| `biz.agent_documents` | SELECT, INSERT, UPDATE, DELETE | a document the person made (every kind): its title, note, one-line summary and current version |
| `biz.agent_document_versions` | SELECT, INSERT, DELETE | the data each version is drawn from; never changed afterwards |
| `biz.agent_tasks` | SELECT, INSERT, UPDATE, DELETE | scheduled reports, watches and, from 095, jobs |
| `biz.agent_results` | SELECT, INSERT, UPDATE | what each run found; one row per occurrence (`UNIQUE (task_id, due_at)`) |
| `biz.agent_files` | SELECT, INSERT, DELETE, UPDATE (`chat_id`) | the text of a file attached to a chat, never the file; it can only be attached to the person's own chat |
| `biz.agent_notes`, `biz.agent_prefs` | SELECT, INSERT, UPDATE (notes also DELETE) | what the person asked the Agent to remember, whether that is on, and their last visit |
| `biz.agent_channel_reads` | SELECT, INSERT, UPDATE | how far the person has read each channel |

A file attached but never sent goes after a day: `biz.agent_files` has a `prune` policy like the one on `biz.chats` (070), so
the worker's `DELETE FROM biz.agent_files` (a workspace, no person, no `WHERE`) removes exactly those and reads none.

Shared: a workspace channel with every member, a private one with its creator and the people in `member_ids`.

| Table | `rp_app` | Holds |
|---|---|---|
| `biz.agent_channels` | SELECT, INSERT, DELETE, UPDATE (`name`, `visibility`, `member_ids`) | channels; who may change or delete one is in the 098 rules below |
| `biz.agent_posts` | SELECT, INSERT, DELETE, UPDATE (`pinned`) | posts, with a frozen copy of a shared document; seen by whoever can see the channel |
| `biz.agent_approvals` | SELECT, INSERT, UPDATE (`decision`, `note`, `decided_at`) | one approval per post; only the approver can decide, once, and never the person who asked |

The policies on posts and approvals look the channel up under the channel's own policy, so removing a person from
`member_ids` ends their access at once. The same migration adds `biz.chats.pinned` (a pinned chat is not pruned) and lets
`rp_app` update `biz.chat_messages.cards`, where a confirmed proposal is marked as done. `093` adds no function.

## Added by `094` to `101`

Every new table has forced RLS and explicit grants. No function is `SECURITY DEFINER`, and `098` takes `EXECUTE` on the
`biz.agent_*` functions away from `PUBLIC`.

| Table | `rp_app` | Who sees it, and what it holds |
|---|---|---|
| `biz.agent_runs` (095) | SELECT, INSERT, UPDATE | its person: one run of a job |
| `biz.agent_updates`, `biz.agent_told` (095) | SELECT, INSERT, UPDATE | its person: what to tell them about, and what was told |
| `biz.agent_looks` (096) | SELECT, INSERT, UPDATE, DELETE | every member; the API lets only an admin change it |
| `biz.agent_templates` (096) | SELECT, INSERT, UPDATE, DELETE | its maker, and everyone when shared; only the maker changes it |
| `biz.agent_folders` (097) | SELECT, INSERT, DELETE, UPDATE (`name`) | its person: folders for chats |
| `biz.agent_shared_notes` (098) | SELECT, INSERT, DELETE, UPDATE (`heading`, `text`) | company notes: all read, editors and above change (not executive accounts). Channel notes: the people on the channel |

Changes to existing tables:

* `094`: `biz.chat_messages.trace`, what a reply looked at.
* `097`: `biz.chats` gets `folder_id` and `branched_from`; the `prune` policy keeps a chat that is in a folder. Pictures
  are allowed in `biz.agent_files`.
* `098`: channels get `purpose`, `builtin`, `members_at` (`UPDATE` on `purpose`, `members_at`); posts get `state`,
  `mentions` (`UPDATE` on `body`, `cards`, `document`, `state`, `created_at`, held by triggers so that nothing a person
  wrote is rewritten); `biz.agent_approvals` allows `UPDATE` of `approver_id`, `approver_name` when the approver has left
  the channel; `biz.agent_notes` gets `heading`, `from_chat_id`. A channel is changed by whoever made it, by an admin when
  everyone is on it, or by its people once the maker has left; never the default one.
* `095`, `099`, `100`, `101`: more kinds of task and document. No new grants.

## Rules for later migrations

* Number new files from the next free number. `jobs.migrate` applies any file it
  has not recorded yet, in filename order, so gaps are fine. A lower number that lands
  later (e.g. `004`) is applied on the next run. Migrations must therefore not depend
  on files with a higher number.
* A new `biz` table needs `workspace_id`, `ENABLE` + `FORCE ROW LEVEL SECURITY`, a
  policy, and explicit grants to `rp_app`. There are deliberately no default
  privileges in `biz`. `tests/test_biz_db.py` fails if a table lacks forced RLS.
* A new `biz` function must end with `REVOKE EXECUTE ... FROM PUBLIC` (tested).
* A new `feeds` table gets `rp_feeds`/`rp_app` access automatically through default
  privileges, as long as the same owner role runs the migration.
* Postgres 16 or later is required: the migrations use `UNIQUE NULLS NOT DISTINCT`,
  `ON DELETE SET NULL (column)` and `GRANT ... WITH SET TRUE`.
