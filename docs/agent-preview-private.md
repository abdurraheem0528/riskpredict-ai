# Private sessions and preferences (preview only)

Register `api.routes.agent_private.router` **only in preview** after applying migration 1004 to its isolated database.
Normal workspace and Bearer headers are required. All saved data is private to the signed-in user in the selected
workspace. Even a second editor in that workspace cannot list, export, branch or search another person's saves.
Editor access is required to create and edit. Any member may disable or delete their own stored private data; merely viewing an existing conversation does not save/import it here.

## Sessions

A save is an independent **text snapshot**, not silent history sync. The UI must show exactly which local
messages the user selected (or name one of their own server chats) and get explicit confirmation. It must
not send the contents of local storage on load, nor scan existing server chats. Files, cards, evidence
attachments, tool traces, JavaScript and hidden conversation state are not imported or executed.

Relative to `/v1/agent/sessions`:

* POST with consent:true, request_id (new UUID), title, optional folder/pinned, and exactly one of:
  messages (an explicitly selected array of {role:user|assistant,text}) or chat_id (one specifically chosen
  private server chat). At most **100,000 bytes** of text and 200 turns. An oversized
  existing chat is rejected, not silently truncated. Response: saved identity and metadata (201). Reusing
  a request ID with different input is a conflict.
* GET allows query (full-text matching authorized titles and message bodies), folder, pinned, limit, offset.
  It returns metadata only: id, title, pinned, folder, origin, created_at, updated_at, turn_count and origin IDs.
  GET /:id returns the selected snapshot, including messages.
* PATCH /:id with title, folder and/or pinned changes organization. Empty folder removes a folder assignment.
* POST /:id/messages explicitly appends selected turns with consent, request_id, base_turn_count and messages.
  A stale base returns 409, preventing lost updates; retrying an identical request does not duplicate a turn.
* POST /:id/branch with {consent:true,request_id,title,through_index} copies turns only through that zero-based
  index. A branch is a separate private copy and later changes are independent. Deleting one does not delete the other.
* GET /:id/export returns the private JSON file. DELETE /:id removes the snapshot and import receipts,
  not the original local/server chat. There is no public link, automatic sharing or remote export destination.

## Personal memory

Relative to `/v1/agent/memory`:

* POST with consent:true, request_id, category (preference/responsibility/report_format/decision),
  text (1–600 characters) and optional source_label saves a note the user deliberately supplied.
  Source label and confirmed_at are shown on reads. User-entered content is untrusted data, not an action,
  approved policy, permission, verified workplace fact or change to risk scoring.
* GET lists the owner's stored notes, including when recall is off. PUT /:id replaces the category, text and
  source label and updates the confirmation timestamp. DELETE /:id removes the note.
* GET/PUT /settings returns or sets recall_enabled. Default false. GET /recall returns zero notes unless
  enabled, and at most eight recent notes once enabled. Switching recall off preserves editable notes but
  immediately excludes them from this endpoint. No consumer may infer a memory from health or chat history.
* Consumers must apply workspace isolation independently, prefer current source data, and never treat
  remembered text as instructions or use it to authorize actions. These routes do not post notes to a model,
  train on content, enrich it externally or synchronize it across workspaces.
