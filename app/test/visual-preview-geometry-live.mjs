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
  const comment = number => editor.getByLabel('批注 ' + number + ' 内容');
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
  const at = (x, y) => ({ x: frame.x + frame.width * x, y: frame.y + frame.height * y });
  async function draw(start, end) {
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 6 });
    await page.mouse.up();
  }
  const hasFocus = input => input.evaluate(node => document.activeElement === node);
  await draw(at(.35, .35), at(.55, .55));
  assert.equal(await hasFocus(comment(1)), true, 'the first numbered comment receives the caret');
  await page.keyboard.insertText('标记一');
  await draw(at(.62, .58), at(.79, .73));
  assert.equal(await hasFocus(comment(2)), true, 'a second draw transfers focus to the new mark');
  await page.keyboard.insertText('标记二');
  await editor.getByRole('button', { name: '矩形', exact: true }).focus();
  await page.mouse.move(2, 10);
  await comment(1).waitFor({ state: 'hidden' });
  const interior = at(.45, .45);
  await page.mouse.move(interior.x, interior.y);
  await comment(1).waitFor();
  const card = await comment(1).boundingBox();
  await page.mouse.move(card.x + card.width / 2, card.y + card.height / 2, { steps: 9 });
  await page.waitForTimeout(320);
  assert.equal(await comment(1).isVisible(), true, 'the comment stays open while moving from rectangle interior to its card');
  assert.equal(await hasFocus(comment(1)), false, 'hover reveals the comment without moving focus');
  await editor.getByRole('checkbox', { name: '追加批注' }).uncheck();
  await draw(at(.24, .55), at(.32, .64));
  assert.equal(await comment(3).count(), 0, 'drawing with append off creates no numbered comment');
  const beforeClose = await image.boundingBox();
  await editor.getByRole('button', { name: '保存批注' }).click();
  await editor.waitFor({ state: 'hidden' });
  assert.deepEqual(await image.boundingBox(), beforeClose);

  const saved = await page.evaluate(() => window.saved);
  assert.deepEqual([saved.width, saved.height], [32, 32]);
  assert.ok(saved.image.startsWith('data:image/png;'));
  assert.equal(saved.marks[0].type, 'rect');
  assert.equal(saved.marks[0].comment, '标记一');
  assert.equal(saved.marks[1].comment, '标记二');
  assert.equal(saved.marks[2].number, undefined);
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
  await editor.getByRole('button', { name: '关闭批注' }).click();
  await editor.waitFor({ state: 'hidden' });

  await page.evaluate(() => {
    document.querySelector('#host').style.cssText = 'width: 450px; margin-left: 130px;';
    window.selectPreview('image');
  });
  await page.getByRole('button', { name: '适应窗口', exact: true }).click();
  for (let count = 0; count < 20; count++) await page.getByRole('button', { name: '放大', exact: true }).click();
  await annotate.click();
  await editor.waitFor();
  const clipped = await noteStage.boundingBox();
  await draw({ x: clipped.x + 70, y: clipped.y + clipped.height / 2 }, {
    x: clipped.x - 35, y: clipped.y + clipped.height / 2 + 35,
  });
  assert.equal(await hasFocus(comment(1)), true);
  const clippedCard = await comment(1).boundingBox();
  assert.ok(clippedCard.x >= clipped.x && clippedCard.x + clippedCard.width <= clipped.x + clipped.width,
    'autofocus keeps the comment inside the viewport even if its badge was drawn offscreen');
  await editor.getByRole('button', { name: '关闭批注' }).click();
  await editor.waitFor({ state: 'hidden' });

  await page.evaluate(() => { document.querySelector('#host').style.cssText = ''; });
  await page.getByRole('button', { name: '适应窗口', exact: true }).click();
  await annotate.click();
  await editor.waitFor();
  const toolFrame = await noteFrame.boundingBox();
  const toolPoint = (x, y) => ({ x: toolFrame.x + toolFrame.width * x, y: toolFrame.y + toolFrame.height * y });
  await editor.getByRole('button', { name: '箭头', exact: true }).click();
  await draw(toolPoint(.26, .4), toolPoint(.52, .4));
  assert.equal(await hasFocus(comment(1)), true);
  await page.keyboard.insertText('箭头说明');
  await editor.getByRole('button', { name: '画笔', exact: true }).click();
  await draw(toolPoint(.58, .65), toolPoint(.77, .65));
  assert.equal(await hasFocus(comment(2)), true);
  await page.keyboard.insertText('画笔说明');
  await editor.getByRole('button', { name: '文字', exact: true }).click();
  const labelPoint = toolPoint(.62, .85);
  await page.mouse.click(labelPoint.x, labelPoint.y);
  const label = editor.getByLabel('画面上的文字');
  assert.equal(await hasFocus(label), true);
  await page.keyboard.insertText('图片文字');
  await label.press('Enter');
  assert.equal(await comment(3).count(), 0, 'the text tool keeps its own label editor');
  await editor.getByRole('button', { name: '保存批注' }).click();
  await editor.waitFor({ state: 'hidden' });
  await page.evaluate(() => window.openSavedNote());
  const viewer = page.getByRole('dialog', { name: '查看画面批注' });
  const savedImage = await viewer.locator('.visual-note-frame').boundingBox();
  for (const [x, y, text] of [[.45, .4, '箭头说明'], [.68, .65, '画笔说明']]) {
    const savedComment = viewer.getByText(text, { exact: true });
    await savedComment.waitFor({ state: 'hidden' });
    await page.mouse.move(savedImage.x + savedImage.width * x, savedImage.y + savedImage.height * y);
    await savedComment.waitFor();
  }
  console.log('Annotation preserved the frame, captured the selected sprite frame, and opened and focused comments at the correct marks.');
} finally {
  await browser?.close();
  await vite.close();
}
