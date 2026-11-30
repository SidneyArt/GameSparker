(function (inspectLayout, renderCanvas, pickElement) {
  'use strict';

  // A later capture must be able to read the frame after WebGL presents it.
  const canvasContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (kind, options) {
    return canvasContext.call(this, kind, /^(webgl2?|experimental-webgl)$/.test(kind)
      ? { ...options, preserveDrawingBuffer: true } : options);
  };

  const controls = 'a[href],button,input,textarea,select,summary,canvas,[role="button"],[role="link"],[role="textbox"],[contenteditable="true"]';
  const keys = /^(?:[a-zA-Z0-9]|Space|Enter|Escape|Tab|Backspace|Delete|Home|End|PageUp|PageDown|Arrow(?:Left|Right|Up|Down))$/;
  const references = new Map();
  let captureProjectLink;
  if (document.currentScript?.hasAttribute('data-project-links')) addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const anchor = event.target instanceof Element && event.target.closest('a[href]');
    if (!anchor || anchor.hasAttribute('download') || anchor.target && anchor.target.toLowerCase() !== '_self') return;
    const href = anchor.getAttribute('href').trim();
    if (href.length > 2048 || /^[a-z][\w+.-]*:|^[/\\]{2}/i.test(href) || !/\.html?(?=[?#]|$)/i.test(href.split(/[?#]/, 1)[0])) return;
    event.preventDefault();
    if (captureProjectLink) captureProjectLink(href);
    else if (event.isTrusted) parent.postMessage({ type: 'gamesparker:studio-project-link', href }, '*');
  });

  function activate(perform) {
    const previous = captureProjectLink;
    let href;
    captureProjectLink = value => { href = value; };
    try { perform(); }
    finally { captureProjectLink = previous; }
    return href;
  }
  const consoleEntries = [];
  const blockedResources = [];
  let nextLog = 0;
  let recordingConsole = false;
  function record(list, kind, text, detail = '') {
    list.push({ id: ++nextLog, kind, text: text.slice(0, 350), detail: detail.slice(0, 180) });
    if (list.length > 30) list.shift();
  }
  function display(value) {
    try {
      if (typeof value === 'string') return value.slice(0, 350);
      if (value instanceof Error) return `${value.name}: ${value.message}`.slice(0, 350);
      if (value === null || typeof value !== 'object') return String(value).slice(0, 350);
      if (Array.isArray(value)) return `Array(${value.length})`;
      const parts = Object.keys(value).slice(0, 8).map(key => {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor) return key.slice(0, 36);
        const item = descriptor.value;
        return `${key.slice(0, 36)}: ${!Object.hasOwn(descriptor, 'value') ? '[Getter]' : item && typeof item === 'object' ? '[Object]' : String(item).slice(0, 48)}`;
      });
      return `{ ${parts.join(', ')} }`;
    } catch { return '[Object]'; }
  }
  for (const level of ['debug', 'log', 'info', 'warn', 'error']) {
    const original = console[level].bind(console);
    console[level] = (...args) => {
      if (!recordingConsole) {
        recordingConsole = true;
        try { record(consoleEntries, level, args.slice(0, 8).map(display).join(' ')); }
        finally { recordingConsole = false; }
      }
      return original(...args);
    };
  }
  function resourceName(uri) {
    if (uri.startsWith('data:')) return 'data:';
    if (uri.startsWith('blob:')) return 'blob:';
    return uri.split(/[?#]/, 1)[0].slice(0, 310);
  }
  addEventListener('error', event => {
    if (event instanceof ErrorEvent) record(consoleEntries, 'error', event.message,
      event.filename ? `${resourceName(event.filename)}:${event.lineno}:${event.colno}` : '');
  });
  addEventListener('unhandledrejection', event => record(consoleEntries, 'error', display(event.reason)));
  addEventListener('securitypolicyviolation', event => {
    record(blockedResources, 'blocked', resourceName(event.blockedURI) || event.effectiveDirective, event.effectiveDirective);
  });

  function inspectPreview(section, clear) {
    if (section === 'console') {
      if (clear) consoleEntries.length = 0;
      return consoleEntries.slice();
    }
    if (section === 'elements') {
      const rows = [];
      const walker = document.createTreeWalker(document.body ?? document.documentElement, NodeFilter.SHOW_ELEMENT);
      for (let node = walker.currentNode, inspected = 0; node && inspected < 250 && rows.length < 40; node = walker.nextNode(), inspected++) {
        if (node.matches('script,style,link,meta,[data-html2canvas-ignore]')) continue;
        let depth = 0;
        for (let parent = node.parentElement; parent && parent !== document.documentElement; parent = parent.parentElement) depth++;
        const attrs = ['id', 'class', 'role', 'aria-label'].flatMap(name => {
          const value = node.getAttribute(name);
          return value ? [` ${name}="${value.slice(0, 55)}"`] : [];
        });
        const rect = node.getBoundingClientRect();
        rows.push({ id: inspected, kind: node.localName,
          text: '  '.repeat(Math.min(8, depth)) + `<${node.localName}${attrs.join('')}>`,
          detail: `${Math.round(rect.width)} × ${Math.round(rect.height)}` });
      }
      return rows;
    }
    if (section === 'network') {
      const resources = performance.getEntriesByType('resource').slice(-20).map((entry, index) => ({
        id: -1 - index, kind: entry.initiatorType, text: resourceName(entry.name), detail: `${Math.round(entry.duration)} ms`,
      }));
      return [...resources, ...blockedResources.slice(-15)];
    }
    throw new Error('无法读取试玩调试信息。');
  }
  const viewport = () => ({ width: innerWidth, height: innerHeight });
  const nextFrame = () => new Promise(resolve => {
    const frame = requestAnimationFrame(() => { clearTimeout(timeout); resolve(); });
    const timeout = setTimeout(() => { cancelAnimationFrame(frame); resolve(); }, 100);
  });
  const editable = element => element instanceof HTMLElement && (element.isContentEditable ||
    (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement && /^(text|search|url|tel|email|password|number)$/.test(element.type)) &&
    !element.readOnly && !element.disabled);
  const box = element => {
    if (!element?.isConnected || element.closest('[inert],[aria-hidden="true"]')) return;
    const css = getComputedStyle(element);
    if (css.visibility !== 'visible' || css.opacity === '0') return;
    const rect = element.getBoundingClientRect();
    const x = Math.max(0, Math.ceil(rect.left)), y = Math.max(0, Math.ceil(rect.top));
    const width = Math.min(innerWidth, Math.floor(rect.right)) - x, height = Math.min(innerHeight, Math.floor(rect.bottom)) - y;
    if (width > 0 && height > 0) return { x, y, width, height };
  };

  function snapshot() {
    const elements = [];
    references.clear();
    for (const element of Array.from(document.querySelectorAll(controls)).slice(0, 1200)) {
      const bounds = box(element);
      if (!bounds) continue;
      const ref = 'e' + (elements.length + 1);
      const label = element.getAttribute('aria-label') || Array.from(element.labels ?? [], node => node.textContent).join(' ') ||
        element.innerText?.trim() || element.getAttribute('placeholder') || element.getAttribute('title') || '';
      references.set(ref, element);
      elements.push({ ref, role: element.getAttribute('role') || element.localName, label: label.slice(0, 140), ...bounds,
        editable: editable(element) || undefined, disabled: element.matches(':disabled,[aria-disabled="true"]') || undefined });
      if (elements.length >= 40) break;
    }
    return { viewport: viewport(), elements, text: (document.body?.innerText ?? '').trim().slice(0, 3600) };
  }

  function click({ ref, x, y }) {
    const reference = ref && references.get(ref);
    if (ref) {
      const bounds = box(reference);
      if (!bounds) throw new Error('目标已移动或不可操作。请重新读取页面。');
      x = bounds.x + Math.floor(bounds.width / 2);
      y = bounds.y + Math.floor(bounds.height / 2);
    }
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) throw new Error('坐标超出试玩画面。');
    const element = document.elementFromPoint(x, y);
    if (!element || ref && !reference.contains(element)) throw new Error('目标被遮挡。请重新读取页面。');
    const focusable = element.closest('button,a[href],input,textarea,select,summary,[tabindex],[contenteditable="true"]');
    if (editable(focusable)) focusable.focus({ preventScroll: true });
    const options = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0, view: window };
    const pointer = { ...options, pointerType: 'mouse', pointerId: 1, isPrimary: true };
    element.dispatchEvent(new PointerEvent('pointermove', pointer));
    if (element.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 1 }))) {
      element.dispatchEvent(new MouseEvent('mousedown', { ...options, buttons: 1 }));
    }
    element.dispatchEvent(new PointerEvent('pointerup', pointer));
    element.dispatchEvent(new MouseEvent('mouseup', options));
    element.dispatchEvent(new MouseEvent('click', { ...options, detail: 1 }));
  }

  async function press(key, holdMs = 0) {
    if (!keys.test(key) || !Number.isInteger(holdMs) || holdMs < 0 || holdMs > 1500) throw new Error('不支持该按键。');
    const target = document.activeElement || document.body;
    const letter = /^[a-z]$/i.test(key);
    const code = letter ? 'Key' + key.toUpperCase() : /^\d$/.test(key) ? 'Digit' + key : key;
    const value = key === 'Space' ? ' ' : key;
    const options = { key: value, code, bubbles: true, cancelable: true, composed: true };
    let href;
    if (target?.dispatchEvent(new KeyboardEvent('keydown', options))) {
      if (editable(target) && value.length === 1) document.execCommand('insertText', false, value);
      else if (!editable(target) && (key === 'Space' || key === 'Enter') && target.matches('button,a[href],summary')) href = activate(() => target.click());
      else if (key === 'Tab') {
        const buttons = Array.from(document.querySelectorAll(controls)).filter(element => element.tabIndex >= 0 && box(element) && !element.matches(':disabled'));
        buttons[(buttons.indexOf(target) + 1) % buttons.length]?.focus();
      }
    }
    await new Promise(resolve => setTimeout(resolve, holdMs || 40));
    target?.dispatchEvent(new KeyboardEvent('keyup', options));
    return href;
  }

  async function screenshot(value, element) {
    if (!document.body || typeof renderCanvas !== 'function') throw new Error('试玩画面尚未加载。');
    await nextFrame();
    await nextFrame();
    const scale = Math.min(1, 1440 / Math.max(innerWidth, innerHeight));
    let source = await renderCanvas(document.documentElement, {
      width: innerWidth, height: innerHeight, x: scrollX, y: scrollY, scale, logging: false,
      imageTimeout: 1800, backgroundColor: getComputedStyle(document.body).backgroundColor,
    });
    if (element) {
      const scaleX = source.width / element.viewportWidth, scaleY = source.height / element.viewportHeight;
      const x = Math.max(0, Math.floor(element.x * scaleX)), y = Math.max(0, Math.floor(element.y * scaleY));
      const right = Math.min(source.width, Math.ceil((element.x + element.width) * scaleX));
      const bottom = Math.min(source.height, Math.ceil((element.y + element.height) * scaleY));
      if (!(right > x && bottom > y)) throw new Error('该元素不在当前可见区域。');
      const cropped = document.createElement('canvas');
      cropped.width = right - x;
      cropped.height = bottom - y;
      cropped.getContext('2d').drawImage(source, x, y, cropped.width, cropped.height, 0, 0, cropped.width, cropped.height);
      source = cropped;
    }
    let data = source.toDataURL('image/jpeg', .83).split(',')[1];
    if (data.length > 700 * 1024) {
      const smaller = document.createElement('canvas');
      smaller.width = Math.max(1, Math.floor(source.width * .7));
      smaller.height = Math.max(1, Math.floor(source.height * .7));
      smaller.getContext('2d').drawImage(source, 0, 0, smaller.width, smaller.height);
      data = smaller.toDataURL('image/jpeg', .76).split(',')[1];
      value.image = { width: smaller.width, height: smaller.height };
    } else value.image = { width: source.width, height: source.height };
    if (data.length > 720 * 1024 || !data.startsWith('/9j/')) throw new Error('无法读取当前试玩截图。');
    return { value, image: { mimeType: 'image/jpeg', data } };
  }

  async function perform(command) {
    let projectLink;
    switch (command.action) {
      case 'previewDiagnostics': return { value: { rows: inspectPreview(command.section, command.clear === true) } };
      case 'snapshot': return { value: snapshot() };
      case 'viewport': return { value: { viewport: viewport() } };
      case 'click': projectLink = activate(() => click(command.target)); break;
      case 'type': {
        if (command.ref) click({ ref: command.ref });
        if (!editable(document.activeElement) || typeof command.text !== 'string' || !command.text.length || command.text.length > 2000) {
          throw new Error('请先聚焦可编辑的字段。');
        }
        document.execCommand('insertText', false, command.text);
        break;
      }
      case 'press': projectLink = await press(command.key, command.holdMs); break;
      case 'screenshot': return screenshot({ viewport: viewport() });
      case 'pickElement': {
        const element = await pickElement(String(command.label ?? '').slice(0, 120), String(command.cancelLabel ?? '').slice(0, 120));
        return element ? screenshot({ element }, element) : { value: { cancelled: true } };
      }
      case 'checkLayout': return screenshot(inspectLayout(command.cutout ?? null));
      default: throw new Error('试玩操作无效。');
    }
    await nextFrame();
    return { value: { performed: command.action, ...(projectLink ? { projectLink } : {}) } };
  }

  addEventListener('message', event => {
    if (event.source !== parent || event.data?.type !== 'gamesparker:studio-playtest' || !event.ports[0]) return;
    const port = event.ports[0];
    const command = event.data.command;
    const pending = perform(command);
    if (command?.action === 'pickElement') {
      const cancel = globalThis.gameSparkerCancelPick;
      port.onmessage = ({ data }) => { if (data === 'cancel') cancel?.(); };
    }
    void pending.catch(cause => ({ error: String(cause?.message || '试玩操作未完成。').slice(0, 600) }))
      .then(answer => { port.postMessage(answer); port.close(); });
  });
})(INSPECT_LAYOUT, window.html2canvas, PICK_ELEMENT);
