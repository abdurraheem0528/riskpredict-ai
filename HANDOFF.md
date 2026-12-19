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
| Everything else | Not started | Old-look screens exist for every area and still work; they need restyling to the boards |

Known gaps: the board shows the AI briefing open at rest, the app shows a start card. Light mode in the new shell is not designed. No "$ a year" figure on AI panel risk rows (no data).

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
1. Look at the screenshot of the styled briefing (desktop and phone) and compare with `design/rm/RM-Home.dc.html` and `RM-Home-phone.dc.html`.
2. Helper 4: `web/src/screens/admin.css` has a global `.acard` and `web/src/screens/compliance.css` a global `.chead`; scope them to `.apage` and `.cpage` so they stop leaking into the AI panel.
3. Next boards for helper 1: `RM-Assistant-states`, `RM-Assistant-chat`, `RM-Assistant-history`, then `RM-Map-details`, `RM-Empty`, `RM-Jump`, `RM-Menus`, `RM-Export-share`.

Screenshots: branch `ci/shots-rm` (never merge it) commits PNGs to `shots/`. It could not be deleted from here; delete it on GitHub when done.

## Known e2e failures (CI "screenshots" job at 2eab138: 29 failed, 96 passed)

Unit tests pass; these Playwright tests in `web/tests/e2e/` fail after the redesign and must be fixed (update the test to the new screen, or fix the screen; never skip):
- `screens.spec.ts` "risk", "risk at a chokepoint", "risk at the limits", "risk near the limits: Hormuz / Cape of Good Hope" (risk detail restyle, 3b05deb)
- `screens.spec.ts` "executive navigation keeps context and returns to the manager map"
- `screens.spec.ts` "connect: an accounting tool, then what to read from it" (times out at 2 min)
- `globe.spec.ts` "the imagery layer is added and its three textures load"
- the same on tablet and phone. Full list: the job log of the CI "screenshots" check on PR 65.
Check the latest head first: commits after 2eab138 changed the AI panel (briefing open at rest).
