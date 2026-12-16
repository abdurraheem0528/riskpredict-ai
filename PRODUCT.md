# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

RiskPredict is built for risk teams at mid-size manufacturers and distributors with global supply chains. The example workspace is Kestrel Components, an electronics maker with suppliers in Taiwan, Malaysia and Europe. Five roles use it, each with its own portal:

- **Enterprise risk manager:** watches enterprise risk day to day, reads risk profiles and their drivers, runs what-if scenarios, assigns mitigation tasks and writes the scenarios executives compare. Works at a desk, for hours at a time.
- **Executive / senior decision-maker:** needs the organisation's risk position in under 5 minutes on one 1920×1080 screen. Reads, compares, accepts or declines AI recommendations and exports a brief for the board. Has view-only access to operational records.
- **Compliance and governance officer:** tracks the compliance index, regulations, regulatory changes, open gaps and evidence, and produces audit-ready reports.
- **System administrator:** manages people, roles, access, security settings, alert limits, data connectors and the audit log.
- **Analyst:** works inside risk data for a risk manager. This role has the least defined portal so far.

## Product Purpose

RiskPredict predicts supply-chain, market and cyber risk for one business. It matches global risk feeds (news, sanctions, export controls, hazards, shipping, supplier finance) to the business's own suppliers, sites and spend, and scores each risk 0 to 100. It forecasts where each score is heading and suggests what to do about it.

Success means a risk manager sees a threat to their suppliers before it lands, and an executive can make a decision from one screen. It also means every number can be traced back to its source.

## Positioning

Generic risk tools report what is happening in the world. RiskPredict starts from the business's own connected data, such as its ERP supplier list and spend, so every alert is about this company's suppliers, sites and money. Each score shows what drives it and how confident the model is.

## Operating Context

- **Data in:** public feeds refresh about every 30 minutes through GitHub Actions. Business data comes from connected tools: Google Sheets directly, others through Composio. Scores update within 5 minutes of new data.
- **Where it's used:** office desks on large displays. Executives also read it in board and investor briefings, where exports to PDF, Excel and PowerPoint matter.
- **Hosting:** the web app runs on Cloudflare Pages (React and MapLibre), the API on Vercel (FastAPI), and the database on Neon Postgres with row-level security per workspace.

## Capabilities and Constraints

- **Built:**
  - a map-first risk dashboard
  - risk profiles with a 90-day history
  - scenarios
  - sources and connectors
  - uploads
  - an AI assistant with cited web search
  - role portals with two-step sign-in
  - compliance and admin screens
- **Required by the BRD, SRS and user stories:**
  - **Executive:** a one-screen strategic summary, emerging risks (top 10, expandable to 25), and a likelihood × impact heatmap grouped by business unit, region or category, with a compare mode.
  - **Impact and forecasts:** impact indicators with prior-period comparison, and 3, 6 and 12-month forecasts with 80% and 95% bands.
  - **Comparisons:** up to 5 regions or units, and up to 4 scenarios.
  - **Recommendations and alerts:** recommendations marked Under review, Accepted or Declined, and alert history.
  - **Export:** PDF, Excel and PowerPoint.
- **Hard rules:**
  - Executives are read-only for operational records.
  - Severity is Low, Medium, High or Critical, with limits at 40, 60 and 80.
  - Compliance bands are 85% and above, 70–84%, and below 70%.
- **Cost:** free tiers only, with nothing paid monthly. Azure credits are used for the demo only.
- **Data integrity:** the platform never contains made-up data, and demo data lives separately.
- **Terminology:** "risk", "score", "limit", "scenario", "source" and "recommendation". Say "view only", not "read only", in the interface.
- **Open decision:** the product name. "RiskPredict AI" is the working name and the interface currently shows "RiskPredict". A new name is wanted but not chosen yet.

## Brand Commitments

- **Name:** working name RiskPredict AI. A rename is planned, so don't bake the name into artwork.
- **Visual constraints set by the team:** no blue as an interface colour, and a dark appearance first.
- **Voice:** plain, short and specific to the company's own suppliers and money. Use sentence case.

## Evidence on Hand

- **Requirements:** the BRD, SRS, User Stories, Feature Analysis and Project Charter in the claude.ai project "RiskPredictAi".
- **Data:** the demo workspace data under `docs/demo/`. All risk names, scores and figures in the design boards are placeholders. Never present them as real results.
- **Designs:** the approved design boards under `design/executive/`, plus the Design Canvas artifact "RiskPredict command center redesign".
- **No testimonials, customers, benchmarks or pricing exist.** Don't invent any.

## Product Principles

1. **Start from the company's own exposure.** A world event matters only through the suppliers, sites and money it touches.
2. **Show why.** Every score carries its drivers, its source and the model's confidence.
3. **One screen for a decision.** Executives get the answer first and the detail one click away.
4. **View only means view only.** Roles see what they need, and changes go through the person who owns them.
5. **Never fake it.** No invented data, no claims beyond what the feeds and models support.

## Accessibility & Inclusion

- **Contrast:** text at least 4.5:1, large text at least 3:1.
- **Severity cues:** severity always shown with a shape and a word, never colour alone.
- **Interaction:** full keyboard use with visible focus, and respect for reduced motion.
- **Standard:** no formal certification target has been set.
