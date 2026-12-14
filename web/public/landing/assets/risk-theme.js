// Apply the last selected palette before the first paint.
(() => {
  let mode = 'dark';
  try {
    if (localStorage.getItem('riskpredict-mode') === 'light') mode = 'light';
  } catch {
      // The current theme still works when browser storage is unavailable.
    }
  document.documentElement.dataset.mode = mode;
  document.documentElement.style.colorScheme = mode;
})();
