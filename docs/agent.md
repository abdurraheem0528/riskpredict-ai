# The Agent

The Agent is the third view of RiskPredict, beside Risk manager and Executive, at `/agent`. It is one
conversation that gets the work done: ask about a risk, have a board deck made, get a brief every Monday,
attach an invoice and ask about it, share the result with the team and have it approved.

**The rule everything follows: the chat does the work, the screens show the result.** Every feature can be
used by asking for it. The Tasks, Documents, Memory and Channels screens exist to look at, change and undo
what was asked for. They are never the only way in.

It uses the same assistant, risk engine, database, sign-in and deploy as the rest of the app. There is no
separate hosting, no extra service and no second database.

## What it can do

| Ask | What happens | Where it shows |
|---|---|---|
| "What are our biggest risks?" | The assistant answers from the engine's results, with cards | Chat |
| "What changed since Friday?" | Compares the recorded score history. Never an estimate | Chat, and the opening message |
| "Make a board deck" | Makes a real PowerPoint or PDF from today's data | Documents |
| "Every Monday at 9, make me a brief" | Schedules it; each run adds a version | Tasks |
| "Tell me when Formosa goes above 60" | Watches it every time the data updates | Tasks |
| Attach a file, "what is the total?" | Reads the file's text and answers from it | Chat |
| "Remember that I want spend in dollars" | Saves a note it reads from then on | Memory |
| "Acknowledge the Taiwan Strait risk" | Proposes the change; nothing happens until you confirm | Chat |
| "Share the deck in #supply-chain, ask Bilal to approve it" | Proposes the post; you confirm, Bilal approves | Channels |
| "@RiskPredict ..." in a channel | Answers there, for everyone | Channels |
| "Look into X" with Research on | Reads several web sources and cites them | Chat |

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
   that already follows every feeds run (about every 30 minutes), and any of a person's due tasks also run
   when they open the Agent, so a 9:00 report is there when they look.
5. **Plain words.** No database ids, API paths, ISO timestamps, enum names or feed codes in anything a person
   reads, including the documents. Say "view only", "limit" (not threshold), "updated" (not synced).

## Data (`infra/migrations/093_agent.sql`)

Documents, tasks, results, files and notes are private to the person who made them: row-level security checks
the workspace and the user. Channels are shared with the workspace or with the people on them.
A shared document is a frozen copy in the post, so the channel can read it and the original stays private.

## API

`docs/contracts/openapi.yaml`, tag `agent`, plus the assistant's `messages/stream` and `proposals`. The web app's
types are generated from it (`npm run gen:api` in `web/`). Change the contract first, then the code.

## Code

| File | What it holds |
|---|---|
| `api/agent/naming.py` | A risk's name as the app shows it ("Shipping through the Taiwan Strait"); the server's copy of `web/src/lib/format.ts` |
| `api/agent/snapshot.py` | The data behind each document kind, frozen as JSON; its one-line summary |
| `api/agent/render/` | Snapshot to PDF, Word, PowerPoint, Excel and CSV |
| `api/agent/documents.py` | Create, refresh, list, load, and the JSON shape |
| `api/agent/changes.py` | What moved since a moment |
| `api/agent/schedule.py` | When a report runs next, and in words |
| `api/agent/tasks.py` | Scheduled reports and watches: create, run, the worker's pass |
| `api/agent/files.py`, `reader_worker.py` | Text out of an attached file, in a separate short-lived process |
| `api/agent/memory.py` | Notes |
| `api/agent/toolbase.py` | What a tool is built from: strict arguments, finding what a name means, proposals, and `Kit` |
| `api/agent/tools.py` | The assistant's tools for all of the above, its instructions for them, and the kits put together |
| `api/agent/kits.py`, `kit_*.py` | The tools each part of the Agent adds, kept beside that part |
| `api/agent/opening.py` | What the Agent says when it is opened |
| `api/agent/activity.py`, `autonomy.py` | The record of what it did for a person; how much it may do by itself (ask, assist, auto) |
| `api/assistant/saving.py` | Keeping a turn, and starting a chat for a person |
| `api/agent/proposals.py` | Carrying out a confirmed proposal |
| `api/agent/channels.py` | Channels, posts, approvals, and the Agent answering in a channel |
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
build(conn, workspace_id, kind, *, title, note="", prepared_by="", timezone="UTC", now=None) -> dict
summary(snapshot: dict) -> str                        # "17 open risks, highest 37 (Low)"
# render/__init__.py
MIME: dict[str, str]
render(snapshot: dict, fmt: str) -> bytes
filename(snapshot: dict, fmt: str) -> str             # "Board risk update - Kestrel Components - 2026-12-22.pptx"
# documents.py
create(conn, who, kind, *, title=None, note="", origin="form", timezone="UTC", now=None) -> dict   # AgentDocument JSON
refresh(conn, who, document_id, *, now=None) -> dict
load(conn, document_id, version=None) -> tuple[dict, dict] | None      # (row, snapshot)
as_json(row: dict) -> dict
# changes.py
since(conn, workspace_id, moment, *, limit=5, now=None) -> dict       # AgentChanges JSON
# schedule.py
Schedule(cadence, time, timezone, weekday=None, month_day=None, date=None)
next_run(schedule, after: datetime) -> datetime | None
describe(schedule) -> str                             # "Every Monday at 9:00 am"
# tasks.py
create(conn, who, *, title=None, report=None, watch=None, now=None) -> dict    # AgentTask JSON
listing(conn) -> dict                                 # AgentTaskList JSON
set_state(conn, task_id, state) -> dict
run_due(db, who, *, limit=5, now=None) -> int         # opens its own transactions
worker_pass(db, workspace_id, budget) -> int
# memory.py
add(conn, who, text) -> dict; remove(conn, note_id) -> dict | None; view(conn) -> dict; for_prompt(conn) -> list[str]
# files.py
read(name: str, data: bytes) -> Read; save(conn, who, read) -> dict; attach(conn, who, chat_id, ids) -> list[dict]
of_chat(conn, chat_id) -> list[dict]; for_prompt(conn, chat_id, question, budget_chars) -> list[dict]
# channels.py
visible(conn, who) -> list[dict]; find(conn, who, name) -> dict | None
post(ctx, channel_id, *, body, reply_to=None, document_id=None, approver_id=None) -> dict      # AgentPosted JSON
```

## Screens

The Agent sits in the app's own frame (the same sidebar, toolbar and switch between the views as Executive and Risk manager:
`web/src/screens/exec/hig.css`, `DESIGN.md`) with a dark grey look of its own, set as variables in `agent.css` and used by nothing
outside it. Messages are bubbles, one to three short ones for each reply (`web/src/assistant/say.tsx`); the message box is one pill
with plus, microphone and a button to talk. White main buttons, colour only for severity, links in light blue, the person's own
messages in rust. No small-capital labels, no raw form controls.

It speaks first: a new chat opens with what changed, what waits for the person and answers to choose from (`api/agent/opening.py`:
real data, no model). It writes like a capable colleague: it does the work, then says what came out, and never hands work back
("How you write" in `api/assistant/turn.py`).

- **Sidebar:** workspace switcher; New chat; Tasks (unread count); Documents; Memory; Channels; Chats (pinned first,
  then recent, with rename, pin and delete); the account at the bottom.
- **Addresses:** `/agent` a new chat, `?chat=<id>`, `?view=tasks`, `?view=documents&id=<id>`, `?view=memory`, `?channel=<id>`. Refresh and
  Back always work.
- **Phone:** the frame's bottom bar: Chat, Tasks, Documents, Channels, More.

## Testing

- API and database: `TEST_DATABASE_URL=... python -m pytest tests/agent` (a throwaway Postgres 16 or later).
- Web: `npm test`, `npm run typecheck`, `npm run lint` in `web/`; browser journeys in `web/tests/e2e/agent.spec.ts`.
