const { readFileSync, writeFileSync } = require('node:fs');
const { setTimeout: wait } = require('node:timers/promises');
const { localWorkspaceUrl } = require('./workspace-service.cjs');

const themePreferences = ['light', 'dark', 'system'];
const legacyThemeUrl = new URL('/__desktop-startup-theme', localWorkspaceUrl).href;

async function readLegacyTheme(contents) {
  // Older desktop versions saved appearance only in this origin's browser storage.
  const { protocol } = contents.session;
  protocol.handle('https', request => request.url === legacyThemeUrl && request.method === 'GET'
    ? new Response('<!doctype html>', {
      headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': "default-src 'none'", 'Cache-Control': 'no-store' },
    })
    : new Response(null, { status: 404 }));
  const lifetime = new AbortController();
  try {
    const read = async () => {
      await contents.loadURL(legacyThemeUrl);
      if (contents.getURL() === legacyThemeUrl) return contents.executeJavaScript("localStorage.getItem('gamesparker-theme')");
    };
    return await Promise.race([read(), wait(2000, undefined, { signal: lifetime.signal })]);
  } finally {
    lifetime.abort();
    protocol.unhandle('https');
  }
}

function desktopTheme(filename) {
  let saved;
  try { saved = readFileSync(filename, 'utf8').trim(); } catch { /* Use the workspace preference on first launch. */ }
  function save(preference) {
    if (saved === preference) return;
    try {
      writeFileSync(filename, preference);
      saved = preference;
    } catch (error) { console.warn('Could not save desktop appearance:', error.message); }
  }
  return {
    preference: themePreferences.includes(saved) ? saved : 'dark',
    async restoreLegacy(contents) {
      if (themePreferences.includes(saved)) return;
      const previous = await readLegacyTheme(contents).catch(() => undefined);
      if (themePreferences.includes(previous)) return previous;
    },
    update(preference) {
      if (!themePreferences.includes(preference)) return false;
      save(preference);
      return true;
    },
  };
}

module.exports = { desktopTheme };
