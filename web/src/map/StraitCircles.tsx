// Strait circles (./straits.ts sizes them): a white disc at 0.20 with a 1 px ring at 0.55, its
// ring in the severity colour of the highest open risk at the chokepoint (yellow Medium, orange
// High, red Critical, grey Low), and a red disc with a diagonal bar and "Closed" only in a what-if
// that shuts it. A chip-style label beside it ("Suez · $15.2M/yr"). Hover or tap
// shows a tip with the routes through it and the yearly spend, and tells the screen, which
// draws those routes. HTML markers, like the chokepoints they replace (map.css .mstrait).
import { useEffect, useRef } from 'react';
import type { Map as MlMap, Marker } from 'maplibre-gl';
import { useMap } from './MapRoot';
import type { LonLat } from './geo';
import { LEVELS, type Level } from '../lib/format';
import { safeArea, fits as inOpenMap } from './labels';

export type StraitCircle = {
  id: string;
  name: string;
  at: LonLat;
  /** radius in px */
  r: number;
  /** "$15.2M/yr" or "8 routes" */
  value: string;
  /** the routes through it, for the tip */
  routes: readonly string[];
  /** where a route now goes instead (what-if), for the tip: "Via Cape of Good Hope" */
  via?: string | null;
  /** the highest open risk at the chokepoint, by severity band; null with none */
  level: Level | null;
  /** that risk's score, shown on the chip with its level ("Hormuz · 47 Medium · $0.7M/yr") */
  score?: number | null;
  closed: boolean;
};

type Rec = { m: Marker; el: HTMLSpanElement; chip: HTMLSpanElement; key: string; at: LonLat; r: number };
type Box = [number, number, number, number];
const GAP = 6;
const overlaps = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/**
 * Chips that would land on each other, on a site's name, under a panel or off the map: the
 * bigger circle keeps its chip, a chip that would run off the right (or onto a kept one) tries
 * the left side, else it hides until the map moves. Re-checked after moves; the tip on hover still names every circle.
 */
function placeChips(map: MlMap, recs: Map<string, Rec>) {
  // The open map only: not under the sidebar, top bar, panels or legend (labels.ts safeArea),
  // and clear of the site names already showing, so a chip never sits on a plant's label.
  const area = safeArea(map);
  const host = map.getContainer();
  const at = host.getBoundingClientRect();
  const slabs = [...host.querySelectorAll<HTMLElement>('.msite .slab')];
  for (const el of slabs) el.classList.remove('uchip');
  const names = slabs
    .filter((el) => !el.classList.contains('hid') && el.offsetWidth > 0 && getComputedStyle(el).opacity !== '0')
    .map((el) => {
      const b = el.getBoundingClientRect();
      return { el, box: [b.left - at.left - 4, b.top - at.top - 2, b.right - at.left + 4, b.bottom - at.top + 2] as Box };
    });
  const kept: Box[] = [];
  for (const r of [...recs.values()].sort((a, b) => b.r - a.r)) {
    const root = r.el.parentElement as HTMLElement;
    if (root.style.opacity === '0') continue;
    const p = map.project(r.at);
    const w = r.chip.offsetWidth;
    const right: Box = [p.x + r.r + GAP, p.y - 14, p.x + r.r + GAP + w, p.y + 14];
    const left: Box = [p.x - r.r - GAP - w, p.y - 14, p.x - r.r - GAP, p.y + 14];
    const open = (b: Box) => inOpenMap(area, b) && !kept.some((k) => overlaps(k, b));
    const clear = (b: Box) => open(b) && !names.some((n) => overlaps(n.box, b));
    // A side clear of site names first; failing that, the chip keeps its place and the site
    // names under it hide (the chip names the place that matters there) rather than overlap.
    const box = clear(right) ? right : clear(left) ? left : open(right) ? right : open(left) ? left : null;
    r.chip.classList.toggle('left', box === left);
    r.chip.classList.toggle('hid', !box);
    if (!box) continue;
    kept.push(box);
    for (const n of names) if (overlaps(n.box, box)) n.el.classList.add('uchip');
  }
}

function build(c: StraitCircle, onHover: (id: string | null) => void, onPick: (id: string) => void): HTMLDivElement {
  const root = document.createElement('div');
  root.className = 'mk';
  root.setAttribute('aria-hidden', 'true');
  const el = document.createElement('span');
  el.className = `mstrait${c.level && !c.closed ? ` lv-${c.level}` : ''}${c.closed ? ' closed' : ''}`;
  el.style.setProperty('--r', `${c.r}px`);
  const disc = document.createElement('i');
  disc.className = 'disc';
  el.append(disc);
  if (c.closed) {
    const bar = document.createElement('i');
    bar.className = 'bar';
    el.append(bar);
  }
  const chip = document.createElement('span');
  chip.className = 'schip';
  const risk = c.level && c.score != null ? ` · ${Math.round(c.score)} ${LEVELS[c.level].name}` : '';
  chip.textContent = c.closed ? `${c.name} · Closed` : `${c.name}${risk} · ${c.value}`;
  el.append(chip);
  const tip = document.createElement('span');
  tip.className = 'stip';
  const head = document.createElement('b');
  head.textContent = c.closed ? `${c.name} · Closed` : c.name;
  const val = document.createElement('span');
  val.className = 'sv';
  val.textContent = c.value;
  tip.append(head, val);
  if (c.via) {
    const via = document.createElement('span');
    via.className = 'sv';
    via.textContent = c.via;
    tip.append(via);
  }
  for (const name of c.routes.slice(0, 8)) {
    const row = document.createElement('span');
    row.textContent = name;
    tip.append(row);
  }
  if (c.routes.length > 8) {
    const more = document.createElement('span');
    more.className = 'sv';
    more.textContent = `and ${c.routes.length - 8} more`;
    tip.append(more);
  }
  el.append(tip);
  el.addEventListener('mouseenter', () => onHover(c.id));
  el.addEventListener('mouseleave', () => onHover(null));
  el.addEventListener('click', (e) => {
    e.stopPropagation();
    onPick(c.id);
  });
  root.append(el);
  root.style.zIndex = '1';
  return root;
}

export function StraitCircles({ circles, lit, onHover, onPick }: { circles: readonly StraitCircle[]; lit: string | null; onHover: (id: string | null) => void; onPick: (id: string) => void }) {
  const { map, lib } = useMap();
  const recs = useRef(new Map<string, Rec>());
  const hoverRef = useRef(onHover);
  const pickRef = useRef(onPick);
  useEffect(() => {
    hoverRef.current = onHover;
    pickRef.current = onPick;
  });

  useEffect(() => {
    if (!map || !lib) return;
    const live = new Set(circles.map((c) => c.id));
    for (const [id, r] of recs.current) if (!live.has(id)) {
      r.m.remove();
      recs.current.delete(id);
    }
    for (const c of circles) {
      const key = JSON.stringify([c.name, c.r, c.value, c.routes, c.via, c.level, c.score, c.closed]);
      const old = recs.current.get(c.id);
      if (old && old.key === key) {
        old.m.setLngLat(c.at);
        old.at = c.at;
        continue;
      }
      old?.m.remove();
      const root = build(c, (id) => hoverRef.current(id), (id) => pickRef.current(id));
      const m = new lib.Marker({ element: root, anchor: 'center', opacityWhenCovered: '0', subpixelPositioning: true }).setLngLat(c.at).addTo(map);
      const el = root.firstElementChild as HTMLSpanElement;
      recs.current.set(c.id, { m, el, chip: el.querySelector('.schip') as HTMLSpanElement, key, at: c.at, r: c.r });
    }
    placeChips(map, recs.current);
    // again once fonts and site names have settled, since both change the boxes
    const t = window.setTimeout(() => placeChips(map, recs.current), 400);
    return () => window.clearTimeout(t);
  }, [map, lib, circles]);

  useEffect(() => {
    if (!map) return;
    let last = 0;
    const onMove = () => {
      const now = performance.now();
      if (now - last < 200) return;
      last = now;
      placeChips(map, recs.current);
    };
    const onEnd = () => placeChips(map, recs.current);
    map.on('move', onMove);
    map.on('moveend', onEnd);
    return () => {
      map.off('move', onMove);
      map.off('moveend', onEnd);
    };
  }, [map]);

  useEffect(() => {
    for (const [id, r] of recs.current) {
      r.el.classList.toggle('lit', id === lit);
      r.el.classList.toggle('dim', !!lit && id !== lit);
    }
  }, [lit, circles]);

  useEffect(() => {
    const rs = recs.current;
    return () => {
      for (const r of rs.values()) r.m.remove();
      rs.clear();
    };
  }, []);
  return null;
}
