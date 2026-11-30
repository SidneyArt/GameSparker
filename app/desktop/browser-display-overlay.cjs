const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const styles = readFileSync(join(__dirname, 'browser-display-overlay.css'), 'utf8');
const shapes = new Set(['notch', 'island', 'compact-island', 'punch-hole', 'triple-hole', 'waterdrop']);

function displayCutout(value) {
  if (!value || !shapes.has(value.shape) || !['top', 'left'].includes(value.edge) ||
      !Number.isFinite(value.position) || value.position < 0 || value.position > 1) return;
  const { width, height, inset } = value.geometry ?? {};
  const geometry = [width, height].every(n => Number.isFinite(n) && n > 0 && n <= 5120) && Number.isFinite(inset) && inset >= 0 && inset <= 5120
    ? { width, height, inset } : undefined;
  return { shape: value.shape, edge: value.edge, position: value.position, geometry };
}

function displayOverlay(surface) {
  const cutout = displayCutout(surface.cutout);
  const { axis, soft } = surface.crease ?? {};
  const crease = axis === 'vertical' || axis === 'horizontal' ? { axis, soft: soft === true ? true : undefined } : undefined;
  if (cutout || crease) return { cutout, crease };
}

// The native page paints above the workspace renderer. Keep the mask inside the guest's isolated world.
function mountDisplayOverlay(display, styles) {
  let layer = globalThis.gameSparkerDisplayOverlay;
  if (!display) {
    layer?.host.remove();
    delete globalThis.gameSparkerDisplayOverlay;
    return;
  }
  if (!layer?.host.isConnected) {
    const host = document.createElement('gamesparker-display-overlay');
    host.setAttribute('aria-hidden', 'true');
    host.inert = true;
    host.popover = 'manual';
    host.style.cssText = 'all:initial!important;display:block!important;position:fixed!important;inset:0!important;pointer-events:none!important';
    const shadow = host.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(styles);
    shadow.adoptedStyleSheets = [sheet];
    const crease = document.createElement('div');
    crease.className = 'browser-display-crease';
    const cutout = document.createElement('div');
    cutout.className = 'browser-display-cutout';
    cutout.append(document.createElement('span'));
    shadow.append(crease, cutout);
    document.documentElement.append(host);
    layer = globalThis.gameSparkerDisplayOverlay = { host, crease, cutout };
  }
  const { crease, cutout } = display;
  layer.crease.hidden = !crease;
  if (crease) {
    layer.crease.dataset.axis = crease.axis;
    layer.crease.toggleAttribute('data-soft', crease.soft === true);
  }
  layer.cutout.hidden = !cutout;
  if (cutout) {
    layer.cutout.dataset.shape = cutout.shape;
    layer.cutout.dataset.edge = cutout.edge;
    const { style } = layer.cutout;
    style.setProperty('--cutout-position', `${cutout.position * 100}%`);
    style.setProperty('--cutout-width', cutout.geometry ? `${cutout.geometry.width}px` : '');
    style.setProperty('--cutout-height', cutout.geometry ? `${cutout.geometry.height}px` : '');
    style.setProperty('--cutout-inset', cutout.geometry ? `${cutout.geometry.inset}px` : '');
  }
  if (!layer.host.matches(':popover-open')) layer.host.showPopover();
}

function paintDisplayOverlay(contents, display) {
  if (contents.isDestroyed()) return;
  const code = '(' + mountDisplayOverlay.toString() + ')(' + JSON.stringify(display ?? null) + ',' + JSON.stringify(styles) + ')';
  return contents.executeJavaScriptInIsolatedWorld(1006, [{ code }]).catch(() => {});
}

module.exports = { displayOverlay, paintDisplayOverlay };
