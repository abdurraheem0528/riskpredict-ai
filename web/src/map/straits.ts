// Strait circles: one filled circle per chokepoint that a drawn route passes, its area in
// proportion to the yearly supplier spend that goes through it, or, when spend cannot be added
// up honestly, to the number of drawn routes through it.
//
// Spend: a supplier's `annual_spend` (GET /v1/entities, `exposure`) counts for a route when the
// route's first port (`ports[0]` on /v1/map/entities) is the supplier's main port (`ports[0]`).
// A route feeds the circles of the chokepoints its lane passes (which include the ones it
// declares). A circle adds each matched supplier once. Amounts are only added within one
// currency: if the matched suppliers use more than one, or none has a spend, every circle is
// sized by its number of routes instead. Currencies are never converted.

export type StraitRoute = { id: string; name: string; port: string | null; passes: readonly string[] };
export type StraitSupplier = { id: string; port: string | null; spend: number | null; currency: string | null };

export type Strait = {
  id: string;
  /** What sizes the circle: the spend (in `currency`) or the number of routes. */
  value: number;
  /** The drawn routes through it, in input order. */
  routes: string[];
  /** The matched suppliers whose spend it adds (spend mode). */
  suppliers: string[];
};
export type StraitSizing = { mode: 'spend' | 'routes'; currency: string | null; straits: Strait[] };

/** "125000.00" → 125000; null for anything not a finite, non-negative number. */
export function spendOf(v: string | number | null | undefined): number | null {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function sizeStraits(routes: readonly StraitRoute[], suppliers: readonly StraitSupplier[]): StraitSizing {
  const byPort = new Map<string, StraitSupplier[]>();
  for (const s of suppliers) {
    if (!s.port || s.spend == null) continue;
    const list = byPort.get(s.port) ?? [];
    list.push(s);
    byPort.set(s.port, list);
  }
  const matched = new Map<string, StraitSupplier[]>(); // route id → its suppliers with a spend
  const currencies = new Set<string | null>();
  for (const r of routes) {
    const list = r.port ? (byPort.get(r.port) ?? []) : [];
    if (list.length) matched.set(r.id, list);
    for (const s of list) currencies.add(s.currency);
  }
  const spend = matched.size > 0 && currencies.size === 1 && !currencies.has(null);
  const currency = spend ? [...currencies][0] : null;

  const by = new Map<string, Strait>();
  for (const r of routes) {
    for (const c of new Set(r.passes)) {
      let st = by.get(c);
      if (!st) by.set(c, (st = { id: c, value: 0, routes: [], suppliers: [] }));
      st.routes.push(r.id);
      if (!spend) continue;
      for (const s of matched.get(r.id) ?? []) if (!st.suppliers.includes(s.id)) st.suppliers.push(s.id);
    }
  }
  const spendById = new Map(suppliers.map((s) => [s.id, s.spend ?? 0]));
  for (const st of by.values()) st.value = spend ? st.suppliers.reduce((sum, id) => sum + (spendById.get(id) ?? 0), 0) : st.routes.length;
  return { mode: spend ? 'spend' : 'routes', currency, straits: [...by.values()] };
}

export const R_MIN = 10;
export const R_MAX = 34;

/** The circle's radius (px at home zoom): area in proportion to the value, the largest at R_MAX, clamped to R_MIN..R_MAX. */
export function straitRadius(value: number, largest: number): number {
  if (!(largest > 0) || !(value > 0)) return R_MIN;
  return Math.min(R_MAX, Math.max(R_MIN, R_MAX * Math.sqrt(value / largest)));
}

/** "$15.2M/yr", "€840K/yr" (compact, in the spend's own currency), or "8 routes". */
export function straitValueText(sizing: Pick<StraitSizing, 'mode' | 'currency'>, st: Pick<Strait, 'value' | 'routes'>): string {
  if (sizing.mode === 'routes' || !sizing.currency) return `${st.routes.length} ${st.routes.length === 1 ? 'route' : 'routes'}`;
  let money: string;
  try {
    money = new Intl.NumberFormat('en', { style: 'currency', currency: sizing.currency, notation: 'compact', minimumFractionDigits: 0, maximumFractionDigits: 1 }).format(st.value);
  } catch {
    money = `${new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(st.value)} ${sizing.currency}`;
  }
  return `${money}/yr`;
}
