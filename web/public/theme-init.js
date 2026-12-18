// The signed-in app is dark only (DESIGN.md, "The Quiet Instrument"): set the dark theme before
// first paint, so nothing flashes light. A classic blocking script (the Content-Security-Policy
// allows no inline script); it mirrors src/lib/theme.ts.
/* global document */
(function () {
  document.documentElement.setAttribute('data-theme', 'dark');
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', '#111214');
})();
