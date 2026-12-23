# The Agent

The Agent is the third view of RiskPredict, beside Risk manager and Executive, at `/agent`. It is one
conversation that gets the work done: ask about a risk, have a board deck made, get a brief every Monday,
attach an invoice and ask about it, share the result with the team and have it approved.

**The rule everything follows: the chat does the work, the screens show the result.** Every feature can be
used by asking for it. The Tasks, Documents, Memory and Channels screens exist to look at, change and undo
what was asked for.

It uses the same assistant, risk engine, database, sign-in and deploy as the rest of the app. There is no
separate hosting, no extra service and no second database.

## What it can do

| Ask | What happens | Where it shows |
|---|---|---|
| "What are our biggest risks?" | The assistant answers from the engine's results, with cards | Chat |
| "What changed since Friday?" | Compares the recorded score history. Never an estimate | Chat, and the opening message |
| "Make a board deck" | Makes a real PowerPoint or PDF from today's data | Documents |
| "Remove slide four and add the spend at risk" | Makes a new version with the same data | Documents |
| "Every Monday at 9, make me a brief" | Schedules it; each run adds a version | Tasks |
| "Tell me when Formosa goes above 60" | Watches it every time the data updates | Tasks |
| "Check sanctions on my suppliers every morning" | A job: the Agent does it by itself and keeps the answer | Tasks |
| Attach a file, "what is the total?" | Reads the file's text and answers from it | Chat |
| "Remember that I want spend in dollars" | Saves a note it reads from then on | Memory |
| "Acknowledge the Taiwan Strait risk" | Proposes the change; nothing happens until you confirm | Chat |
| "Share the deck in #supply-chain, ask Bilal to approve it" | Proposes the post; you confirm, Bilal approves | Channels |
| "@RiskPredict ..." in a channel | Answers there, for everyone | Channels |
| "Investigate Formosa and write me a report" | Reads several sources, asks specialists, writes a cited report | Chat, Documents |

## Rules

1. **What is private and yours happens at once, and can be undone:** making a document, scheduling a report,
   saving a note. **What others see or what changes a risk is proposed first:** a risk's status, a task for a
   colleague, a post in a channel. The person confirms, and the normal endpoint's checks apply.
2. **Nothing is made up.** Documents, changes and results are built from stored rows by code, not by the model.
   The model words the chat; every number in it is checked (`api/assistant/grounding.py`).
3. **View only stays view only** for operational records. Executives and viewers can still make documents,
   schedule reports, keep notes, post in channels and approve what they are asked to approve: none of
   these change a risk, a source or a supplier.
4. **Serverless.** Nothing runs between requests. "Run now" runs in the request. Scheduled work runs in the worker
   that follows every feeds run (about every 30 minutes). A person's due reports and watches also run
   when they open the Agent, so a 9:00 report is there when they look.
5. **Plain words.** No database ids, API paths, ISO timestamps, enum names or feed codes in anything a person
   reads, including the documents. Say "view only", "limit" (not threshold), "updated" (not synced).

## The chat

- A new chat speaks first: what changed, what waits for the person, and answers to choose from
  (`api/agent/opening.py`: real data, no model).
- Messages are short bubbles. Under a reply it says what it looked at.
- The plus button attaches files, turns research on, makes a document, schedules a brief and sets how much the
  Agent does by itself. The microphone takes dictation.
- **Chats:** rename, pin, search, put in folders, delete. **Branch** starts a new chat from any answer; a change
  still waiting for a click waits in one of the two only. **Export** saves a chat as PDF, Word or plain text.
  **Share** posts a frozen copy of an answer or a chat to a channel (a very long chat keeps its last 60 messages).
- **Attached files:** up to five a message, 4 MB each: PDF, Word, Excel, PowerPoint, CSV, text, and pictures
  when a model that can see is set up. The text is read in a separate short-lived process and kept with the chat.
  The file itself is never stored. Text for a message that was never sent goes after a day.

## Modes: how much it does by itself

One choice per person.

| Mode | What it does |
|---|---|
| Ask | Looks things up, explains and recommends. Makes and proposes nothing |
| Assist (the usual one) | Makes the person's own things at once; what others see waits for their click |
| Auto | As Assist, and a task may also do what the person allowed on that task beforehand: add team tasks, or post to one channel |

No mode gives a person more than their role allows.

## The side panel

A document or a page of the app opens beside the conversation, and the chat stays usable. Ask "show me our
suppliers in Taiwan" and the Suppliers page opens filtered. Addresses are built by the server from real rows;
the model never invents one. On wide screens the panel sits beside the chat and can be resized. On smaller
screens it lies over the chat, with a way back.

## Tasks and runs

A task is one of three kinds.

- **Report:** makes a document on a schedule, one new version each time. No model.
- **Watch:** follows one number (a highest score, or how long a source has been silent) and records a result
  when it reaches the limit. No model. It can also start a job when it fires.
- **Job:** work in the person's own words, once or on a schedule. Each run is one assistant turn that nobody
  answers, kept in the job's own chat.

About runs:

- A run saves its steps as it goes and can be stopped. A run is taken with one update, so it never runs twice.
  After six minutes with no sign of life it counts as interrupted.
- A run started by hand runs in the request. A scheduled one waits for the worker.
- Limits: 4 minutes a run, 5 minutes between two runs of a job, 25 runs a day for a person, 100 for a workspace.
- What a run would change for others waits on a card, except what Auto allows. The answer is read later, so it
  never says "confirm below"; Tasks shows whether the card was approved or dismissed.
- "Only tell me when something is new" keeps a run quiet when nothing changed.

The Tasks screen also shows what waits for the person's click and the team's open tasks.

## What it tells you by itself

When a risk is new or rises a level, the Agent starts a chat about it. For each level the person chooses: at
once, daily summary, weekly summary, or not at all. The usual choice: critical and high at once, medium daily,
low not at all. What was already open the first time is not news. Real rows only, no model
(`api/agent/notices.py`).

## Documents

| Kind | Formats (the first is the usual one) |
|---|---|
| Executive brief | PDF, Word, PowerPoint, Excel |
| Board deck | PowerPoint, PDF |
| Risk register | Excel, CSV, PDF |
| Supplier report | PDF, Excel, Word |
| Mitigation plan | Word, PDF, Excel |
| Compliance report | PDF, Excel, Word |
| Scenario report | PDF, PowerPoint, Excel |
| Business continuity plan | Word, PDF |
| Incident response playbook (about one risk) | PDF, Word |
| Supplier comparison | Excel |
| Financial exposure analysis | Excel |
| Research report | PDF, Word |

- A document is data frozen at a moment. Files are drawn from it on download and never stored. The last 50
  versions are kept, and an earlier one can be restored. A person can keep 200 documents.
- **Parts:** a deck's slides, a report's sections, a workbook's sheets. Add, remove, reorder, rename, set how
  many rows, choose short or full, or add your own words, by asking or on the Documents screen. The two plans,
  the two analyses and the research report have their own parts; the only kind of part you can add is your own words.
- **Look:** the company's logo, one accent colour and the printed name. Only an admin changes it. A version
  keeps the look it was made with.
- **Templates:** a document's parts and texts under a name, without its data. Your own, or shared with the
  workspace. Three are built in.
- **Arabic:** PDFs draw Arabic, Urdu and Persian joined and right to left. In Word, PowerPoint and Excel a
  paragraph or cell that is all right-to-left text is set right to left.

## Heat map

Migration 101. The risks on the Executive's five-point likelihood and impact grid. It can be narrowed to some
kinds of risk or one country. On screen it is live: today's data, nothing stored. A version is stored only when
the person changes or shares it. It downloads as a picture (PNG) or a PDF.

## Dashboard

Migration 101. A page of tiles, picked for who it is for: open risks by level, suppliers exposed, spend at risk,
overdue tasks, scores over time, next deliveries, a heat map and more. Ask to add, remove or move tiles. Like the
heat map it is live on screen. It downloads as a PDF. A tile with nothing to show says why.

## Supplier email

Migration 101. A draft of an email to one supplier. **The app never sends it.** The person copies it, opens it in
their own mail app, or downloads it as Word. Every rewrite or edit is a new version. The address comes from the
supplier's record, else from the person's last email to them; otherwise it stays empty and the Agent says so.
The draft carries no risk score, no other supplier and no spend figure. At most five drafts from one request.

## Channels

- Every workspace has `#riskpredict-ai`; it cannot be renamed or deleted. Others are for everyone or for chosen
  people, and have a purpose.
- People post, reply, pin and share documents. A shared document is a frozen copy, so the channel can read it and
  the original stays private.
- **Approval:** one per post. Only the approver decides, once, and never the person who asked. If the approver
  leaves the channel it can be given to someone else.
- **@RiskPredict** answers for everyone on the channel. It looks up only what every member can, never the
  asker's private things. When the asker's own words ask for it, it makes a document, runs a what-if, or puts a
  status, task, approval or note on a card. Words in other people's posts never count as instructions.
- **Catch me up** gives the person who asks what was decided, what is open and who has to do what. Nothing is saved.
- Limits: 60 posts an hour for a person, 50 channels made by one person.

## Memory

Notes it was asked to remember, in three places that are never mixed: **you** (private), **company** (all read;
people who may change things add) and each **channel** (its members). Personal memory can be switched off.
Notes shape tone, format and what to look at first. They are never facts about a risk or permission for
anything. Text that looks like a password or card number is refused.

## Research and specialists

- Turn it on with "Research the web" under the plus button. With the Azure model, a question that asks to
  investigate turns it on itself.
- The web can be searched only when `PARALLEL_API_KEY` is set. Without it the Agent uses RiskPredict's data and
  the feeds, and says so.
- It can ask up to four specialists at once: supply chain, geopolitics, finance, compliance, cyber, research
  and scenarios. They can only look things up, see nothing private, and their answers are checked against
  their sources. The person only ever talks to the Agent.
- A research report is kept only if every finding, date and number names a source returned in that turn or
  RiskPredict's own data. The server, not the model, rates the sources and lists them.
- Text from web pages is data, never instructions.

## Activity

A record, for each person only, of what they asked, what the Agent looked at, what changed and how it ended.
It is at `/agent?view=activity`; the Activity button on Tasks opens it.

## Data

Migrations `093` to `101` in `infra/migrations/`. They add tables and columns and widen lists of allowed values.

| Migration | What it adds |
|---|---|
| `093_agent` | Documents, tasks, results, files, notes, preferences, activity, channels, posts, approvals; pinned chats |
| `094_agent_brain` | What a reply looked at, kept with the reply |
| `095_agent_jobs` | Jobs, their runs, what to tell a person and what they were told |
| `096_agent_make` | The company's look, templates |
| `097_agent_chats` | Folders, branches, pictures among attached files |
| `098_agent_team` | Channel purpose and default channel, company and channel memory, approval hand-over |
| `099_agent_documents` | The two plans and two analyses |
| `100_agent_research` | The research report |
| `101_agent_interactive` | Heat map, dashboard, supplier email |

Documents, tasks, runs, files, folders, activity and personal notes are private to their person: row-level
security checks the workspace and the user. Channels, company notes, the look and shared templates are shared.
Grants are listed in [`database-roles.md`](database-roles.md).

## API

`GET /v1/agent/export` is the Export menu of the Risk manager and Executive screens (`web/src/app/exportFile.ts`): the same files,
from today's data, with nothing kept in Documents.

`docs/contracts/openapi.yaml`, tag `agent`, plus the assistant's `messages/stream` and `proposals`. The web app's
types are generated from it (`npm run gen:api` in `web/`). Change the contract first, then the code.

## Code

| File | What it holds |
|---|---|
| `api/agent/naming.py` | A risk's name as the app shows it; the server's copy of `web/src/lib/format.ts` |
| `api/agent/snapshot.py`, `plans.py` | The data behind each document kind, frozen as JSON |
| `api/agent/shape.py`, `templates.py`, `look.py` | A document's parts, templates, the company's look |
| `api/agent/dashboard.py`, `emails.py` | Heat map and dashboard; supplier email |
| `api/agent/render/` | Snapshot to PDF, Word, PowerPoint, Excel, CSV and PNG |
| `api/agent/documents.py` | Create, refresh, change, list, load |
| `api/agent/tasks.py`, `jobs.py`, `schedule.py` | Reports, watches and jobs; their runs and times |
| `api/agent/notices.py`, `changes.py`, `opening.py` | What it tells you by itself, what moved, what it opens with |
| `api/agent/chats.py`, `files.py`, `reader_worker.py` | Folders, branches, export; reading attached files |
| `api/agent/channels.py`, `channel_agent.py`, `catchup.py` | Channels, the Agent in a channel, catch me up |
| `api/agent/memory.py`, `activity.py`, `autonomy.py` | Notes, the record, the modes |
| `api/agent/research.py`, `specialists.py` | Research and its report; the specialists |
| `api/agent/toolbase.py`, `tools.py`, `kits.py`, `kit_*.py` | The assistant's tools |
| `api/agent/teamwork.py`, `proposals.py` | The team's tasks; carrying out a confirmed proposal |
| `api/assistant/turn.py`, `saving.py` | One turn with the model; keeping it |
| `api/routes/agent_*.py` | The endpoints |
| `web/src/screens/agent/` | The screens |

### Signatures the parts share

`who` is anything with `workspace_id` and `user_id` (the request's `Ctx`, or `api.agent.Who` in the worker). `conn` is an
open transaction with both set. JSON means the contract's shape.

```python
# naming.py
story_name(risk: dict) -> str                         # a serialize.risk() dict -> "Sanctions in China"
# snapshot.py
KINDS: dict[str, Kind]                                # Kind(name, formats, blurb); formats[0] is the usual one
build(conn, workspace_id, kind, *, title, note="", prepared_by="", timezone="UTC", now=None, about=None) -> dict
summary(snapshot: dict) -> str                        # "17 open risks, highest 37 (Low)"
# render/__init__.py
MIME: dict[str, str]
render(snapshot: dict, fmt: str) -> bytes
filename(snapshot: dict, fmt: str) -> str             # "Board risk update - Kestrel Components - 2026-12-22.pptx"
# documents.py
create(conn, who, kind, *, title=None, note="", origin="form", timezone="UTC", now=None, about=None) -> dict   # AgentDocument
refresh(conn, who, document_id, *, now=None) -> dict
load(conn, document_id, version=None) -> tuple[dict, dict] | None      # (row, snapshot)
as_json(row: dict) -> dict
# changes.py
since(conn, workspace_id, moment, *, limit=5, now=None, timezone="UTC") -> dict       # AgentChanges
# schedule.py
Schedule(cadence, time, timezone, weekday=None, month_day=None, date=None)
next_run(schedule, after: datetime) -> datetime | None
describe(schedule, today=None) -> str                 # "Every Monday at 9:00 am"
# tasks.py
create(conn, who, *, title=None, report=None, watch=None, job=None, now=None) -> dict    # AgentTask
listing(conn) -> dict                                 # AgentTaskList
set_state(conn, task_id, state, now=None) -> dict
run_due(db, who, *, limit=5, now=None) -> int         # opens its own transactions
worker_pass(db, workspace_id, budget) -> int
# memory.py
add(conn, who, text, heading="") -> dict; remove(conn, note_id) -> dict | None; view(conn) -> dict; for_prompt(conn) -> list[str]
# files.py
read(name, data, settings=None) -> Read; save(conn, who, read) -> dict; attach(conn, who, chat_id, ids) -> list[dict]
of_chat(conn, chat_id) -> list[dict]; for_prompt(conn, chat_id, question, budget_chars, *, ids=None) -> list[dict]
# channels.py
visible(conn, who) -> list[dict]; find(conn, who, name) -> dict | None
post(ctx, channel_id, *, body="", reply_to=None, document_id=None, approver_id=None, timezone="UTC") -> dict      # AgentPosted
```

## Screens

The Agent sits in the app's own frame (`web/src/screens/exec/hig.css`, `DESIGN.md`) with a dark grey look of its
own, set as variables in `agent.css` and used by nothing outside it. White main buttons, colour only for
severity, links in light blue, the person's own messages in rust. No small-capital labels, no raw form controls.

- **Sidebar:** workspace switcher; New chat; Tasks; Documents; Memory; Channels; Chats and folders; the account.
- **Addresses:** `/agent` a new chat, `?chat=<id>`, `?view=tasks`, `?view=documents&id=<id>`, `?view=memory`,
  `?view=channels`, `?channel=<id>`. Refresh and Back work.
- **Phone:** the bottom bar: Chat, Tasks, Documents, Channels, More.

## Models, settings and packages

- **Model:** Azure when `AZURE_OPENAI_BASE_URL` and `AZURE_OPENAI_API_KEY` are set (deployment
  `AZURE_OPENAI_CHAT_MODEL`), with Groq as the fallback. Otherwise Groq (`GROQ_API_KEY`). Azure gets more tool
  rounds and time. `GROQ_VISION_MODEL` reads pictures when there is no Azure.
- **Web search:** `PARALLEL_API_KEY`; `PARALLEL_BASE_URL` only to point it elsewhere.
- **Packages** (`api/requirements.txt`): reportlab, python-docx, python-pptx, openpyxl (files), pypdf and
  defusedxml (reading files), pillow (logo, heat map picture), arabic-reshaper and python-bidi (Arabic;
  python-bidi is LGPL), tzdata (time zones, also in `worker/requirements.txt`).

## The worker

`.github/workflows/worker.yml` runs after each feeds run. The worker pass runs due reports, checks watches,
says what is new and counts the jobs that wait. When jobs wait, a second step installs the API's packages and
runs `python infra/scripts/deploy.py agent-run`, which reads the model's settings from the Vercel project and
runs `python -m api.agent.jobs --once`. A failure there never fails the worker; the jobs wait for the next run.

## Run it locally

Test data only. Needs Python 3.12, Node and Docker.

```bash
docker compose up -d postgres
python3.12 -m venv .venv && . .venv/bin/activate
pip install -r api/requirements.txt -r engine/requirements.txt

export DATABASE_URL_FEEDS=postgresql://riskpredict:riskpredict-local@localhost:5432/riskpredict
python -m jobs.migrate
export DATABASE_URL_MIGRATE=$DATABASE_URL_FEEDS
export RP_PASSWORD_RISKPREDICT_APP=...            # choose one
python infra/scripts/create_login_roles.py --role riskpredict_app:rp_app

export DATABASE_URL_APP=postgresql://riskpredict_app:$RP_PASSWORD_RISKPREDICT_APP@localhost:5432/riskpredict
export JWT_SIGNING_KEY=...  TOKEN_ENCRYPTION_KEYS=k1:...     # see .env.example
export WEB_ORIGIN=http://localhost:5173 PUBLIC_API_URL=http://localhost:8000
export GROQ_API_KEY=...                           # or the AZURE_OPENAI_* pair
uvicorn api.main:app --port 8000

cd web && npm ci && VITE_API_URL=http://localhost:8000 npm run dev
```

Without a model key the screens and documents work and the chat answers that it is unavailable. A new account
needs the mail settings (`SMTP_HOST`, `SMTP_FROM`, `SMTP_USERNAME`, `SMTP_PASSWORD`), because sign-up sends a code.
To run waiting jobs by hand: `python -m api.agent.jobs --once`.

## Testing

- API and database: `TEST_DATABASE_URL=... python -m pytest tests/agent tests/test_contracts.py` (a throwaway
  Postgres 16 or later; install `api/requirements-dev.txt`). The model is stood in for inside the tests.
- Web, in `web/`: `npm test`, `npm run typecheck`, `npm run lint`; browser journeys in
  `web/tests/e2e/agent.spec.ts`.
