const assert = require('node:assert/strict');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const { inspectLayout } = require('../browser-layout.cjs');

test('layout inspection finds visible overlap, overflow and the device cutout while respecting scroll containers', () => {
  const box = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height });
  function element(id, rect, css = {}, parentElement, localName = 'button') {
    return {
      id, parentElement, localName, textContent: id, css: { visibility: 'visible', opacity: '1', ...css },
      getBoundingClientRect: () => rect, getAttribute: () => null,
      contains(node) {
        for (; node; node = node.parentElement) if (node === this) return true;
        return false;
      },
      closest(selector) { return localName === 'button' && selector.includes('button') ? this : null; },
    };
  }
  const page = Object.assign(element('screen', box(0, 0, 390, 844), {}, undefined, 'html'),
    { clientWidth: 390, clientHeight: 844, scrollWidth: 430, scrollHeight: 1200 });
  const body = element('body', box(0, 0, 390, 1200), {}, page, 'body');
  const clip = element('clip', box(10, 240, 100, 45), { overflowX: 'hidden' }, body, 'div');
  const scroll = Object.assign(element('scroller', box(0, 400, 390, 60), { overflowX: 'auto' }, body, 'div'),
    { clientWidth: 390, scrollWidth: 480 });
  const camera = element('camera-hud', box(160, 3, 70, 24), {}, body);
  const start = element('start', box(10, 90, 130, 42), {}, body);
  const menu = element('menu', box(70, 100, 100, 45), {}, body);
  const clipped = element('clipped-button', box(81, 245, 80, 32), {}, clip);
  const outside = element('outside-button', box(372, 727, 60, 35), { position: 'fixed' }, body);
  const below = element('below-the-fold', box(20, 875, 70, 36), {}, body);
  const offCarousel = element('next-in-carousel', box(409, 405, 58, 32), {}, scroll);
  const targets = [camera, start, menu, clipped, outside, below, offCarousel];
  const document = { scrollingElement: page, body, documentElement: page,
    querySelectorAll(selector) { return selector === 'canvas' || selector === 'iframe' ? [] : targets; },
    createTreeWalker: () => ({ nextNode: () => null }),
    elementsFromPoint(x, y) {
      return [...targets].reverse().filter(target => {
        const rect = target.getBoundingClientRect();
        return x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
      });
    },
  };
  const result = runInNewContext('(' + inspectLayout.toString() + ')(cutout)', {
    document, innerWidth: 390, innerHeight: 844, NodeFilter: { SHOW_TEXT: 4 }, getComputedStyle: element => element.css,
    cutout: { edge: 'top', position: .5, geometry: { width: 140, height: 28, inset: 0 } },
  });
  const issueFor = id => result.issues.find(issue => issue.target?.element === 'button#' + id);
  assert.equal(result.issues[0].kind, 'page-overflow');
  assert.equal(issueFor('camera-hud')?.kind, 'device-cutout');
  assert.equal(issueFor('start')?.kind, 'overlap');
  assert.equal(issueFor('clipped-button')?.kind, 'clipped');
  assert.equal(issueFor('outside-button')?.kind, 'outside-viewport');
  assert.equal(issueFor('below-the-fold'), undefined);
  assert.equal(issueFor('next-in-carousel'), undefined);
});
