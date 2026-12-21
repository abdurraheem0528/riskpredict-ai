# Private Azure Agent preview image targets

Preview only. This build path changes neither the production image definitions nor the existing Deploy/Worker workflows.

- `docker build -f infra/azure-preview/Dockerfile --target preview-api -t riskpredict-agent-preview-api:<commit> .`
- `docker build -f infra/azure-preview/Dockerfile --target preview-worker -t riskpredict-agent-preview-worker:<commit> .`

### Portable quick builds

Use the **exact verified public preview Git commit** as the source, repository root as the build
context, and `infra/azure-preview/Dockerfile` as the Dockerfile. The root `.dockerignore` admits
only reviewed paths in `context-files.txt`; there is no Dockerfile-specific override to ignore.
This is scoped to the preview branch and deliberately compatible with ACR legacy Docker and
BuildKit. Do not build from main, a dirty checkout, or add production credential files.
A portal display of the correct source revision is necessary before a paid build; a new build
attempt after a failure is separate from code/CI work.

Offline source audit: `python3 infra/azure-preview/context_policy.py check-tree --commit <full SHA>`.
CI inspects what the actual builders can COPY from the root and checks its paths and bytes
against that Git revision before building the real preview target. It also verifies that
non-reviewed sentinels stay out of both contexts. If legacy Docker is unavailable or its
gate fails, that is not a successful ACR compatibility check. Neither CI builder deploys
or pushes an image. Add legitimate new inputs through the reviewed path list and regenerate
the root policy rather than widening any directory or adding another ignore file.

The API target serves React and API on the same HTTPS frontend origin. Its Node build never embeds an API URL or key. Preserve the Azure ingress identity check for the one approved account; do not add an anonymous route to the application or database. The application still requires its own preview account/session, with a disposable preview workspace and synthetic records. There is no production account synchronization or shared JWT signing material. The worker target has no HTTP listener and runs only `python -m worker.agent_jobs --managed-identity-only --workspace <preview workspace UUID>`. Do not run the production Feeds/Worker GitHub actions against this environment.

## Internal database bootstrap, then runtime

Run bootstrap only from a vetted operator location inside the preview VNet with resolve/connect access to the isolated Azure Flexible Server. Prefer a distinct temporary Entra migration identity over reusing a runtime login. Confirm the expected preview DNS, database, object IDs, and server are correct before any SQL. Do not feed a static token or copied production PostgreSQL URL into the runtime.

1. A preview Entra admin connects with `sslmode=verify-full`/system trust and establishes a dedicated preview database and scoped owner/migration privileges. Validate baseline migrations beginning with the `rp_app`, `rp_definer` and `rp_feeds` group-role bootstrapping (see `infra/migrations/005_roles.sql`). Apply the checked-out immutable migration set, including `1000_agent_schedules` through `1004_agent_private`. Run this one-time step with the operator-only runner, not an API container or recurring worker. Resolve any Azure role/extension compatibility before turning on ingress.
2. Map the identified API and job user-assigned managed identities to their exact preview PostgreSQL principals with the Entra admin. Provision only the roles/memberships required by the migrations and separate owner/admin credentials from runtime. The worker explicitly rejects a superuser or BYPASSRLS role. Verify role grants by connecting as each actual managed identity and testing expected denied as well as permitted operations.
3. Bind both container workloads with `AGENT_PREVIEW_DB_MODE=managed_identity`, the configured `AGENT_PREVIEW_DB_HOST` (exact match to the isolated preview server), a name including a delimited `preview` token in `AGENT_PREVIEW_DB_NAME`, the workload's explicit `AGENT_PREVIEW_DB_USER`, and that identity's mandatory `AGENT_PREVIEW_DB_IDENTITY_CLIENT_ID`. The connection is direct TLS/5432 with verified hostname, a private address and an Entra token renewed per pool reconnection as needed. App preview signing and provider credentials, if needed, stay completely server-side. Bind private artifact Blob storage and the isolated Azure model deployment only after the per-resource identity/authentication path is verified. Set `AGENT_PREVIEW_OPENAI_MODE=managed_identity` and `AGENT_PREVIEW_OPENAI_HOST=riskpredict-preview-openai-261221.openai.azure.com`. It pins `riskpredict-preview-gpt41mini`, the API's UAMI, private DNS and HTTPS v1 Chat Completions using the [Microsoft data-plane Entra scope](https://learn.microsoft.com/azure/ai-services/openai/how-to/managed-identity). Do not supply an OpenAI key, legacy endpoint, extra provider key or deploy-time secret in the browser. Never set legacy `DATABASE_URL_*` values in these workloads.
4. Use `/healthz` for zero-DB liveness and internal `/readyz` for readiness against the expected schema. Probe both; neither is an end-to-end acceptance test. Worker scheduler remains bounded to the approved synthetic workspace. Begin disabled/unexposed and rehearse auth, read-only/public boundary and representative writes before enabling any demo surface. The [demo checklist](../../docs/agent-preview-demo-checklist.md) lists the remaining acceptance gates in detail.

The image definitions do not provision resources, trigger builds or start jobs themselves. Build, pin the exact resulting image digest and run hosted browser and private Azure acceptance checks before considering it demo-ready. No direct shell/admin access for attendees, no private provider keys in browser code, no anonymous public deployment and no production routes or datasets.

### Manual schema job from the same image digest

The API image also contains the checked-in SQL and its SHA-256 manifest. It does **not**
run migrations during normal API/worker startup. Review the exact Git commit and image
digest first. An operator can invoke `python -m api.preview_bootstrap --manifest-only
--manifest-sha256 <reviewed manifest digest>` without any network or identity.

A separate one-shot private VNet job may override the image command to
`python -m api.preview_bootstrap --apply-verified-schema --manifest-sha256 <reviewed digest>`.
It requires `AGENT_PREVIEW_BOOTSTRAP=apply-verified-preview-schema-v1`, exact host/name
as shown in the source, `AGENT_PREVIEW_BOOTSTRAP_ROLE=riskpredict-preview-bootstrap-mi`,
and a temporarily approved `AGENT_PREVIEW_BOOTSTRAP_IDENTITY_CLIENT_ID` different from
both explicit `AGENT_PREVIEW_APPROVED_API_CLIENT_ID` and `AGENT_PREVIEW_APPROVED_JOBS_CLIENT_ID`.
Never attach that identity to the API or schedule job, configure a legacy DSN, grant an
identity from this image, or bypass the guard if Azure does not confirm the role. This
command only runs the immutable staged SQL. It does not install identities, approve a
migration, grant runtime roles, seed the app, provision resources or create ingress.

First follow the [separate initializer and durable role authority prerequisites](../../docs/agent-preview-initialize.md).
Before the run, a preview Entra admin must independently provision the dedicated
`riskpredict-preview-owner` NOLOGIN, no-CREATEROLE, non-superuser, non-BYPASSRLS role
and baseline NOLOGIN roles `rp_app`, `rp_feeds`, `rp_definer`, all scoped to this
dedicated cluster. The owner must have CREATE in the dedicated database and both SET and INHERIT membership of `rp_definer` (for the NOLOGIN owner only), which owns only documented security-definer
functions. Never grant `rp_definer` to either workload. The short-lived bootstrap principal may SET that owner role; it never owns
schema objects or ACL entries. The immutable SQL runs as the owner in one transaction.
A failed migration or ownership/ACL validation rolls back the whole SQL pass. The job
stops cleanly if Azure does not confirm the expected role setup; never widen a role
or bypass the checks to get a demo running.

After migration, remove temporary administrator assignments and the one-shot execution and
verify the runtime identities retain only their original least-privilege grants.
Confirm the preview server's Entra administration list shows only the authorized
account again, and verify authentication fails with a **fresh** token of the now-removed
temporary identity before removing the validation execution. A failure to prove cleanup
holds the release. Do not
retry or expose PostgreSQL publicly if a gate fails.

### One approved demo account, after DB administrator cleanup

The Azure ingress must separately enforce Abdur's exact approved Entra identity;
do not accept unsigned identity headers, forwarding from an alternate origin, or
anonymous access to the application. RiskPredict then uses its standard app sign-in.
The one-time demo job uses the *ordinary* preview API UAMI and no signing/mail/admin
secrets. Set its existing preview managed database values plus
`AGENT_PREVIEW_DEMO_SETUP=create-synthetic-demo-account-once-v1`. Confirm no network
or credential use with `python -m api.preview_seed_demo --check-config`.

An authorized operator can open a supported private non-echo terminal for Abdur
and invoke `python -m api.preview_seed_demo --create-demo-once`. Abdur privately
enters and confirms a new 16+ character password. Never enter credentials in chat,
terminal commands, environment variables, logs or Git. Refuse a session that
cannot mask the terminal input; do not substitute a default credential. The
result is one reserved Risk Manager/owner account `risk-manager@riskpredict-demo.invalid`
with workspace “RiskPredict demo (synthetic)” and ID
`3a3e7147-760e-4590-a8a6-f5138e6bd4dc`. A repeat never changes the password.
No message is sent, no session is issued, no external system is connected, and no
business records are imported. The API app uses a separate preview-only signing
secret and the normal browser sign-in must verify the account. Dispose of the
interactive setup execution immediately; disable/remove the synthetic account
and revoke its sessions during the authorized demo cleanup.
