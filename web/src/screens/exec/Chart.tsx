// The limit chart (DESIGN.md's signature): the score against the High (60) and Critical (80)
// limits, the day it crossed one, today, and the forecast with its 80% and 95% bands. Any
// length of past and future; the words say what the lines show.
import { scoreText } from '../../lib/format';
import { CRITICAL, DAY, HIGH, crossedAgo, longDate, shortDate, type Band } from './overview';
import { SEV } from './parts';

const W = 1000, H = 360, PL = 6, PR = 96, PT = 14, PB = 30;

/** A span of days in words: "5 days", "month", "3 months", "year". */
export function spanWords(n: number): string {
  if (n >= 330) return 'year';
  if (n >= 45) return `${Math.round(n / 30)} months`;
  if (n >= 25) return 'month';
  return n === 1 ? '1 day' : `${n} days`;
}

export function chartLabel(past: readonly number[], future: readonly Band[], score: number, now: Date): string {
  const end = future[future.length - 1];
  const limit = score >= CRITICAL ? CRITICAL : score >= HIGH ? HIGH : null;
  const ago = limit == null ? null : crossedAgo(past, limit);
  const ahead = `the next ${spanWords(future.length - 1)}`;
  const forecastText = `The forecast is ${scoreText(end.mid)} by ${longDate(new Date(now.getTime() + (future.length - 1) * DAY))}, likely between ${scoreText(end.lo80)} and ${scoreText(end.hi80)}, and between ${scoreText(end.lo95)} and ${scoreText(end.hi95)} at 95% confidence.`;
  if (past.length < 2) return `Risk score today and the forecast for ${ahead}. Today it is ${scoreText(score)}. ${forecastText}`;
  return `Risk score over the last ${spanWords(past.length - 1)} and ${ahead}. It went from ${scoreText(past[0])} to ${scoreText(score)}` +
    (limit != null && ago != null && ago > 0 ? ` and crossed the ${limit === CRITICAL ? 'Critical' : 'High'} limit of ${limit} on ${longDate(new Date(now.getTime() - ago * DAY))}` : '') +
    `. ${forecastText}`;
}

export function Chart({ past, future, score, now }: { past: readonly number[]; future: readonly Band[]; score: number; now: Date }) {
  const lo = Math.min(40, Math.floor(Math.min(score, ...past, ...future.map((f) => f.lo95)) / 10) * 10);
  const hi = Math.max(90, Math.min(100, Math.ceil(Math.max(score, ...past, ...future.map((f) => f.hi95)) / 10) * 10));
  const today = Math.max(0, past.length - 1);
  const n = Math.max(1, today + future.length - 1);
  const X = (i: number) => PL + (i * (W - PL - PR)) / n;
  const Y = (v: number) => PT + ((hi - v) / (hi - lo)) * (H - PT - PB);
  const x0 = X(today);
  const xe = X(n);
  const pathOf = (vals: readonly number[], from = 0) => !vals.length ? '' : 'M' + vals.map((v, i) => `${X(from + i).toFixed(1)} ${Y(v).toFixed(1)}`).join('L');
  const band = (top: (b: Band) => number, bot: (b: Band) => number) =>
    'M' + future.map((b, j) => `${X(today + j).toFixed(1)} ${Y(top(b)).toFixed(1)}`).join('L') + 'L' +
    [...future].reverse().map((b, j) => `${X(n - j).toFixed(1)} ${Y(bot(b)).toFixed(1)}`).join('L') + 'Z';
  const end = future[future.length - 1];
  const limit = score >= CRITICAL ? CRITICAL : score >= HIGH ? HIGH : null;
  const ago = limit == null ? null : crossedAgo(past, limit);
  const ci = ago != null && ago > 0 ? today - ago : null;
  const limitColor = limit === CRITICAL ? SEV.crit.color : SEV.high.color;
  const pct = (x: number, y: number) => ({ left: `${(x / W) * 100}%`, top: `${(y / H) * 100}%` });
  const todayPoint = pct(x0, Y(score));
  const grid: number[] = [];
  for (let g = lo; g <= hi; g += 10) if (g !== HIGH && g !== CRITICAL) grid.push(g);
  // six even steps, with today always on a tick
  const even = Array.from({ length: 7 }, (_, k) => Math.round((k * n) / 6));
  const near = even.reduce((a, b) => (Math.abs(b - today) < Math.abs(a - today) ? b : a));
  const ticks = [...new Set(even.map((t) => (t === near ? today : t)))];
  const dateAt = (t: number) => new Date(now.getTime() + (t - today) * DAY);
  return <div className="chart">
    <svg className="plot" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={chartLabel(past, future, score, now)}>
      {grid.map((g) => <line key={g} x1={PL} x2={W - PR} y1={Y(g)} y2={Y(g)} stroke="rgba(84,84,88,.55)" strokeWidth="1" vectorEffect="non-scaling-stroke" />)}
      {([[HIGH, SEV.high.color], [CRITICAL, SEV.crit.color]] as const).map(([g, c]) =>
        <line key={g} x1={PL} x2={W - PR} y1={Y(g)} y2={Y(g)} stroke={c} strokeOpacity=".6" strokeDasharray="3 4" strokeWidth="1" vectorEffect="non-scaling-stroke" />)}
      <rect x={x0} y={PT} width={W - PR - x0} height={H - PT - PB} fill="rgba(235,235,245,.03)" />
      <path d={band((b) => b.hi95, (b) => b.lo95)} fill="rgba(235,235,245,.06)" stroke="rgba(235,235,245,.35)" strokeWidth="1" strokeDasharray="2 3" vectorEffect="non-scaling-stroke" />
      <path d={band((b) => b.hi80, (b) => b.lo80)} fill="rgba(235,235,245,.10)" />
      {past.length > 1 && <path d={pathOf(past)} fill="none" stroke="#fff" strokeWidth="2.25" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />}
      <path d={pathOf(future.map((f) => f.mid), today)} fill="none" stroke="#fff" strokeWidth="2.25" strokeDasharray="2 5" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
    <div aria-hidden="true">
      {grid.map((g) => <span key={g} className="yl" style={pct(W - PR, Y(g))}>{g}</span>)}
      <span className="yl th" style={{ ...pct(W - PR, Y(HIGH)), color: SEV.high.color }}>{HIGH}<small>High</small></span>
      <span className="yl th" style={{ ...pct(W - PR, Y(CRITICAL)), color: SEV.crit.color }}>{CRITICAL}<small>Critical</small></span>
      {ticks.map((t) => <span key={t} className={'hxl' + (t === 0 ? ' x0' : '') + (t === n ? ' xe' : '') + (t !== 0 && t !== today && t !== n ? ' xm' : '')}
        style={pct(X(t), H - PB)}>{t === today ? 'Today' : shortDate(dateAt(t))}</span>)}
      {ci != null && limit != null && <>
        <span className="cx" style={{ ...pct(X(ci), PT), height: `${((Y(limit) - PT) / H) * 100}%`, borderColor: limitColor }} />
        <span className="cxl" style={{ ...pct(X(ci), PT), color: limitColor }}>Crossed {limit === CRITICAL ? 'Critical' : 'High'}, {shortDate(dateAt(ci))}</span>
      </>}
      <span className="pt now" style={todayPoint} />
      <span className="pt fut" style={pct(xe, Y(end.mid))} />
      <span className="an a1" style={{ top: todayPoint.top, minWidth: `calc(${todayPoint.left} - 12px)` }}><b>{scoreText(score)}</b> today</span>
      <span className="an a2" style={pct(xe, Y(end.mid))}><b>{scoreText(end.mid)}</b> forecast</span>
      <span className="an a3" style={pct(x0 + 8, PT)}>Forecast</span>
    </div>
  </div>;
}

export function ChartKey() {
  return <div className="key"><span><i className="k1" />Actual</span><span><i className="k2" />Forecast</span><span><i className="k3" />Likely range, 80% confidence</span><span><i className="k4" />95% confidence</span></div>;
}
