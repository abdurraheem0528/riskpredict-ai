# Agent Tasks (preview only)

The workspace API and scheduled runner use the preview database only. Apply migration
`1000_agent_schedules` to the isolated preview before registering
`api.routes.agent_jobs.router` in its API. Do not attach the runner to production.
No paid services or third-party providers are required by these two job kinds.

## API

Normal Bearer session and X-Workspace-Id headers are required. Schedules, results and progress
are private to their creator inside that workspace, including when another workspace member knows an ID.
Editor or higher may write; Executive is read-only. Mode changes and disabled users are rechecked
in the worker. All endpoints below are relative to `/v1/agent/tasks`.

| Method / path | Contract |
| --- | --- |
| POST (root) | JSON: request_id (UUID), title, kind, cadence (once/daily/weekly), timezone (IANA), first_run_at (ISO timestamp with offset). Kind risk_brief has no other fields; score_watch needs a workspace risk_id (UUID) and threshold (whole number 0–100). Returns the saved task, 201. Reuse the same UUID/body after a network retry. |
| GET (root) | Returns items; limit defaults to 50, max 100. Offset supported. |
| GET /:task | Task details plus the most recent 50 runs. A run has id, status, attempts, result, error_code, created_at and finished_at. |
| PATCH /:task | JSON action pause/resume/cancel. Pause/cancel stop queued and claimed work; committed results remain. Cancel is final. Resume skips missed times. |
| POST /:task/runs | JSON request_id (UUID). Returns the queued or previously accepted run; 202 does not mean the work finished. |
| POST /:task/runs/:run/retry | Enqueue a failed run again; limit three total attempts. Not a new occurrence. |
| GET /:task/runs/:run/events | JSON items with event, at, cursor. Poll with after=last cursor; do not infer success from the clock. Stop on completed/failed/cancelled. Refresh detail for the result. |

A risk brief reads current open **risk records** (not deduplicated stories) and returns up to five highest scores.
A watch first records a baseline and then detects below-to-at-or-above threshold crossings, without repeated
alerts while high. Each result records the observed score and instant. Run events/results are in-app; nothing
sends an email, SMS or push notification. Paused or cancelled tasks are not due. After downtime, one overdue
scheduled occurrence is processed and the next is aligned to the upcoming local date; no replay storm.

## Preview runner

A timer (for example, one preview Azure Container Apps Job each minute) calls
`python -m worker.agent_jobs --workspace <preview-workspace-uuid> --limit 50`. The worker fails closed
without its dedicated `AGENT_PREVIEW_DATABASE_URL` binding. Supply a limited rp_app login from the
preview secret store. It uses one pooled database connection per runner; prefer a single replica.
No new Azure resource is provisioned by the code. The scheduler does not enumerate subscriptions/workspaces.
Configure each approved preview workspace. Missed or interrupted runs recover on subsequent ticks; stale
leases do not overwrite later work. Dates are UTC in transit. Calendar schedules honor the IANA time zone,
skip nonexistent spring-forward wall times, and run once on an ambiguous fall date.

## Private watch inbox (migration 1002)

Additional task kinds (same create endpoint; supply only these target fields):

| Kind | Parameters | Observation |
| --- | --- | --- |
| supplier_watch | entity_id for a supplier and threshold (0–100) | Highest scored **open risk record** directly linked to that supplier. |
| route_watch | entity_id for a route and threshold (0–100) | Highest scored **open risk record** on that route. A score does not establish that a disruption occurred. |
| source_stale_watch | source_id and stale_after_hours (1–720) | Compare the source’s recorded sync timestamp with now. Explicitly distinguish never synced, not active, recent and old; do not interpret the timestamp as a successful external-provider check. |

No open entity risk produces a null score, not a fabricated zero. The first known score is a baseline,
not 'new exposure'. A low-to-high transition records one private alert. If an active/error source has
never synced, it can alert once its creation age reaches the selected window; a confirmed stale source
can alert on its very first observation. Later samples in the same stale episode do not repeat it.
Pausing, cancelling or account deactivation never sends external messages.

* GET /v1/agent/tasks/alerts?unread=true lists currently deliverable personal alerts. Each includes task_id,
  run_id, title and the actual run result. POST /v1/agent/tasks/alerts/:id/read marks it read idempotently.
* GET or PUT /v1/agent/tasks/alerts/settings reads or sets the user's workspace-specific preferences:
  enabled, timezone, quiet_start_minute, quiet_end_minute. Minutes are local minutes after midnight (0–1439);
  set both null for no quiet period. Example: 22:00–07:30 uses 1320 and 450. Use an IANA timezone.
* Quiet periods defer inbox delivery, not evaluation or run history. At a DST gap the quiet end moves
  to the first real local minute; for an ambiguous end it uses the later occurrence. Changing the quiet
  period reevaluates pending deliveries. Turning off alerts discards deferred notifications and prevents
  new ones. Pausing/cancelling a watch drops its pending notifications.
* All inbox rows and preferences are private to the owner and workspace. There is no email, push, or
  external escalation delivery. A dashboard feed and a workspace-connected source are different records;
  this watch targets a connected source.
