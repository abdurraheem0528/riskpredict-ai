// A dashboard: tiles with today's data. "Edit" shows each tile's handles; every change is one version, as in any document.
import { useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { errorText } from '../../../api/errors';
import { Link } from '../../../lib/router';
import { Chev, SEV, SevGlyph } from '../../exec/parts';
import type { DocDetail, Screen, Tile, useDocumentEdits } from '../api';
import { Grid, LEVEL } from './HeatMap';
import { Btn, Choose, IconBtn, MenuButton, Sym } from './kit';
import { shortDate } from './words';
import './live.css';

const SIZES = [{ value: 'small', label: 'Small' }, { value: 'wide', label: 'Wide' }, { value: 'tall', label: 'Tall' }] as const;

export function Dashboard({ screen, d, edits }: { screen: Screen; d?: DocDetail; edits?: ReturnType<typeof useDocumentEdits> }) {
  const area = useRef<HTMLDivElement>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const tiles = screen.tiles ?? [];
  const run = (...changes: Parameters<NonNullable<typeof edits>['change']['mutate']>[0]) => edits?.change.mutate(changes);
  const failed = edits?.change.error ?? edits?.restore.error;
  const said = failed ? errorText(failed) : edits?.change.data?.not_done.join(' ');
  return (
    <div className={edits ? 'lv-board arranging' : 'lv-board'} ref={area}>
      <div className="lv-bar">
        {edits && d ? <>
          <MenuButton label="Add a tile" className="btn ak-btn" disabled={!d.add.length}
            items={d.add.filter((a) => a.type !== 'text').map((a) => ({ label: a.name, run: () => run({ do: 'add', add: a.type }) }))}><Sym name="plus" size={16} pen={1.9} />Add a tile</MenuButton>
          <Btn disabled={d.versions.length < 2 || edits.restore.isPending} onClick={() => edits.restore.mutate(null)}>Undo</Btn>
          <p className="lv-say" role="status">{said}</p>
        </> : document.fullscreenEnabled && <Btn onClick={() => void area.current?.requestFullscreen()}>Full screen</Btn>}
      </div>
      {!tiles.length && <p className="lv-none">There are no tiles. Choose Edit to add one.</p>}
      <ol className="lv-tiles">
        {tiles.map((t, at) => (
          <li key={t.id} className={`lv-tile ${t.size}${t.form === 'map' ? ' map' : ''}${dragged === t.id ? ' held' : ''}`} draggable={!!edits}
            onDragStart={(e) => { setDragged(t.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', t.id); }}
            onDragEnd={() => setDragged(null)} onDragOver={(e) => { if (dragged) e.preventDefault(); }}
            onDrop={(e) => { e.preventDefault(); if (dragged && dragged !== t.id) run({ do: 'move', part: dragged, to: at + 1 }); setDragged(null); }}>
            <h3>{edits ? t.name : <Link to={t.to}>{t.name}<Chev size={12} /></Link>}</h3>
            {edits && (
              <div className="lv-tools" role="group" aria-label={`Change ${t.name}`}>
                <IconBtn name="down" className="lv-flip" size={16} label={`Move ${t.name} earlier`} disabled={at === 0} onClick={() => run({ do: 'move', part: t.id, to: at })} />
                <IconBtn name="down" size={16} label={`Move ${t.name} later`} disabled={at === tiles.length - 1} onClick={() => run({ do: 'move', part: t.id, to: at + 2 })} />
                <Choose label={`Size of ${t.name}`} value={t.size} options={[...SIZES]} onChange={(size) => run({ do: 'size', part: t.id, size })} />
                <IconBtn name="close" size={16} label={`Remove ${t.name}`} onClick={() => run({ do: 'remove', part: t.id })} />
              </div>
            )}
            {t.empty ? <p className="lv-why">{t.empty}</p> : <Inside t={t} screen={screen} />}
          </li>
        ))}
      </ol>
    </div>
  );
}

function Inside({ t, screen }: { t: Tile; screen: Screen }) {
  switch (t.form) {
    case 'figure': return <Figure t={t} />;
    case 'line': return <Line t={t} />;
    case 'bars': return <Bars t={t} />;
    case 'list': return <List t={t} />;
    case 'map': return <Grid rows={screen.heatmap?.risks ?? []} />;
  }
}

const Figure = ({ t }: { t: Tile }) => (
  <div className="lv-fig">
    <p className="lv-big">{t.level && <SevGlyph level={LEVEL[t.level]} size={22} />}{t.value}{t.level && <small>{SEV[LEVEL[t.level]].word}</small>}</p>
    <p>{t.sub}</p>
    {t.levels && <p className="lv-levels">{t.levels.map((x) => <span key={x.level}><SevGlyph level={LEVEL[x.level]} size={13} /><span className="vh">{SEV[LEVEL[x.level]].word} </span>{x.n}</span>)}</p>}
    {t.was && <p className="lv-was">{t.was}</p>}
  </div>
);

function Bars({ t }: { t: Tile }) {
  const most = Math.max(1, ...(t.bars ?? []).map((b) => b.value));
  return (
    <div className="lv-bars">
      {t.sub && <p className="lv-was">{t.sub}</p>}
      <ul>{t.bars?.map((b) => (
        <li key={b.label}><span className="lv-lab">{b.label}</span><span className="lv-num">{b.text}</span>
          <span className="lv-track" aria-hidden="true"><i style={{ width: `${(b.value / most) * 100}%`, ...(b.level ? { background: SEV[LEVEL[b.level]].color } : {}) }} /></span></li>
      ))}</ul>
    </div>
  );
}

const List = ({ t }: { t: Tile }) => (
  <ul className="lv-list">{t.rows?.map((r, i) => (
    <li key={`${r.title}-${i}`}><Link className="lv-row" to={r.to}>
      {r.level && <SevGlyph level={LEVEL[r.level]} size={16} />}
      <span className="lv-w"><b>{r.title}</b>{r.sub && <small>{r.sub}</small>}</span><span className="lv-v"><b>{r.value}</b></span>
    </Link></li>
  ))}</ul>
);

/** The highest open score each day, out of 100. Pointing at it reads one day; the last one is always written. */
function Line({ t }: { t: Tile }) {
  const points = t.points ?? [];
  const [at, setAt] = useState<number | null>(null);
  const top = Math.max(20, Math.ceil(Math.max(...points.map((p) => p.value)) / 20) * 20);
  const x = (i: number) => (i / Math.max(1, points.length - 1)) * 100;
  const y = (v: number) => 100 - (v / top) * 100;
  const now = points[at ?? points.length - 1];
  const point = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    setAt(Math.max(0, Math.min(points.length - 1, Math.round(((e.clientX - box.left) / box.width) * (points.length - 1)))));
  };
  return (
    <div className="lv-line">
      <p className="lv-was">{t.sub}</p>
      <p className="lv-read" aria-hidden="true"><b>{now.value}</b> {shortDate(now.day)}</p>
      <div className="lv-plot" onPointerMove={point} onPointerLeave={() => setAt(null)} role="img"
        aria-label={`${points[0].value} on ${shortDate(points[0].day)}, ${points[points.length - 1].value} on ${shortDate(points[points.length - 1].day)}`}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {[0, 0.5, 1].map((g) => <path key={g} d={`M0 ${g * 100}H100`} className="g" />)}
          <path d={points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(2)} ${y(p.value).toFixed(2)}`).join('')} className="l" />
        </svg>
        <i className="lv-dot" style={{ left: `${x(at ?? points.length - 1)}%`, top: `${y(now.value)}%` } as CSSProperties} />
        <span className="lv-top" aria-hidden="true">{top}</span>
      </div>
      <p className="lv-ends" aria-hidden="true"><span>{shortDate(points[0].day)}</span><span>{shortDate(points[points.length - 1].day)}</span></p>
    </div>
  );
}
