# Initialize the isolated Agent database

**Manual, separate from deployment and migrations.** This command targets only
`riskpredict-agent-preview-pg-261221.postgres.database.azure.com`,
`riskpredict_agent_preview`, and the temporary Entra SQL administrator
`riskpredict-preview-bootstrap-mi`. Run the same reviewed private preview image in an
ingress-disabled, short-lived job that can reach the approved VNet. Do not put the temporary admin
identity on the API or worker. Branch/image availability, operator approval, network access,
instance health, PostgreSQL 17 and actual Azure authentication are separate checks.

## Durable role authority is a prerequisite

A temporary SQL `CREATEROLE` administrator cannot guarantee that a role grant it issued will
survive removal. PostgreSQL 17 tracks the grantor and revokes dependent grants if the necessary
ADMIN option disappears. Do not attach permanent broad authority to the temporary account or use
`DROP ... CASCADE` to force cleanup. Azure's system-managed admin role is not a shortcut to
superuser authority.

Before running, the authorized existing Entra DB administrator must independently establish
NOLOGIN `rp_app`, `rp_definer` and `riskpredict-preview-role-grantor`. The stable grantor may
have just the two ADMIN-only edges to the groups (no INHERIT or SET), rooted in the durable system
superuser's grant directly or through the existing reviewed operator. The reviewed operator is
verified by object ID, tenant and PostgreSQL admin mapping, not by a display-name match.
The temporary login must have a removable SET edge to the stable grantor. The operator may prepare
these grants using an already-approved private login session: this module does **not** implement
device code authorization or obtain a human token. If the authoritative chain is unavailable or
depends on the temporary login, `--check-only` fails **before DDL**. Do not substitute a broader
standing admin account, fabricate an anchor, or switch to passwords or public access. Whether the
operator in the actual Azure subscription can establish the chain remains an operator check.

The initializer creates a missing durable NOLOGIN preview owner and `rp_feeds`, maps only the
two verified workload Entra service-principal **object IDs** to the fixed SQL roles via
`pg_catalog.pgaadauth_create_principal_with_oid(...,'service',false,false)`, and applies memberships
as the stable grantor. API/jobs inherit `rp_app` only (no SET or ADMIN); the preview owner gets
SET+INHERIT on `rp_definer` (no ADMIN). Runtime roles never receive feeds, owner, definer or admin
directly. A role that exists without exact identity or with mixed grantors is not repurposed.

## Approved scope and staged execution

Under a private, per-job binding use `AGENT_PREVIEW_INITIALIZE=initialize-isolated-agent-preview-v1`,
the exact `AGENT_PREVIEW_DB_HOST`, `AGENT_PREVIEW_DB_NAME`, `AGENT_PREVIEW_BOOTSTRAP_ROLE`, and
`AGENT_PREVIEW_INIT_`-prefixed fields in this order:
`TENANT_ID, BOOTSTRAP_CLIENT_ID, BOOTSTRAP_OBJECT_ID, API_CLIENT_ID, API_OBJECT_ID, JOBS_CLIENT_ID, JOBS_OBJECT_ID`.
Set `AGENT_PREVIEW_INIT_DURABLE_OPERATOR_ROLE` and `AGENT_PREVIEW_INIT_DURABLE_OPERATOR_OBJECT_ID`
only when deliberately using the verified retained Azure operator chain. IDs are not credentials,
but live values must not be placed in public source or outputs.

Operator reviews two lowercase SHA-256 checksums. The scope digest is SHA-256 of UTF-8 compact JSON
(array, separators comma and colon, no trailing newline): fixed hostname, target database, temporary
SQL role, stable grantor role, the seven IDs in the order above, durable SQL role and operator object
ID (both JSON null if absent). The migration digest is SHA-256 of the exact packaged
`infra/azure-preview/migrations.sha256`. Verify Azure IDs from owner-authorized identity metadata
and compare client vs principal object ID before approving. The command binds the issued token claims
and then requires signed token authentication to the exact TLS-verified server, its private address,
the exact SQL role and admin mapping. A decoded claim alone is never treated as authentication.

1. Run `python -m api.preview_initialize --check-only --scope-sha256 <reviewed-digest> --manifest-sha256 <reviewed-manifest-digest>`.
   This checks the fixed private server, capabilities, metadata and state, with no role/DB DDL.
2. On the reviewed approved image/job only, use the same digests with `--initialize-verified-preview`.
   A single session advisory lock serializes initialization. The role/mapping phase is transactional.
   `CREATE DATABASE` uses `ALLOW_CONNECTIONS false` and cannot be transactional. An interrupted run may
   safely retry recognizable states only: missing, closed pristine, temporary-console-only or exact
   completed ACL. It revokes all PUBLIC database access before opening even one connection, checks the
   target and revokes public schema CREATE before granting only CONNECT through `rp_app`. Failed or unknown
   states are not altered into shape. Keep this server isolated; the command does not reconfigure the
   system databases or global Azure networking.
3. Apply `python -m api.preview_bootstrap --apply-verified-schema --manifest-sha256 <reviewed-manifest-digest>`
   with its own exact documented approval marker and independent bindings. Initialization does not
   run migrations, seed data, issue external actions, add ingress, or start an API.

## Separate verified revocation

From the authorized durable operator session, revoke the temporary login's explicit preview database
CONNECT, revoke its owner and grantor memberships, remove its temporary Entra administrator mapping/
assignment and delete the temporary SQL login as permitted. Stage and review these narrow operations
separately. Never use automatic destructive delete/force/CASCADE, drop existing owner or data, or
alter production. Keep the ingress closed until the following independent checks pass:

* After removal use a **new** private job with only the formerly approved temporary UAMI attachment
  (if still authorized to hold that identity for a negative probe), not cached credentials. Acquire
  a fresh token and attempt the **same** fixed-target verify-full bootstrap login via the approved
  operator test. Record a database-auth denial specifically; DNS, TLS, firewall, quota, token acquisition
  or general connection failure means unverified, not denied. Do not recreate the administrator to test.
  Then delete job and remove any remaining temporary identity attachment.
* Inspect `pg_auth_members` grantor and admin/inherit/set options under the durable operator.
  From fresh API/jobs workload sessions show only inherited `rp_app`, no ability to SET `rp_app`,
  no db/schema CREATE, no ownership or admin/feeds/definer membership. Owner must retain SET+INHERIT
  to `rp_definer` without ADMIN. Prove those under actual PostgreSQL 17 **after** temporary revocation.
* Keep real account metadata, tokens and object IDs out of screenshots and logs. No localhost or
  production fallback. The operator's grant chain and fresh Azure tokens need hosted proof: local
  PostgreSQL 16 tests cover real DDL/membership survival with simulated Microsoft provider mapping,
  not Azure-specific privileges or authentication.

References: [Microsoft Entra role management](https://learn.microsoft.com/en-us/azure/postgresql/security/security-manage-entra-users),
[Azure managed identity for PostgreSQL](https://learn.microsoft.com/en-us/azure/postgresql/security/security-connect-with-managed-identity),
[Azure PostgreSQL authorization](https://learn.microsoft.com/en-us/azure/postgresql/security/security-access-control),
[PostgreSQL 17 GRANT dependency rules](https://www.postgresql.org/docs/17/sql-grant.html).
