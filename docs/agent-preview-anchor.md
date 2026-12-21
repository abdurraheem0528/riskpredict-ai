# Durable preview-role anchors (operator only)

This is a manual executable in the reviewed preview image, **never** the API, job default, Docker health check
or CI authentication step. It creates at most four fixed NOLOGIN roles and precisely bounded membership edges.
It never creates a database, adds an Entra identity, starts a child shell, migrates data, deploys, or connects
to any host other than the fixed private PostgreSQL preview server. It uses the control database `postgres`
only for role operations needed by the isolated preview; there is no arbitrary SQL input.

## Before any sign-in

1. The privately approved existing **human** PostgreSQL Entra administrator must be mapped already on this exact
   Azure server and have CREATEROLE. The approved temporary bootstrap service identity must likewise already
   have the exact admin mapping. Validate tenant, immutable Entra object IDs, their exact SQL role names,
   image digest, server hostname/private address, and initializer scope/manifest digests in the private
   operator configuration. Never put account IDs or authentication output in the source, chat, logs or screenshots.
2. Use an ingress-disabled, short-lived approved operator console in the existing private preview network, not
   the API or worker container. Use the same pinned reviewed image. Restrict console execution access at that
   resource to the authorized operator. **Do not launch device auth through an agent, tool transcript, shared
   terminal, Azure console output relay, log collector or recorded screen.** The user must open and control
   the actual private interactive console and its first-party Microsoft sign-in on their own.
3. A process can check that `/dev/tty` is an interactive terminal; **it cannot prove who is viewing it or
   whether its stream is recorded.** The operator must verify the console access/listeners and logging or
   session-recording settings end to end. Use a harmless marker in that exact direct TTY to validate that
   no ordinary stdout/stderr capture or configured transcript receives it. An absent marker is a check, not
   proof of provider-side nonrecording. If private nonrecording cannot actually be attested, stop. Do not disable
   required diagnostics or Conditional Access to make this flow work. Microsoft's default device-code flow may
   be blocked, including under security defaults. A denial is not a reason to change tenant policy or forward
   a code, token or credential.
4. Configure the exact same reviewed scope-digest fields in [the isolated initializer runbook](agent-preview-initialize.md),
   including the required existing durable human operator SQL role and object ID, but **omit** the initializer
   and migration approval markers. This separate console uses `AGENT_PREVIEW_ANCHOR=prepare-reviewed-preview-role-anchors-v1`
   and, only after completing the previous checks, `AGENT_PREVIEW_ANCHOR_TTY=operator-attests-private-nonrecorded-tty-v1`.
   No fallback credentials, ambient proxy/CA overrides, libpq service files, runtime secrets or public networking.

## Exact command

```sh
python -m api.preview_anchor --check-only \
  --scope-sha256 <reviewed-scope-sha256> --manifest-sha256 <reviewed-manifest-sha256>
```

`--help` only displays usage. `--check-only` verifies offline identity configuration and the staged manifest;
it does not open a TTY, resolve DNS, authenticate, or connect to Azure. A successful offline check does not
demonstrate tenant policy or SQL capability.

Under the approved user-only console, rerun with `--prepare-approved-anchors` instead of `--check-only`.
The operator personally types the displayed consent phrase. The SDK uses Azure's first-party client and
the exact tenant; its custom callback sends the short-lived code **only** to the attested direct TTY, not
stdout/stderr. The operator navigates to the allowlisted Microsoft page and completes sign-in/MFA themselves.
No code or credentials leave that session. No on-disk cache or default prompt is configured, and provider
exceptions are never printed. The token is checked against the exact first-party client, tenant, issuer,
database audience, expiry, delegated user and approved object ID. Azure PostgreSQL then independently verifies
the signed token over verify-full TLS. The PostgreSQL session must confirm version 17, the exact human SQL
role, matching Entra object mapping, existing admin and CREATEROLE status before any DDL can be offered.

A live **read-only** SQL preflight now shows the counts of missing roles/grants. A second exact user consent
phrase is required before applying. The module rechecks the scope under the same PostgreSQL advisory lock
as initialization, then uses one transaction. The four fixed NOLOGIN roles are `rp_app`, `rp_definer`,
`riskpredict-preview-role-grantor` and `riskpredict-preview-owner`. Creation must yield the PostgreSQL system's
durable ADMIN-only anchor to the existing human operator. The stable grantor receives ADMIN-only, no
INHERIT/SET, for `rp_app`/`rp_definer` from that operator. The temporary role receives SET-only, no
INHERIT/ADMIN, for the stable grantor and owner. The durable human has just a separately visible owner SET
edge for later narrow cleanup; unexpected existing memberships or a provider that cannot furnish safe
grantor metadata cause a rollback. Runtime membership and database creation are separate later steps in
the guarded initializer; nothing is provisioned here.

## Afterward

Proceed only through the reviewed initializer and bootstrap approval gates. The durable operator uses
the explicit owner SET edge only to revoke the temporary login's target database CONNECT after migration.
Then revoke only the temporary role's two SET edges, remove the approved temporary Entra assignment/login
under the separate reviewed cleanup, verify a fresh-token database-auth denial, and independently confirm
both workload roles still inherit only app privileges. Do not use cascading or double-purpose cleanup,
modify other roles, expose ingress, or adjust Azure policy for a blocked login. No Azure sign-in or real
private TTY validation was performed by the local tests. PG17 hosted tests must repeat role grantor/options
and deliberate rollback verification; synthetic PG16 does not establish live PostgreSQL or Azure readiness.

References: [Azure Identity DeviceCodeCredential](https://learn.microsoft.com/en-us/python/api/azure-identity/azure.identity.devicecodecredential),
[Container Apps console](https://learn.microsoft.com/en-us/azure/container-apps/container-console),
[Container Apps log destinations](https://learn.microsoft.com/en-us/azure/container-apps/log-options),
[Entra security defaults](https://learn.microsoft.com/en-us/entra/fundamentals/security-defaults),
[PostgreSQL 17 role attributes](https://www.postgresql.org/docs/17/role-attributes.html),
[PostgreSQL 17 grantor dependency](https://www.postgresql.org/docs/17/sql-grant.html).
