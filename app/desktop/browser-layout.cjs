// Runs in the preview's isolated world. The only input is the simulated screen cutout.
function inspectLayout(cutout) {
  const viewport = { width: innerWidth, height: innerHeight };
  const page = document.scrollingElement ?? document.documentElement;
  const width = page.clientWidth || innerWidth, height = page.clientHeight || innerHeight;
  const screen = { left: 0, top: 0, right: width, bottom: height };
  const tolerance = 2;
  const issues = [];
  const limit = 24;
  let issueCount = 0;
  const report = issue => {
    issueCount++;
    if (issues.length < limit) issues.push(issue);
  };
  const roundBox = rect => ({
    x: Math.round(rect.left), y: Math.round(rect.top),
    width: Math.round(rect.right - rect.left), height: Math.round(rect.bottom - rect.top),
  });
  const intersect = (first, second) => ({
    left: Math.max(first.left, second.left), top: Math.max(first.top, second.top),
    right: Math.min(first.right, second.right), bottom: Math.min(first.bottom, second.bottom),
  });
  const hasArea = rect => rect.right - rect.left > tolerance && rect.bottom - rect.top > tolerance;
  const outside = (rect, box, x = true, y = true) => [
    ...(x && rect.left < box.left - tolerance ? ['left'] : []),
    ...(x && rect.right > box.right + tolerance ? ['right'] : []),
    ...(y && rect.top < box.top - tolerance ? ['top'] : []),
    ...(y && rect.bottom > box.bottom + tolerance ? ['bottom'] : []),
  ];
  const describe = element => ({
    element: element.localName + (element.id ? '#' + element.id.slice(0, 80) : ''),
    text: (element.getAttribute('aria-label') || element.textContent?.trim() || element.getAttribute('title') || '').slice(0, 110),
  });
  const scroll = value => value === 'auto' || value === 'scroll';
  const clip = value => value === 'hidden' || value === 'clip';
  const pageScrollY = page.scrollHeight > height + tolerance &&
    ![page, document.body].some(element => element && clip(getComputedStyle(element).overflowY));
  const overflowX = Math.max(0, page.scrollWidth - width);
  if (overflowX > tolerance) report({ kind: 'page-overflow', pixels: overflowX });

  const selector = 'a[href],button,input,select,textarea,summary,[contenteditable="true"],' +
    '[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="checkbox"],[role="slider"],' +
    '[role="switch"],h1,h2,h3,h4,[role="heading"],[role="status"],[role="alert"],label,output';
  const targets = new Map();
  for (const element of Array.from(document.querySelectorAll(selector)).slice(0, 600)) targets.set(element, undefined);
  if (document.body) {
    const text = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let visited = 0, node; visited < 800 && (node = text.nextNode()); visited++) {
      const element = node.parentElement;
      if (!element || !node.textContent?.trim() || element.closest(selector + ',script,style,template,noscript')) continue;
      if (!targets.has(element)) {
        const range = document.createRange();
        range.selectNode(node);
        targets.set(element, range);
      }
    }
  }

  function boundsFor(element, rect, style) {
    let visible = intersect(rect, screen), clipped;
    let scrollX = false, scrollY = false, fixed = style.position === 'fixed';
    for (let parent = element.parentElement; parent && parent !== document.body && parent !== page; parent = parent.parentElement) {
      const css = getComputedStyle(parent);
      if (css.opacity === '0') return;
      fixed ||= css.position === 'fixed';
      const x = scroll(css.overflowX) || clip(css.overflowX), y = scroll(css.overflowY) || clip(css.overflowY);
      if (!x && !y) continue;
      const box = parent.getBoundingClientRect();
      const edges = outside(rect, box, clip(css.overflowX) && !scrollX, clip(css.overflowY) && !scrollY);
      if (edges.length && !clipped) clipped = { by: describe(parent), edges };
      scrollX ||= scroll(css.overflowX) && parent.scrollWidth > parent.clientWidth + tolerance;
      scrollY ||= scroll(css.overflowY) && parent.scrollHeight > parent.clientHeight + tolerance;
      if (x) { visible.left = Math.max(visible.left, box.left); visible.right = Math.min(visible.right, box.right); }
      if (y) { visible.top = Math.max(visible.top, box.top); visible.bottom = Math.min(visible.bottom, box.bottom); }
    }
    return { visible, clipped, scrollX, scrollY, fixed };
  }

  const rows = [];
  const eligible = new Map();
  for (const [element, range] of targets) {
    const style = getComputedStyle(element);
    if (style.visibility !== 'visible' || style.opacity === '0' || element.closest('[inert],[aria-hidden="true"]')) continue;
    const rect = (range ?? element).getBoundingClientRect();
    if (!hasArea(rect)) continue;
    const geometry = boundsFor(element, rect, style);
    if (!geometry) continue;
    const { visible, clipped, scrollX, scrollY, fixed } = geometry;
    const verticallyNearby = rect.bottom > 0 && rect.top < height;
    const edges = outside(rect, screen, verticallyNearby && !scrollX, !scrollY && (fixed || !pageScrollY));
    const target = { ...describe(element), bounds: roundBox(rect) };
    if (edges.length) report({ kind: 'outside-viewport', target, edges });
    if (clipped && hasArea(intersect(rect, screen))) report({ kind: 'clipped', target, ...clipped });
    if (hasArea(visible)) {
      const row = { element, target, visible };
      eligible.set(element, row);
      rows.push(row);
    }
    if (eligible.size >= 120) break;
  }

  const geometry = cutout?.geometry;
  let masked;
  if (geometry) {
    const { width: span, height: depth, inset } = geometry;
    const left = cutout.edge === 'left';
    const start = (left ? innerHeight * (1 - cutout.position) : innerWidth * cutout.position) - span / 2;
    masked = left ? { left: inset, right: inset + depth, top: start, bottom: start + span }
      : { left: start, right: start + span, top: inset, bottom: inset + depth };
  }

  const samples = [[.5, .5], [.16, .16], [.84, .16], [.16, .84], [.84, .84]];
  const middle = ({ left, right, top, bottom }) => [(left + right) / 2, (top + bottom) / 2];
  for (const { element, target, visible } of rows) {
    if (masked && hasArea(intersect(visible, masked))) report({ kind: 'device-cutout', target, cutout: roundBox(masked) });
    const points = samples.map(([x, y]) => [
      visible.left + (visible.right - visible.left) * x, visible.top + (visible.bottom - visible.top) * y,
    ]);
    for (const other of rows) {
      if (other.element === element || other.element.contains(element) || element.contains(other.element)) continue;
      const overlap = intersect(visible, other.visible);
      if (hasArea(overlap)) points.push(middle(overlap));
      if (points.length >= 10) break;
    }
    for (const [x, y] of points) {
      const stack = document.elementsFromPoint(x, y);
      const own = stack.findIndex(node => element.contains(node));
      if (own <= 0) continue;
      const blocker = stack.slice(0, own).find(node => !node.contains(element));
      if (!blocker) continue;
      const other = blocker.closest(selector);
      report({ kind: other && eligible.has(other) ? 'overlap' : 'occluded', target, by: describe(other ?? blocker),
        point: { x: Math.round(x), y: Math.round(y) } });
      break;
    }
  }

  const visibleMedia = selector => Array.from(document.querySelectorAll(selector))
    .filter(element => hasArea(intersect(element.getBoundingClientRect(), screen))).length;
  return { viewport, page: { width: page.scrollWidth, height: page.scrollHeight }, checkedElements: rows.length, issueCount, issues,
    visualSurfaces: { canvases: visibleMedia('canvas'), frames: visibleMedia('iframe') } };
}

module.exports = { inspectLayout };
