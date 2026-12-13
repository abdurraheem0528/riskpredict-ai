// Risk spots: a red pulse (one ring every 2 s) where an open story sits; a still ring under
// reduced motion and in a hidden tab. With `ring`, a still white ring instead: the places an
// answer is about (its `focus`). A story spot can also open its report and highlight nearby routes.
import { useEffect, useRef } from 'react';
import type { Marker } from 'maplibre-gl';
import { useMap } from './MapRoot';
import type { LonLat } from './geo';
import { getFocus, setHovered } from './focus';

export type RiskSpot = { id: string; at: LonLat; entityId?: string };

export function RiskSpots({ spots, ring = false, onPick }: { spots: readonly RiskSpot[]; ring?: boolean; onPick?: (id: string) => void }) {
  const { map, lib } = useMap();
  const recs = useRef(new Map<string, Marker>());
  const pick = useRef(onPick);
  useEffect(() => { pick.current = onPick; }, [onPick]);
  const clickable = !ring && !!onPick;
  useEffect(() => {
    if (!map || !lib) return;
    const live = new Set(spots.map((s) => s.id));
    for (const [id, m] of recs.current) if (!live.has(id)) {
      m.remove();
      recs.current.delete(id);
    }
    for (const s of spots) {
      const old = recs.current.get(s.id);
      if (old) {
        old.setLngLat(s.at);
        continue;
      }
      const root = document.createElement('div');
      root.className = 'mk';
      root.setAttribute('aria-hidden', 'true');
      const el = document.createElement('span');
      el.className = ring ? 'mring' : 'mspot';
      if (clickable) {
        el.classList.add('map-point-pickable');
        const entity = s.entityId;
        if (entity) {
          el.addEventListener('mouseenter', () => setHovered(entity, 'map'));
          el.addEventListener('mouseleave', () => {
            if (getFocus().hovered === entity) setHovered(null, 'map');
          });
        }
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          pick.current?.(s.id);
        });
      }
      el.append(document.createElement('i'), document.createElement('i'));
      root.append(el);
      recs.current.set(s.id, new lib.Marker({ element: root, anchor: 'center', opacityWhenCovered: '0', subpixelPositioning: true }).setLngLat(s.at).addTo(map));
    }
  }, [map, lib, spots, ring, clickable]);
  useEffect(() => {
    const rs = recs.current;
    return () => {
      for (const m of rs.values()) m.remove();
      rs.clear();
    };
  }, []);
  return null;
}
