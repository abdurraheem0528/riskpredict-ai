// What a page's address asks it to show: the extra parameters the Agent puts on the map, the lists and the forms
// (api/agent/kit_workspace.py). Without them nothing about a page changes.
import type { EntityFC } from '../api/queries';
import type { components } from '../api/schema';
import { countryName, portName } from '../map/geo';
import { navigate } from '../lib/router';
import type { Level } from '../lib/format';

const ON_MAP = ['supplier', 'country', 'route', 'port'] as const;

export const mapAsked = (query: URLSearchParams) => ON_MAP.some((k) => query.get(k));

export type AskedOnMap = {
  focus: { entity_ids: string[]; chokepoints: string[]; ports: string[]; countries: string[] };
  label: string;
  select: string | null;
};

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** What the map should ring, frame and name; null when the address asks for nothing. */
export function askedOnMap(query: URLSearchParams, features: EntityFC['features'] | undefined): AskedOnMap | null {
  if (!mapAsked(query) || !features) return null;
  const all = features.map((f) => ({ id: String(f.id), ...f.properties }));
  const view = (entity_ids: string[], label: string, more: Partial<AskedOnMap['focus']> = {}, select: string | null = null): AskedOnMap => ({
    focus: { entity_ids, chokepoints: [], ports: [], countries: [], ...more }, label, select,
  });
  const nothing = view([], 'Nothing on the map matches this');
  const code = query.get('country');
  if (code) {
    const there = all.filter((e) => e.countries.includes(code));
    const suppliers = there.filter((e) => e.kind === 'supplier');
    const shown = suppliers.length ? suppliers : there;
    return view(shown.map((e) => e.id), `${plural(shown.length, suppliers.length ? 'supplier' : 'place')} in ${countryName(code)}`, { countries: [code] });
  }
  const port = query.get('port');
  if (port) {
    const there = all.filter((e) => e.ports.includes(port));
    return view(there.map((e) => e.id), `Port of ${portName(port)}`, { ports: [port] });
  }
  const route = query.get('route');
  if (route) {
    const found = all.find((e) => e.id === route);
    return found ? view([found.id], found.name, {}, found.id) : nothing;
  }
  const ids = new Set((query.get('supplier') ?? '').split(','));
  const found = all.filter((e) => ids.has(e.id));
  if (!found.length) return nothing;
  const label = found.length <= 2 ? found.map((e) => e.name).join(' and ') : `${plural(found.length, found.every((e) => e.kind === 'supplier') ? 'supplier' : 'place')} shown`;
  return view(found.map((e) => e.id), label, {}, found.length === 1 ? found[0].id : null);
}

/** The same page with these parameters gone. */
export function dropAsked(...names: string[]) {
  const url = new URL(window.location.href);
  if (!names.some((n) => url.searchParams.has(n))) return;
  for (const n of names) url.searchParams.delete(n);
  navigate(url.pathname + url.search + url.hash, { replace: true });
}
export const showAllOnMap = () => dropAsked(...ON_MAP, 'gate');

const LEVEL_PARAMS: Level[] = ['crit', 'high', 'med', 'low'];
export const askedLevel = (query: URLSearchParams): Level | null => LEVEL_PARAMS.find((l) => l === query.get('level')) ?? null;

export type AskedTask = { title: string; due: string; assignee: string; priority: 'low' | 'medium' | 'high' | 'critical'; description: string };

/** A compliance task to fill into the page's own form; nothing is saved until the person presses its button. */
export function askedTask(query: URLSearchParams): AskedTask | null {
  if (query.get('new') !== 'task') return null;
  const due = query.get('due') ?? '';
  const priority = query.get('priority');
  return {
    title: (query.get('title') ?? '').slice(0, 300),
    due: /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : '',
    assignee: (query.get('assignee') ?? '').slice(0, 200),
    priority: priority === 'low' || priority === 'high' || priority === 'critical' ? priority : 'medium',
    description: (query.get('about') ?? '').slice(0, 500),
  };
}
export const dropTask = () => dropAsked('new', 'title', 'due', 'assignee', 'priority', 'about');

type S = components['schemas'];
const QUIET_HOURS = 24;

/** What is wrong with each source that failed or went quiet, by its connection: the same rule the Agent counts by
 * (api/agent/kit_workspace.py). */
export function troubled(connections: S['Connection'][], sources: S['Source'][], now = Date.now()) {
  const wrong = new Map<string, string[]>();
  const add = (id: string, what: string) => wrong.set(id, [...(wrong.get(id) ?? []), what]);
  const active = new Set(connections.filter((c) => c.status === 'active').map((c) => c.id));
  for (const c of connections) {
    if (c.status === 'needs_reauth' || c.status === 'error') add(c.id, (c.status_reason ?? 'It stopped syncing').replace(/\.$/, ''));
  }
  for (const s of sources) {
    if (!active.has(s.connection_id)) continue;
    const seen = Date.parse(s.last_synced_at ?? s.created_at);
    if (s.status === 'error') add(s.connection_id, `${s.name}: ${(s.status_reason ?? 'the last sync failed').replace(/\.$/, '')}`);
    else if (s.kind !== 'upload' && now - seen > QUIET_HOURS * 3_600_000) {
      const days = Math.floor((now - seen) / 86_400_000);
      add(s.connection_id, `${s.name}: not updated for ${plural(days, 'day')}`);
    }
  }
  return wrong;
}
