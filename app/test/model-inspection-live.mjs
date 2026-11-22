// Run with Node 24 and the Playwright package used by visual-preview-live.mjs.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { checkMeasurement } from './model-measurement-check.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.GAMESPARKER_PLAYWRIGHT || 'playwright');
const appRoot = fileURLToPath(new URL('../', import.meta.url));
const vite = await createServer({ root: appRoot, server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
let browser;
try {
  await vite.listen();
  browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 600, height: 640 } });
  page.setDefaultTimeout(12_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(vite.resolvedUrls.local[0] + 'test/visual-preview.fixture.html');
  await page.waitForFunction(() => Boolean(window.selectPreview));
  await page.locator('#root').evaluate(root => root.classList.add('workspace'));
  // Observe the real scene camera without depending on the projected cube's SVG coordinates.
  await page.evaluate(async () => {
    const { ModelScene } = await import('/web/model-scene.ts');
    const requestRender = ModelScene.prototype.requestRender;
    ModelScene.prototype.requestRender = function () {
      requestRender.call(this);
      if (this.renderer.domElement.isConnected) window.testModelScene = this;
    };
    window.restoreModelObserver = () => { ModelScene.prototype.requestRender = requestRender; };
  });
  await page.evaluate(() => window.selectPreview('model'));
  await page.waitForFunction(() => Boolean(window.testModelScene));
  const cube = page.locator('.model-orientation-cube');
  await cube.waitFor();
  await page.evaluate(() => {
    window.restoreModelObserver();
    const scene = window.testModelScene;
    const direction = () => scene.pose().direction.toArray();
    const trace = [];
    const observe = () => trace.push(direction());
    scene.controls.addEventListener('change', observe);
    window.testCube = { direction, trace, disconnect: () => scene.controls.removeEventListener('change', observe) };
  });
  const distance = (a, b) => Math.hypot(...a.map((x, i) => x - b[i]));
  const cubeDirection = () => page.evaluate(() => window.testCube.direction());
  const waitForDirection = expected => page.waitForFunction(expected =>
    window.testCube.direction().every((x, i) => Math.abs(x - expected[i]) < .001), expected);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  for (const [name, expected] of [
    ['front', [0, 0, 1]],
    ['top-front', [0, Math.SQRT1_2, Math.SQRT1_2]],
    ['right-top-front', Array(3).fill(1 / Math.sqrt(3))],
  ]) {
    const initial = await cubeDirection();
    await page.evaluate(() => { window.testCube.trace.length = 0; });
    const point = await cube.locator(`[data-face="${name}"]`).evaluate(group => {
      for (const polygon of group.querySelectorAll('.model-cube-hit')) {
        const bounds = polygon.getBoundingClientRect();
        if (!bounds.width || !bounds.height) continue;
        for (const i of [.5, .25, .75]) for (const j of [.5, .25, .75]) {
          const x = bounds.x + bounds.width * i, y = bounds.y + bounds.height * j;
          if (document.elementFromPoint(x, y) === polygon) return { x, y };
        }
      }
    });
    assert(point, `visible cube target for ${name}`);
    await page.mouse.click(point.x, point.y);
    await waitForDirection(expected);
    const trace = await page.evaluate(() => window.testCube.trace);
    assert(trace.some(sample => distance(sample, initial) > .025 && distance(sample, expected) > .025), `${name} passes through an intermediate angle`);
  }

  const retarget = await cube.evaluate(async svg => {
    const { direction, trace } = window.testCube;
    const initial = direction();
    const select = face => svg.querySelector(`[data-face="${face}"]`).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    trace.length = 0;
    select('right');
    return new Promise(resolve => {
      const start = performance.now();
      function tick() {
        const current = direction();
        if (Math.hypot(...current.map((x, i) => x - initial[i])) > .06 || performance.now() - start > 1000) {
          select('top');
          resolve(current);
        } else requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    });
  });
  assert(distance(retarget, [1, 0, 0]) > .1, 'the new direction was selected during a turn');
  await waitForDirection([0, 1, 0]);
  assert((await page.evaluate(() => window.testCube.trace)).every(sample => distance(sample, [1, 0, 0]) > .06), 'the interrupted turn does not finish');

  const modelCanvas = page.locator('.model-canvas-area canvas');
  const bounds = await modelCanvas.boundingBox();
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await cube.locator('[data-face="front"]').dispatchEvent('keydown', { key: 'Enter' });
  await page.waitForFunction(() => window.testCube.direction()[1] < .99);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width / 2 + 60, bounds.y + bounds.height / 2 - 20, { steps: 3 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  assert(distance(await cubeDirection(), [0, 0, 1]) > .1, 'dragging the viewport interrupts the turn');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  const reduced = await cube.evaluate(svg => {
    svg.querySelector('[data-face="front"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    return window.testCube.direction();
  });
  assert(distance(reduced, [0, 0, 1]) < .001, 'reduced-motion mode applies the view immediately');

  for (const side of ['top', 'bottom']) {
    await cube.locator(`[data-face="right-${side}-front"]`).dispatchEvent('keydown', { key: 'Enter' });
    const { overlap, clearRim } = await cube.evaluate(svg => {
      const rim = [...svg.querySelectorAll('.model-ring-rim')].find(rim => rim.getBoundingClientRect().width);
      const faces = [...svg.querySelectorAll('.model-cube-face')].filter(face => face.getBoundingClientRect().width);
      const screen = svg.getScreenCTM();
      let overlap, clearRim;
      for (let i = 0; i < 120; i++) {
        const angle = i * Math.PI / 60;
        const point = new DOMPoint(Math.cos(angle) * rim.rx.baseVal.value,
          rim.cy.baseVal.value + Math.sin(angle) * rim.ry.baseVal.value);
        const { x, y } = point.matrixTransform(screen);
        const target = document.elementFromPoint(x, y);
        const onFace = faces.some(face => face.isPointInFill(point));
        const sample = { x, y, ring: Boolean(target?.closest('.model-ring')), cube: Boolean(target?.closest('.model-cube-target')) };
        if (onFace) overlap ??= sample;
        else if (sample.ring) clearRim ??= sample;
      }
      return { overlap, clearRim };
    });
    assert(overlap && clearRim, `the ${side} view has overlapping and unobstructed portions of the ring`);
    assert(side === 'bottom' ? overlap.ring : overlap.cube, `the nearer surface receives hits when viewed from the ${side}`);
    const point = side === 'bottom' ? overlap : clearRim;
    const before = await cubeDirection();
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.mouse.move(point.x - 36, point.y + 36, { steps: 3 });
    await page.mouse.up();
    const rotated = await cubeDirection();
    assert(distance(before, rotated) > .3, `the ring turns when dragged from the ${side}`);
    assert(Math.abs(before[1] - rotated[1]) < .001, 'dragging the ring preserves the camera elevation');
    await page.mouse.move(point.x - 55, point.y + 45);
    assert(distance(await cubeDirection(), rotated) < .001, 'releasing the ring ends the drag');
  }

  await page.evaluate(() => window.testCube.disconnect());
  await checkMeasurement(page);
  assert.deepEqual(errors, []);
  console.log('Model orientation and measurement checks passed.');
} finally {
  await browser?.close();
  await vite.close();
}
