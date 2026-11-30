// Runs in an isolated Chromium world and is enabled only by the toolbar.
function pickElement(label, cancelLabel) {
  globalThis.gameSparkerCancelPick?.();
  return new Promise(resolve => {
    const control = new AbortController();
    const root = document.createElement('div');
    root.setAttribute('aria-hidden', 'true');
    root.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;overflow:hidden';
    const overlay = root.attachShadow({ mode: 'closed' });
    const outline = document.createElement('div');
    outline.style.cssText = 'position:absolute;visibility:hidden;box-sizing:border-box;outline:2px solid #79adff;background:#79adff26';
    const badge = document.createElement('div');
    badge.style.cssText = 'position:absolute;visibility:hidden;display:flex;align-items:center;gap:8px;box-sizing:border-box;width:max-content;max-width:calc(100vw - 12px);padding:4px 7px;border-radius:5px;background:#20242c;color:#eaf0fb;box-shadow:0 2px 8px #0006;font:11px/16px ui-monospace,Consolas,monospace;white-space:nowrap';
    const selector = document.createElement('span');
    selector.style.cssText = 'min-width:0;overflow:hidden;text-overflow:ellipsis;color:#e5c582';
    const tag = document.createElement('span');
    tag.style.color = '#9cc3ff';
    const qualifiers = document.createElement('span');
    selector.append(tag, qualifiers);
    const dimensions = document.createElement('span');
    dimensions.style.cssText = 'flex:none;color:#c1c9d6';
    badge.append(selector, dimensions);
    const hint = document.createElement('div');
    hint.style.cssText = 'position:absolute;left:50%;bottom:12px;transform:translateX(-50%);display:flex;align-items:center;gap:10px;padding:5px 9px;border:1px solid #454b56;border-radius:7px;background:#20242c;color:#eaf0fb;box-shadow:0 3px 12px #0006;font:12px/17px system-ui,sans-serif;white-space:nowrap';
    const shortcut = document.createElement('span');
    shortcut.style.color = '#b4bfce';
    shortcut.textContent = cancelLabel;
    hint.append(label, shortcut);
    overlay.append(outline, badge, hint);
    document.documentElement.append(root);
    const listen = { capture: true, signal: control.signal };
    let pointer, frame = 0, finished = false;
    function complete(result) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (globalThis.gameSparkerCancelPick === cancel) delete globalThis.gameSparkerCancelPick;
      resolve(result);
    }
    function finish(result) {
      if (finished) return;
      control.abort();
      cancelAnimationFrame(frame);
      root.remove();
      if (!result) { complete(null); return; }
      // Let Chromium paint a frame without the picker before the native screenshot reads the surface.
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => complete(result)); });
    }
    const cancel = () => finish(null);
    const timer = setTimeout(() => finish(null), 120_000);
    globalThis.gameSparkerCancelPick = cancel;
    const at = event => document.elementFromPoint(event.clientX, event.clientY);
    function showHover(visible) {
      const visibility = visible ? 'visible' : 'hidden';
      outline.style.visibility = visibility;
      badge.style.visibility = visibility;
    }
    function refreshHover() {
      frame = 0;
      const match = pointer && at(pointer);
      if (!match) { showHover(false); return; }
      const box = match.getBoundingClientRect();
      showHover(true);
      Object.assign(outline.style, { left: box.left + 'px', top: box.top + 'px', width: box.width + 'px', height: box.height + 'px' });
      tag.textContent = match.localName;
      const id = match.id ? '#' + CSS.escape(match.id.slice(0, 64)) : '';
      const classes = [...match.classList].slice(0, 2).map(name => '.' + CSS.escape(name.slice(0, 64))).join('');
      qualifiers.textContent = id + classes;
      dimensions.textContent = Math.round(box.width) + ' × ' + Math.round(box.height);
      const margin = 6;
      const above = box.top - badge.offsetHeight - margin;
      const below = box.bottom + margin;
      let top = margin;
      if (above >= margin) top = above;
      else if (below + badge.offsetHeight <= innerHeight - margin) top = below;
      badge.style.top = top + 'px';
      badge.style.left = Math.max(margin, Math.min(box.left, innerWidth - badge.offsetWidth - margin)) + 'px';
    }
    function scheduleHover() {
      if (pointer && !frame) frame = requestAnimationFrame(refreshHover);
    }
    window.addEventListener('pointermove', ({ clientX, clientY }) => {
      pointer = { clientX, clientY };
      scheduleHover();
    }, listen);
    window.addEventListener('pointerout', event => {
      if (event.relatedTarget) return;
      pointer = undefined;
      showHover(false);
    }, listen);
    window.addEventListener('scroll', scheduleHover, listen);
    window.addEventListener('resize', scheduleHover, listen);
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
