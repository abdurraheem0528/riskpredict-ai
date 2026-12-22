// The words the Agent's screens share: what each document is, when something happened or will
// happen, and how a schedule or a watch reads. Times are written as the Agent writes them
// ("Every Monday at 9:00 am", api/agent/schedule.py), in the person's own time zone.
import type { DocKind, Doc, Report, Watch } from '../api';
import { KIND_NAME } from '../../../assistant/agent-cards';
import { LEVELS, levelOf, scoreText } from '../../../lib/format';

/** What is inside each document, in one line (the server's words: `KINDS` in api/agent/snapshot.py). */
export const ABOUT: Record<DocKind, string> = {
  executive_brief: 'Where you stand, what changed and the top five risks, on one or two pages',
  board_deck: 'Slides for a board meeting: the takeaway, the top risks, suppliers and what to do',
  risk_register: 'Every open risk with its score, reason, next step and status',
  supplier_report: 'Each supplier with its spend, next delivery and the risks that reach it',
  mitigation_plan: 'The steps suggested for each open risk, and the tasks already under way',
  compliance_report: 'Regulations, open gaps and compliance tasks',
  scenario_report: 'What your what-if scenarios would do to the risk index and suppliers',
  continuity_plan: 'What you depend on most, what could stop it, and what to do in the first hour, day and week',
  incident_playbook: 'For one risk: when to act, what to do, who decides and messages ready to send',
  supplier_comparison: 'Two to eight suppliers side by side, with the riskier value in each row marked',
  financial_exposure: 'The yearly spend your open risks reach, by supplier, country and kind, with a what-if sheet',
  research_report: 'What an investigation found, with its sources',
  risk_heatmap: 'Open risks by likelihood and impact, on screen and as a picture',
  dashboard: 'Tiles you choose: figures, charts and lists that show today’s data',
  supplier_email: 'An email to a supplier, ready for your mail app',
};
/** The kinds a person makes with one click. A research report and an email are written by asking. */
export const KINDS = (Object.keys(ABOUT) as DocKind[]).filter((k) => k !== 'research_report' && k !== 'supplier_email');
/** The kinds that are looked at and used on screen. The first two show today's data each time. */
export const isLive = (k: DocKind) => k === 'risk_heatmap' || k === 'dashboard';
export const onScreen = (k: DocKind) => isLive(k) || k === 'supplier_email';
/** The kinds that can be made on a schedule: one that is always today's has no need of it. */
export const SCHEDULED = KINDS.filter((k) => !isLive(k));
/** "an executive brief", "a board deck" */
export const aKind = (k: DocKind) => `${/^[aeiou]/i.test(KIND_NAME[k]) ? 'an' : 'a'} ${KIND_NAME[k].toLowerCase()}`;
/** "the board deck" */
export const theKind = (k: DocKind) => `the ${KIND_NAME[k].toLowerCase()}`;

/** Where a document came from, in words. */
export const ORIGIN: Record<Doc['origin'], string> = { chat: 'from a chat', form: 'made by you', task: 'from a task' };

// --- days and times ------------------------------------------------------------------------------
const longDay = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'long' });
const dayMonth = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long' });
const dayMonthYear = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
const shortDay = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const plain = (s: string) => s.replace(',', '');

/** Whole days from `now` to `d`: 0 today, -1 yesterday, 1 tomorrow. */
export function dayGap(d: Date, now = new Date()): number {
  const midnight = (x: Date) => Date.UTC(x.getFullYear(), x.getMonth(), x.getDate());
  return Math.round((midnight(d) - midnight(now)) / 86_400_000);
}

/** "2026-12-22", to "22 Dec". */
export const shortDate = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/** "9:00 am" */
export function clock(d: Date | string): string {
  const t = new Date(d);
  const h = t.getHours();
  return `${h % 12 || 12}:${String(t.getMinutes()).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}
/** "09:00" as the API writes it, to "9:00 am". */
export function clockText(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  return clock(new Date(2000, 0, 1, h, m));
}

/** A day as a heading: "Today", "Yesterday", "Monday 21 December". */
export function dayName(iso: string | Date, now = new Date()): string {
  const d = new Date(iso);
  const gap = dayGap(d, now);
  if (gap === 0) return 'Today';
  if (gap === -1) return 'Yesterday';
  if (gap === 1) return 'Tomorrow';
  return d.getFullYear() === now.getFullYear() || gap > 0 ? plain(longDay.format(d)) : dayMonthYear.format(d);
}

/** "Today at 9:00 am", "Monday at 9:00 am" (the past week), "12 December at 9:00 am". */
export function when(iso: string | Date, now = new Date()): string {
  const d = new Date(iso);
  const gap = dayGap(d, now);
  const day = gap >= -1 && gap <= 1 ? dayName(d, now)
    : gap < 0 && gap > -7 ? weekday.format(d)
      : gap > 0 ? plain(longDay.format(d))
        : d.getFullYear() === now.getFullYear() ? dayMonth.format(d) : dayMonthYear.format(d);
  return `${day} at ${clock(d)}`;
}
/** Between messages, when some time has passed: "Today 2:16 pm", "Monday 21 December 9:05 am". */
export const stamp = (iso: string | Date, now = new Date()) => `${dayName(iso, now)} ${clock(iso)}`;
export const inSentence = (s: string) => s.replace(/^(Today|Yesterday|Tomorrow)\b/, (w) => w.toLowerCase());

/** For a list's trailing edge: the time today, then "Yesterday", "Monday", "12 December". */
export function shortWhen(iso: string | Date, now = new Date()): string {
  const d = new Date(iso);
  const gap = dayGap(d, now);
  if (gap === 0) return clock(d);
  if (gap === -1) return 'Yesterday';
  if (gap === 1) return 'Tomorrow';
  if (gap < 0 && gap > -7) return weekday.format(d);
  if (gap > 0) return plain(shortDay.format(d));
  return d.getFullYear() === now.getFullYear() ? dayMonth.format(d) : dayMonthYear.format(d);
}

/** "2 hours", "3 days": how long, for a source's last update. */
export function hoursText(h: number): string {
  const n = Math.max(0, Math.round(h));
  if (n < 48) return `${n} ${n === 1 ? 'hour' : 'hours'}`;
  const d = Math.round(n / 24);
  return `${d} days`;
}

// --- schedules -----------------------------------------------------------------------------------
export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;
export function ordinal(n: number): string {
  const s = n % 100 > 10 && n % 100 < 14 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${s}`;
}
/** "2026-12-24" as a local day (never shifted by the time zone). */
export function localDay(date: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d);
}
export function isoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The server's words for a schedule (api/agent/schedule.py `describe`). */
export function scheduleText(r: Pick<Report, 'cadence' | 'time' | 'weekday' | 'month_day' | 'date'>): string {
  const at = `at ${clockText(r.time)}`;
  switch (r.cadence) {
    case 'daily': return `Every day ${at}`;
    case 'weekdays': return `Every weekday ${at}`;
    case 'weekly': return `Every ${WEEKDAYS[r.weekday ?? 0]} ${at}`;
    case 'monthly': return `Monthly on the ${r.month_day === 31 ? 'last day' : ordinal(r.month_day ?? 1)} ${at}`;
    case 'once': return `On ${r.date ? plain(longDay.format(localDay(r.date))) : 'the day you choose'} ${at}`;
  }
}

/** When it runs next, on this device's clock; null once a single run has passed. */
export function nextRun(r: Pick<Report, 'cadence' | 'time' | 'weekday' | 'month_day' | 'date'>, now = new Date()): Date | null {
  const [h, m] = r.time.split(':').map(Number);
  if (r.cadence === 'once') {
    if (!r.date) return null;
    const d = localDay(r.date);
    d.setHours(h, m, 0, 0);
    return d > now ? d : null;
  }
  for (let i = 0; i < 63; i++) {
    const t = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, h, m);
    if (t <= now) continue;
    const monday0 = (t.getDay() + 6) % 7;
    const last = new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate();
    const fits = r.cadence === 'daily' ? true
      : r.cadence === 'weekdays' ? monday0 < 5
        : r.cadence === 'weekly' ? monday0 === (r.weekday ?? 0)
          : t.getDate() === Math.min(r.month_day ?? 1, last);
    if (fits) return t;
  }
  return null;
}

/** "Monday 28 December", and the year when it is not this one. */
export function dayText(d: Date, now = new Date()): string {
  const day = plain(longDay.format(d));
  return d.getFullYear() === now.getFullYear() ? day : `${day} ${d.getFullYear()}`;
}

/** The place in a time zone's name: "Asia/Karachi" to "Karachi". */
export const zoneName = (tz: string) => (tz === 'UTC' ? 'UTC' : (tz.split('/').pop() ?? tz).replace(/_/g, ' '));

// --- scores and limits ---------------------------------------------------------------------------
export const levelWord = (score: number) => LEVELS[levelOf(score)].name;
/** "60, High" */
export const limitText = (score: number) => `${scoreText(score)}, ${levelWord(score)}`;

/** What a watch waits for: "When Formosa Microcircuits reaches 60". */
export function watchText(w: Pick<Watch, 'target' | 'threshold' | 'stale_hours'>, name: string): string {
  return w.target === 'source'
    ? `When ${name} has not updated for ${hoursText(w.stale_hours ?? 24)}`
    : `When ${w.target === 'any_risk' ? 'any risk' : name} reaches ${w.threshold ?? 60}`;
}
