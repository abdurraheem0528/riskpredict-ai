const FEEDS = {
  exposure: {
    title: 'Supplier Exposure',
    code: 'workspace.index',
    metric: { '24h': '31', '7d': '31', '30d': '48', '90d': '94', '12m': '312' },
    unit: 'open stories',
    delta: '↗ 4.2%',
    signal: 'engine.score',
    received: '2m ago',
    scope: 'All 9 categories',
    match: 'score >= 20.0',
    impacts: ['Formosa Microcircuits', 'Hanbit Display', 'Atlas Rotterdam'],
    bars: [[42, 68], [58, 52], [44, 71], [62, 48], [76, 65], [64, 79], [72, 60], [54, 42]],
  },
  taiwan: {
    title: 'Taiwan Sanctions',
    code: 'taiwan.sanctions',
    metric: { '24h': '2,140', '7d': '14,820', '30d': '61,490', '90d': '184,210', '12m': '642,900' },
    unit: 'signals',
    delta: '↗ 7.6%',
    signal: 'sanctions.tw',
    received: '5m ago',
    scope: 'HS 8542',
    match: 'entity = formosa.micro',
    impacts: ['Formosa Microcircuits', 'Kaohsiung → Rotterdam', 'Microcontroller BOM'],
    bars: [[48, 76], [72, 82], [90, 84], [46, 52], [78, 48], [72, 50], [92, 86], [70, 44]],
  },
  bab: {
    title: 'Bab el-Mandeb',
    code: 'chokepoint.redsea',
    metric: { '24h': '3,410', '7d': '22,940', '30d': '98,120', '90d': '274,500', '12m': '918,400' },
    unit: 'signals',
    delta: '↗ 14.3%',
    signal: 'ais.chokepoint',
    received: '1m ago',
    scope: '8 EU routes',
    match: 'strait = bab_el_mandeb',
    impacts: ['Hanbit → Rotterdam', 'Penang → Hamburg', 'Busan → Antwerp'],
    bars: [[66, 58], [78, 86], [90, 72], [68, 82], [94, 88], [80, 64], [92, 84], [76, 62]],
  },
  cyber: {
    title: 'Cyber Advisories',
    code: 'kev.vendor_cve',
    metric: { '24h': '640', '7d': '4,390', '30d': '19,200', '90d': '54,100', '12m': '210,800' },
    unit: 'advisories',
    delta: '↗ 3.1%',
    signal: 'cisa.kev',
    received: '18m ago',
    scope: 'Tier 1 software',
    match: 'severity = critical',
    impacts: ['ERP Gateway', 'EDI Logistics Portal', 'Supplier SSO'],
    bars: [[32, 44], [52, 38], [64, 58], [40, 52], [58, 46], [70, 62], [48, 54], [42, 36]],
  },
  trade: {
    title: 'Trade Policy',
    code: 'tariffs.eu_us',
    metric: { '24h': '1,180', '7d': '8,640', '30d': '34,900', '90d': '112,300', '12m': '408,500' },
    unit: 'notices',
    delta: '↗ 5.4%',
    signal: 'wto.tariff',
    received: '12m ago',
    scope: 'NL & TWN customs',
    match: 'country IN (NLD, TWN)',
    impacts: ['Eindhoven Assembly', 'Rotterdam Hub', 'Customs Duty Tier'],
    bars: [[54, 48], [62, 70], [48, 58], [78, 66], [64, 72], [72, 60], [66, 76], [58, 50]],
  },
};

const TF_SCALE = { '24h': 0.85, '7d': 1.0, '30d': 0.92, '90d': 1.05, '12m': 0.96 };

let currentFeed = 'taiwan';
let currentTf = '7d';

const chartBars = document.getElementById('chartBars');
const mainTitle = document.getElementById('mainTitle');
const mainEventCode = document.getElementById('mainEventCode');
const mainMetric = document.getElementById('mainMetric');
const mainUnit = document.getElementById('mainUnit');
const mainDelta = document.getElementById('mainDelta');
const inspTitle = document.getElementById('inspTitle');
const inspSignal = document.getElementById('inspSignal');
const inspReceived = document.getElementById('inspReceived');
const inspScope = document.getElementById('inspScope');
const inspMatch = document.getElementById('inspMatch');
const inspImpacts = document.getElementById('inspImpacts');

function render(animateBars = false) {
  const f = FEEDS[currentFeed];
  const scale = TF_SCALE[currentTf];

  if (mainTitle) mainTitle.textContent = f.title;
  if (mainEventCode) mainEventCode.textContent = f.code;
  if (mainMetric) mainMetric.textContent = f.metric[currentTf];
  if (mainUnit) mainUnit.textContent = f.unit;
  if (mainDelta) mainDelta.textContent = f.delta;

  if (inspTitle) inspTitle.textContent = f.title;
  if (inspSignal) inspSignal.textContent = f.signal;
  if (inspReceived) inspReceived.textContent = f.received;
  if (inspScope) inspScope.textContent = f.scope;
  if (inspMatch) inspMatch.textContent = f.match;
  if (inspImpacts) {
    inspImpacts.innerHTML = f.impacts
      .map((item) => `<li><span>◇</span>${item}</li>`)
      .join('');
  }

  if (chartBars) {
    chartBars.innerHTML = f.bars
      .map(([blue, slate]) => {
        const bH = Math.min(96, Math.round(blue * scale));
        const sH = Math.min(96, Math.round(slate * scale));
        return `<div class="bar-pair"><div class="bar-fill primary" style="height:${bH}%"></div><div class="bar-fill secondary" style="height:${sH}%"></div></div>`;
      })
      .join('');

    if (animateBars && typeof gsap !== 'undefined') {
      gsap.from('#chartBars .bar-fill', {
        scaleY: 0,
        duration: 0.55,
        stagger: 0.02,
        ease: 'power3.out',
      });
    }
  }
}

document.querySelectorAll('.feed-item').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.feed-item').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    currentFeed = btn.dataset.key;
    render(true);
  });
});

document.querySelectorAll('.tf-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tf-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    currentTf = btn.dataset.tf;
    render(true);
  });
});

const feedSearch = document.getElementById('feedSearch');
if (feedSearch) {
  feedSearch.addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    document.querySelectorAll('.feed-item').forEach((btn) => {
      btn.style.display = btn.textContent.toLowerCase().includes(q) ? '' : 'none';
    });
  });
}

const copyBtn = document.getElementById('copyBtn');
if (copyBtn) {
  copyBtn.addEventListener('click', () => {
    const code = FEEDS[currentFeed]?.code || '';
    if (navigator.clipboard && code) navigator.clipboard.writeText(code).catch(() => {});
    copyBtn.classList.add('copied');
    setTimeout(() => copyBtn.classList.remove('copied'), 900);
  });
}

// Interactive integrations hub tiles
const intTiles = document.querySelectorAll('.int-tile');
const intLog = document.getElementById('intLog');
intTiles.forEach((tile) => {
  tile.addEventListener('click', () => {
    intTiles.forEach((t) => t.classList.remove('active'));
    tile.classList.add('active');
    if (intLog && tile.dataset.log) {
      intLog.textContent = tile.dataset.log;
      if (typeof gsap !== 'undefined') {
        gsap.fromTo(intLog, { opacity: 0.35, y: 3 }, { opacity: 1, y: 0, duration: 0.28, ease: 'power2.out' });
      }
    }
  });
});

render(false);

// GSAP 3 + ScrollTrigger Motion Choreography
if (typeof gsap !== 'undefined') {
  if (typeof ScrollTrigger !== 'undefined') {
    gsap.registerPlugin(ScrollTrigger);
  }

  const mm = gsap.matchMedia();
  mm.add('(prefers-reduced-motion: no-preference)', () => {
    // 1. Hero entrance timeline
    const heroTl = gsap.timeline({ defaults: { ease: 'power3.out' } });
    heroTl
      .from('.site-header', { y: -12, opacity: 0, duration: 0.6 })
      .from('.hero-stagger', { y: 20, opacity: 0, duration: 0.75, stagger: 0.1 }, '-=0.35')
      .from('#heroPanelCenter', { y: 30, scale: 0.985, opacity: 0, duration: 0.85 }, '-=0.45')
      .from('#heroPanelLeft', { x: 26, y: 18, opacity: 0, duration: 0.85 }, '-=0.65')
      .from('#heroPanelRight', { x: -24, y: 20, opacity: 0, duration: 0.85 }, '-=0.72')
      .from('#chartBars .bar-fill', { scaleY: 0, duration: 0.7, stagger: 0.025, ease: 'power3.out' }, '-=0.55');

    // 2. Subtle desktop scroll parallax on overlapping hero panels
    if (typeof ScrollTrigger !== 'undefined' && window.innerWidth >= 1024) {
      gsap.to('#heroPanelLeft', {
        y: 26,
        ease: 'none',
        scrollTrigger: {
          trigger: '.showcase-wrap',
          start: 'top 70%',
          end: 'bottom top',
          scrub: true,
        },
      });
      gsap.to('#heroPanelRight', {
        y: -28,
        ease: 'none',
        scrollTrigger: {
          trigger: '.showcase-wrap',
          start: 'top 70%',
          end: 'bottom top',
          scrub: true,
        },
      });
    }

    // 3. Scroll-triggered section headings, prefooter & footer
    if (typeof ScrollTrigger !== 'undefined') {
      gsap.utils.toArray('.gsap-fade').forEach((el) => {
        gsap.from(el, {
          y: 22,
          opacity: 0,
          duration: 0.8,
          ease: 'power3.out',
          scrollTrigger: {
            trigger: el,
            start: 'top 86%',
            once: true,
          },
        });
      });

      // 4. Staggered 3D studio feature cards
      gsap.from('.gsap-card', {
        y: 28,
        scale: 0.975,
        opacity: 0,
        duration: 0.85,
        stagger: 0.12,
        ease: 'power3.out',
        scrollTrigger: {
          trigger: '.features-grid',
          start: 'top 84%',
          once: true,
        },
      });

      // 5. Integrations studio banner + staggered connector tiles
      gsap.from('.gsap-banner', {
        y: 26,
        scale: 0.98,
        opacity: 0,
        duration: 0.85,
        ease: 'power3.out',
        scrollTrigger: {
          trigger: '.gsap-banner',
          start: 'top 84%',
          once: true,
        },
      });

      gsap.from('.int-tile', {
        y: 14,
        opacity: 0,
        duration: 0.55,
        stagger: 0.055,
        ease: 'power2.out',
        scrollTrigger: {
          trigger: '#integrationsGrid',
          start: 'top 85%',
          once: true,
        },
      });
    }
  });
}
