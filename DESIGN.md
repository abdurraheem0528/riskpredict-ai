---
name: RiskPredict
description: Supply-chain risk, scored and explained for the company's own suppliers, sites and spend.
colors:
  ground: "#111214"
  sidebar-layer: "#17181B"
  group-layer: "#1C1D20"
  control: "#2A2B2F"
  control-raised: "#3A3B40"
  control-selected: "#5B5C62"
  label: "#FFFFFF"
  label-secondary: "rgba(235,235,245,0.70)"
  label-tertiary: "rgba(235,235,245,0.54)"
  separator: "rgba(84,84,88,0.55)"
  severity-critical: "#FF4245"
  severity-high: "#FF9230"
  severity-medium: "#FFD600"
  severity-low: "#8E8E93"
  status-good: "#30D158"
typography:
  score:
    fontFamily: "SF Pro Rounded, ui-rounded, -apple-system, Inter, system-ui, sans-serif"
    fontSize: "64px"
    fontWeight: 700
    lineHeight: 0.95
    letterSpacing: "-0.02em"
    fontFeature: "tnum"
  large-title:
    fontFamily: "-apple-system, BlinkMacSystemFont, SF Pro Text, Inter, system-ui, sans-serif"
    fontSize: "28px"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.01em"
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, SF Pro Text, Inter, system-ui, sans-serif"
    fontSize: "20px"
    fontWeight: 700
    lineHeight: 1.2
  headline:
    fontFamily: "-apple-system, BlinkMacSystemFont, SF Pro Text, Inter, system-ui, sans-serif"
    fontSize: "17px"
    fontWeight: 600
    lineHeight: 1.3
  row-title:
    fontFamily: "-apple-system, BlinkMacSystemFont, SF Pro Text, Inter, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 600
    lineHeight: 1.3
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, SF Pro Text, Inter, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.45
  subhead:
    fontFamily: "-apple-system, BlinkMacSystemFont, SF Pro Text, Inter, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.4
  caption:
    fontFamily: "-apple-system, BlinkMacSystemFont, SF Pro Text, Inter, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 500
    lineHeight: 1.3
rounded:
  segment: "7px"
  sidebar-item: "8px"
  field: "9px"
  row: "10px"
  group: "14px"
  capsule: "999px"
spacing:
  xxs: "4px"
  xs: "8px"
  sm: "12px"
  md: "16px"
  lg: "20px"
  xl: "28px"
components:
  button-primary:
    backgroundColor: "{colors.label}"
    textColor: "#000000"
    rounded: "{rounded.capsule}"
    padding: "0 16px"
    height: "32px"
  button-primary-hover:
    backgroundColor: "#E5E5EA"
  button-primary-active:
    backgroundColor: "#D1D1D6"
  button-secondary:
    backgroundColor: "{colors.control}"
    textColor: "{colors.label}"
    rounded: "{rounded.capsule}"
    padding: "0 16px"
    height: "32px"
  button-secondary-hover:
    backgroundColor: "{colors.control-raised}"
  segmented-control:
    backgroundColor: "{colors.control}"
    textColor: "{colors.label}"
    rounded: "{rounded.field}"
    padding: "3px"
    height: "34px"
  segmented-control-selected:
    backgroundColor: "{colors.control-selected}"
    rounded: "{rounded.segment}"
  sidebar-item:
    textColor: "{colors.label}"
    rounded: "{rounded.sidebar-item}"
    padding: "0 10px"
    height: "34px"
  sidebar-item-selected:
    backgroundColor: "{colors.control-raised}"
  group:
    backgroundColor: "{colors.group-layer}"
    rounded: "{rounded.group}"
    padding: "4px"
  list-row:
    textColor: "{colors.label}"
    rounded: "{rounded.row}"
    padding: "8px 12px"
    height: "58px"
  search-field:
    backgroundColor: "{colors.control}"
    textColor: "{colors.label}"
    rounded: "{rounded.field}"
    padding: "0 10px"
    height: "32px"
---

# Design System: RiskPredict

<!-- Recorded from the approved Executive design boards in design/executive/ (16 Dec 2026). The executive workspace in web/ (src/screens/exec: the shell, Overview and Executive brief) is built to this file; the Risk manager's map screens still use their older light and orange look and move to it screen by screen. -->

## Overview

**Creative North Star: "The Quiet Instrument"**

RiskPredict should feel like a precise instrument on a calm desk. It stays silent until a number crosses a line, and then it says so plainly. The interface follows Apple's Human Interface Guidelines for a macOS-style window: a sidebar for areas of the app, one toolbar, large titles in the content, and grouped inset lists and tables. It recedes so the company's own risk data leads. Restraint is the default: grey and white carry structure, and colour appears only when it means something.

The instrument has one signature: **every trend shows the limit it is measured against and marks the moment it crossed it.** A dashed reference line sits at the High (60) or Critical (80) limit, or at the compliance target (85%). A marker names the crossing ("Crossed High, 3 Nov"), and the summary sentence repeats it in words. This is how the product earns attention instead of shouting for it.

The design rejects these:
- blue as an interface colour, which the team turned down
- orange as a brand colour
- hero-metric dashboards with rows of identical cards
- small eyebrow labels above headings
- decorative motion
- colour used without a word or shape next to it

**Key Characteristics:**
- Dark appearance first, on cool-tinted neutral layers: ground, sidebar and group.
- Four label tiers in white: primary, 70%, 54%, and separators. Every text tier passes 4.5:1.
- Severity colour only, always paired with a distinct shape and a word.
- One family (the system font), with rounded figures for scores.
- Limit lines and crossing markers on every trend.

## Colors

The palette is grey and white with cool-tinted layers. Colour is reserved for severity and status.

### Neutral
- **Ground** (#111214): the page behind content.
- **Sidebar Layer** (#17181B): the sidebar. It is a separate layer from the content.
- **Group Layer** (#1C1D20): grouped lists, tables, chart panels and the inspector.
- **Control** (#2A2B2F): segmented controls, search fields, secondary buttons, tags.
- **Control Raised** (#3A3B40): the selected sidebar item, and hover on secondary buttons.
- **Control Selected** (#5B5C62): the selected segment and the current tab.
- **Label tiers:** white for primary text, 70% for secondary text, 54% for axis labels and quiet metadata, and the separator colour for hairlines only.

### Severity and status
- **Critical** (#FF4245): risks of 80 and above, and the Critical limit line. Shape: an octagon with "!".
- **High** (#FF9230): risks from 60 to 79, and the High limit line and its crossing marker. Shape: a triangle with "!".
- **Medium** (#FFD600): risks from 40 to 59, and the compliance "Watch" band (70–84%). Shape: a filled circle with "–".
- **Low** (#8E8E93): risks under 40. Shape: an outline circle.
- **Good** (#30D158): "On track" and "Up" status only, with a check mark.

### Named Rules
**The One Meaning Rule.** A colour means one thing everywhere. Red is critical, and only critical. Period-over-period changes are neutral grey with an arrow and words, never red or green.

**The Never Alone Rule.** Severity colour always travels with its shape and its word ("82 Critical"). If you remove the colour, the screen must still read correctly.

**The No Blue Rule.** Interface colour never uses blue. The primary action is a white capsule with black text.

## Typography

**Fonts:** the system font (SF Pro on Apple devices, with Inter as the fallback elsewhere) for everything. Scores use SF Pro Rounded with tabular figures, as Apple's Health and Stocks apps do. There is no display face and no monospace costume.

### Hierarchy
- **Score** (700, 64px, line-height 0.95, rounded, tabular): the one headline number on a page, such as the risk score or the compliance index. One per page at most.
- **Large Title** (700, 28px, line-height 1.15): the page title at the top of the content, such as "Overview" or "Risks".
- **Title** (700, 20px): section headings, such as "Needs attention" or "Top risks".
- **Headline** (600, 17px): card and decision titles.
- **Row Title** (600, 15px): the main line of a list or table row.
- **Body** (400, 14px, line-height 1.45, max 72ch): explanations and rationale.
- **Subhead** (400, 13px): secondary lines, captions under headings, toolbar subtitles.
- **Caption** (500, 12px): column headings, axis labels, keys.

Weights are regular, semibold and bold only. Light and thin weights are not used.

## Layout

- **Window:** a 260px sidebar, then the main area. The main area has a 56px toolbar and content padded 20px top and 28px sides.
- **Toolbar:** three groups at most. The leading side has the sidebar toggle. The centre holds the portal switch, but only for people who hold more than one role; a view-only executive sees no switch. The trailing side has "Ask or search" (⌘K), Share and Export….
- **Primary action rule:** a view has one white primary button. Export… is the primary on every screen except when a single decision card is on screen. Then Accept is the primary and Export… turns secondary. In a list of several recommendations, every row's Accept is secondary.
- **Content:** a large title row, then work areas laid out as two columns. Typical splits are a flexible column plus a 420–440px column (lists or an inspector), or 480px plus a flexible column.
- **Gaps:** 28px between columns and between sections, 20px inside chart panels, 12px inside rows.
- **One screen:** executive pages fit 1920×1080 without scrolling.
- **Breakpoints:** at 1500px the right column narrows to 380px, lists show their top items with a "Top 10" link, and the figures wrap to three columns. At 1180px the sidebar collapses to icons and columns stack. At 760px (phones) the sidebar becomes a bottom tab bar (Overview, Brief, Risks, Scenarios, More). The page then reads in this order: score, sentence, decision, drivers, chart, figures, risks. Targets are at least 44px.

## Elevation & Depth

The system is flat, with tonal layers: ground, then sidebar, then group, then control. There are no drop shadows on panels. The only shadow is a 1px soft shadow under the selected segment (`0 1px 2px rgba(0,0,0,.3)`).

## Shapes

- **Groups:** a 14px radius, with rows inside at 10px, so the corners nest.
- **Controls:** fields at 9px with segments at 7px inside them.
- **Buttons:** capsule shaped.
- **Lines:** separators are 1px hairlines inset past the row's leading glyph. Tables have no vertical lines, and rows carry the separators, not the cells' edges.

## Components

**Sidebar.** Built for quiet navigation.
- **Top:** the workspace switcher.
- **Groups:** two groups, unlabelled ("Overview", "Executive brief", "Risks", "Scenarios") and "Workspace" ("Sources", "Compliance", "Admin").
- **Rows:** 34px, with an 18px stroke icon and the label. Counts sit trailing in secondary text.
- **Selected:** the Control Raised fill, with semibold text.
- **Account:** at the bottom, non-critical only.

**Toolbar.** Chrome, not content.
- No title is repeated here, because the page title lives in the content.
- One white primary capsule on the trailing side.
- Icon buttons are 32px with a hover fill.

**Buttons.** Capsules, 32px tall (36px inside decision cards).
- **Primary:** white with black text. Use one per view, for the most likely action.
- **Secondary:** the Control fill.
- **Pairs:** a pair of choices is the same size, and only the style differs.
- **States:** hover, press and disabled (45% opacity), with a visible focus ring.

**Segmented control.** For time ranges, grouping and severity filters.
- Equal segments with noun labels, five at most. Time labels use words ("1 mo", "1 yr"), never "1M", which reads as a million.
- The executive Overview has no range controls. It is fixed at the past 3 months and the next 3, with a "Change range" link to Brief › Forecast.
- The selected segment uses the Control Selected fill.

**Grouped list.** The Group Layer with a 4px inset.
- **Rows:** 58px, with a severity glyph, a title and a subtitle, a trailing score and severity word, and a chevron.
- **Endings:** lists end with a "Show all" style row instead of growing.

**Table.** For risks, feeds, regulations and people.
- Caption-size column headings.
- Rows are 52–60px with rounded hover and selection highlights.
- Section header rows group feeds.
- Numbers are tabular.

**Inspector.** A right-hand panel for the selected item. It shows a score, a 90-day chart with its limit line and crossing note, the drivers of the score with bars, and "Contact risk manager" because the view is view only.

**Decision card.** It shows one recommendation: the title, who suggested it, and a disclosure for confidence ("Held up in 84% of similar cases").
- **Content:** the reason; cuts and costs over the same period as Money at risk; effort; a status line with a "decide by" date; Accept and Decline…; and one line on what happens next.
- **States:** accepted, declined, saving, could not save, undo expired, changed and decided by someone else. All are on the states board.
- **Accessibility:** the status line is `role="status"`, and a failure is `role="alert"`. Focus moves to Undo or Try again.

**Limit chart (signature).**
- **Lines:** a white line for actual values and a dotted line for the forecast. The 80% range is a translucent band, and the forecast area has a faint tint.
- **Limits and markers:** dashed limit lines are labelled on the trailing side ("60 High", "80 Critical"), and a dashed vertical marker sits at the crossing with a label.
- **Annotations:** text sits next to the line ("65 today", "72 forecast").
- **Accessibility:** a text summary above the chart and an accessibility label that describes the trend.

**Heatmap.** A 5×5 likelihood × impact grid.
- **Cells:** each cell is tinted by zone at an opacity that grows with the count. Empty cells are near-neutral. Numbers are white.
- **Selection:** the selected cell has a 2.5px white ring. Its risks list beside the grid.

## Do's and Don'ts

### Do:
- **Do** keep colour for severity and status only (#FF4245, #FF9230, #FFD600, #8E8E93, #30D158), each with its shape and word.
- **Do** mark when a trend crossed a limit, both on the chart and in the summary sentence.
- **Do** use sentence case, plain verbs and the company's own figures. Say "View only", "Contact risk manager", "Export…".
- **Do** keep executive screens to one 1920×1080 view and put detail one click away (tabs, "Show all" rows, the inspector).
- **Do** keep every text tier at or above 4.5:1 contrast.

### Don't:
- **Don't** use blue, gradients, glass, glows or decorative motion.
- **Don't** put an eyebrow label above a heading, or number sections unless the order means something. Ranked lists and priority recommendations are allowed.
- **Don't** build pages from rows of identical metric cards. Group figures in one panel with hairline dividers.
- **Don't** colour period-over-period changes red or green. Use a neutral arrow and words.
- **Don't** show light or thin type weights, or repeat the page title in the toolbar.
