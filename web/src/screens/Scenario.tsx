// design/project/Scenario.dc.html — a what-if. The four kinds of event are the shocks the
// API accepts (ScenarioInputs): a choke point closing, an event in a country, a currency
// move and a newly sanctioned entity. Results are POST /v1/scenarios, run by the engine.
import { useEffect, useMemo, useState } from 'react';
import type { FeatureCollection, Point } from 'geojson';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useDisruptions, useEntities, useMapEntities, useRisk, useScenario, useScenarios, type S, type Scenario as ScenarioT } from '../api/queries';
import { api, unwrap } from '../api/client';
import { wsh } from '../api/workspace';
import { ApiError, errorText } from '../api/errors';
import { useSession, canEdit } from '../app/Session';
import { navigate, useLocation } from '../lib/router';
import { CATEGORIES, LEVELS, levelOf, ago, plural, signed, scoreText, type RiskCategory } from '../lib/format';
import { countryName } from '../map/geo';
import { useMap } from '../map/MapRoot';
import { sheetPadding, useFit, boxOfPoints, type LonLat } from '../map/camera';
import { DotsLayer } from '../map/layers';
import { EntityMap } from '../map/EntityLayers';
import { Chokepoints } from '../map/Chokepoints';
import { LanesLayer } from '../map/LanesLayer';
import { useLanes } from '../map/lanes';
import { MapControls } from '../map/MapControls';
import { Legend } from '../map/Legend';
import { slotId } from '../map/slots';
import { usePalette } from '../lib/theme';
import { usePlaced, useGazetteer } from '../map/data';
import { Icon } from '../ui/Icon';
import { ErrorState, SkeletonRows } from '../ui/parts';
import { Grab } from '../ui/Grab';
import { FORM_CATEGORIES, describeShocks, formOf, shockPoints, type Kind } from './scenarioForm';
const OPTIONS: { kind: Kind; name: string; hint: string }[] = [
  { kind: 'route', name: 'Choke point closes', hint: 'Shipping' },
  { kind: 'country', name: 'Event in a country', hint: 'Geopolitical or hazard' },
  { kind: 'fx', name: 'Currency moves', hint: 'Financial' },
  { kind: 'sanction', name: 'Entity sanctioned', hint: 'Sanctions' },
];

const curName = (() => {
  try {
    const d = new Intl.DisplayNames(['en'], { type: 'currency' });
    return (c: string) => d.of(c) ?? c;
  } catch {
    return (c: string) => c;
  }
})();

export function Scenario() {
  const { workspace, role } = useSession();
  const ws = workspace.id;
  const { query } = useLocation();
  const savedId = query.get('id');
  const fromRisk = query.get('risk');
  const qc = useQueryClient();

  const disruptions = useDisruptions();
  const entities = useEntities(ws);
  const mapEntities = useMapEntities(ws);
  const saved = useScenarios(ws);
  const savedOne = useScenario(ws, savedId);
  const seed = useRisk(ws, fromRisk);

  const chokepoints = useMemo(
    () => (disruptions.data?.features ?? []).filter((f) => f.properties.kind === 'chokepoint').map((f) => ({ id: f.id.replace(/^chokepoint:/, ''), name: f.properties.name, at: f.geometry.coordinates as [number, number], radius: f.properties.radius_km ?? null, status: f.properties.status })),
    [disruptions.data],
  );
  const items = useMemo(() => entities.data?.items ?? [], [entities.data]);
  const countries = useMemo(() => [...new Set(items.flatMap((e) => e.countries))].sort((a, b) => countryName(a).localeCompare(countryName(b))), [items]);
  const currencies = useMemo(
    () => [...new Set(items.flatMap((e) => [...e.currencies, ...(e.exposure.spend_currency ? [e.exposure.spend_currency] : [])]))].filter((c) => c !== workspace.base_currency).sort(),
    [items, workspace.base_currency],
  );
  const sanctionable = useMemo(() => [...items].sort((a, b) => (a.kind === 'supplier' ? -1 : 0) - (b.kind === 'supplier' ? -1 : 0) || a.name.localeCompare(b.name)), [items]);

  const [kind, setKind] = useState<Kind>('route');
  const [choke, setChoke] = useState('');
  const [country, setCountry] = useState('');
  const [eventCat, setEventCat] = useState<RiskCategory>('geopolitical');
  const [currency, setCurrency] = useState('');
  const [entityId, setEntityId] = useState('');
  const [severity, setSeverity] = useState(80);
  const [move, setMove] = useState(10);
  const [result, setResult] = useState<ScenarioT | null>(null);
  // `result` is a saved what-if the form can't show (several shocks, ports, other categories…):
  // the title and a read-only line describe it, the map marks its places, and "Run again" reruns
  // its inputs as saved. Any change in the form ends it, as it clears the result.
  const [asSaved, setAsSaved] = useState(false);
  const [seeded, setSeeded] = useState(false);
  // The saved what-if (?id=) last shown, and last read into the form: each happens once per id.
  const [shownId, setShownId] = useState<string | null>(null);
  const [filledId, setFilledId] = useState<string | null>(null);
  const clear = () => { setResult(null); setAsSaved(false); };

  // Defaults once the lists arrive.
  useEffect(() => { if (!choke && chokepoints[0]) setChoke(chokepoints[0].id); }, [chokepoints, choke]);
  useEffect(() => { if (!country && countries[0]) setCountry(countries[0]); }, [countries, country]);
  useEffect(() => { if (!currency && currencies[0]) setCurrency(currencies[0]); }, [currencies, currency]);
  useEffect(() => { if (!entityId && sanctionable[0]) setEntityId(sanctionable[0].id); }, [sanctionable, entityId]);

  // Coming from a risk: start from its kind of event, place and entity. A saved what-if (?id=)
  // wins over it.
  const listsReady = !entities.isPending && !disruptions.isPending;
  useEffect(() => {
    const r = seed.data;
    if (!r || seeded || savedId || !listsReady) return; // the choke point is looked up in the list
    setSeeded(true);
    if (r.category === 'sanctions') {
      setKind('sanction');
      setEntityId(r.entity.id);
    } else if (r.category === 'financial') {
      setKind('fx');
    } else if (r.category === 'logistics' && r.evidence.some((e) => e.match_type === 'chokepoint')) {
      setKind('route');
      const ev = r.evidence.find((e) => e.match_type === 'chokepoint');
      const cp = chokepoints.find((c) => c.id === ev?.match_value || c.name.toLowerCase() === ev?.match_value.toLowerCase());
      if (cp) setChoke(cp.id);
    } else if (r.countries[0]) {
      setKind('country');
      setCountry(r.countries[0]);
      setEventCat(r.category === 'logistics' || r.category === 'cyber' ? 'geopolitical' : r.category);
    }
  }, [seed.data, seeded, savedId, listsReady, chokepoints]);

  // A saved what-if (?id=: opened from the list, the chat or a link): its result at once...
  const loaded = savedOne.data && savedOne.data.id === savedId ? savedOne.data : null;
  useEffect(() => {
    if (!loaded || shownId === loaded.id) return;
    setShownId(loaded.id);
    setResult(loaded);
  }, [loaded, shownId]);
  // ...and its inputs in the form, once the lists the pickers need have arrived. This runs after
  // the "defaults once the lists arrive" effects, and they only fill empty fields, so they never
  // overwrite it.
  useEffect(() => {
    if (!loaded || !listsReady || filledId === loaded.id) return;
    setFilledId(loaded.id);
    const f = formOf(loaded.inputs, { chokepoints: chokepoints.map((c) => c.id), countries, currencies, entities: sanctionable.map((e) => e.id), base: workspace.base_currency ?? null });
    setAsSaved(!f);
    if (!f) return;
    setKind(f.kind);
    if (f.kind === 'route') { setChoke(f.choke); setSeverity(f.severity); }
    if (f.kind === 'country') { setCountry(f.country); setEventCat(f.eventCat); setSeverity(f.severity); }
    if (f.kind === 'fx') { setCurrency(f.currency); setMove(f.move); }
    if (f.kind === 'sanction') setEntityId(f.entityId);
  }, [loaded, listsReady, filledId, chokepoints, countries, currencies, sanctionable, workspace.base_currency]);

  const cp = chokepoints.find((c) => c.id === choke);
  const ent = items.find((e) => e.id === entityId);
  const base = workspace.base_currency;
  const spec = (() => {
    switch (kind) {
      case 'route':
        return cp
          ? { title: `${cp.name} closes`, sub: 'Routes you mapped through it count in full. Suppliers, sites and ports whose usual sea lane passes it (inferred from their port, country or position) count at half weight.', shock: { type: 'event' as const, category: 'logistics' as const, severity: severity / 100, chokepoints: [cp.id], label: `${cp.name} closes` } }
          : null;
      case 'country':
        return country
          ? { title: `${CATEGORIES[eventCat].name === 'Hazards' ? 'Natural disaster' : CATEGORIES[eventCat].name + ' crisis'} in ${countryName(country)}`, sub: 'Treated as a new event there, matched to your entities by the normal rules.', shock: { type: 'event' as const, category: eventCat, severity: severity / 100, countries: [country], label: `${CATEGORIES[eventCat].name} event in ${countryName(country)}` } }
          : null;
      case 'fx':
        return currency
          ? { title: `${curName(currency)} ${move >= 0 ? 'rises' : 'falls'} ${Math.abs(move)}%`, sub: `Against ${base ? curName(base).toLowerCase() : 'your base currency'}. What you pay or earn in ${currency} changes with it.`, shock: { type: 'fx' as const, currency, pct_change: move, ...(base ? { base_currency: base } : {}) } }
          : null;
      case 'sanction':
        return ent ? { title: `${ent.name} is sanctioned`, sub: 'Treated as newly designated. You would have to stop trading with it.', shock: { type: 'sanction' as const, entity_id: ent.id } } : null;
    }
  })();

  const saved1 = asSaved ? result : null; // the saved what-if shown as saved, not in the form
  const savedLine = saved1 ? describeShocks(saved1.inputs, { chokepoint: (id) => chokepoints.find((c) => c.id === id)?.name, entity: (id) => items.find((e) => e.id === id)?.name }) : null;
  // When a result is on screen, the title is its own name: it always describes what is shown.
  const title = result ? result.name : spec?.title;
  const sub = savedLine ? `${savedLine}. Run again reruns it as saved; pick an event to start a new one.` : spec?.sub;

  const run = useMutation({
    mutationFn: () =>
      unwrap(api.POST('/v1/scenarios', { params: { header: wsh(ws) }, body: saved1 ? { name: saved1.name, inputs: saved1.inputs } : { name: spec!.title, inputs: { shocks: [spec!.shock] } } })),
    onSuccess: (s) => {
      setResult(s);
      void qc.invalidateQueries({ queryKey: [ws, 'scenarios'] });
      navigate(`/scenarios?id=${s.id}`, { replace: true });
    },
  });

  // --- map: the shock's place, then who it reaches --------------------------------
  const ready = useGazetteer();
  const placed = usePlaced(mapEntities.data);
  const res = result?.results ?? null;
  const affectedIds = useMemo(() => new Set(res?.changes.map((c) => c.entity_id) ?? []), [res]);
  const affected = useMemo(() => (placed ? { ...placed.fc, features: placed.fc.features.filter((f) => affectedIds.has(f.properties._id)) } : null), [placed, affectedIds]);
  // Where the shock happens: the form's one place, or every place a saved what-if names.
  const shockAts = useMemo<LonLat[]>(
    () =>
      ready
        ? shockPoints({
            saved: saved1?.inputs ?? null, kind, choke, country, entityId,
            chokepointAt: (id) => chokepoints.find((c) => c.id === id)?.at ?? null,
            entityAt: (id) => (placed?.fc.features.find((f) => f.properties._id === id)?.geometry.coordinates as LonLat | undefined) ?? null,
          })
        : [],
    [ready, saved1, kind, choke, country, entityId, placed, chokepoints],
  );
  const shockFc = useMemo<FeatureCollection<Point> | null>(
    () => (shockAts.length ? { type: 'FeatureCollection', features: shockAts.map((at) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: at } })) } : null),
    [shockAts],
  );
  const shadeIsos = saved1 ? (saved1.inputs.shocks ?? []).flatMap((s) => (s.type === 'event' ? s.countries ?? [] : [])) : kind === 'country' && country ? [country] : [];
  const { map } = useMap();
  const P = usePalette();
  const lanes = useLanes(mapEntities.data, disruptions.data);
  const box = useMemo(
    () => boxOfPoints([...shockAts, ...((affected?.features ?? []).map((f) => f.geometry.coordinates as LonLat))]),
    [shockAts, affected],
  );
  useFit(map, box, () => sheetPadding('right', 400), 4);

  const editor = canEdit(role);
  const loadingLists = entities.isPending || disruptions.isPending;
  const disabled: Record<Kind, boolean> = { route: chokepoints.length === 0, country: countries.length === 0, fx: currencies.length === 0, sanction: sanctionable.length === 0 };
  const pctVar = kind === 'fx' ? `${((move + 50) / 100) * 100}%` : `${((severity - 10) / 90) * 100}%`;

  return (
    <>
      <CountryShade isos={shadeIsos} />
      {/* who it reaches stays bright; pills, heat and tint would show today's scores, not the what-if's */}
      <LanesLayer lanes={lanes} />
      <EntityMap data={placed?.fc ?? null} dimmed={res ? affectedIds : null} pills={0} heat={false} tint={false} />
      <Chokepoints laneCounts={lanes?.counts} />
      <DotsLayer id="sc-shock" data={shockFc} color={P.high} radius={6} />

      <aside className="sheet right split glass" aria-label="What if">
        <Grab />
        <div className="sbody">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span className="lbl">What if</span>
          <h1 className="h2">{title ?? 'Pick an event'}</h1>
          <span className="t14">{sub ?? 'Choose what happens, then run it against your entities.'}</span>
        </div>

        <div className="opts" role="radiogroup" aria-label="Event">
          {OPTIONS.map((o) => (
            <button
              key={o.kind}
              type="button"
              role="radio"
              aria-checked={!saved1 && kind === o.kind}
              className={`op${!saved1 && kind === o.kind ? ' on' : ''}`}
              disabled={!loadingLists && disabled[o.kind]}
              onClick={() => { setKind(o.kind); clear(); }}
            >
              <b>{o.name}</b>
              <span>{!loadingLists && disabled[o.kind] ? 'Nothing to pick yet' : o.hint}</span>
            </button>
          ))}
        </div>

        {loadingLists ? (
          <SkeletonRows n={2} />
        ) : entities.isError ? (
          <ErrorState error={entities.error} retry={() => void entities.refetch()} />
        ) : saved1 ? null : (
          <>
            <div className="field">
              {kind === 'route' && (
                <>
                  <label htmlFor="sc-pick">Choke point</label>
                  <select id="sc-pick" className="sel" value={choke} onChange={(e) => { setChoke(e.target.value); clear(); }}>
                    {chokepoints.map((c) => <option key={c.id} value={c.id}>{c.name}{c.status !== 'normal' ? ` · ${c.status}` : ''}</option>)}
                  </select>
                </>
              )}
              {kind === 'country' && (
                <>
                  <label htmlFor="sc-pick">Country, from your entities</label>
                  <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 140px', gap: 8 }}>
                    <select id="sc-pick" className="sel" value={country} onChange={(e) => { setCountry(e.target.value); clear(); }}>
                      {countries.map((c) => <option key={c} value={c}>{countryName(c)}</option>)}
                    </select>
                    <select className="sel" aria-label="Kind of event" value={eventCat} onChange={(e) => { setEventCat(e.target.value as RiskCategory); clear(); }}>
                      {FORM_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORIES[c].name}</option>)}
                    </select>
                  </div>
                </>
              )}
              {kind === 'fx' && (
                <>
                  <label htmlFor="sc-pick">Currency you pay or sell in</label>
                  <select id="sc-pick" className="sel" value={currency} onChange={(e) => { setCurrency(e.target.value); clear(); }}>
                    {currencies.map((c) => <option key={c} value={c}>{c} · {curName(c)}</option>)}
                  </select>
                </>
              )}
              {kind === 'sanction' && (
                <>
                  <label htmlFor="sc-pick">Entity</label>
                  <select id="sc-pick" className="sel" value={entityId} onChange={(e) => { setEntityId(e.target.value); clear(); }}>
                    {sanctionable.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                  </select>
                </>
              )}
            </div>
            {kind !== 'sanction' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                  <label htmlFor="sc-rng" className="lbl">{kind === 'fx' ? 'How far it moves' : 'How severe'}</label>
                  <span style={{ fontSize: 15, lineHeight: '20px', fontWeight: 600 }} className="tnum">{kind === 'fx' ? `${signed(move)}%` : `${severity}%`}</span>
                </div>
                <input
                  id="sc-rng"
                  className="rng"
                  type="range"
                  min={kind === 'fx' ? -50 : 10}
                  max={kind === 'fx' ? 50 : 100}
                  step={kind === 'fx' ? 5 : 10}
                  value={kind === 'fx' ? move : severity}
                  onChange={(e) => { (kind === 'fx' ? setMove : setSeverity)(Number(e.target.value)); clear(); }}
                  style={{ ['--p' as string]: pctVar }}
                />
              </div>
            )}
          </>
        )}

        <Results result={result} running={run.isPending} />

        {run.isError && (
          <div className="note" role="alert">
            <Icon name="warning" style={{ flex: 'none', marginTop: 1 }} />
            {run.error instanceof ApiError && run.error.errors.length ? run.error.errors.map((e) => e.message).join(' ') : errorText(run.error)}
          </div>
        )}

        <SavedList items={saved.data?.items ?? []} current={result?.id ?? null} />

        </div>
        <div className="sfoot">
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="b pri" style={{ flex: 1 }} disabled={!editor || !(saved1 || spec) || run.isPending} onClick={() => run.mutate()}>
            {run.isPending && <span className="spin" />}
            {run.isPending ? 'Running' : result ? 'Run again' : 'Run what-if'}
          </button>
        </div>
        <span className="t12">
          {editor ? 'An estimate from your current entities and today’s feeds, not a forecast. Saved for everyone in this workspace.' : 'Viewers can open saved what-ifs. An editor runs new ones.'}
        </span>
        </div>
      </aside>

      <MapControls fit={box} fitLabel="Fit this what-if" side="right" sheet={400} />
      <Legend side="right" sheet={400} marks={['shock', 'lane', 'choke']} />
    </>
  );
}

function Results({ result, running }: { result: ScenarioT | null; running: boolean }) {
  if (running) return <SkeletonRows n={3} h={40} />;
  if (!result) return null;
  if (result.status === 'failed' || !result.results) {
    return (
      <div className="note" role="alert">
        <Icon name="warning" style={{ flex: 'none', marginTop: 1 }} />
        {result.error ?? 'The engine could not run this what-if.'}
      </div>
    );
  }
  const { baseline, scenario, changes } = result.results;
  // The index (0–100) and its level always describe the same number: the scenario's. It is
  // a weighted mean of each entity's exposure (all its risks combined), so it is never above
  // the most exposed entity's, which is shown with it. The change is its own figure; when it
  // is under one point both sides show a decimal, so a real change never reads "no change".
  const exact = Math.round((scenario.portfolio_score - baseline.portfolio_score) * 10) / 10;
  const digits = exact !== 0 && Math.abs(exact) < 1 ? 1 : 0;
  const fig = (n: number) => n.toFixed(digits);
  // whole points: the difference of the two figures shown, so they always agree
  const delta = digits ? exact : Math.round(scenario.portfolio_score) - Math.round(baseline.portfolio_score);
  const lvl = levelOf(scenario.portfolio_score);
  // Headline counts are stories (one feed item reaching one or more entities); older stored
  // results only have risk counts.
  const stories = scenario.story_count != null && baseline.story_count != null;
  const top = scenario.most_exposed;
  const topToday = baseline.most_exposed;
  return (
    <>
      <div className="ruled" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <span className="lbl">Risk index</span>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
          <span className="tnum tx-off" style={{ fontSize: 28, lineHeight: '32px', fontWeight: 600, letterSpacing: '-0.02em' }}>{fig(baseline.portfolio_score)}</span>
          <svg className="t13" width="20" height="14" viewBox="0 0 20 14" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2 7h15M12 2l5 5-5 5" /></svg>
          <span className="tnum" style={{ fontSize: 40, lineHeight: '44px', fontWeight: 600, letterSpacing: '-0.03em' }}>{fig(scenario.portfolio_score)}</span>
          <span className={`lvl l-${lvl}`}>{LEVELS[lvl].name}</span>
          <span className="t12 tnum">{delta === 0 ? 'no change' : `${signed(delta, digits)} from today`}</span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          {stories ? (
            <div className="tile"><span className="fig s">{scenario.story_count}</span><span className="t12">{scenario.story_count === 1 ? 'story touches' : 'stories touch'} you, {baseline.story_count} today · {plural(scenario.risk_count, 'risk')}</span></div>
          ) : (
            <div className="tile"><span className="fig s">{scenario.risk_count}</span><span className="t12">{scenario.risk_count === 1 ? 'risk touches' : 'risks touch'} you, {baseline.risk_count} today</span></div>
          )}
          {top !== undefined ? (
            <div className="tile"><span className="fig s">{scoreText(top?.exposure ?? null)}</span><span className="t12">most exposed{top ? `: ${top.entity_name}` : ''}, {scoreText(topToday?.exposure ?? null)} today</span></div>
          ) : (
            <div className="tile"><span className="fig s">{scoreText(scenario.max_score)}</span><span className="t12">highest score, {scoreText(baseline.max_score)} today</span></div>
          )}
        </div>
        {top !== undefined && (
          <span className="t12">
            The average exposure of your entities (each one’s risks combined), weighted by criticality: never above the most exposed. Highest single risk: {scoreText(scenario.max_score)}.
          </span>
        )}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        <span className="lbl" style={{ marginBottom: 4 }}>Who feels it first</span>
        {changes.length === 0 && <span className="t13" style={{ padding: '8px 0' }}>No score changes. Nothing you mapped is exposed to this.</span>}
        {changes.slice(0, 3).map((c) => (
          <div className="rw" key={c.fingerprint}>
            <span style={{ fontSize: 14, lineHeight: '20px', fontWeight: 500, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.entity_name}</span>
            <span className={`tnum ${c.delta > 0 ? `tx-${levelOf(c.scenario_score ?? 0)}` : 't13'}`} style={{ fontSize: 13, lineHeight: '18px', fontWeight: 500, whiteSpace: 'nowrap' }}>
              {c.baseline_score == null ? `new, ${scoreText(c.scenario_score)}` : `${scoreText(c.baseline_score)} → ${scoreText(c.scenario_score)}`}
            </span>
          </div>
        ))}
        {changes.length > 3 && <span className="t12" style={{ paddingTop: 4 }}>{plural(changes.length - 3, 'more risk')} change{changes.length - 3 === 1 ? 's' : ''}</span>}
        <span className="t12" style={{ paddingTop: 6 }}>As of {ago(result.results.as_of)}</span>
      </div>
    </>
  );
}

function SavedList({ items, current }: { items: S['ScenarioSummary'][]; current: string | null }) {
  const rest = items.filter((s) => s.id !== current).slice(0, 3);
  if (!rest.length) return null;
  return (
    <div style={{ display: 'flex', flexDirection: 'column' }}>
      <span className="lbl" style={{ marginBottom: 2 }}>Saved what-ifs</span>
      {rest.map((s) => (
        <button key={s.id} type="button" className="mi" style={{ margin: '0 -12px' }} onClick={() => navigate(`/scenarios?id=${s.id}`)}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.name}</span>
          <small>{s.status === 'failed' ? 'failed' : ago(s.created_at)}</small>
        </button>
      ))}
    </div>
  );
}

/** Tint countries on the base map (uses the style's own `countries` source). */
function CountryShade({ isos }: { isos: string[] }) {
  const { map } = useMap();
  const P = usePalette();
  const key = isos.join(',');
  useEffect(() => {
    if (!map) return;
    const id = 'shock-country';
    try {
      if (!map.getLayer(id)) map.addLayer({ id, type: 'fill', source: 'countries', paint: { 'fill-color': P.high, 'fill-opacity': 0.12 * P.tintK }, filter: ['==', ['get', 'iso'], ''] }, map.getLayer(slotId('tint')) ? slotId('tint') : undefined);
      map.setPaintProperty(id, 'fill-color', P.high);
      map.setPaintProperty(id, 'fill-opacity', 0.12 * P.tintK);
      map.setFilter(id, ['in', ['get', 'iso'], ['literal', key ? key.split(',') : []]]);
    } catch {
      /* style not ready */
    }
  }, [map, key, P]);
  useEffect(() => () => {
    try {
      if (map?.getLayer('shock-country')) map.removeLayer('shock-country');
    } catch {
      /* removed */
    }
  }, [map]);
  return null;
}
