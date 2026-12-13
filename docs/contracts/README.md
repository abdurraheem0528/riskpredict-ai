# Contracts

These are the shared rules for the four parallel pieces of work. Each file is the
source of truth for its boundary. If something here is wrong, change the contract in
its own PR first, then the code.

| File | Boundary | Implemented by | Consumed by |
|---|---|---|---|
| [`openapi.yaml`](openapi.yaml) | HTTP API (live updates polled from `GET /v1/events`) + inbound webhooks | B (`api/`) | D (`web/`) |
| [`risk-engine.md`](risk-engine.md) | Python interface, scoring and matching rules | C (`engine/`) | B (worker and API) |
| [`feeds-schema.md`](feeds-schema.md) | the `feeds` tables as they are on `main` | jobs / E (`jobs/`) | B, C, D |
| [`../database-roles.md`](../database-roles.md) | roles, RLS session context, login roles | this PR | B, C, E |
| `infra/migrations/005–007` | the `biz` schema | this PR | B, C |

CI checks the contract on every PR. `tests/test_contracts.py` validates the spec and
compares its enums with the SQL CHECK constraints. The `contracts` job lints it with
Redocly, generates TypeScript types with `openapi-typescript`, and type-checks them.

## Decisions every session follows

1. **No made-up data in the platform.** Migrations seed nothing in `biz`. Empty lists
   render empty states. A demo company lives in its own external Google Sheet or
   Airtable base and is connected like any customer's. Test rows exist only inside
   `tests/`.
2. **Two schemas, three group roles.** `feeds` is public data, written by
   `rp_feeds` (jobs) and read by `rp_app`. `biz` is business data, read and written
   by `rp_app` under forced RLS. Login roles are created with
   `infra/scripts/create_login_roles.py`, never in the Neon Console. `rp_app` never
   owns tables and never has `BYPASSRLS`.
3. **Session context per transaction:** `set_config('app.workspace_id', $1, true)`
   and `set_config('app.user_id', $2, true)`, set after the API has checked
   membership, never with a session-level `SET`. Without them, `biz` is empty.
4. **Cross-workspace access goes only through the six `SECURITY DEFINER` functions**
   (`database-roles.md`: five lookups from 007, and `biz.rate_hit` from 050). Don't add
   a seventh without updating that file and the tests.
5. **The workspace is chosen by the `X-Workspace-Id` header**, except for
   `/v1/workspaces/{id}…`, which uses its path. Not being a member gives 404.
6. **Auth is our own:** argon2id (m=19456 KiB, t=2, p=1); 15-minute HS256 access JWT;
   30-day opaque refresh token, stored as sha256, rotated on every use, with reuse
   detection per family. No cookies, because the API and dashboard are on different
   sites. Live updates are polled with the same bearer token (`GET /v1/events`).
7. **Google Sheets is direct**, with the `drive.file` scope and the Google Picker. The
   refresh token is AES-256-GCM encrypted by the app (`TOKEN_ENCRYPTION_KEYS`,
   versioned by `refresh_token_key_id`). One Drive `changes.watch` channel per
   connection; the worker renews it when `watch_renew_after` passes (expiry − 24 h).
   **Other tools go through Composio**, and we store only its connected-account id.
   Composio's user id is `ws_<workspace id>`.
8. **Webhooks are idempotent:** resolve the workspace with
   `biz.route_drive_channel` / `biz.route_composio_account`, then
   `INSERT … ON CONFLICT DO NOTHING` into `biz.webhook_events`, then process it in the
   same request for about 20 s (`WEBHOOK_BUDGET_SECONDS`) under a per-workspace lease
   (`biz.worker_state.lease_until`), so a burst of notifications runs the pass once.
   What the budget leaves stays `received` for the next worker run.
9. **Scoring is deterministic:** `score = 100 × L × I` is a generated column. Groq
   (`openai/gpt-oss-120b` for mapping and the assistant, `openai/gpt-oss-20b` for advice
   by default; the free plan's models: `GROQ_MAPPING_MODEL`, `GROQ_ADVICE_MODEL`,
   `GROQ_CHAT_MODEL`; `qwen/qwen3.8-27b` for reading documents, `GROQ_VISION_MODEL`) does
   five things only: suggest column mappings (the user confirms them), word the advice text,
   word the assistant's replies from the engine's results (see "The assistant" below), read
   uploaded invoices and purchase orders (the user checks and corrects what it read before
   anything is saved; see "Uploads" below), and, since engine 1.4.0, suggest an importance *label*
   (low/medium/high/critical) for a supplier row that has no criticality
   (`attrs.importance_ai`, `api/core/importance.py`). A level a person sets always wins over
   the label, and the engine turns either into a weight with the same fixed table
   (risk-engine.md §6). It never produces a number that is stored as a score, and every
   number the assistant writes is checked in code against the data it was given.
   A commodity, HS-chapter or currency match alone never creates a risk; it only
   strengthens a match on a place, port, chokepoint, company or sanctions name
   (`risk-engine.md` §5.9). Every open risk of one category at one place (what the strongest
   item matched: a country, port, chokepoint…) is one *story* (`Risk.story`, grouped by the
   API); the Overview, the Risks list and the map count stories, not copies.
10. **Serverless API on Vercel Hobby, Neon free tier.** Each request may run on a
    different short-lived instance: no shared memory, no background loop, no stream,
    no long poll, and startup hooks may not run (the pool opens on first use; the
    schema check runs once per instance, lazily). Anything that must be shared lives
    in the database (migration `050_serverless_state`): live-update events in
    `biz.events` (24 h, pruned by the worker), rate limits through
    `biz.rate_hit()`, worker bookkeeping in `biz.worker_state`. OAuth state was
    already in `biz.connections` (hashed) and the PKCE verifier is derived.
    Live updates are **polled**: `GET /v1/events?after=<id>` about every 15 s, only
    while the dashboard's tab is visible, so nothing touches the database while no
    dashboard is open. Work the worker used to be woken for runs **in the request**
    (mapping confirmed, sync now, re-score: up to `INLINE_BUDGET_SECONDS` = 240 s of
    Vercel's 300 s). The worker is a **run-once GitHub Actions job**
    (`python -m worker --once`) that follows each `feeds` run, while Neon is already
    awake, and adds no wake-up of its own. No long-lived DB connections (no
    LISTEN/NOTIFY, no idle pool): pool `min_size=0`, idle connections closed after
    60 s, each connection checked before use. Never hold a foreign key to `feeds`,
    because feed retention deletes rows.
11. **Codes everywhere:** ISO 3166-1 alpha-3, UN/LOCODE without a space, ISO 4217,
    HS digits only, software as purl or CPE 2.3. Normalise with `jobs/codes.py`; a
    value that cannot be normalised is reported, never guessed. People see names, not
    codes: a port by its display name (`engine.port_name`, the map's rule: `TWKHH` →
    Kaohsiung), and `Entity.place` / `Risk.place` ("Hsinchu, Taiwan"). An entity with a
    city and no latitude/longitude is placed at the city, found only within its own
    countries (GeoNames cities15000, `risk-engine.md` §5.11).
12. **Public repository:** logs show counts and statuses only, never row contents,
    tokens or connection strings. Problem `detail` texts are safe to show.

## The What-if risk index (`ScenarioSide.portfolio_score`, engine 1.2.0)

```
per entity e:  worst_c(e) = the highest score of e's risks in category c (0 if none)
               E(e)       = 100 × (1 − Π_c (1 − worst_c(e) / 100))
index         = Σ_e w(e) · E(e) / Σ_e w(e)
                w = criticality weight: low 0.25, medium 0.5, high 0.75, critical 1.0, unset 0.5
```

Over every entity on that side (the scenario side after its overrides; an entity no risk
touches counts as 0), rounded to one decimal. Many risks of one kind do not add up (the
worst counts) while different kinds do, so the index does not reach 100 just because
there are many risks; a scenario that adds exposure anywhere raises it; and it is on the
same 0–100 scale as a risk score, so the dashboard's level (Low < 40 ≤ Medium < 60 ≤
High < 80 ≤ Critical) names the index it shows. The old formula,
`100 × (1 − Π(1 − score_i/100))` over every risk, gave 100 for 77 risks whose highest
score was 64. Details and tests: `risk-engine.md` §12, `tests/test_engine_sample.py`.

## The assistant (`/v1/assistant/*`, migration `070_assistant`)

The engine decides; the assistant explains. The dashboard's AI chat and its opening
briefing are backed by `api/assistant/` and `api/routes/assistant.py`.

* **Tools, not knowledge.** Groq (`GROQ_CHAT_MODEL`, default `openai/gpt-oss-120b`) gets a
  compact snapshot of the workspace's open stories and five read-only tools: `list_risks`,
  `get_risk`, `find_entities`, `run_scenario` (the same code as `POST /v1/scenarios`: the
  engine runs the what-if and the scenario is saved like any other) and `get_sources`.
  Cards (`risks`, `risk`, `scenario`, `sources`) and the map `focus` are built by the server
  from tool results, never from the model's text.
* **Grounding rule.** Every number, date and id in a reply must appear in that turn's
  snapshot, a tool result of that turn, the user's own message, or an earlier message of the
  same chat (its text, or the stored cards of an earlier reply; another chat never counts)
  (rounding allowed: 15.22 ↔ 15.2 ↔ $15.2M; 0.87 ↔ 87%). `api/assistant/grounding.py` checks it in code; on a miss the model
  is asked once more, then the reply is replaced by a template built from the cards
  (`source: "template"`). Quoted headlines and CVE ids are not checked as numbers. A level
  word that describes risk ("high-risk", "medium range", "(Low)", "is High") must sit in a
  sentence with a sourced score of that level; tool results give the model each score's
  `level`. Replies are plain text: Markdown markers are removed before the check. The
  engine models a what-if as an event (e.g. a closure at severity 1), with no duration.
* **Interests.** `Workspace.interests` (the risk categories a workspace follows, or `null`
  for all) filters the briefing and the assistant only; the dashboard still shows every
  risk. Asked about a category it doesn't follow, the assistant says so with the count from
  `list_risks`.
* **Privacy.** Chats are private to the user who started them (RLS on `app.workspace_id`
  *and* `app.user_id`) and are deleted 90 days after their last message. Questions and the
  workspace's risk data are sent to Groq to word the answer. Logs carry counts only, never a
  question, prompt or reply.
* **Budget and limits.** Groq's free plan (per model: 30 requests a minute, 1,000 a day,
  8,000 tokens a minute). A turn has at most three tool rounds and one what-if, waits at most
  20 s for Groq's minute and ends within 45 s; 100 of the day's requests are kept for column
  mapping. Per user 6 questions a minute and 80 a day, per workspace 300 a day; the briefing
  is cached until the stories change and regenerated at most once a minute per workspace.
  When Groq is off, out of quota or down, messages answer `503 assistant_unavailable` and the
  briefing uses its template. `GROQ_CHAT_MODEL=off` switches the assistant off.

## Uploads (`/v1/uploads/*`, migration `080_uploads`)

A small business often has nothing to connect: its suppliers live in a spreadsheet, or only
in the invoices and purchase orders it receives. It can upload them.

* **One `upload` connection per workspace**, made on the first upload and always `active`
  (nothing to sign in to). Each upload is a source of kind `upload` whose `external_id` is
  its `biz.uploads` id. Deleting the source deletes the upload; deleting the connection
  deletes every upload and everything read from them.
* **Spreadsheets** (`POST /v1/uploads/spreadsheet`, the raw file as the body, at most 4 MB):
  CSV (any common delimiter and encoding) or Excel `.xlsx`, parsed in the request with the
  standard library, first sheet with data, at most 10,000 rows and 100 columns. Older `.xls`
  files are refused with a `detail` that says to save as `.xlsx` or CSV.
* **Invoices and purchase orders** (`POST /v1/uploads/documents/read`, then
  `POST /v1/uploads/documents`): the browser turns PDF pages into images (photos are shrunk)
  and sends up to 3 pages of one file at a time. The vision model says which documents are
  on them: type, number, supplier (the seller, never the buyer), its country and city, dates,
  items, total and currency. Nothing is stored at this step. The person checks and corrects
  the result, and on save the documents become **one row per supplier**: spend is the sum of
  its invoices in its most used currency (or of its purchase orders when it has no invoice);
  the next delivery is the earliest delivery date from today on, with that document's total
  when it is in the same currency (risk-engine.md, value weight).
* **Only the grid is stored** (`biz.uploads.grid`, text cells, header first). Files and page
  images are never kept, and nothing logs a cell, a page or a reply.
* **Downstream is unchanged.** Mapping suggest, preview, confirm and sync read the stored
  grid like any connected tool's table; the document columns map themselves with the
  heuristics.
* **Limits.** 20 document reads a minute and 300 a day per workspace; a read that the model
  cannot answer is `503 upstream_unavailable` and the person can try again.

## Environment variables

See the main [README](../../README.md#how-the-pieces-fit-together) for the table of
which service needs which variable.
