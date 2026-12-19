// The map home's own marks around the map (board RM-Home): the note at the top left with what is
// on the map, the legend at the bottom left, and the Globe/Flat and zoom capsules beside the
// RiskPredict AI panel. Every figure comes from the API; a figure the API lacks is left out.
import { useFeedHealth } from '../../api/queries';
import { feedSummary } from '../../lib/feeds';
import { fmtInt } from '../../lib/format';
import { Link } from '../../lib/router';
import { useMap, WORLD } from '../../map/MapRoot';
import { fitTo, sheetPadding } from '../../map/camera';
import { setProjection, useProjection } from '../../map/projection';
import { Icon } from '../../ui/Icon';
import './home.css';

type Spend = { amount: number; currency: string } | null;

function money({ amount, currency }: NonNullable<Spend>) {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1 }).format(amount);
  } catch {
    return `${new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(amount)} ${currency}`;
  }
}

/** One spend figure only when every supplier with a spend uses the same currency. */
export function totalSpend(rows: readonly { spend: number | null; currency: string | null }[]): Spend {
  const priced = rows.filter((r) => r.spend != null && r.currency);
  if (!priced.length) return null;
  const currency = priced[0].currency!;
  if (priced.some((r) => r.currency !== currency)) return null;
  return { amount: priced.reduce((t, r) => t + r.spend!, 0), currency };
}

export function MapNote({ suppliers, spend, open }: { suppliers: number; spend: Spend; open: number | null }) {
  const parts = [
    suppliers ? `${fmtInt(suppliers)} ${suppliers === 1 ? 'supplier' : 'suppliers'}` : null,
    spend ? `${money(spend)} a year` : null,
    open != null ? `${fmtInt(open)} open ${open === 1 ? 'risk' : 'risks'}` : null,
  ].filter(Boolean);
  if (!parts.length) return null;
  return <p className="mnote">{parts.join(' · ')}</p>;
}

/** Score scale, the map's marks, and the global feeds (board RM-Home .leg). */
export function HomeLegend() {
  const health = useFeedHealth();
  const f = feedSummary(health.data);
  const late = f.down.length ? f.downText[0].split(':')[0] : null;
  return (
    <section className="leg" aria-label="Legend">
      <p className="lgh">Score out of 100</p>
      <span className="lgbar" aria-hidden="true"><i className="low" /><i className="med" /><i className="high" /><i className="crit" /></span>
      <span className="lgtk tnum" aria-hidden="true"><span>0</span><span>40</span><span>60</span><span>80</span><span>100</span></span>
      <ul className="lgk">
        <li><i className="sw lane" aria-hidden="true" />Sea lane</li>
        <li><i className="sw choke" aria-hidden="true" />Chokepoint</li>
        <li><i className="sw sup" aria-hidden="true" />Supplier</li>
        <li><i className="sw risk" aria-hidden="true" />Open risk</li>
      </ul>
      {health.isSuccess && (
        <p className="lgf">
          {!f.total ? 'Global signals: no feeds have run yet.' : `Global signals: ${f.live} of ${f.total} feeds reporting.`}
          {late && ` ${late} is late.`}{' '}
          <Link to="/connect?panel=feeds">Data feeds</Link>
        </p>
      )}
    </section>
  );
}

/** Globe/Flat, then zoom out, zoom in and fit, as two capsules left of the panel. */
export function HomeControls({ panel }: { panel: number }) {
  const { map } = useMap();
  const proj = useProjection();
  if (!map) return null;
  return (
    <div className="hctl" aria-label="Map controls" role="group">
      <div className="cap seg" role="group" aria-label="Projection">
        <button type="button" aria-pressed={proj === 'globe'} onClick={() => setProjection('globe')}>Globe</button>
        <button type="button" aria-pressed={proj === 'flat'} onClick={() => setProjection('flat')}>Flat</button>
      </div>
      <div className="cap">
        <button type="button" className="ic" aria-label="Zoom out" title="Zoom out" onClick={() => map.zoomOut()}><Icon name="minus" size={18} stroke={1.75} /></button>
        <button type="button" className="ic" aria-label="Zoom in" title="Zoom in" onClick={() => map.zoomIn()}><Icon name="add" size={18} stroke={1.75} /></button>
        <i className="cvr" aria-hidden="true" />
        <button type="button" className="ic" aria-label="Fit everything" title="Fit everything" onClick={() => fitTo(map, WORLD, sheetPadding('right', panel), 3)}><Icon name="fit" size={18} /></button>
      </div>
    </div>
  );
}
