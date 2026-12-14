// The canvas effects only update when their section is near the viewport.
(() => {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  function animateWhenVisible(target, render, fps) {
    let visible = false,
      last = 0,
      elapsed = 0,
      id = 0;
    function draw(now) {
      id = 0;
      if (!visible || document.hidden) return;
      if (now - last >= 1000 / fps - 1 || !last) {
        if (last) elapsed += Math.min(now - last, 80);
        last = now;
        render(elapsed / 1000);
      }
      if (!reduce.matches) id = requestAnimationFrame(draw);
    }
    const resume = () => {
      cancelAnimationFrame(id);
      last = 0;
      if (visible && !document.hidden) id = requestAnimationFrame(draw);
    };
    new IntersectionObserver(
      ([entry]) => {
        visible = entry.isIntersecting;
        resume();
      },
      { rootMargin: '200px' },
    ).observe(target);
    document.addEventListener('visibilitychange', resume);
    reduce.addEventListener('change', resume);
  }

  // A slowly shifting field of amber, tangerine, and vermilion.
  // Paint the broad colors at low resolution and the fine grain at CSS pixel size.
  function ambient(canvas) {
    const hero = !!canvas.closest('#hero');
    const field = document.createElement('canvas');
    field.width = 150;
    field.height = 92;
    const ctx = canvas.getContext('2d', { alpha: false });
    const soft = field.getContext('2d', { alpha: false });
    const { width: w, height: h } = field;
    const frame = soft.createImageData(w, h),
      pixels = frame.data;
    const grain = document.createElement('canvas');
    grain.width = grain.height = 383;
    const paper = grain.getContext('2d'),
      tile = paper.createImageData(383, 383);
    let state = 6812;
    const rng = () => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 4294967296;
    for (let i = 0; i < tile.data.length; i += 4) {
      const light = rng() > 0.5;
      tile.data[i] = tile.data[i + 1] = tile.data[i + 2] = light ? 255 : 68;
      tile.data[i + 3] = Math.round((rng() + rng()) * (light ? 14 : 20));
    }
    paper.putImageData(tile, 0, 0);
    const noise = ctx.createPattern(grain, 'repeat');
    const colors = [
      [255, 220, 146],
      [255, 191, 85],
      [255, 149, 0],
      [255, 98, 0],
      [234, 61, 0],
      [194, 39, 0],
    ];
    const gradient = new Uint8Array(1024 * 3);
    for (let i = 0; i < 1024; i++) {
      const u = (i * 4.999) / 1023,
        a = Math.floor(u),
        f = u - a;
      for (let j = 0; j < 3; j++) gradient[3 * i + j] = colors[a][j] * (1 - f) + colors[a + 1][j] * f;
    }
    const bell = (x) => Math.exp(-x * x);
    function render(t) {
      const phase = t * 0.24 + (hero ? 0 : 2.6),
        aspect = canvas.width / canvas.height;
      const scale = Math.min(1, aspect / 1.8);
      const cx = 0.38 + 0.16 * Math.sin(phase),
        cy = 0.12 + 0.29 * Math.sin(phase * 0.87 + 0.17);
      const dx = 0.88 + 0.11 * Math.sin(phase * 0.89 - 0.25),
        dy = 0.08 + 0.65 * (0.5 - 0.5 * Math.cos(phase * 1.12));
      const ax = 0.16 + 0.19 * Math.sin(phase * 0.73 + 0.06),
        ay = 0.85 - 0.4 * (1 - Math.cos(phase * 0.93));
      const bx = 0.57 - 0.095 * Math.sin(phase),
        by = 0.89 - 0.09 * Math.sin(phase * 1.25);
      for (let y = 0; y < h; y++) {
        let v = y / (h - 1);
        let warpX = Math.sin(5 * v + phase * 0.8) * 0.045 * scale;
        for (let x = 0; x < w; x++) {
          let u = x / (w - 1);
          const a = u + warpX,
            b = v + 0.074 * Math.sin(6 * u + phase * 1.2);
          const bottom = bell((a - ax) / 0.38) * bell((b - ay) / 0.49);
          const top = bell((a - cx) / 0.235) * bell((b - cy) / 0.51);
          const red = bell((a - dx) / 0.235) * bell((b - dy) / 0.5);
          const orange = bell((a - bx) / 0.225) * bell((b - by) / 0.45);
          const warmth =
            0.39 +
            0.12 * a -
            0.37 * bottom -
            0.29 * top +
            0.46 * red +
            0.24 * orange +
            0.034 * Math.sin(8 * a - 5 * b + phase);
          const phone =
            0.09 +
            0.52 * u +
            0.09 * Math.sin(u * 7 + v * 2 + phase) +
            0.24 * red -
            0.1 * bottom +
            0.22 * orange;
          const c =
            3 * Math.floor(Math.min(1, Math.max(0, warmth * scale + phone * (1 - scale))) * 1023);
          const off = (y * w + x) * 4;
          pixels[off] = gradient[c];
          pixels[off + 1] = gradient[c + 1];
          pixels[off + 2] = gradient[c + 2];
          pixels[off + 3] = 255;
        }
      }
      soft.putImageData(frame, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(field, 0, 0, canvas.width, canvas.height);
      ctx.fillStyle = noise;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    new ResizeObserver(([e]) => {
      canvas.width = Math.max(1, Math.round(e.contentRect.width));
      canvas.height = Math.max(1, Math.floor(e.contentRect.height));
      canvas.style.height = canvas.height + 'px';
      render(0);
    }).observe(canvas.parentElement);
    animateWhenVisible(canvas, render, 30);
  }
  document.querySelectorAll('.mesh canvas').forEach(ambient);

  const canvas = document.querySelector('.planet canvas');
  if (!canvas || !window.createGlobe) return;
  const planet = canvas.parentElement;
  const cities = {
    iad: [40.68, -74.15],
    sfo: [33.75, -118.21],
    cdg: [51.95, 4.1],
    hnd: [30.62, 122.08],
    syd: [-33.97, 151.21],
    gru: [-23.97, -46.3],
    sin: [1.26, 103.83],
    arn: [-29.88, 31.04],
    dub: [-33.04, -71.63],
    bom: [18.95, 72.95],
  };
  const markers = Object.entries(cities).map(([name, location]) => ({
    id: 'cdn-' + name,
    location,
    size: 0.017,
  }));
  const pairs = [
    ['iad', 'cdg'],
    ['sfo', 'hnd'],
    ['cdg', 'sin'],
    ['iad', 'gru'],
    ['hnd', 'syd'],
    ['cdg', 'bom'],
  ];
  const arcs = pairs.map(([a, b], i) => ({
    id: 'cdn-arc-' + (i + 1),
    from: cities[a],
    to: cities[b],
  }));
  const orange = [0.98, 0.51, 0.105];
  const palette = () =>
    document.documentElement.dataset.mode === 'dark'
      ? {
          dark: 1,
          baseColor: [0.95, 0.95, 0.95],
          glowColor: [0.75, 0.75, 0.75],
          mapBrightness: 4.2,
          mapBaseBrightness: 0,
        }
      : {
          dark: 0,
          baseColor: [0.93, 0.93, 0.93],
          glowColor: [0.92, 0.92, 0.92],
          mapBrightness: 1.5,
          mapBaseBrightness: 0,
        };
  let phi = -2.16,
    theta = 0.2,
    down = false,
    lastX = 0,
    lastY = 0,
    speed = 0;
  const width = () => Math.round(planet.clientWidth);
  const globe = window.createGlobe(canvas, {
    width: width(),
    height: width(),
    devicePixelRatio: Math.min(window.devicePixelRatio || 1, 2),
    phi,
    theta,
    scale: 1,
    diffuse: 1.2,
    mapSamples: 16500,
    ...palette(),
    markerColor: orange,
    markerElevation: 0.02,
    markers,
    arcs,
    arcColor: orange,
    arcWidth: 0.45,
    arcHeight: 0.4,
    context: { alpha: true, antialias: true },
  });
  canvas.setAttribute('data-ready', '');
  new ResizeObserver(() => globe.update({ width: width(), height: width() })).observe(planet);
  new MutationObserver(() => globe.update(palette())).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-mode'],
  });
  canvas.addEventListener('pointerdown', (event) => {
    down = true;
    lastX = event.clientX;
    lastY = event.clientY;
    speed = 0;
    canvas.setPointerCapture(event.pointerId);
    canvas.setAttribute('data-dragging', '');
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!down) return;
    speed = (event.clientX - lastX) / Math.max(100, width() * 0.35);
    phi += speed;
    theta = Math.max(
      -1.25,
      Math.min(1.25, theta + (event.clientY - lastY) / Math.max(100, width() * 0.4)),
    );
    lastX = event.clientX;
    lastY = event.clientY;
    globe.update({ phi, theta });
  });
  canvas.addEventListener('lostpointercapture', () => {
    down = false;
    canvas.removeAttribute('data-dragging');
  });
  const placeLabels = (function () {
    // Keep port names legible as the globe turns. Give names priority over route codes.
    const labels = Array.from(planet.querySelectorAll(':scope > div[style*="position-anchor"]'));
    let frame = 0,
      lastPlacement = -1;
    function schedulePlacement() {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const boxes = [],
          edge = planet.getBoundingClientRect();
        const occluded = labels.map((node) => {
          if (parseFloat(getComputedStyle(node).opacity) < 0.1) return false;
          const r = node.getBoundingClientRect();
          if (r.left < 0 || r.right > document.documentElement.clientWidth || r.top < edge.top - 4)
            return true;
          if (
            boxes.some(
              (b) =>
                r.left < b.right + 5 &&
                r.right > b.left - 5 &&
                r.top < b.bottom + 4 &&
                r.bottom > b.top - 4,
            )
          )
            return true;
          boxes.push(r);
          return false;
        });
        labels.forEach((node, i) => {
          const state = occluded[i] ? 'hidden' : '';
          if (node.style.visibility !== state) node.style.visibility = state;
        });
      });
    }
    new ResizeObserver(schedulePlacement).observe(planet);
    document.fonts.ready.then(schedulePlacement);
    canvas.addEventListener('pointermove', () => {
      if (down) schedulePlacement();
    });
    return (seconds) => {
      if (seconds - lastPlacement > 0.07 || seconds === 0) {
        lastPlacement = seconds;
        schedulePlacement();
      }
    };
  })();
  let previous = 0;
  animateWhenVisible(
    planet,
    (seconds) => {
      placeLabels(seconds);
      const dt = seconds - previous;
      previous = seconds;
      if (!down) {
        phi += dt * (0.045 + speed * 42);
        speed *= Math.pow(0.93, dt * 60);
        globe.update({ phi, theta });
      }
    },
    50,
  );
})();
