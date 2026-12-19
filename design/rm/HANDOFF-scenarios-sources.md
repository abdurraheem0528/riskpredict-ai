# Scenarios and Sources (branch `design/rm-scenarios-sources`)

Shared parts for this area are in `web/src/screens/rm-kit.css` (every class starts `k-`, scoped to `.hx.rm`); each screen adds its own file.

| Board | Status | Notes |
|---|---|---|
| RM-Scenarios | Done | `Scenario.tsx` (manager mode only; `?view=executive` untouched), `rm-scenarios.css`. Header with saved what-ifs (clock), 2×2 event cards, choke points as a radio list (suppliers and yearly spend from `sizeStraits`, sea routes from `useLanes`, status from the feed; ones your routes miss sit behind "N more"), severity slider, map note chip top left |
| RM-Scenario-result | Done | Index before → after with level and change, two count tiles, "Risks that get worse", "Who feels it first" (one row per entity), Run again / Ask RiskPredict AI (opens the AI with a question) / Clear |
| RM-Scenario-states | Done | Running (bar and skeleton), Run failed (Try again / Pick another), view only, Saved what-ifs list |
| RM-Scenarios-phone | Done | Same panel as a bottom sheet above the tab bar |
| RM-Sources, RM-Connection, RM-Upload, RM-Sources-phone | Implemented in e0ce910 | Manager-only page, connected-source panel, upload, and responsive sheet. |
| RM-Confirm | Implemented in this draft | Responsive mapping panel, real mapped rows and positions, warnings, and existing confirmation API. |

Gaps: the choke point rows show the feed's status (Disrupted, On watch, Open), not a risk score; "Who feels it first" shows the risk kind or count, not the route text (the result has no route names); no "Ships go around the Cape" line (the result does not say how ships reroute).


Carryover: the earlier branch needed the QuickBooks and upload flow retested. The preview uses known locations from the real mapping response and existing country data. Annual spend is not in the preview feature contract; the board’s illustrative dollar values are not shown there.

This lane is reviewed in draft PR #66, targeting `design/rm-shell`. Read the repository’s shared `HANDOFF.md` for guardrails; this document is separate to keep shared notes conflict-free. Do not merge or deploy without the owner’s approval.


## Verification

- Browser: the new Confirmation route test passed in desktop, tablet, and phone Chromium using repository data fixtures, with only the unreachable third-party street-tile service mocked. The route tested the real panel layout, real returned rows, and map marks, including expanding the rows without duplicating the confirmation button.
- The check also keeps the original source mapping workflow, including choosing a field, annual-spend currency handling, skipped row warnings, and viewer restrictions.
