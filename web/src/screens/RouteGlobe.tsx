import { useEffect, useRef } from 'react';

type Globe = { update(options: { width: number; height: number }): void; destroy(): void };
type GlobeWindow = Window & {
  createGlobe?: (canvas: HTMLCanvasElement, config: Record<string, unknown>) => Globe;
};

// Illustrative port connections. Reuse the same self-hosted renderer as the homepage.
const ports = [[51.95, 4.14], [31.26, 32.3], [18.95, 72.95], [1.26, 103.83],
  [31.23, 121.47], [-29.88, 31.04], [25.01, 55.06], [35.45, 139.65]];
const routes = [[0, 1], [1, 2], [1, 6], [6, 3], [3, 4], [5, 3], [0, 5], [2, 7]];

export function RouteGlobe() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = ref.current;
    if (!host || typeof ResizeObserver === 'undefined') return;
    const api = window as GlobeWindow;
    let globe: Globe | undefined;
    let script: HTMLScriptElement | undefined;
    function draw() {
      if (!host?.clientWidth) return;
      const size = { width: host.clientWidth, height: host.clientWidth };
      if (globe) return globe.update(size);
      if (!api.createGlobe) {
        if (script) return;
        script = document.createElement('script');
        script.src = '/landing/assets/cobe.js';
        script.onload = draw;
        document.head.append(script);
        return;
      }
      const canvas = document.createElement('canvas');
      host.append(canvas);
      try {
        globe = api.createGlobe(canvas, {
          ...size, devicePixelRatio: Math.min(window.devicePixelRatio || 1, 1.5),
          phi: -2.47, theta: 0.34, scale: 1, diffuse: 1.25, dark: 1,
          mapSamples: 26000, mapBrightness: 5, mapBaseBrightness: 0,
          baseColor: [1, 0.83, 0.58], glowColor: [1, 0.57, 0.18],
          markers: ports.map((location, i) => ({ id: 'port-' + i, location, size: 0.018 })),
          arcs: routes.map(([a, b], i) => ({ id: 'route-' + i, from: ports[a], to: ports[b] })),
          markerColor: [1, 1, 1], markerElevation: 0.02,
          arcColor: [1, 0.43, 0.04], arcWidth: 0.55, arcHeight: 0.35,
          context: { alpha: true, antialias: true },
        });
        if (canvas.parentElement !== host) host.classList.add('rendered');
      } catch {
        host.replaceChildren();
      }
    }
    const observer = new ResizeObserver(draw);
    observer.observe(host);
    return () => {
      observer.disconnect();
      if (script) { script.onload = null; script.remove(); }
      globe?.destroy();
      host.replaceChildren();
      host.classList.remove('rendered');
    };
  }, []);
  return <div aria-hidden="true" className="ap-globe" ref={ref} />;
}
