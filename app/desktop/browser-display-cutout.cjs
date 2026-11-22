const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const styles = readFileSync(join(__dirname, 'browser-display-cutout.css'), 'utf8');
const shapes = new Set(['notch', 'island', 'compact-island', 'punch-hole', 'triple-hole', 'waterdrop']);

function displayCutout(value) {
  if (!value || !shapes.has(value.shape) || !['top', 'left'].includes(value.edge) ||
      !Number.isFinite(value.position) || value.position < 0 || value.position > 1) return;
  return { shape: value.shape, edge: value.edge, position: value.position };
}

// The native page paints above the workspace renderer. Keep the mask inside the guest's isolated world.
function mountDisplayCutout(cutout, styles) {
  let layer = globalThis.gameSparkerDisplayCutout;
  if (!cutout) {
    layer?.host.remove();
    delete globalThis.gameSparkerDisplayCutout;
    return;
  }
  if (!layer?.host.isConnected) {
    const host = document.createElement('gamesparker-display-cutout');
    host.setAttribute('aria-hidden', 'true');
    host.inert = true;
    host.popover = 'manual';
    host.style.cssText = 'all:initial!important;display:block!important;position:fixed!important;inset:0!important;pointer-events:none!important';
    const shadow = host.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(styles);
    shadow.adoptedStyleSheets = [sheet];
    const overlay = document.createElement('div');
    overlay.className = 'browser-display-cutout';
    overlay.append(document.createElement('span'));
    shadow.append(overlay);
    document.documentElement.append(host);
    layer = globalThis.gameSparkerDisplayCutout = { host, overlay };
  }
  layer.overlay.dataset.shape = cutout.shape;
  layer.overlay.dataset.edge = cutout.edge;
  layer.overlay.style.setProperty('--cutout-position', `${cutout.position * 100}%`);
  if (!layer.host.matches(':popover-open')) layer.host.showPopover();
}

function paintDisplayCutout(contents, cutout) {
  if (contents.isDestroyed()) return;
  const code = '(' + mountDisplayCutout.toString() + ')(' + JSON.stringify(cutout ?? null) + ',' + JSON.stringify(styles) + ')';
  void contents.executeJavaScriptInIsolatedWorld(1006, [{ code }]).catch(() => {});
}

module.exports = { displayCutout, paintDisplayCutout };
