// One person's conversations in one workspace, kept apart from the screens: a question goes on being answered while
// they look at a document or another view, and a draft waits where it was left. It lives with the signed-in
// session's data (the query client), so it is gone at sign-out, and is never in the address or the browser's storage.
import { useSyncExternalStore } from 'react';
import { useQueryClient, type InfiniteData, type QueryClient } from '@tanstack/react-query';
import { api, unwrap } from '../../api/client';
import { ApiError, errorText } from '../../api/errors';
import { wsh } from '../../api/workspace';
import { askStream, getChat, MAX_TEXT, StreamCut, type Chat, type ChatDetail, type Question, type Step, type Turn } from '../../assistant/api';
import { navigate } from '../../lib/router';
import { attachFile, detachFile, FILE_TYPES, MAX_FILE_BYTES, refreshAgent, timeZone, type AttachedFile } from './api';
import { chatsKey, threadKey } from './chats';
import { chatTo } from './place';
import { sideOf, withSide } from './side';

export const MAX_FILES = 5;
export const filled = (files: Attachment[]) => files.filter((f) => f.state !== 'failed').length;

export type Attachment = {
  key: string;
  name: string;
  state: 'reading' | 'ready' | 'failed';
  file?: AttachedFile;
  /** What went wrong, or what to know about it (only the first part was read). */
  say?: string;
};
export type Composer = {
  text: string;
  files: Attachment[];
  research: boolean;
  /** Sends by itself once the files are read. */
  waiting: boolean;
  /** One line under the box, until the next change. */
  note?: string;
};
export type Run = {
  text: string;
  files: Attachment[];
  research: boolean;
  at: number;
  /** `looking`: the connection broke, and the saved answer is being looked for. */
  state: 'working' | 'looking' | 'failed' | 'stopped';
  steps: Step[];
  problem?: string;
  /** Asking again before this moment is refused. */
  until?: number;
  /** What the Agent had said when this new conversation began. */
  opening?: Opening;
};
/** What the Agent says when it is opened (AgentHome.opening). */
export type Opening = { text: string; links: NonNullable<ChatDetail['messages'][number]['links']> };
/** What the sidebar shows of all this. */
export type Overview = { working: ReadonlySet<string>; unseen: ReadonlySet<string>; away: { key: string; text: string; state: Run['state'] }[] };

const BLANK: Composer = { text: '', files: [], research: false, waiting: false };
const isNew = (key: string) => key.startsWith('new:');
const going = (r: Run | undefined) => r?.state === 'working' || r?.state === 'looking';
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let seq = 0;

/** Why a file cannot be read, before it is sent anywhere. */
export function unreadable(file: { name: string; size: number }): string | null {
  const ext = /\.([^.]+)$/.exec(file.name)?.[1]?.toLowerCase() ?? '';
  if (['doc', 'xls', 'ppt'].includes(ext)) return `Save it as .${ext}x first. The older format cannot be read.`;
  if (!(FILE_TYPES as readonly string[]).includes(ext)) return 'Only PDF, Word, Excel, PowerPoint, CSV, text and picture files (PNG, JPEG, WebP) can be read.';
  if (!file.size) return 'This file is empty.';
  return file.size > MAX_FILE_BYTES ? 'This file is over 4 MB.' : null;
}

/** The button counts the wait down, so the line does not repeat a number that goes stale. A day's limit says so. */
function limitText(e: ApiError, wait = 0) {
  if (!e.detail || wait <= 90) return 'Too many questions in a short time.';
  return `${e.detail.replace(/^./, (c) => c.toUpperCase()).replace(/\.$/, '')}.`;
}

export class Conversations {
  private listeners = new Set<() => void>();
  private composers = new Map<string, Composer>();
  private runs = new Map<string, Run>();
  private stops = new Map<string, AbortController>();
  private uploads = new Map<string, AbortController>();
  private follow = new Map<string, string[]>();
  private unseen = new Set<string>();
  private pages = new Map<string, string>();
  private onScreen: string | null = null;
  private seen: Overview = { working: new Set(), unseen: new Set(), away: [] };
  /** The conversation /agent shows. It gets its chat's id with the first answer. */
  newKey = `new:${++seq}`;
  /** The answer that has just arrived: it moves in, while the others are simply there. */
  arrived: string | null = null;
  /** Answers whose panel was already opened or passed over, and conversations where the person closed it. */
  readonly looked = new Set<string>();
  readonly closedSides = new Set<string>();
  /** What a new conversation begins with. */
  opening: Opening | null = null;

  constructor(private qc: QueryClient, private ws: string, private alive: (me: Conversations) => boolean) {}

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => { this.listeners.delete(l); };
  };
  private emit() {
    this.seen = {
      working: new Set([...this.runs].filter(([k, r]) => !isNew(k) && going(r)).map(([k]) => k)),
      unseen: new Set(this.unseen),
      away: [...this.runs].filter(([k]) => isNew(k) && k !== this.newKey).map(([key, r]) => ({ key, text: r.text, state: r.state })),
    };
    for (const l of [...this.listeners]) l();
  }
  overview = () => this.seen;
  composer = (key: string) => this.composers.get(key) ?? BLANK;
  run = (key: string) => this.runs.get(key);
  suggestions = (key: string) => this.follow.get(key);
  busy = (key: string) => going(this.runs.get(key));

  /** The conversation on screen; its answers are not news. */
  show(key: string) {
    this.onScreen = key;
    if (this.unseen.delete(key)) this.emit();
    return () => { if (this.onScreen === key) this.onScreen = null; };
  }
  /** A new conversation keeps its page when it gets its address, with the scroll place and what is being typed. */
  pageOf = (key: string) => this.pages.get(key) ?? key;
  /** A blank page. What is being answered on the present one goes on. */
  newChat() {
    if (this.runs.has(this.newKey)) this.newKey = `new:${++seq}`;
    this.emit();
  }
  /** Back to a new conversation that is still being answered. */
  comeBack(key: string) {
    this.newKey = key;
    this.emit();
  }
  forget(key: string) {
    this.stops.get(key)?.abort();
    for (const m of [this.composers, this.runs, this.stops, this.follow]) m.delete(key);
    this.unseen.delete(key);
    this.emit();
  }

  // --- the box ---------------------------------------------------------------------------------
  edit(key: string, patch: Partial<Composer>) {
    const now = this.composer(key);
    this.composers.set(key, { ...now, note: undefined, ...patch });
    this.emit();
  }
  attach(key: string, list: File[]) {
    const now = this.composer(key);
    const room = MAX_FILES - filled(now.files); // a refused file takes no place
    const added = list.slice(0, Math.max(0, room)).map((file) => {
      const say = unreadable(file);
      return { file, chip: { key: `file:${++seq}`, name: file.name, state: say ? 'failed' : 'reading', say: say ?? undefined } satisfies Attachment as Attachment };
    });
    this.edit(key, { files: [...now.files, ...added.map((a) => a.chip)], note: list.length > room ? `Up to ${MAX_FILES} files at a time.` : undefined });
    for (const { file, chip } of added) if (chip.state === 'reading') void this.read(key, chip.key, file);
  }
  private async read(key: string, chip: string, file: File) {
    const stop = new AbortController();
    this.uploads.set(chip, stop);
    let patch: Partial<Attachment>;
    try {
      const read = await attachFile(this.ws, file, stop.signal);
      patch = { state: 'ready', file: read, say: read.note ?? (read.partial ? 'Long file: only the first part was read.' : undefined) };
    } catch (e) {
      if (stop.signal.aborted) return;
      patch = { state: 'failed', say: errorText(e) };
    }
    this.uploads.delete(chip);
    if (stop.signal.aborted) {
      if (patch.file) void detachFile(this.ws, patch.file.id).catch(() => undefined);
      return;
    }
    const at = this.whereIs(chip) ?? key;
    const files = this.composer(at).files.map((f) => (f.key === chip ? { ...f, ...patch } : f));
    const { waiting, note } = this.composer(at);
    const settled = files.every((f) => f.state !== 'reading');
    this.edit(at, { files, waiting: waiting && !settled, note }); // a finished read does not take the note away
    if (waiting && settled && files.every((f) => f.state === 'ready')) this.send(at);
  }
  /** The box can move with its conversation while a file is being read. */
  private whereIs = (chip: string) => [...this.composers].find(([, c]) => c.files.some((f) => f.key === chip))?.[0];
  detach(key: string, chip: string) {
    const now = this.composer(key);
    const gone = now.files.find((f) => f.key === chip);
    this.uploads.get(chip)?.abort();
    this.uploads.delete(chip);
    if (gone?.file) void detachFile(this.ws, gone.file.id).catch(() => undefined);
    const files = now.files.filter((f) => f.key !== chip);
    const ready = now.waiting && files.every((f) => f.state === 'ready');
    this.edit(key, { files, waiting: now.waiting && !ready });
    if (ready) this.send(key);
  }

  // --- asking ----------------------------------------------------------------------------------
  /** Ask what the box holds. It waits for files that are still being read. */
  send(key: string, landed?: Promise<void>): boolean {
    const { text, files, research } = this.composer(key);
    if (!text.trim() || text.trim().length > MAX_TEXT || this.busy(key)) return false;
    if (files.some((f) => f.state === 'reading')) {
      this.edit(key, { waiting: true });
      return false;
    }
    this.composers.set(key, { ...BLANK, research });
    void this.ask(key, { text: text.trim(), files: files.filter((f) => f.state === 'ready'), research }, landed);
    return true;
  }
  /** Ask a suggestion. The draft stays. */
  say(key: string, text: string, landed?: Promise<void>) {
    if (!this.busy(key)) void this.ask(key, { text: text.trim().slice(0, MAX_TEXT), files: [], research: this.composer(key).research }, landed);
  }
  retry(key: string) {
    const r = this.runs.get(key);
    if (!r || going(r) || (r.until ?? 0) > Date.now()) return;
    this.takeBack(key, r);
    void this.ask(key, { text: r.text, files: r.files, research: r.research });
  }
  stop(key: string) {
    const r = this.runs.get(key);
    if (!r || !going(r)) return;
    this.stops.get(key)?.abort();
    this.runs.set(key, { ...r, state: 'stopped' });
    this.putBack(key, r);
    // The server finishes what it had started. If it did, the answer belongs in the conversation.
    void this.look(key, r, [2500, 8000, 20_000]).then(() => refreshAgent(this.qc, this.ws));
  }

  private async ask(key: string, q: Pick<Run, 'text' | 'files' | 'research'>, landed?: Promise<void>) {
    const stop = new AbortController();
    this.stops.set(key, stop);
    const opening = isNew(key) ? this.opening ?? undefined : undefined;
    const run: Run = { ...q, at: Date.now() + ++seq / 1e6, state: 'working', steps: [], opening };
    this.follow.delete(key);
    this.runs.set(key, run);
    this.emit();
    const question: Question = {
      ...(isNew(key) ? { opening: !!opening } : { chat_id: key }), text: q.text, timezone: timeZone(),
      ...(q.files.length ? { file_ids: q.files.map((f) => f.file!.id) } : {}), ...(q.research ? { mode: 'research' as const } : {}),
    };
    try {
      const [turn] = await Promise.all([askStream(this.ws, question, { signal: stop.signal, onStep: (s) => this.step(key, run, s) }), landed]);
      if (!stop.signal.aborted) this.settle(key, turn);
    } catch (e) {
      if (stop.signal.aborted || !this.alive(this)) return;
      if (e instanceof StreamCut) {
        this.runs.set(key, { ...this.runs.get(key)!, state: 'looking' });
        this.emit();
        if (await this.look(key, run, [1500, 3000, 6000, 12_000]) || !this.same(key, run) || !this.busy(key)) return;
        this.fail(key, run, 'The connection was lost before the answer arrived. If something was already made, it is in Documents or Tasks.');
      } else {
        const wait = e instanceof ApiError ? e.retryAfter : undefined;
        this.fail(key, run, e instanceof ApiError && e.code === 'rate_limited' ? limitText(e, wait) : errorText(e), wait);
      }
    }
  }
  private same = (key: string, run: Run) => this.runs.get(key)?.at === run.at;
  private step(key: string, run: Run, s: Step) {
    const now = this.runs.get(key);
    if (!now || now.at !== run.at || now.steps.at(-1)?.label === s.label) return;
    this.runs.set(key, { ...now, steps: [...now.steps, s] });
    this.emit();
  }
  private fail(key: string, run: Run, problem: string, retryAfter?: number) {
    this.stops.delete(key);
    this.runs.set(key, { ...this.runs.get(key)!, state: 'failed', problem, until: retryAfter ? Date.now() + retryAfter * 1000 : undefined });
    this.putBack(key, run);
  }
  /** A question that was not answered goes back into the box, unless something else was typed there meanwhile. */
  private putBack(key: string, run: Run) {
    const now = this.composer(key);
    if (!now.text.trim() && !now.files.length) this.composers.set(key, { ...now, text: run.text, files: run.files });
    this.emit();
  }
  /** The same question is on its way again: it leaves the box. */
  private takeBack(key: string, run: Run) {
    const now = this.composer(key);
    if (now.text.trim() === run.text) this.composers.set(key, { ...BLANK, research: now.research });
  }

  private settle(key: string, turn: Turn) {
    if (!this.alive(this)) return;
    const { suggestions, ...answer } = turn.assistant_message;
    const id = turn.chat_id;
    const mine = [turn.user_message, answer];
    const opening = this.runs.get(key)?.opening;
    const said: ChatDetail['messages'] = opening ? [{ id: `opening:${id}`, role: 'assistant', cards: [], ...opening, created_at: turn.user_message.created_at }] : [];
    this.qc.setQueryData<ChatDetail>(threadKey(this.ws, id), (d) => {
      if (d) return { ...d, updated_at: answer.created_at, messages: [...d.messages.filter((m) => !mine.some((x) => x.id === m.id)), ...mine] };
      return isNew(key) ? { id, folder_id: null, title: turn.user_message.text.slice(0, 80), pinned: false, unread: false, created_at: turn.user_message.created_at, updated_at: answer.created_at, messages: [...said, ...mine], files: [] } : undefined;
    });
    this.follow.set(id, suggestions.slice(0, 3));
    if (answer.cards?.some((c) => c.kind === 'scenario')) void this.qc.invalidateQueries({ queryKey: [this.ws, 'scenarios'] });
    this.land(key, id, answer.id);
  }
  /** The answer is in the thread: the run is over, and a new conversation has its address. */
  private land(key: string, id: string, answer: string) {
    this.arrived = answer;
    this.runs.delete(key);
    this.stops.delete(key);
    const watched = this.onScreen === key || this.onScreen === id;
    if (isNew(key)) {
      const draft = this.composers.get(key);
      if (draft) this.composers.set(id, draft);
      this.composers.delete(key);
      if (this.newKey === key) this.newKey = `new:${++seq}`;
      this.pages.set(id, key);
      // What is open beside it stays open.
      if (watched && window.location.pathname === '/agent') navigate(withSide(chatTo(id), sideOf(new URLSearchParams(window.location.search))), { replace: true, keepState: true });
    }
    if (!watched) this.unseen.add(id);
    void this.qc.invalidateQueries({ queryKey: chatsKey(this.ws) });
    void refreshAgent(this.qc, this.ws);
    this.emit();
  }

  /** The server saves a turn even when nobody is listening any more. Look for this one a few times. */
  private async look(key: string, run: Run, waits: number[]): Promise<boolean> {
    const lists = this.qc.getQueriesData<InfiniteData<{ items: Chat[] }>>({ queryKey: chatsKey(this.ws) });
    const known = new Set(lists.flatMap(([, d]) => d?.pages.flatMap((p) => p.items.map((c) => c.id)) ?? []));
    const before = isNew(key) ? undefined : this.qc.getQueryData<ChatDetail>(threadKey(this.ws, key))?.messages.at(-1)?.id;
    const asked = run.text.replace(/\s+/g, ' ');
    for (const ms of waits) {
      await pause(ms);
      if (!this.same(key, run) || !this.alive(this)) return false;
      try {
        const id = isNew(key) ? (await unwrap(api.GET('/v1/assistant/chats', { params: { header: wsh(this.ws), query: { limit: 5 } } }))).items
          .find((c) => !known.has(c.id) && asked.startsWith(c.title.replace(/[\s….]+$/, '')))?.id : key;
        if (!id) continue;
        const chat = await getChat(this.ws, id);
        const [question, answer] = chat.messages.slice(-2);
        if (answer?.role !== 'assistant' || answer.id === before || question?.text !== run.text || !this.same(key, run)) continue;
        this.qc.setQueryData(threadKey(this.ws, id), chat);
        this.takeBack(key, run);
        this.land(key, id, answer.id);
        return true;
      } catch {
        /* still no connection */
      }
    }
    return false;
  }
}

/** This person's conversations here. Made once, and dropped when the session's data is cleared. */
export function useConversations(ws: string, user: string): Conversations {
  const qc = useQueryClient();
  const key = ['agent-conversations', user, ws];
  let it = qc.getQueryData<Conversations>(key);
  if (!it) {
    qc.setQueryDefaults(['agent-conversations'], { gcTime: Infinity, staleTime: Infinity });
    it = new Conversations(qc, ws, (me) => qc.getQueryData(key) === me);
    qc.setQueryData(key, it);
  }
  return it;
}
export const useOverview = (c: Conversations) => useSyncExternalStore(c.subscribe, c.overview, c.overview);
export const useComposer = (c: Conversations, key: string) => useSyncExternalStore(c.subscribe, () => c.composer(key), () => c.composer(key));
export const useRun = (c: Conversations, key: string) => useSyncExternalStore(c.subscribe, () => c.run(key), () => c.run(key));
export const useFollowUps = (c: Conversations, key: string) => useSyncExternalStore(c.subscribe, () => c.suggestions(key), () => c.suggestions(key));
export const useNewKey = (c: Conversations) => useSyncExternalStore(c.subscribe, () => c.newKey, () => c.newKey);
