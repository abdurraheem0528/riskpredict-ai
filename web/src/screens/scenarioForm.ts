// A saved what-if's inputs, read back into the what-if form (Scenario.tsx), or, when the form
// can't show them, described in one read-only line. The assistant's run_scenario tool saves
// shocks the form has no control for: up to five shocks, several chokepoints or countries,
// ports, a point and radius, other categories, entity overrides.
import { CATEGORIES, type RiskCategory } from '../lib/format';
import { countryName, placeOf } from '../map/geo';
import type { LonLat } from '../map/camera';
import type { S } from '../api/queries';

export type Kind = 'route' | 'country' | 'fx' | 'sanction';
/** The kinds of event the country form offers. */
export const FORM_CATEGORIES: RiskCategory[] = ['geopolitical', 'natural_hazard', 'trade_policy', 'labour'];

export type Shock = NonNullable<S['ScenarioInputs']['shocks']>[number];

export type Form =
  | { kind: 'route'; choke: string; severity: number }
  | { kind: 'country'; country: string; eventCat: RiskCategory; severity: number }
  | { kind: 'fx'; currency: string; move: number }
  | { kind: 'sanction'; entityId: string };

/** What the form's pickers offer: the ids each select can show. */
export type Lists = { chokepoints: readonly string[]; countries: readonly string[]; currencies: readonly string[]; entities: readonly string[]; base: string | null };

const empty = (a?: readonly unknown[] | null) => !a || a.length === 0;

/** The severity slider (10–100 in steps of 10) for a shock's 0–1 severity. */
export const sliderSeverity = (s: number) => Math.min(100, Math.max(10, Math.round(s * 10) * 10));

/** The form that shows these inputs, or null when the form can't show them as saved. */
export function formOf(inputs: S['ScenarioInputs'] | null | undefined, lists: Lists): Form | null {
  const shocks = inputs?.shocks ?? [];
  if (shocks.length !== 1 || !empty(inputs?.entity_overrides)) return null;
  const s = shocks[0];
  switch (s.type) {
    case 'event': {
      if (!empty(s.ports) || s.lat != null || s.lon != null || s.radius_km != null) return null;
      const severity = sliderSeverity(s.severity);
      if (s.category === 'logistics' && s.chokepoints?.length === 1 && empty(s.countries) && lists.chokepoints.includes(s.chokepoints[0])) {
        return { kind: 'route', choke: s.chokepoints[0], severity };
      }
      if (FORM_CATEGORIES.includes(s.category) && s.countries?.length === 1 && empty(s.chokepoints) && lists.countries.includes(s.countries[0])) {
        return { kind: 'country', country: s.countries[0], eventCat: s.category, severity };
      }
      return null;
    }
    case 'fx':
      if (!lists.currencies.includes(s.currency) || Math.abs(s.pct_change) > 50) return null;
      if (s.base_currency && s.base_currency !== lists.base) return null;
      return { kind: 'fx', currency: s.currency, move: Math.round(s.pct_change / 5) * 5 };
    case 'sanction':
      return lists.entities.includes(s.entity_id) ? { kind: 'sanction', entityId: s.entity_id } : null;
  }
}

const join = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const closes = (names: string[]) => `${join(names)} close${names.length === 1 ? 's' : ''}`;

/**
 * One line saying what a saved what-if ran: "Bab el-Mandeb closes",
 * "2 events: Bab el-Mandeb and Suez Canal close", "2 events: Suez Canal closes; geopolitical
 * event in Yemen". Names come from the pickers' lists; an id they don't know is shown as is.
 */
export function describeShocks(inputs: S['ScenarioInputs'] | null | undefined, names: { chokepoint: (id: string) => string | undefined; entity: (id: string) => string | undefined }): string {
  const shocks = inputs?.shocks ?? [];
  if (!shocks.length) return 'No events saved with it';
  const cp = (id: string) => names.chokepoint(id) ?? id;
  const parts: string[] = [];
  // closures of choke points only read as one phrase: "A and B close"
  const closures = shocks.flatMap((s) => (s.type === 'event' && s.category === 'logistics' && empty(s.countries) && empty(s.ports) && s.lat == null && !empty(s.chokepoints) ? (s.chokepoints ?? []).map(cp) : []));
  if (closures.length) parts.push(closes([...new Set(closures)]));
  for (const s of shocks) {
    if (s.type === 'event') {
      const placesOnlyChokes = s.category === 'logistics' && empty(s.countries) && empty(s.ports) && s.lat == null && !empty(s.chokepoints);
      if (placesOnlyChokes) continue;
      const places = [...(s.chokepoints ?? []).map(cp), ...(s.countries ?? []).map(countryName), ...(s.ports ?? [])];
      const what = `${s.category === 'natural_hazard' ? 'natural hazard' : (CATEGORIES[s.category]?.name ?? s.category).toLowerCase()} event`;
      parts.push(places.length ? `${what} in ${join(places)}` : s.lat != null && s.lon != null ? `${what} at ${s.lat.toFixed(1)}, ${s.lon.toFixed(1)}` : what);
    } else if (s.type === 'fx') {
      parts.push(`${s.currency} ${s.pct_change >= 0 ? 'rises' : 'falls'} ${Math.abs(s.pct_change)}%`);
    } else {
      parts.push(`${names.entity(s.entity_id) ?? 'An entity'} is sanctioned`);
    }
  }
  const line = parts.join('; ');
  return shocks.length === 1 ? line.charAt(0).toUpperCase() + line.slice(1) : `${shocks.length} events: ${line}`;
}

/**
 * Where the map marks the shock: the form's one place, or every place a saved what-if names
 * (each choke point, country, port, point and sanctioned entity).
 */
export function shockPoints(p: {
  saved: S['ScenarioInputs'] | null;
  kind: Kind;
  choke: string;
  country: string;
  entityId: string;
  chokepointAt: (id: string) => LonLat | null;
  entityAt: (id: string) => LonLat | null;
}): LonLat[] {
  const at: (LonLat | null)[] = [];
  if (p.saved) {
    for (const s of p.saved.shocks ?? []) {
      if (s.type === 'sanction') at.push(p.entityAt(s.entity_id));
      if (s.type !== 'event') continue;
      for (const id of s.chokepoints ?? []) at.push(p.chokepointAt(id));
      for (const c of s.countries ?? []) at.push(placeOf({ countries: [c] }));
      for (const port of s.ports ?? []) at.push(placeOf({ ports: [port] }));
      if (s.lat != null && s.lon != null) at.push([s.lon, s.lat]);
    }
  } else if (p.kind === 'route') at.push(p.chokepointAt(p.choke));
  else if (p.kind === 'country') at.push(placeOf({ countries: [p.country] }));
  else if (p.kind === 'sanction') at.push(p.entityAt(p.entityId));
  return at.filter((x): x is LonLat => x !== null);
}
