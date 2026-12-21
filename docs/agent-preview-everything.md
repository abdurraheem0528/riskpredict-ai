# Everything: review a workspace business objective (preview only)

Register `api.routes.agent_brief.router` only on the isolated preview. No migration, background worker or new cloud dependency.
Both endpoints use the existing Bearer and workspace headers, including read-only Executive access. This is not auto-run when the
user opens Agent. The app must let the user deliberately choose this review, explain the bounded data scope and present
the result as a read-only plan, not a completed investigation or simulated result.

### POST /v1/agent/everything/plan

`{"objective":"Review shipping exposure and prepare a decision", "risk_id":"<own risk UUID>", "baseline_at":"2026-12-20T09:00:00Z", "scenario_catalog_id":"suez"}`

* Only `objective` is required (1–600 characters). It is returned as the user's stated aim, not interpreted as commands. Only explicit selectors change scope. Unknown fields, such as `execute`, are rejected. Do not imply arbitrary language recognition or that all actions in a sentence happened.
* `risk_id` selects an existing authorized workspace record. Otherwise this snapshot shows up to five highest scored open stories in the workspace's followed categories, and links stored evidence for the first. With a risk ID it links up to four evidence records for that risk. Internal risk links open the original evidence and filing history; raw provider payloads and credentials aren't returned.
* `baseline_at` is optional but requires an explicit `risk_id` for a comparison. It chooses the latest risk history row at or before that time and labels the exact recorded timestamp. It is not a prediction, personal last-review record, or a historical workspace total. If absent, if there is no qualifying history, or if versions differ/are unknown, do not show a change.
* Source counts cover connected workspace sources; the sample prioritizes errors and missing recorded syncs. A recorded sync date is not a live provider health check. No connected records or no matching open risk produce explicit coverage limitations, not a blanket all-clear.
* `scenario_catalog_id` optionally prepares a hypothetical closure outline from known catalog data. `GET /v1/agent/everything/scenario-catalog` lists the built-in choices, not actual incidents or saved scenarios. The draft has a null severity on purpose; direct submission to the run endpoint will fail validation. Any simulator run requires selection of severity and separate consent via the existing authorized scenario UI.
* Present `steps[].basis` with the selected risk references, stored evidence links, source count basis, or historical baseline. Display `limitations` and exact data outcome (reviewable or insufficient risk evidence) and never show a “done” mutation state. Both `executes_action` and `persisted` are always false. The plan transaction is explicitly read-only. No outbound model/crawler search, background actions, notifications, writes, or automatic scenario.

Proof: `tests/apiservice/test_agent_brief.py` exercises the real authenticated HTTP entry point on disposable PostgreSQL with app-role RLS and synthetic workspaces, including an authorized Executive, cross-workspace denial, source evidence/provenance, absent and incompatible score baselines, unchanged records/outbound calls, and the hypothetical catalog. The normal browser experience and hosted preview still require independent rehearsal.
