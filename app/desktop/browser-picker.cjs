// Runs in an isolated Chromium world and is enabled only by the toolbar.
function pickElement() {
  globalThis.gameSparkerCancelPick?.();
  return new Promise(resolve => {
    const control = new AbortController();
    const root = document.createElement('div');
    root.style.cssText = 'all:initial;position:fixed;pointer-events:none;z-index:2147483647;display:none;box-sizing:border-box;outline:2px solid #76aafa;background:#76aafa26';
    document.documentElement.append(root);
    const listen = { capture: true, signal: control.signal };
    function finish(result) {
      control.abort();
      root.remove();
      clearTimeout(timer);
      delete globalThis.gameSparkerCancelPick;
      resolve(result);
    }
    const timer = setTimeout(() => finish(null), 120_000);
    globalThis.gameSparkerCancelPick = () => finish(null);
    const at = event => document.elementFromPoint(event.clientX, event.clientY);
    window.addEventListener('pointermove', event => {
      const box = at(event)?.getBoundingClientRect();
      if (!box) { root.style.display = 'none'; return; }
      Object.assign(root.style, { display: 'block', left: box.left + 'px', top: box.top + 'px', width: box.width + 'px', height: box.height + 'px' });
    }, listen);
    window.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !event.isTrusted) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, listen);
    window.addEventListener('click', event => {
      if (!event.isTrusted) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const match = at(event);
      if (!match) { finish(null); return; }
      const segments = [];
      for (let element = match; element && segments.length < 6; element = element.parentElement) {
        const tag = CSS.escape(element.localName);
        const id = element.id.slice(0, 150);
        if (id && document.querySelectorAll('#' + CSS.escape(id)).length === 1) {
          segments.unshift('#' + CSS.escape(id));
          break;
        }
        const peers = Array.from(element.parentElement?.children ?? []).filter(node => node.localName === element.localName);
        segments.unshift(tag + (peers.length > 1 ? `:nth-of-type(${peers.indexOf(element) + 1})` : ''));
      }
      const box = match.getBoundingClientRect();
      const text = (match.innerText || match.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 1000);
      finish({ selector: segments.join(' > '), text, x: box.left, y: box.top, width: box.width, height: box.height,
        viewportWidth: innerWidth, viewportHeight: innerHeight });
    }, listen);
    window.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); finish(null); }
    }, listen);
  });
}

module.exports = { pickElement };
