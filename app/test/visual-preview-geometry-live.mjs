// Run with Node 24 and the Playwright package used by prototype/*-check.cjs.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const { chromium } = createRequire(import.meta.url)(process.env.GAMESPARKER_PLAYWRIGHT || 'playwright');
const root = fileURLToPath(new URL('../', import.meta.url));
const vite = await createServer({ root, server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
let browser;
try {
  await vite.listen();
  browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage({ viewport: { width: 690, height: 680 }, reducedMotion: 'reduce' });
  await page.goto(vite.resolvedUrls.local[0] + 'test/visual-preview.fixture.html');
  await page.waitForFunction(() => Boolean(window.selectPreview));
  await page.evaluate(() => window.selectPreview('image'));

  const preview = page.locator('.image-view-stage > .preview-canvas');
  const image = preview.locator('.image-frame');
  const editor = page.getByRole('dialog', { name: '画面批注', exact: true });
  const noteStage = editor.locator('.visual-note-stage');
  const noteFrame = editor.locator('.visual-note-frame');
  const annotate = page.getByRole('button', { name: '画面批注', exact: true });
  await preview.getByRole('img').evaluate(img => img.decode());

  async function checkView() {
    assert.deepEqual(await noteStage.boundingBox(), await preview.boundingBox());
    assert.deepEqual(await noteFrame.boundingBox(), await image.boundingBox());
    const background = element => element.evaluate(node => getComputedStyle(node).background);
    assert.equal(await background(noteStage), await background(preview));
    assert.equal(await background(noteFrame), await background(image));
  }

  await annotate.click();
  await editor.waitFor();
  await checkView();
  await editor.getByRole('button', { name: '关闭批注' }).click();
  await editor.waitFor({ state: 'hidden' });

  await page.getByLabel('预览背景').selectOption('white');
  const initial = await image.boundingBox();
  for (let count = 0; count < 3; count++) await page.getByRole('button', { name: '放大', exact: true }).click();
  const zoomed = await image.boundingBox();
  const center = { x: zoomed.x + zoomed.width / 2, y: zoomed.y + zoomed.height / 2 };
  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  await page.mouse.move(center.x + 54, center.y - 29, { steps: 5 });
  await page.mouse.up();
  const panned = await image.boundingBox();
  assert.ok(panned.width > initial.width && panned.x > zoomed.x && panned.y < zoomed.y);

  await annotate.click();
  await editor.waitFor();
  await checkView();
  await page.setViewportSize({ width: 770, height: 620 });
  await checkView();
  const frame = await noteFrame.boundingBox();
  const start = { x: frame.x + frame.width * .35, y: frame.y + frame.height * .35 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + frame.width * .2, start.y + frame.height * .2, { steps: 5 });
  await page.mouse.up();
  const beforeClose = await image.boundingBox();
  await editor.getByRole('button', { name: '保存批注' }).click();
  await editor.waitFor({ state: 'hidden' });
  assert.deepEqual(await image.boundingBox(), beforeClose);

  const saved = await page.evaluate(() => window.saved);
  assert.deepEqual([saved.width, saved.height], [32, 32]);
  assert.ok(saved.image.startsWith('data:image/png;'));
  assert.equal(saved.marks[0].type, 'rect');
  for (const [point, expected] of saved.marks[0].points.map((point, index) => [point, index ? .55 : .35])) {
    assert.ok(Math.abs(point.x - expected) < .003 && Math.abs(point.y - expected) < .003);
  }
  assert.equal(saved.imageViewport, undefined);

  await page.evaluate(() => window.selectPreview('sequence'));
  const strip = preview.locator('.sequence-strip');
  await strip.evaluate(img => img.decode());
  await page.getByRole('slider', { name: '当前帧' }).press('End');
  await annotate.click();
  await editor.waitFor();
  await checkView();
  const lastFrame = await strip.evaluate(img => {
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth / 8;
    canvas.height = img.naturalHeight;
    canvas.getContext('2d').drawImage(img, canvas.width * 7, 0, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  });
  assert.equal(await noteFrame.locator('img').getAttribute('src'), lastFrame);
  console.log('Annotation preserved the frame at fit, zoom and pan, including after resize, and captured the selected sprite frame.');
} finally {
  await browser?.close();
  await vite.close();
}
