const { setTimeout: wait } = require('node:timers/promises');
const { displayOverlay, paintDisplayOverlay } = require('./browser-display-overlay.cjs');
const { inspectLayout } = require('./browser-layout.cjs');

const world = 1005;
const reference = /^e[1-9][0-9]{0,2}$/;
const keys = /^(?:[a-zA-Z0-9]|Space|Enter|Escape|Tab|Backspace|Delete|Home|End|PageUp|PageDown|Arrow(?:Left|Right|Up|Down))$/;

// Runs in an isolated world. Commands supply data only.
function inspect(action, value) {
  const viewport = { width: innerWidth, height: innerHeight };
  const editable = element => element instanceof HTMLElement && (element.isContentEditable ||
    (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement &&
      /^(?:text|search|url|tel|email|password|number)$/.test(element.type)) && !element.readOnly && !element.disabled);
  function bounds(element) {
    if (!element?.isConnected || element.closest('[inert],[aria-hidden="true"]') || getComputedStyle(element).visibility !== 'visible') return;
    const rect = element.getBoundingClientRect();
    const x = Math.max(0, Math.ceil(rect.left)), y = Math.max(0, Math.ceil(rect.top));
    const width = Math.min(innerWidth, Math.floor(rect.right)) - x, height = Math.min(innerHeight, Math.floor(rect.bottom)) - y;
    if (width > 0 && height > 0) return { x, y, width, height };
  }
  if (action === 'snapshot') {
    const elements = new Map(), controls = [];
    const candidates = document.querySelectorAll('a[href],button,input,textarea,select,summary,canvas,[role="button"],[role="link"],[role="textbox"],[contenteditable="true"]');
    for (const element of Array.from(candidates).slice(0, 1200)) {
      const rect = bounds(element);
      if (!rect) continue;
      const ref = 'e' + (controls.length + 1);
      const label = element.getAttribute('aria-label') || Array.from(element.labels ?? [], node => node.textContent).join(' ') ||
        element.innerText?.trim() || element.getAttribute('placeholder') || element.getAttribute('title') || '';
      elements.set(ref, element);
      controls.push({ ref, role: element.getAttribute('role') || element.localName, label: label.slice(0, 140),
        ...rect, editable: editable(element) || undefined, disabled: element.matches(':disabled,[aria-disabled="true"]') || undefined });
      if (controls.length >= 40) break;
    }
    globalThis.gameSparkerBrowserElements = elements;
    return { viewport, elements: controls, text: (document.body?.innerText ?? '').trim().slice(0, 3600) };
  }
  if (action === 'target') {
    const element = globalThis.gameSparkerBrowserElements?.get(value.ref);
    const rect = bounds(element);
    if (!rect || (value.editable && !editable(element))) return { viewport };
    const x = rect.x + Math.floor(rect.width / 2), y = rect.y + Math.floor(rect.height / 2);
    if (element.contains(document.elementFromPoint(x, y))) return { viewport, point: { x, y } };
    return { viewport };
  }
  if (action === 'mark') {
    const marker = document.createElement('div');
    marker.setAttribute('aria-hidden', 'true');
    marker.style.cssText = 'all:initial;position:fixed;pointer-events:none;z-index:2147483647;box-sizing:border-box;width:20px;height:20px;border:2px solid #80bbff;border-radius:50%;box-shadow:0 0 0 1px #20232a';
    marker.style.left = value.x - 10 + 'px';
    marker.style.top = value.y - 10 + 'px';
    document.documentElement.append(marker);
    const pulse = marker.animate([{ opacity: 1, transform: 'scale(.75)' }, { opacity: 0, transform: 'scale(1.8)' }], { duration: 320, easing: 'ease-out' });
    void pulse.finished.then(() => marker.remove(), () => marker.remove());
    return;
  }
  return { viewport, editable: editable(document.activeElement) };
}

async function controlPage(page, command, isActive) {
  const { contents, view } = page;
  const url = contents.getURL();
  const assertPage = () => {
    if (!isActive() || contents.isDestroyed() || contents.getURL() !== url) throw new Error('当前 Agent 页签已关闭、切换或发生跳转。');
  };
  const inspectPage = (action, value) => contents.executeJavaScriptInIsolatedWorld(world,
    [{ code: '(' + inspect.toString() + ')(' + JSON.stringify(action) + ',' + JSON.stringify(value ?? null) + ')' }]);
  assertPage();
  if (command.action === 'snapshot') return { value: await inspectPage('snapshot') };
  function assertDevice(viewport) {
    assertPage();
    const { expected } = command;
    const matches = expected === null ? !page.device : expected && page.device?.width === expected.width &&
      page.device.height === expected.height && (!viewport || viewport.width === expected.width && viewport.height === expected.height);
    if (!matches) throw new Error('设备视口尚未应用。请保持 Agent 预览页可见并退出显示器全屏后重试。');
  }
  async function screenshot(value) {
    let image = await contents.capturePage();
    assertPage();
    if (image.isEmpty()) throw new Error('当前页签没有可用画面。');
    const size = image.getSize();
    const scale = Math.min(1, 1440 / Math.max(size.width, size.height));
    if (scale < 1) image = image.resize({ width: Math.max(1, Math.round(size.width * scale)) });
    let jpeg = image.toJPEG(82);
    while (jpeg.length > 540 * 1024 && image.getSize().width > 1) {
      image = image.resize({ width: Math.max(1, Math.floor(image.getSize().width * .75)) });
      jpeg = image.toJPEG(78);
    }
    return { value: { ...value, image: image.getSize() }, image: { mimeType: 'image/jpeg', data: jpeg.toString('base64') } };
  }
  if (command.action === 'screenshot') {
    const { viewport } = await inspectPage('viewport');
    return screenshot({ viewport });
  }
  const afterPaint = code => contents.executeJavaScriptInIsolatedWorld(world,
    [{ code: 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(' + code + '))))' }]);
  if (command.action === 'viewport') {
    assertDevice();
    const viewport = await afterPaint('({width: innerWidth, height: innerHeight})');
    assertDevice(viewport);
    return { value: { viewport } };
  }
  if (command.action === 'checkLayout') {
    assertDevice();
    const surface = page.layout;
    const current = page.displayOverlay;
    const cutout = (page.device && displayOverlay({ cutout: command.cutout })?.cutout) || current?.cutout;
    const temporary = cutout && JSON.stringify(cutout) !== JSON.stringify(current?.cutout);
    try {
      if (temporary) await paintDisplayOverlay(contents, { ...current, cutout });
      await wait(120);
      const layout = await afterPaint('(' + inspectLayout.toString() + ')(' + JSON.stringify(cutout ?? null) + ')');
      assertDevice(layout.viewport);
      const captured = await screenshot(layout);
      assertDevice();
      if (page.layout !== surface || page.displayOverlay !== current) throw new Error('检查期间预览发生了变化，请重新检查。');
      return captured;
    } finally {
      if (temporary) await paintDisplayOverlay(contents, page.displayOverlay);
    }
  }

  async function click(target, requireEditable = false) {
    const { ref, x, y } = target ?? {};
    if (ref !== undefined && (typeof ref !== 'string' || !reference.test(ref))) throw new Error('元素编号无效。');
    const { viewport, point = ref ? undefined : { x, y } } = await inspectPage(ref ? 'target' : 'viewport', { ref, editable: requireEditable });
    if (!point || !Number.isInteger(point.x) || !Number.isInteger(point.y) ||
      point.x < 0 || point.y < 0 || point.x >= viewport.width || point.y >= viewport.height) {
      throw new Error('目标已移动、被遮挡或不可操作。请重新读取页面。');
    }
    assertPage();
    await inspectPage('mark', point).catch(() => {});
    assertPage();
    const size = view.getBounds();
    const position = { x: Math.floor(point.x * size.width / viewport.width), y: Math.floor(point.y * size.height / viewport.height) };
    const event = { ...position, button: 'left', clickCount: 1 };
    contents.focus();
    contents.sendInputEvent({ type: 'mouseMove', ...position });
    contents.sendInputEvent({ type: 'mouseDown', ...event });
    contents.sendInputEvent({ type: 'mouseUp', ...event });
  }

  if (command.action === 'click') await click(command.target);
  else if (command.action === 'type') {
    if (typeof command.text !== 'string' || !command.text.length || command.text.length > 2000) throw new Error('输入文本无效。');
    if (command.ref) {
      await click({ ref: command.ref }, true);
      await wait(50);
    }
    const field = await inspectPage('viewport');
    assertPage();
    if (!field.editable) throw new Error('请先聚焦一个可编辑的网页字段。');
    contents.focus();
    await contents.insertText(command.text);
  } else if (command.action === 'press') {
    const { key, holdMs = 0 } = command;
    if (typeof key !== 'string' || !keys.test(key) || !Number.isInteger(holdMs) || holdMs < 0 || holdMs > 1500) throw new Error('不支持该按键。');
    const keyCode = key.replace(/^Arrow/, '');
    contents.focus();
    contents.sendInputEvent({ type: 'keyDown', keyCode });
    try {
      if (/^[a-z0-9]$/i.test(key) || key === 'Space') contents.sendInputEvent({ type: 'char', keyCode });
      await wait(holdMs || 40);
    } finally { if (!contents.isDestroyed()) contents.sendInputEvent({ type: 'keyUp', keyCode }); }
  } else throw new Error('浏览器操作无效。');
  await wait(120);
  return { value: { performed: command.action } };
}

module.exports = { controlPage };
