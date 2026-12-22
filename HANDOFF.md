# RiskPredict AI: Risk manager redesign, hand-off

Read this first if you are picking this work up cold (any person or AI tool). It is kept up to date after every screen.

- Repo: `abdurraheem0528/riskpredict-ai`. Working branch: `design/rm-shell` (PR #65, draft, into `main`).
- Hand-in: Monday 21 December 2026 (university project).
- Live site: riskpredict.pages.dev (deployed from `main`).

## Rules

1. Pull requests only. Never push to `main`.
2. Never merge a PR, and never deploy, without the owner's own yes.
3. Never skip, delete or loosen a test to get CI green. Fix the code or update the expectation to the new design.
4. Push small commits often. Nothing should live only on one computer.
5. Update this file after each screen: the status table below and anything a newcomer needs.

## Where the designs live

- All 53 approved Risk manager boards are in this repo at `design/rm/RM-*.dc.html`. Open one in a browser to see it. Each is a self-contained HTML mock at 1440 × 900 (desktop) or 390 × 844 (phone).
- The same boards live in a claude.ai Design Canvas artifact (slug `3cd84cd7-279d-4628-a947-1c5cc85d815b`). The repo copy is the one to use.
- The boards are the spec: copy their sizes, spacing, colours and wording. When the app has real data the board does not, keep the board's layout and fill it with the real data.
- Executive view boards (`design/executive/`) are already built and live. Do not change them.

## Design rules (dark theme, from the boards)

| Token | Value |
|---|---|
| ground (page under everything) | `#111214` |
| side / panel | `#17181B` |
| grouped box (grp) | `#1C1D20` |
| control (ctl) | `#2A2B2F` |
| raised | `#3A3B40` |
| selected | `#5B5C62` |
| text 2 / text 3 | `rgba(235,235,245,.70)` / `rgba(235,235,245,.54)` |
| separator | `rgba(84,84,88,.55)` (hairline as `box-shadow:0 0 0 1px`) |
| severity critical / high / medium / low / ok | `#FF4245` / `#FF9230` / `#FFD600` / `#8E8E93` / `#30D158` |

- Font: Inter (variable). Titles 24px/700, section heads 17px/600, body 14–15px, small 12–13px.
- Radius: panels 14px, grouped boxes 14px, chips 14px (28px tall), pill buttons 999px.
- Primary button: white fill, black text. Secondary: `#2A2B2F`.
- Floating panels sit 16px from the edges of the map. The map is always underneath on Map, Risks, Scenarios and Sources.
- Compliance and Admin are full opaque pages (no map), padding 24–32px, with a tab bar (44px tabs, white underline on the current one).
- Phone: 83px tab bar at the bottom (Map, Risks, Ask, Scenarios, More); sheets rise from the bottom with 20px top corners.
- Premium look with motion, nothing that reads as generic AI output. Motion: short (150–250ms) ease-out transitions on panels and sheets; respect `prefers-reduced-motion`.

## How the code is laid out

- Web app: `web/` (React 19, Vite 7, TypeScript 5.9, maplibre-gl, react-query).
- Routes are in `web/src/App.tsx` (a small path matcher, not react-router).
- The Risk manager shell is `web/src/screens/exec/Frame.tsx` with `mode="manager"`. It adds the class `rm` to the root (`.ed.hx.win.rm`). **All Risk manager styling is scoped under `.hx.rm`** so the Executive view is untouched.
- Shell styles: `web/src/screens/exec/manager.css` (sidebar, toolbar, map stage, floating panels, phone tab bar) and `web/src/screens/exec/workspace.css` (shared; rules that must not apply in manager mode use `.ed:not(.rm)`).
- Screens: `web/src/screens/` (`Main.tsx` map home and risks list, `RiskView.tsx` risk detail, `Scenario.tsx`, `Connect.tsx` sources, `Upload.tsx`, `Confirm.tsx`, `Compliance.tsx`, `Admin.tsx`, `SignIn.tsx`, `AuthPortal.tsx`, `Empty.tsx`). Per-screen CSS sits beside each (for example `risk-detail.css`).
- Test data: `web/tests/fixtures/data.ts` (served through MSW in unit tests and e2e).

## Routes

| Path | Screen |
|---|---|
| `/dashboard` | Map home (with the AI panel) |
| `/register` or `/risks` | Risks list |
| `/risks/:id` | Risk detail |
| `/scenarios` | Scenarios |
| `/connect` | Sources (`?panel=feeds` opens data feeds) |
| `/sources/:id/confirm` | Check how we read your sheet (Upload opens as a panel on `/connect`) |
| `/compliance` | Compliance |
| `/admin` | Admin |
| `/sign-in`, `/sign-up`, `/forgot-password` | Sign in, sign up, reset password (shown when signed out) |

## Boards grouped into real pages

53 boards, but only **15 distinct pages**. The rest are states of a page (a tab, a pop-up, a panel state, a filter) or the phone layout of a page.

| Area | Distinct pages | Boards (state of which page) |
|---|---|---|
| Map home (5 boards) | 1: Map home | Home (page), Map-details (supplier and strait cards on the map), Empty (new workspace state), Map (shared map component), Home-phone (phone layout) |
| Risks (8 boards) | 3: Risks list, Risk detail, What I watch | Risks (list), Risks-filters (filter and empty states of the list), Risk-detail (detail), Risk-actions (menus and dialogs on the detail), Risk-tasks (tasks and comments panel on the detail), Watch (page), Risks-phone, Risk-detail-phone |
| AI panel and pop-ups (10 boards) | 0 new pages (all live on top of the shell) | Assistant-chat, Assistant-states, Assistant-history (3 states of the AI panel), Jump (Jump to pop-up), Menus (toolbar menus and alerts), Export-share (dialog), Feeds (data feeds pop-up), Two-factor (setup dialog), Ask-phone and More-phone (phone tabs) |
| Scenarios and Sources (9 boards) | 5: Scenarios, Sources, Source connection, Upload, Confirm | Scenarios (page), Scenario-result and Scenario-states (states of Scenarios), Sources, Connection, Upload, Confirm, Scenarios-phone, Sources-phone |
| Compliance and Admin (12 boards) | 2: Compliance, Admin | Compliance tabs: Overview and gaps (Compliance), Regulatory library, Tasks, Documents and audit; Compliance-link (link a risk dialog); Compliance-phone. Admin tabs: Overview (Admin), Users, Roles and permissions, Alerts, Security and audit; Admin-phone |
| Sign in and system (9 boards) | 4: Sign in, Sign up (4 steps), Reset password, No workspace | Sign-in, Sign-up (steps 1–2), Sign-up-2 (steps 3–4), Forgot, No-workspace, System-states (offline, errors, session expired: banners and pop-ups), Keyboard (shortcuts overlay), Sign-in-phone, Sign-up-phone |

## Status

| Board | Status | Notes |
|---|---|---|
| Shell (sidebar, toolbar, map stage, phone tab bar) | Done | 2419159, 90a8422 |
| RM-Home | Done | Strait chips, legend, note, controls, AI panel with "more open risks" row and "Based on" chips |
| RM-Home-phone | Done | AI sheet from 36% down to the tab bar (77ce4e8) |
| RM-Risks | Done | Floating panel with search, category and sort (0e51052) |
| RM-Risk-detail | Done | 460px panel, statement as the title, score, grouped likelihood and impact, numbered steps before news, pill actions (3b05deb) |
| Remaining boards | Built in the consolidated review draft | See the scoped coverage and real-data limits at the end of this file. This is not a release or a claim of pixel parity. |

The Home board can show the briefing at rest when there is a real briefing; the cold-start card is retained when there is none. The manager shell is designed for dark mode. Some mock figures are not real API data and are omitted.

Layout notes (c5ca543): map labels and strait chips avoid everything listed in `web/src/map/labels.ts` `safeArea` (sidebar `.hside`, top bar `.htb`, AI panel `.chat`, sheets, legend). A new floating panel over the map must use one of those classes or be added there (helper 1 owns that file). Strait chips hide site names they cover (`.slab.uchip`). Executive-view `.chead` rules are scoped to `.cpage`; manager side panels (`.sheet.right .sbody`) get 20px padding from manager.css.

## Checks

From `web/`:

```
npm ci
npx tsc -b --noEmit      # typecheck
npx eslint src --quiet   # lint
npx vitest run           # unit tests (tests/unit/**), 283 passing at c5ca543
npx playwright test      # e2e and screenshots (needs a browser; CI runs it)
```

CI (`.github/workflows/ci-web.yml`) runs on every PR touching `web/`: the "check" job (typecheck, lint, unit) and the "screenshots" job (Playwright e2e).

The e2e tests in `tests/e2e/screens.spec.ts` check layout fit (no scrolling in the risk detail sheet at 1360 × 900, steps held behind "N more steps", the worst-case title on two 28px lines). If a restyle changes heights, check these.

### Risks (rest) and sign-in: branch `design/rm-risks-auth`, PR into `design/rm-shell`

| Board | Status | Where | Notes |
|---|---|---|---|
| RM-Sign-in, RM-Sign-up, RM-Sign-up-2, RM-Forgot | Done | `screens/AuthPortal.tsx`, `screens/auth-rm.css`, `screens/AuthMap.tsx` | Dark two-column page with the example-workspace map; 4-step sign-up progress, role radios, password rules, Show/Hide. Logic unchanged. Old `auth-portal.css` removed. |
| RM-Sign-in-phone, RM-Sign-up-phone | Done | `auth-rm.css` (`@media (max-width:900px)`) | Map column hides, form full width |
| RM-No-workspace | Wired | `screens/NoWorkspace.tsx`, `App.tsx` | Signed-in account with zero memberships reaches the approved screen. |
| RM-Risks-filters | Done | `screens/RiskListTools.tsx`, `screens/risks-filters.css`, `Main.tsx` | Category, Sort and Filters menus (severity is narrowed on loaded rows; status goes to the API `status` param via `useRisks({status})`), count badge, No matches, skeleton, Select mode with bar (Acknowledge, Dismiss asks first) |
| RM-Keyboard | Built | `app/RiskManagerShortcuts.tsx` | Manager-only shortcut help, G then section keys, Ctrl/Command + backslash; ignores text entry and locked sections. |
| RM-Risk-actions | Done | `RiskView.tsx` (DismissDialog at file end), `screens/risk-tasks.css` | Status chip with ring, Dismiss asks first with optional reason posted as a comment, view-only line for viewers, task count on Tasks & Comments |
| RM-Risk-tasks | Done | `screens/RiskTasks.tsx`, `screens/risk-tasks.css` | Tasks/Comments segmented tabs, tick to mark done, status select, add form (priority, due, owner), comments with avatars and pinned composer |
| RM-Watch | Built | `assistant/Interests.tsx`, `assistant/rm-watch.css` | Nine categories, live selected count, focus handling and responsive manager dialog. Existing workspace-level permissions and API save unchanged. |
| RM-Risks-phone, RM-Risk-detail-phone | Built | `screens/Main.tsx`, `screens/RiskView.tsx`, `screens/rm-risks-phone.css` | Full-width phone views, category chips, scrollable details, fixed actions above the tab bar. No desktop fit changes. |
| RM-System-states | Built | `app/RiskManagerStates.tsx`, `app/rm-workspace-states.css`, `App.tsx` | Missing page, offline/late feeds, failed risk list, session expiry and access denied. No invented timestamps, contacts or reasons. Expiry immediately clears credentials and hides workspace data. |

Tests for this area: `tests/unit/rm-auth.test.tsx`, `tests/unit/rm-risks.test.tsx`. Shared tests changed only where they check these screens (`portals.test.tsx`, the Risks test in `screens.test.tsx`, the Category button in `e2e/screens.spec.ts` and `e2e/live.spec.ts`).

## Getting screenshots without a local browser

A temporary branch `ci/shots-rm` (never merge) holds `web/tests/shots/rm.spec.ts`, `web/playwright.shots.config.ts` and `.github/workflows/shots-rm.yml`. Pushing to it runs Playwright on CI and commits PNGs back into `shots/` on that branch. To refresh: merge `design/rm-shell` into it, push, wait for the run, then `git fetch origin ci/shots-rm` and read `shots/desktop/*.png` and `shots/phone/*.png`. Delete the branch when done. If you have a local browser, `npx playwright test` is simpler.

## Working in parallel

Each helper works on its own branch off `design/rm-shell` and opens a PR into `design/rm-shell` (not `main`). To avoid clashes:

- Put new styles in a new CSS file per screen, scoped under `.hx.rm`, imported by that screen (like `risk-detail.css`). Do not edit `manager.css`, `workspace.css`, `Frame.tsx`, `App.tsx` or `TopBar.tsx` unless you own the shell (helper 1). Others ask helper 1 for shell changes.
- New unit tests go in a new file `tests/unit/rm-<area>.test.tsx`; new e2e tests in `tests/e2e/rm-<area>.spec.ts`. In the shared `screens.test.tsx` and `screens.spec.ts`, only change expectations for your own screens.
- New fixtures go in `tests/fixtures/<area>.ts`; only append to `data.ts`, never reorder or change existing entries.
- Rebase on `design/rm-shell` before opening or updating a PR. Merging into `design/rm-shell` still needs the owner's yes.

## Where helper 1 stopped (Dec 18, 22:30 UTC)

Done and pushed on `design/rm-shell`:
- Panel padding and strait labels (c5ca543): `web/src/map/StraitCircles.tsx`, `web/src/map/labels.ts`, `web/src/map/map.css`, `web/src/screens/exec/workspace.css`, `web/src/screens/exec/manager.css`.
- AI panel opens on the briefing at rest (5aee2c8, 3191feb): `web/src/assistant/ChatPanel.tsx`, tests in `web/tests/unit/assistant.test.tsx`, `web/tests/unit/screens.test.tsx`, `web/tests/e2e/fixtures.ts`.
- Briefing styled as on RM-Home (a539ab5): rm block at the end of `web/src/screens/home/home.css`. Unit tests pass (283). Not yet checked in a screenshot.

Half-done: nothing uncommitted.

Next, in order:
1. Home screenshots compared at 1440 × 900 and 390 × 844 against `RM-Home` and `RM-Home-phone`. Desktop: panel 380 × 812 with matching insets, corners 12px rather than 14px. Phone: sheet 3px above the board, with matching 83px tabs and 20px corners. The preference hint and longer briefing push risk rows below the initial phone viewport; this is separate from RM-Assistant-states.
2. Helper 4: `web/src/screens/admin.css` has a global `.acard` and `web/src/screens/compliance.css` a global `.chead`; scope them to `.apage` and `.cpage` so they stop leaking into the AI panel.
3. Next boards for helper 1: `RM-Assistant-chat`, `RM-Assistant-history`, then `RM-Map-details`, `RM-Empty`, `RM-Jump`, `RM-Menus`, `RM-Export-share`.

Screenshots: branch `ci/shots-rm` (never merge it) commits PNGs to `shots/`. It could not be deleted from here; delete it on GitHub when done.

## Known e2e failures (CI "screenshots" job at 2eab138: 29 failed, 96 passed)

Unit tests pass; these Playwright tests in `web/tests/e2e/` fail after the redesign and must be fixed (update the test to the new screen, or fix the screen; never skip):
- `screens.spec.ts` "risk", "risk at a chokepoint", "risk at the limits", "risk near the limits: Hormuz / Cape of Good Hope" (risk detail restyle, 3b05deb)
- `screens.spec.ts` "executive navigation keeps context and returns to the manager map"
- `screens.spec.ts` "connect: an accounting tool, then what to read from it" (times out at 2 min)
- `globe.spec.ts` "the imagery layer is added and its three textures load"
- the same on tablet and phone. Full list: the job log of the CI "screenshots" check on PR 65.
Check the latest head first: commits after 2eab138 changed the AI panel (briefing open at rest).

## Browser stabilization follow-up (draft against design/rm-shell)

PR #70 cleared the browser stabilization gate (125 passed; 23 existing viewport skips). That check does not certify any later composition. The older run linked above
had 17 risk-detail failures, five Executive-to-manager assertions, four connection-overlay
hit targets, two ambiguous phone Assistant menus, and one missing globe imagery attribution.

- Risk-detail fitting must preserve full advice behind the in-place disclosure, plus keyboard
  access, full headlines, and a non-scrolling body at 1360 × 900. Phone sheets keep all steps.
- Check the active manager shell after returning from Executive, not the absence of the shell
  class both views now share. The phone's Assistant and navigation have separate More controls.
- Sources details now clear the map legend and phone tab bar. Imagery credit follows the
  actual imagery layer, not the zoom-filtered country-label source.
- Verification: use the full ci-web screenshot matrix on this stabilization draft, not a green
  unit check or an earlier #65 result. No board or production deployment is included here.

The Assistant-states draft (#69) is applied on top of the verified browser fixes (#70) in this isolated verification branch. Keep both original drafts unchanged; do not merge this composition draft.

## Assistant conversation and history

The next two boards are implemented in the Assistant conversation draft. The scenario result and its
link use the real engine/API response. Its index is a criticality-weighted mean of entity exposures,
not the sample board's top-five claim. Follow-up chips come from live replies; the history API does not
return old suggestions. Private history marks the active chat, keeps actions below the list rather than
over other rows, returns focus on Escape, and retains the existing Undo behavior. Opening the phone Ask
tab focuses the composer; its navigation marker is not sent as a question.


## The Agent (third view, `/agent`)

Read [`docs/agent.md`](docs/agent.md) first: what it does, its rules, the code map and how to test it. It replaces the
branch `codex/agent-preview`, which is not merged and should not be: its chat could not use any of its features, and it
needed its own hosting. The new one is part of this app and uses the same deploy.

- The chat does the work; the Tasks, Documents, Memory and Channels screens show the result.
- It uses this file's design rules. The Executive and Risk manager views keep their design. They gain the Agent in the
  view switch, open filtered or filled in when the Agent asks, show without their frame in its side panel, and draw the
  new chat cards.

### State of the work

Branch `feat/agent`. Not merged and not deployed.

- Built: the chat and its modes, side panel, folders and branches, tasks and runs, documents with parts, look and
  templates, heat map, dashboard and supplier email, channels, memory, research with specialists, and Arabic in files.
- Tests stand in for the model.
- Open: the Activity page (`/agent?view=activity`) has no menu link. An answer in a chat can still say a change is
  ready to confirm after its card was answered (task answers no longer do). Right-to-left in Word, PowerPoint and
  Excel is checked by tests only, not opened in Office. Some rarer Arabic-script letters (Pashto, Sindhi) are not
  joined in PDFs.

### Merge and go-live

Merge through a pull request with CI green, and only with the owner's yes. Then it goes live in two steps.

1. **On merge**, within about 30 minutes: `feeds.yml` applies migrations `093` to `101` to the live database. It skips
   them while the platform is switched off or the database secret is missing. They add tables and columns and widen
   allowed values; the live version of the app keeps working.
2. **Also from the merge:** `worker.yml` runs the new worker code after each feeds run. For every member it starts a
   chat about risks that are new or have risen (critical and high at once, medium daily). The first run only records
   what is already open. These chats show in the live app's chat history, even before step 3.
3. **By hand:** run the `deploy` workflow. Only this puts the new API (Vercel) and web app (Cloudflare Pages) live. It
   applies any missing migration first. Set the secrets `AZURE_OPENAI_BASE_URL`, `AZURE_OPENAI_API_KEY` and
   `PARALLEL_API_KEY` before it, if the Azure model and web search are wanted (`README.md`).

## Consolidated Risk Manager review candidate (draft, no merge or deployment)

One isolated snapshot against `design/rm-shell` combines the finished lanes below. The 53 authoritative
boards remain under `design/rm`. The consolidated pull request is the place to verify them together, not
a direction to merge the individual drafts into one another.

| Boards | Implementation |
|---|---|
| Home, Home-phone, Map, Map-details, Empty | Existing Home and globe, true supplier/chokepoint detail panels, empty workspace and viewer gates (#70, #74). |
| Risks, Risks-filters, Risk-detail, Risk-actions, Risk-tasks, Watch, Risks-phone, Risk-detail-phone | Risk detail fit, filters, bulk and detail actions, tasks/comments, Watch, and responsive panels (#68, #70). |
| Assistant-chat, Assistant-states, Assistant-history, Ask-phone | Real conversation, retry/slow/cooldown/source states, private history, and one request across phone Ask URL cleanup (#72 carries #69). |
| Jump, Menus, Export-share, Feeds, More-phone | Scoped search/navigation, account and toolbar menus, share and export, live feed popover, dedicated phone sheet (#73–75). |
| Two-factor | Authenticator verification and server-issued single-use recovery codes (#76). Sign-in recovery preserves the new auth layouts. |
| Scenarios, Scenario-result, Scenario-states, Scenarios-phone, Sources, Connection, Upload, Confirm, Sources-phone | Manager screens and current mapping, connection, and what-if APIs (#66). |
| Compliance overview, Library, Link, Tasks, Documents/Audit, Phone; Admin overview, Users, RBAC, Alerts, Security/Audit, Phone | Manager portals and existing permission/feature boundaries (#67). |
| Sign-in, Sign-up, Sign-up-2, Forgot, No-workspace, System-states, Keyboard, Sign-in-phone, Sign-up-phone | Responsive auth and setup, explicit offline/error/expiry/denial states, real shortcuts (#68). |

Integration: keep the late-feed notice in the shell flow above the content rather than above a phone
hit target. Keep the normalized navigation identity so clearing the Ask query does not remount the
active turn. Retain both independent Executive and Manager permission assertions.

Known limits to review, not sample data to implement as if real:

- The manager workspace is dark only. The phone More appearance row deliberately does not offer a
  nonfunctional Light or System switch. At 390×844, the initial Home sheet on the base shows fewer
  briefing rows than the design because live copy and preferences take additional vertical space.
- CSV is a download, PDF uses the browser's print/save dialog, and Slides is standalone HTML rather
  than a native presentation file. Real annual spend, risk scores, rerouting, telemetry history, and
  template actions are shown only where supported; see the Scenarios/Sources and Admin handoffs.
- Migration `092_mfa_recovery.sql` would have to precede any eventual API/frontend rollout. Existing
  enabled accounts are not silently issued recovery codes. No customer account or production
  database was touched.
- Review the checks for this exact draft head. Neither the original #65 CI nor the earlier 125/128
  pass runs are evidence that this composition is green. Never launch or merge based on a draft.
