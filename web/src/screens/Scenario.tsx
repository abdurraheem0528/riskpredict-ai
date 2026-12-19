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
import { Globe } from './exec/Globe';
import { useSession, canEdit, isReadOnlyRole } from '../app/Session';
import { navigate, useLocation, DASHBOARD_PATH } from '../lib/router';
import { CATEGORIES, LEVELS, levelOf, ago, plural, signed, scoreText, type RiskCategory } from '../lib/format';
import { countryName, placeOf } from '../map/geo';
import { useMap } from '../map/MapRoot';
import { sheetPadding, useFit, boxOfPoints, type LonLat } from '../map/camera';
import { DotsLayer } from '../map/layers';
import { EntityMap } from '../map/EntityLayers';
import { Chokepoints } from '../map/Chokepoints';
import { LanesLayer } from '../map/LanesLayer';
import { useLanes } from '../map/lanes';
import { sizeStraits, spendOf, straitValueText } from '../map/straits';
import { MapControls } from '../map/MapControls';
import { Legend } from '../map/Legend';
import { slotId } from '../map/slots';
import { usePalette } from '../lib/theme';
import { usePlaced, useGazetteer } from '../map/data';
import { Icon } from '../ui/Icon';
import { ErrorState, SkeletonRows } from '../ui/parts';
import { Grab } from '../ui/Grab';
import './rm-kit.css';
import './rm-scenarios.css';

type Kind = 'route' | 'country' | 'fx' | 'sanction';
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
  const { workspace, role, portalRole } = useSession();
  const ws = workspace.id;
  const { query } = useLocation();
  const executive = query.get('view') === 'executive';
  const initialGate = query.get('gate');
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
  const [seeded, setSeeded] = useState(false);
  // Risk manager panel only: the saved list behind the clock button, and every choke point
  // (not only the ones your routes pass) behind "more".
  const [showSaved, setShowSaved] = useState(false);
  const [allGates, setAllGates] = useState(false);

  // Defaults once the lists arrive.
  useEffect(() => { if (!choke && chokepoints[0]) setChoke(chokepoints.find(c => c.id === initialGate)?.id ?? chokepoints[0].id); }, [chokepoints, choke, initialGate]);
  useEffect(() => { if (!country && countries[0]) setCountry(countries[0]); }, [countries, country]);
  useEffect(() => { if (!currency && currencies[0]) setCurrency(currencies[0]); }, [currencies, currency]);
  useEffect(() => { if (!entityId && sanctionable[0]) setEntityId(sanctionable[0].id); }, [sanctionable, entityId]);

  // Coming from a risk: start from its kind of event, place and entity.
  useEffect(() => {
    const r = seed.data;
    if (!r || seeded) return;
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
  }, [seed.data, seeded, chokepoints]);

  // A saved scenario opened from the list.
  useEffect(() => {
    if (savedOne.data) setResult(savedOne.data);
  }, [savedOne.data]);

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

  const run = useMutation({
    mutationFn: () =>
      unwrap(api.POST('/v1/scenarios', { params: { header: wsh(ws) }, body: { name: spec!.title, inputs: { shocks: [spec!.shock] } } })),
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
  const shockAt = useMemo<[number, number] | null>(() => {
    if (!ready) return null;
    if (kind === 'route') return cp?.at ?? null;
    if (kind === 'country') return placeOf({ countries: [country] });
    if (kind === 'sanction') return placed?.fc.features.find((f) => f.properties._id === entityId)?.geometry.coordinates as [number, number] ?? null;
    return null;
  }, [ready, kind, cp, country, entityId, placed]);
  const shockFc = useMemo<FeatureCollection<Point> | null>(
    () => (shockAt ? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: shockAt } }] } : null),
    [shockAt],
  );
  const { map } = useMap();
  const P = usePalette();
  const lanes = useLanes(mapEntities.data, disruptions.data);
  // Each choke point with what passes it: your drawn sea routes, and the suppliers (and their
  // yearly spend) at the ports those routes start from, sized the same way as the map's circles.
  const gateRows = useMemo(() => {
    const feats = mapEntities.data?.features ?? [];
    const nameOf = new Map(feats.map((f) => [String(f.id), f.properties.name]));
    const portOf = new Map(feats.map((f) => [String(f.id), f.properties.ports[0] ?? null]));
    const routes = lanes ? [...lanes.passes].map(([id, passes]) => ({ id, name: nameOf.get(id) ?? id, port: portOf.get(id) ?? null, passes })) : [];
    const sups = items.filter((e) => e.kind === 'supplier').map((e) => ({ id: e.id, port: e.ports[0] ?? null, spend: spendOf(e.exposure.annual_spend), currency: e.exposure.spend_currency ?? null }));
    const sizing = sizeStraits(routes, sups);
    return chokepoints
      .map((c) => {
        const st = sizing.straits.find((x) => x.id === c.id);
        const n = lanes?.counts[c.id] ?? 0;
        const money = st && sizing.mode === 'spend' && sizing.currency && st.suppliers.length ? `${plural(st.suppliers.length, 'supplier')} · ${straitValueText(sizing, st).replace('/yr', ' a year')}` : null;
        return { ...c, routes: n, money, value: st?.value ?? 0 };
      })
      .sort((a, b) => Number(b.routes > 0) - Number(a.routes > 0) || b.value - a.value || b.routes - a.routes);
  }, [mapEntities.data, lanes, items, chokepoints]);
  const box = useMemo(
    () => boxOfPoints([...(shockAt ? [shockAt] : []), ...((affected?.features ?? []).map((f) => f.geometry.coordinates as LonLat))]),
    [shockAt, affected],
  );
  useFit(map, box, () => sheetPadding('right', 400), 4);

  const editor = canEdit(role) && !isReadOnlyRole(role, portalRole);
  const loadingLists = entities.isPending || disruptions.isPending;
  const disabled: Record<Kind, boolean> = { route: chokepoints.length === 0, country: countries.length === 0, fx: currencies.length === 0, sanction: sanctionable.length === 0 };
  const pctVar = kind === 'fx' ? `${((move + 50) / 100) * 100}%` : `${((severity - 10) / 90) * 100}%`;

  // --- the Risk manager's panel (boards RM-Scenarios, RM-Scenario-result, RM-Scenario-states) ---
  const running = run.isPending;
  const failed = !running && (run.isError || result?.status === 'failed');
  const done = !running && !failed && !!result?.results;
  const runError = run.isError
    ? run.error instanceof ApiError && run.error.errors.length ? run.error.errors.map((e) => e.message).join(' ') : errorText(run.error)
    : result?.error ?? 'The engine could not run this what-if.';
  const title = (running || !result ? spec?.title : result.name) ?? spec?.title ?? 'Pick an event';
  const HINT: Record<Kind, string> = { route: 'Test a closure on your suppliers', country: 'Test an event in a country', fx: 'Test a currency move', sanction: 'Test a new sanction' };
  const state = showSaved ? 'Saved what-ifs' : running ? 'Running' : failed ? 'Run failed' : done ? (editor ? `Result · ${result!.name}` : 'Saved result · view only') : HINT[kind];
  const clear = () => {
    setResult(null);
    run.reset();
    setShowSaved(false);
    if (savedId) navigate('/scenarios', { replace: true });
  };
  const ask = () => {
    if (!result) return;
    navigate(`${DASHBOARD_PATH}?ask=${encodeURIComponent(`Explain our what-if "${result.name}": who it reaches, what gets worse and what we should do first.`)}`);
  };
  const gatesWithRoutes = gateRows.filter((g) => g.routes > 0).length;
  const shownGates = allGates || gatesWithRoutes === 0 ? gateRows : gateRows.filter((g) => g.routes > 0 || g.id === choke);
  const hiddenGates = gateRows.length - shownGates.length;
  const reached = new Set(res?.changes.map((c) => c.entity_id) ?? []).size;
  const mnote = running ? (
    <><b>Running</b><span aria-hidden="true">·</span>{title}</>
  ) : done ? (
    <><b>{result!.name}</b><span aria-hidden="true">·</span>{reached ? `${plural(reached, 'entity', 'entities')} ${reached === 1 ? 'changes' : 'change'}` : 'Nothing you mapped changes'}</>
  ) : (
    <><b>Nothing run yet</b><span aria-hidden="true">·</span>{kind === 'route' ? 'Pick a choke point to see who sails through it' : 'Pick an event to see who it reaches'}</>
  );

  const picker = loadingLists ? (
    <SkeletonRows n={3} />
  ) : entities.isError ? (
    <ErrorState error={entities.error} retry={() => void entities.refetch()} />
  ) : (
    <>
      {kind === 'route' ? (
        <div className="k-sec" role="radiogroup" aria-labelledby="sc-gates">
          <h3 id="sc-gates" className="k-h3">Choke point</h3>
          <ul className="k-grp k-list">
            {shownGates.map((g) => (
              <li key={g.id} className={choke === g.id ? 'on' : undefined}>
                <button type="button" role="radio" aria-checked={choke === g.id} className={`k-row${choke === g.id ? ' on' : ''}`} onClick={() => { setChoke(g.id); setResult(null); }}>
                  <span className="k-rdo" aria-hidden="true" />
                  <span className="k-rt">
                    <b>{g.name}</b>
                    {g.money && <small>{g.money}</small>}
                    <small>{g.routes ? plural(g.routes, 'sea route') : 'None of your sea routes'}</small>
                  </span>
                  <span className="k-rs"><small><i className={`k-dot ${g.status === 'disrupted' ? 'crit' : g.status === 'watch' ? 'high' : 'ok'}`} />{g.status === 'disrupted' ? 'Disrupted' : g.status === 'watch' ? 'On watch' : 'Open'}</small></span>
                </button>
              </li>
            ))}
            {hiddenGates > 0 && (
              <li><button type="button" className="k-row more" onClick={() => setAllGates(true)}><span className="k-rt"><b>{plural(hiddenGates, 'more choke point')}</b></span><Icon name="chevDown" /></button></li>
            )}
          </ul>
        </div>
      ) : (
        <div className="k-field">
          {kind === 'country' && (
            <>
              <label htmlFor="sc-pick">Country, from your entities</label>
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 140px', gap: 8 }}>
                <select id="sc-pick" value={country} onChange={(e) => { setCountry(e.target.value); setResult(null); }}>
                  {countries.map((c) => <option key={c} value={c}>{countryName(c)}</option>)}
                </select>
                <select aria-label="Kind of event" value={eventCat} onChange={(e) => { setEventCat(e.target.value as RiskCategory); setResult(null); }}>
                  {(['geopolitical', 'natural_hazard', 'trade_policy', 'labour'] as RiskCategory[]).map((c) => <option key={c} value={c}>{CATEGORIES[c].name}</option>)}
                </select>
              </div>
            </>
          )}
          {kind === 'fx' && (
            <>
              <label htmlFor="sc-pick">Currency you pay or sell in</label>
              <select id="sc-pick" value={currency} onChange={(e) => { setCurrency(e.target.value); setResult(null); }}>
                {currencies.map((c) => <option key={c} value={c}>{c} · {curName(c)}</option>)}
              </select>
            </>
          )}
          {kind === 'sanction' && (
            <>
              <label htmlFor="sc-pick">Entity</label>
              <select id="sc-pick" value={entityId} onChange={(e) => { setEntityId(e.target.value); setResult(null); }}>
                {sanctionable.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
              </select>
            </>
          )}
        </div>
      )}
      {kind !== 'sanction' && (
        <div className="k-field">
          <label htmlFor="sc-rng">{kind === 'fx' ? 'How far it moves' : 'How severe'}</label>
          <div className="k-sl">
            <input
              id="sc-rng"
              type="range"
              min={kind === 'fx' ? -50 : 10}
              max={kind === 'fx' ? 50 : 100}
              step={kind === 'fx' ? 5 : 10}
              value={kind === 'fx' ? move : severity}
              onChange={(e) => { (kind === 'fx' ? setMove : setSeverity)(Number(e.target.value)); setResult(null); }}
            />
            <b>{kind === 'fx' ? `${signed(move)}%` : `${severity}%`}</b>
          </div>
          <small>{kind === 'fx' ? 'Against your base currency. Lower means it falls.' : kind === 'route' ? '100% means the passage is shut. Lower means delays and queues.' : '100% is the worst case. Lower means a smaller event.'}</small>
        </div>
      )}
    </>
  );

  const managerPanel = (
    <aside className="sheet right split glass k-pnl sc-pnl" aria-label="What if">
      <Grab />
      <div className="k-h">
        <span className="k-app" aria-hidden="true"><Icon name="scenarios" size={18} /></span>
        <div className="k-t"><b>What if</b><small>{state}</small></div>
        <button type="button" className="k-ib" aria-label="Saved what-ifs" title="Saved what-ifs" aria-pressed={showSaved} onClick={() => setShowSaved((v) => !v)}>
          <Icon name="clock" size={18} />
        </button>
      </div>
      <div className="k-b">
        {showSaved ? (
          <SavedPicker items={saved.data?.items ?? []} loading={saved.isPending} current={result?.id ?? null} onOpen={() => setShowSaved(false)} onNew={clear} />
        ) : (
          <>
            <h1 className="k-h2">{title}</h1>
            {running ? (
              <>
                <p className="k-lede">Checking your {plural(items.length, 'entity', 'entities')} against today’s feeds. This takes a few seconds.</p>
                <div className="k-sec" role="status" aria-label="Running">
                  <span className="k-pbar run"><i /></span>
                  <small className="k-small" style={{ padding: '0 2px' }}>Reading routes and scores</small>
                </div>
                <div className="sc-idx" aria-hidden="true"><div style={{ flex: 1, display: 'grid', gap: 10 }}><i className="k-skel" style={{ width: 80 }} /><i className="k-skel" style={{ width: 140, height: 28 }} /></div></div>
                <div className="k-grp" aria-hidden="true" style={{ padding: 16, display: 'grid', gap: 14 }}><i className="k-skel" /><i className="k-skel" style={{ width: '70%' }} /><i className="k-skel" style={{ width: '85%' }} /></div>
              </>
            ) : failed ? (
              <>
                <div className="k-note warn" role="alert">
                  <Icon name="warning" />
                  <span><b>{title} did not run.</b> {runError} Nothing was changed.</span>
                </div>
                {editor && (
                  <div className="k-btns">
                    <button type="button" className="k-btn pri" disabled={!spec} onClick={() => run.mutate()}><Icon name="refresh" />Try again</button>
                    <button type="button" className="k-btn" onClick={clear}>Pick another</button>
                  </div>
                )}
                <p className="k-small" style={{ padding: '0 4px', margin: 0 }}>If it keeps failing, a feed may be late. Data feeds in the top bar shows which.</p>
              </>
            ) : done ? (
              <>
                {spec && <p className="k-lede">{spec.sub}</p>}
                <RunResult result={result!} />
              </>
            ) : (
              <>
                <p className="k-lede">{spec?.sub ?? 'Choose what happens, then run it against your entities.'}</p>
                <div className="k-opts" role="radiogroup" aria-label="Event">
                  {OPTIONS.map((o) => (
                    <button key={o.kind} type="button" role="radio" aria-checked={kind === o.kind} className={`k-opt${kind === o.kind ? ' on' : ''}`} disabled={!loadingLists && disabled[o.kind]} onClick={() => { setKind(o.kind); setResult(null); }}>
                      <b>{o.name}</b>
                      <span>{!loadingLists && disabled[o.kind] ? 'Nothing to pick yet' : o.hint}</span>
                    </button>
                  ))}
                </div>
                {picker}
              </>
            )}
          </>
        )}
      </div>
      {!showSaved && (
        <div className="k-foot">
          {running ? (
            <button type="button" className="k-btn pri lg" disabled><span className="spin" />Running</button>
          ) : done ? (
            <div className="k-btns one">
              <button type="button" className={`k-btn${editor ? ' pri' : ''}`} disabled={!editor || !spec} onClick={() => run.mutate()}><Icon name="refresh" />Run again</button>
              <button type="button" className="k-btn" onClick={ask}><Icon name="compose" />Ask RiskPredict AI</button>
              {editor && <button type="button" className="k-btn txt" onClick={clear}>Clear</button>}
            </div>
          ) : failed ? null : (
            <button type="button" className="k-btn pri lg" disabled={!editor || !spec} onClick={() => run.mutate()}>Run what-if</button>
          )}
          <small>
            {editor ? 'An estimate from your current entities and today’s feeds, not a forecast. Saved for everyone in this workspace.' : 'Viewers can open saved what-ifs. An editor runs new ones.'}
          </small>
        </div>
      )}
    </aside>
  );

  return (
    <>
      {!executive && <><CountryShade iso={kind === 'country' ? country : null} />
      {/* who it reaches stays bright; pills, heat and tint would show today's scores, not the what-if's */}
      <LanesLayer lanes={lanes} />
      <EntityMap data={placed?.fc ?? null} dimmed={res ? affectedIds : null} pills={0} heat={false} tint={false} />
      <Chokepoints laneCounts={lanes?.counts} />
      <DotsLayer id="sc-shock" data={shockFc} color={P.high} radius={6} /></>}

      {executive ? (
      <aside className="sheet right split glass" aria-label="What if">
        <Grab />
        <div className="sbody">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span className="lbl">What if</span>
          <h1 className="h2">{executive ? 'Scenarios' : spec?.title ?? 'Pick an event'}</h1>
          <span className="t14">{spec?.sub ?? 'Choose what happens, then run it against your entities.'}</span>
        </div>

        {executive ? <div className="field"><label htmlFor="ed-event">Event</label>
          <select className="sel" id="ed-event" value={kind} onChange={e => { setKind(e.target.value as Kind); setResult(null); }}>
            {OPTIONS.map(o => <option key={o.kind} value={o.kind} disabled={!loadingLists && disabled[o.kind]}>{o.name}</option>)}
          </select></div> : <div className="opts" role="radiogroup" aria-label="Event">
          {OPTIONS.map((o) => (
            <button
              key={o.kind}
              type="button"
              role="radio"
              aria-checked={kind === o.kind}
              className={`op${kind === o.kind ? ' on' : ''}`}
              disabled={!loadingLists && disabled[o.kind]}
              onClick={() => { setKind(o.kind); setResult(null); }}
            >
              <b>{o.name}</b>
              <span>{!loadingLists && disabled[o.kind] ? 'Nothing to pick yet' : o.hint}</span>
            </button>
          ))}
        </div>}

        {loadingLists ? (
          <SkeletonRows n={2} />
        ) : entities.isError ? (
          <ErrorState error={entities.error} retry={() => void entities.refetch()} />
        ) : (
          <>
            <div className="field">
              {kind === 'route' && (
                <>
                  <label htmlFor="sc-pick">Choke point</label>
                  <select id="sc-pick" className="sel" value={choke} onChange={(e) => { setChoke(e.target.value); setResult(null); }}>
                    {chokepoints.map((c) => <option key={c.id} value={c.id}>{c.name}{c.status !== 'normal' ? ` · ${c.status}` : ''}</option>)}
                  </select>
                </>
              )}
              {kind === 'country' && (
                <>
                  <label htmlFor="sc-pick">Country, from your entities</label>
                  <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 140px', gap: 8 }}>
                    <select id="sc-pick" className="sel" value={country} onChange={(e) => { setCountry(e.target.value); setResult(null); }}>
                      {countries.map((c) => <option key={c} value={c}>{countryName(c)}</option>)}
                    </select>
                    <select className="sel" aria-label="Kind of event" value={eventCat} onChange={(e) => { setEventCat(e.target.value as RiskCategory); setResult(null); }}>
                      {(['geopolitical', 'natural_hazard', 'trade_policy', 'labour'] as RiskCategory[]).map((c) => <option key={c} value={c}>{CATEGORIES[c].name}</option>)}
                    </select>
                  </div>
                </>
              )}
              {kind === 'fx' && (
                <>
                  <label htmlFor="sc-pick">Currency you pay or sell in</label>
                  <select id="sc-pick" className="sel" value={currency} onChange={(e) => { setCurrency(e.target.value); setResult(null); }}>
                    {currencies.map((c) => <option key={c} value={c}>{c} · {curName(c)}</option>)}
                  </select>
                </>
              )}
              {kind === 'sanction' && (
                <>
                  <label htmlFor="sc-pick">Entity</label>
                  <select id="sc-pick" className="sel" value={entityId} onChange={(e) => { setEntityId(e.target.value); setResult(null); }}>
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
                  onChange={(e) => { (kind === 'fx' ? setMove : setSeverity)(Number(e.target.value)); setResult(null); }}
                  style={{ ['--p' as string]: pctVar }}
                />
              </div>
            )}
          </>
        )}

        {executive && <div className="ed-hero ed-model">
          <Globe gate={kind === 'route' ? choke : undefined} point={shockAt} />
          <div><span>{result?.results ? result.name : 'Selected event'}</span>
            {result?.results ? <strong>{scoreText(result.results.baseline.portfolio_score)} → <em>{scoreText(result.results.scenario.portfolio_score)}</em></strong> : <h2>{spec?.title ?? 'Pick an event'}</h2>}
            {editor && <button className="ed-action" disabled={!spec || run.isPending} onClick={() => run.mutate()}>{run.isPending ? 'Running…' : result ? 'Run again' : 'Run scenario'}</button>}
          </div>
        </div>}
        <Results result={result} running={run.isPending} executive={executive} />

        {run.isError && (
          <div className="note" role="alert">
            <Icon name="warning" style={{ flex: 'none', marginTop: 1 }} />
            {run.error instanceof ApiError && run.error.errors.length ? run.error.errors.map((e) => e.message).join(' ') : errorText(run.error)}
          </div>
        )}

        <SavedList items={saved.data?.items ?? []} current={result?.id ?? null} />

        </div>
        <div className="sfoot">
        {!executive && <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="b pri" style={{ flex: 1 }} disabled={!editor || !spec || run.isPending} onClick={() => run.mutate()}>
            {run.isPending && <span className="spin" />}
            {run.isPending ? 'Running' : result ? 'Run again' : 'Run what-if'}
          </button>
        </div>}
        <span className="t12">
          {editor ? 'An estimate from your current entities and today’s feeds, not a forecast. Saved for everyone in this workspace.' : 'Viewers can open saved what-ifs. An editor runs new ones.'}
        </span>
        </div>
      </aside>
      ) : managerPanel}

      {!executive && <p className="k-mnote" aria-live="polite">{mnote}</p>}
      {!executive && <><MapControls fit={box} fitLabel="Fit this what-if" side="right" sheet={400} />
      <Legend side="right" sheet={400} marks={['shock', 'lane', 'choke']} /></>}
    </>
  );
}

function Results({ result, running, executive }: { executive: boolean; result: ScenarioT | null; running: boolean }) {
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
            {executive && <span className="ed-change"><i style={{ left: (c.baseline_score ?? 0)+'%' }} /><i style={{ left: (c.scenario_score ?? 0)+'%' }} /></span>}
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

/** The Risk manager's result (board RM-Scenario-result): the index before and after, the two
 *  headline counts, the risks that get worse and the entities that feel it first. */
function RunResult({ result }: { result: ScenarioT }) {
  const { baseline, scenario, changes } = result.results!;
  // Same figures as Results (the Executive view): see the notes there.
  const exact = Math.round((scenario.portfolio_score - baseline.portfolio_score) * 10) / 10;
  const digits = exact !== 0 && Math.abs(exact) < 1 ? 1 : 0;
  const fig = (n: number) => n.toFixed(digits);
  const delta = digits ? exact : Math.round(scenario.portfolio_score) - Math.round(baseline.portfolio_score);
  const lvl = levelOf(scenario.portfolio_score);
  const stories = scenario.story_count != null && baseline.story_count != null;
  const top = scenario.most_exposed;
  const topToday = baseline.most_exposed;
  const worse = [...changes].filter((c) => c.delta > 0).sort((a, b) => b.delta - a.delta);
  // one line per entity: its biggest change
  const byEntity = new Map<string, (typeof changes)[number] & { n: number }>();
  for (const c of [...changes].sort((a, b) => b.delta - a.delta)) {
    const had = byEntity.get(c.entity_id);
    if (had) had.n += 1;
    else byEntity.set(c.entity_id, { ...c, n: 1 });
  }
  const people = [...byEntity.values()];
  const lv = (n: number | null) => (n == null ? '' : LEVELS[levelOf(n)].name);
  return (
    <>
      <div className="sc-idx">
        <div style={{ minWidth: 0 }}>
          <span className="k-sech" style={{ padding: 0 }}>Risk index</span>
          <div className="sc-big k-num">
            <span className="sc-was">{fig(baseline.portfolio_score)}</span>
            <i aria-hidden="true">→</i>
            <span>{fig(scenario.portfolio_score)}</span>
          </div>
        </div>
        <div className="sc-lv">
          <b><i className={`k-dot ${lvl}`} /><span className={`lvl l-${lvl}`}>{LEVELS[lvl].name}</span></b>
          <span className="k-num">{delta === 0 ? 'no change' : `${signed(delta, digits)} from today`}</span>
        </div>
      </div>
      {top !== undefined && (
        <p className="k-small" style={{ padding: '0 4px', margin: '-4px 0 0', fontSize: 13 }}>
          The average exposure of your entities (each one’s risks combined), weighted by criticality: never above the most exposed. Highest single risk: {scoreText(scenario.max_score)}.
        </p>
      )}
      <div className="sc-stat">
        {stories ? (
          <div><b className="k-num">{scenario.story_count}</b><small>{scenario.story_count === 1 ? 'story touches' : 'stories touch'} you, {baseline.story_count} today · {plural(scenario.risk_count, 'risk')}</small></div>
        ) : (
          <div><b className="k-num">{scenario.risk_count}</b><small>{scenario.risk_count === 1 ? 'risk touches' : 'risks touch'} you, {baseline.risk_count} today</small></div>
        )}
        {top !== undefined ? (
          <div><b className="k-num">{scoreText(top?.exposure ?? null)}</b><small>most exposed{top ? `: ${top.entity_name}` : ''}, {scoreText(topToday?.exposure ?? null)} today</small></div>
        ) : (
          <div><b className="k-num">{scoreText(scenario.max_score)}</b><small>highest score, {scoreText(baseline.max_score)} today</small></div>
        )}
      </div>

      {worse.length > 0 && (
        <div className="k-sec">
          <h3 className="k-h3">Risks that get worse</h3>
          <ul className="k-grp k-list" aria-label="Risks that get worse">
            {worse.slice(0, 3).map((c) => (
              <li key={c.fingerprint}>
                <div className="k-row static">
                  <span className="k-rt">
                    <b className="clamp">{c.title}</b>
                    <small>{c.entity_name} · {c.baseline_score == null ? `new, ${lv(c.scenario_score)}` : `now ${lv(c.baseline_score)}, then ${lv(c.scenario_score)}`}</small>
                  </span>
                  <span className="sc-ba k-num"><span>{scoreText(c.baseline_score)}</span><i aria-hidden="true">→</i><span className={`tx-${levelOf(c.scenario_score ?? 0)}`}>{scoreText(c.scenario_score)}</span></span>
                </div>
              </li>
            ))}
            {worse.length > 3 && <li><div className="k-row static more"><span className="k-rt"><b>{plural(worse.length - 3, 'more risk')} {worse.length - 3 === 1 ? 'gets' : 'get'} worse</b></span></div></li>}
          </ul>
        </div>
      )}

      <div className="k-sec">
        <h3 className="k-h3">Who feels it first</h3>
        {people.length === 0 ? (
          <div className="k-note"><Icon name="info" /><span>No score changes. Nothing you mapped is exposed to this.</span></div>
        ) : (
          <ul className="k-grp k-list" aria-label="Who feels it first">
            {people.slice(0, 3).map((c) => (
              <li key={c.entity_id}>
                <div className="k-row static">
                  <span className="k-rt"><b>{c.entity_name}</b><small>{c.n === 1 ? CATEGORIES[c.category].name : `${c.n} risks change`}</small></span>
                  <span className="sc-ba k-num">
                    {c.baseline_score == null ? <span>new</span> : <span>{scoreText(c.baseline_score)}</span>}
                    <i aria-hidden="true">→</i>
                    <span className={c.delta > 0 ? `tx-${levelOf(c.scenario_score ?? 0)}` : undefined}>{scoreText(c.scenario_score)}</span>
                  </span>
                </div>
              </li>
            ))}
            {people.length > 3 && <li><div className="k-row static more"><span className="k-rt"><b>{plural(people.length - 3, 'more entity', 'more entities')} change</b></span></div></li>}
          </ul>
        )}
      </div>
      <p className="k-small" style={{ padding: '0 4px', margin: 0 }}>As of {ago(result.results!.as_of)}.</p>
    </>
  );
}

/** Every saved what-if, from the panel's clock button (board RM-Scenario-states). */
function SavedPicker({ items, loading, current, onOpen, onNew }: { items: S['ScenarioSummary'][]; loading: boolean; current: string | null; onOpen: () => void; onNew: () => void }) {
  return (
    <>
      <h1 className="k-h2">Your other what-ifs</h1>
      <p className="k-lede">Open one to see its result again. They are shared with everyone in this workspace.</p>
      {loading ? (
        <SkeletonRows n={3} />
      ) : items.length === 0 ? (
        <div className="k-note"><Icon name="info" /><span>Nothing saved yet. Every what-if you run is saved here for the workspace.</span></div>
      ) : (
        <ul className="k-grp k-list" aria-label="Saved what-ifs">
          {items.slice(0, 20).map((s) => (
            <li key={s.id} className={s.id === current ? 'on' : undefined}>
              <button type="button" className={`k-row${s.id === current ? ' on' : ''}`} onClick={() => { onOpen(); navigate(`/scenarios?id=${s.id}`); }}>
                <span className="k-rt"><b>{s.name}</b><small>{s.status === 'failed' ? 'Could not run. Open to try again.' : 'Saved for everyone in this workspace'}</small></span>
                {s.status === 'failed' ? <span className="k-stt warn"><Icon name="warning" size={14} />failed</span> : <span className="k-stt">{ago(s.created_at)}</span>}
                <Icon name="chev" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="k-btn" style={{ alignSelf: 'flex-start' }} onClick={onNew}><Icon name="add" />New what-if</button>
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

/** Tint one country on the base map (uses the style's own `countries` source). */
function CountryShade({ iso }: { iso: string | null }) {
  const { map } = useMap();
  const P = usePalette();
  useEffect(() => {
    if (!map) return;
    const id = 'shock-country';
    try {
      if (!map.getLayer(id)) map.addLayer({ id, type: 'fill', source: 'countries', paint: { 'fill-color': P.high, 'fill-opacity': 0.12 * P.tintK }, filter: ['==', ['get', 'iso'], ''] }, map.getLayer(slotId('tint')) ? slotId('tint') : undefined);
      map.setPaintProperty(id, 'fill-color', P.high);
      map.setPaintProperty(id, 'fill-opacity', 0.12 * P.tintK);
      map.setFilter(id, ['==', ['get', 'iso'], iso ?? '']);
    } catch {
      /* style not ready */
    }
  }, [map, iso, P]);
  useEffect(() => () => {
    try {
      if (map?.getLayer('shock-country')) map.removeLayer('shock-country');
    } catch {
      /* removed */
    }
  }, [map]);
  return null;
}
