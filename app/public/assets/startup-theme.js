// Run before the startup styles and the workspace module are loaded.
(() => {
  let preference;
  try { preference = localStorage.getItem('gamesparker-theme'); } catch { /* Storage can be unavailable in embedded previews. */ }
  const light = preference === 'light' || (preference === 'system' && matchMedia('(prefers-color-scheme: light)').matches);
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
})();
