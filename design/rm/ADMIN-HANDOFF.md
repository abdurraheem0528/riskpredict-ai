# Risk Manager Admin and Compliance handoff

Read [the Risk Manager handoff](../../HANDOFF.md) first for shared rules, design tokens, and test setup.

## Compliance and Admin (helper 4)

Draft PR #67: `design/rm-compliance-admin` into `design/rm-shell`. No merge or deploy.

- Compliance covers the existing seven approved designs: Overview, Regulatory library, Link a risk, Tasks, Documents, Audit, and phone. Executive uses its classic page. The draft test selector corrections track the approved labels without removing workflow checks.
- Admin Overview board is `design/rm/RM-Admin.dc.html` (there is no RM-Admin-overview.dc.html). The manager page uses a 44px tab bar, the overview metric strip, security/ingestion cards and a recent audit list. Values use workspace API data; missing signals are marked unavailable rather than presenting the board examples as real telemetry.
- Manager Users/phone use the table/compact rows, per-user actions, existing audited role updates, and a mobile bottom sheet. The role matrix uses the server matrix rather than the board's example permissions. Alerts reuse saved thresholds and templates; Security shows real enrollment state; Audit keeps search, action filtering and CSV export. Executive retains the classic Admin.
- Intentional data limits: no fabricated 90-day threshold history, unsupported MFA reminder or template activation controls, or mock permission rows. Template preview uses clearly labeled example values, not workspace risk metrics.
- Test scope: `web/tests/unit/portals.test.tsx` covers both views and permission boundaries. `web/tests/e2e/rm-admin.spec.ts` exercises overview → audit → roles and responsive fit against fixtures. The broader parent-shell browser release gate is tracked separately.
