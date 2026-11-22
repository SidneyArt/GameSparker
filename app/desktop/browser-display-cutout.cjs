const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const styles = readFileSync(join(__dirname, 'browser-display-cutout.css'), 'utf8');
const shapes = new Set(['notch', 'island', 'compact-island', 'punch-hole', 'triple-hole', 'waterdrop']);

function displayCutout(value) {
  if (!value || !shapes.has(value.shape) || !['top', 'left'].includes(value.edge) ||
      !Number.isFinite(value.position) || value.position < 0 || value.position > 1) return;
  const { width, height, inset } = value.geometry ?? {};
  const geometry = [width, height].every(n => Number.isFinite(n) && n > 0 && n <= 5120) && Number.isFinite(inset) && inset >= 0 && inset <= 5120
    ? { width, height, inset } : undefined;
  const underDisplay = value.shape === 'punch-hole' && value.underDisplay === true ? true : undefined;
  return { shape: value.shape, edge: value.edge, position: value.position, geometry, underDisplay };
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
  layer.overlay.toggleAttribute('data-under-display', cutout.underDisplay === true);
  const { style } = layer.overlay;
  style.setProperty('--cutout-position', `${cutout.position * 100}%`);
  style.setProperty('--cutout-width', cutout.geometry ? `${cutout.geometry.width}px` : '');
  style.setProperty('--cutout-height', cutout.geometry ? `${cutout.geometry.height}px` : '');
  style.setProperty('--cutout-inset', cutout.geometry ? `${cutout.geometry.inset}px` : '');
  if (!layer.host.matches(':popover-open')) layer.host.showPopover();
}

function paintDisplayCutout(contents, cutout) {
  if (contents.isDestroyed()) return;
  const code = '(' + mountDisplayCutout.toString() + ')(' + JSON.stringify(cutout ?? null) + ',' + JSON.stringify(styles) + ')';
  void contents.executeJavaScriptInIsolatedWorld(1006, [{ code }]).catch(() => {});
}

module.exports = { displayCutout, paintDisplayCutout };
