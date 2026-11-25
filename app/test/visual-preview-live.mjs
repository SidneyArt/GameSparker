import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { asepriteImage, asepriteInfo } from '../server/aseprite.ts';

const { chromium } = createRequire(import.meta.url)(process.env.GAMESPARKER_PLAYWRIGHT || 'playwright');
const appRoot = fileURLToPath(new URL('../', import.meta.url));
const vite = await createServer({ root: appRoot, server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
let browser;
try {
  await vite.listen();
  browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  let page = await browser.newPage({ viewport: { width: 480, height: 640 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const ase = await readFile(new URL('./fixtures/media/test-sprite.aseprite', import.meta.url));
  const durations = asepriteInfo(ase).frames.map(frame => frame.duration);
  await page.route('**/api/fixture/sprite-info', route => route.fulfill({ json: durations }));
  await page.route('**/api/fixture/sprite-frames/*', async route => route.fulfill({ contentType: 'image/png',
    body: await asepriteImage(ase, Number(new URL(route.request().url()).pathname.split('/').at(-1))) }));
  await page.goto(vite.resolvedUrls.local[0] + 'test/visual-preview.fixture.html');
  await page.waitForFunction(() => Boolean(window.selectPreview));
  const show = kind => page.evaluate(kind => window.selectPreview(kind), kind);
  const button = (name, root = page) => root.getByRole('button', { name, exact: true });
  let editor = page.getByRole('dialog', { name: '画面批注', exact: true });
  async function save(note = '调整画面') {
    await button('文字', editor).click();
    await editor.locator('.visual-note-frame').click();
    const caption = editor.getByLabel('画面上的文字');
    await caption.fill(note);
    await caption.press('Enter');
    await button('保存批注', editor).click();
    return page.evaluate(() => window.saved.source);
  }
  async function rgb(x, y) {
    return page.evaluate(async ([x,y]) => {
      const img = new Image(); img.src = window.saved.image; await img.decode();
      const canvas = document.createElement('canvas'); canvas.width = img.width; canvas.height = img.height;
      const ctx = canvas.getContext('2d'); ctx.drawImage(img, 0, 0);
      return [...ctx.getImageData(Math.floor(img.width*x), Math.floor(img.height*y),1,1).data].slice(0,3);
    }, [x,y]);
  }
  async function checkViewport(selector) {
    const dialog = await editor.boundingBox();
    const viewport = await page.locator(selector).boundingBox();
    assert.deepEqual(dialog, viewport, 'annotation editor fills the preview viewport');
  }
  await show('image');
  // Keep the test's normalized drawing points inside the visible canvas at this zoom.
  for (let i = 0; i < 3; i++) await button('放大').click();
  await button('G').click();
  assert.equal(await page.locator('.image-view-toolbar').evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
  await button('画面批注').click();
  await checkViewport('.image-view-stage');
  const frame = editor.locator('.visual-note-frame');
  const label = editor.getByLabel('画面上的文字');
  const ink = editor.getByLabel('批注颜色');
  const undo = button('撤销', editor), redo = button('重做', editor);
  const snapshot = () => frame.locator('canvas').evaluate(canvas => canvas.toDataURL());
  const blank = await snapshot();
  assert(await undo.isDisabled() && await redo.isDisabled());
  async function drag([x, y], [endX, endY]) {
    const box = await frame.boundingBox();
    await page.mouse.move(box.x + box.width * x, box.y + box.height * y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * endX, box.y + box.height * endY, { steps: 10 });
    await page.mouse.up();
  }
  async function position(x, y) {
    const box = await frame.boundingBox();
    return { x: x * box.width, y: y * box.height };
  }
  async function writeLabel(value) {
    await label.fill(value);
    const typing = await snapshot();
    await label.press('Enter');
    assert(await snapshot() === typing, `confirmation preserves the position, color and glyphs of ${value}`);
  }
  const shapes = [
    { tool: '矩形', ink: '#22c55e', from: [.12,.26], to: [.34,.44], grab: [.22,.35], move: [.26,.38] },
    { tool: '箭头', ink: '#3b82f6', from: [.49,.18], to: [.73,.38], grab: [.61,.28], move: [.66,.31] },
    { tool: '画笔', ink: '#f59e0b', from: [.13,.60], to: [.36,.77], grab: [.245,.685], move: [.295,.725] },
  ];
  // Numbered comments are covered by visual-preview-geometry-live.mjs.
  await editor.getByLabel('追加批注').uncheck();
  await drag(shapes[0].from, shapes[0].to);
  assert(await undo.isEnabled(), 'drawing creates a history entry');
  await page.keyboard.press('Control+z');
  await page.waitForFunction(expected => document.querySelector('.visual-note-dialog[open] .visual-note-frame canvas')?.toDataURL() === expected,
    blank, { timeout: 3000 });
  assert(await redo.isEnabled(), 'a new box can be undone from the canvas');
  for (const shape of shapes) {
    await button(shape.tool, editor).click();
    await ink.fill(shape.ink);
    await drag(shape.from, shape.to);
  }
  await button('文字', editor).click();
  await ink.fill('#ec4899');
  await frame.click({ position: await position(.56,.56) });
  await writeLabel('调整这里');
  const allMarks = await snapshot();
  await undo.click();
  for (let i = 0; i < 3; i++) await page.keyboard.press('Control+z');
  // Canvas painting runs in an effect after the history state commits.
  await page.waitForFunction(blank => document.querySelector('.visual-note-dialog[open] .visual-note-frame canvas')?.toDataURL() === blank,
    blank, { timeout: 3000 });
  assert(await undo.isDisabled());
  await redo.click();
  await page.keyboard.press('Control+Shift+z');
  await page.keyboard.press('Control+y');
  await redo.click();
  assert(await snapshot() === allMarks, 'repeated redo restores every mark');
  assert(await redo.isDisabled());
  await undo.click();
  await frame.click({ position: await position(.56,.56) });
  await writeLabel('移动这段文字');
  assert(await redo.isDisabled(), 'a new edit replaces the discarded redo branch');

  await button('选择并移动', editor).click();
  for (const shape of shapes) {
    await drag(shape.grab, shape.move);
    assert.equal(await ink.inputValue(), shape.ink);
  }
  await drag([.58,.58], [.62,.65]);
  assert.equal(await ink.inputValue(), '#ec4899');
  // Selection outlines are painted on the canvas and disappear when traversing history.
  await frame.click({ position: await position(.82,.84) });
  const moved = await snapshot();
  await undo.click(); assert(await snapshot() !== moved, 'undo restores the original position');
  await redo.click();
  await page.waitForFunction(expected => document.querySelector('.visual-note-dialog[open] .visual-note-frame canvas')?.toDataURL() === expected,
    moved, { timeout: 3000 });
  const selectText = async () => frame.click({ position: await position(.62,.65) });
  await selectText();
  await ink.fill('#06b6d4');
  await page.keyboard.press('Control+z');
  await selectText(); assert.equal(await ink.inputValue(), '#ec4899');
  await page.keyboard.press('Control+y');
  await selectText(); assert.equal(await ink.inputValue(), '#06b6d4');
  await frame.dblclick({ position: await position(.62,.65) });
  assert.equal(await label.inputValue(), '移动这段文字');
  await label.fill('放弃这次修改');
  await label.press('Escape');
  await frame.dblclick({ position: await position(.62,.65) });
  await writeLabel('调整文字内容');

  await page.locator('#workspace-tab').click();
  await button('引用到会话', editor).click();
  const note = await page.evaluate(() => ({ marks: window.saved.marks, text: window.saved.text, attached: window.attached }));
  assert.deepEqual(note.marks.map(mark => mark.type), ['rect', 'arrow', 'pen', 'text']);
  assert.deepEqual(note.marks.map(mark => mark.color), [...shapes.map(shape => shape.ink), '#06b6d4']);
  assert.equal(note.marks[3].text, '调整文字内容');
  for (const [index, [x, y]] of [[.16,.29],[.54,.21],[.18,.64],[.60,.63]].entries()) {
    const actual = note.marks[index].points[0];
    assert(Math.abs(actual.x - x) < .012 && Math.abs(actual.y - y) < .012, JSON.stringify({ index, actual, x, y }));
  }
  assert.equal(note.attached, true);
  assert.deepEqual(await rgb(.5,.5), [255,0,0]);
  assert.deepEqual(await rgb(.04,.04), [0,255,0]);
  assert.deepEqual(await rgb(.95,.95), [0,0,255]);
  await show('sequence');
  await page.getByRole('slider', { name: '当前帧' }).press('End');
  await button('画面批注').click(); assert.match(await save(), /第 8\/8 帧/);
  assert.equal(await page.evaluate(() => window.saved.width / window.saved.height), 1);
  await show('aseprite'); await button('序列帧预览').click();
  const sequence = page.getByRole('dialog', { name: 'Aseprite 序列帧预览' });
  await sequence.locator('input[type=range]:enabled').press('End');
  await button('画面批注', sequence).click(); assert.match(await save(), new RegExp('第 ' + durations.length + '/' + durations.length + ' 帧'));
  assert(await sequence.isVisible());
  await button('关闭序列帧预览', sequence).click();
  await show('compare');
  await button('画面批注').click(); assert.match(await save(), /V1 ↔ V2 · 并排/);
  // The narrow viewport stacks the two independent previews vertically.
  assert.deepEqual(await rgb(.5,.25), [255,0,0]); assert.deepEqual(await rgb(.5,.75), [0,0,255]);
  async function compareMode(mode) {
    await page.getByLabel('对比方式', { exact: true }).selectOption(mode);
  }
  await compareMode('overlay');
  await button('画面批注').click(); assert.match(await save(), /V1 ↔ V2 · 叠加 50%/);
  const [r,g,b] = await rgb(.5,.5); assert(r >= 126 && r <= 129 && b >= 126 && b <= 129 && g === 0);
  await compareMode('wipe');
  const compare = await page.locator('.comparison').boundingBox();
  const wipe = await page.locator('.comparison .model-wipe').boundingBox();
  await page.mouse.move(wipe.x + wipe.width/2, wipe.y + wipe.height/2); await page.mouse.down();
  await page.mouse.move(compare.x + compare.width*.72, compare.y + compare.height/2); await page.mouse.up();
  await button('画面批注').click(); assert.match(await save(), /V1 ↔ V2 · 擦除 72%/);
  assert.deepEqual(await rgb(.68,.5), [255,0,0]); assert.deepEqual(await rgb(.76,.5), [0,0,255]);
  await show('model'); await button('两点测量').click();
  const modelCanvas = page.locator('.model-canvas-area canvas');
  const bounds = await modelCanvas.boundingBox();
  for (const x of [.48,.52,.50,.44,.56]) {
    await modelCanvas.click({ position: { x: bounds.width*x, y: bounds.height*.54 } });
    if (await page.locator('.model-measure-lines circle').count() === 2) break;
  }
  const dot = page.locator('.model-measure-lines circle').first();
  const point = await dot.evaluate(el => [el.cx.baseVal.value/el.ownerSVGElement.clientWidth, el.cy.baseVal.value/el.ownerSVGElement.clientHeight]);
  assert.equal(await page.locator('.model-measure-lines circle').count(), 2);
  await button('画面批注').click();
  await checkViewport('.model-body');
  assert.deepEqual(await editor.locator('.visual-note-frame').boundingBox(), bounds, 'frozen scene keeps its original position and size');
  assert.match(await save(), /test-cube.glb/);
  const color = await rgb(...point);
  assert(!(color[2] > color[0] + 50 && color[1] > color[0] + 30), 'measurement color is absent from the frozen GLB view');
  await show('video');
  await page.locator('video').evaluate(async video => { await video.play(); video.pause(); video.currentTime = .3; });
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v && !v.seeking && v.readyState >= 2; });
  await button('画面批注').click(); assert.match(await save(), /0.300 秒/);
  // Tab capture uses the browser compositor; WebGL verification above uses SwiftShader.
  await browser.close();
  browser = await chromium.launch({ channel: 'chrome', args: ['--disable-gpu', '--enable-usermedia-screen-capturing',
    '--auto-accept-this-tab-capture', '--auto-select-desktop-capture-source=GameSparker preview tests',
    '--auto-select-tab-capture-source-by-title=GameSparker preview tests'] });
  page = await browser.newPage({ viewport: { width: 480, height: 640 } });
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/api/fixture/html-preview', route => route.fulfill({ contentType: 'text/html', body: '<body style="background:#00f">GameSparker<output></output><script>setInterval(() => document.querySelector("output").textContent = Date.now(), 150)</script></body>' }));
  await page.goto(vite.resolvedUrls.local[0] + 'test/visual-preview.fixture.html');
  await page.waitForFunction(() => Boolean(window.selectPreview));
  editor = page.getByRole('dialog', { name: '画面批注', exact: true });
  await show('html');
  await page.frameLocator('iframe').getByText('GameSparker').waitFor();
  await button('画面批注').click();
  await editor.or(page.getByRole('alert')).first().waitFor();
  assert(await editor.isVisible(), await page.locator('body').innerText());
  assert.match(await save(), /game.html/);
  const croppedPixel = await rgb(.5,.5); assert(croppedPixel[0] < 25 && croppedPixel[1] < 25 && croppedPixel[2] > 230, 'tab capture contains the blue game frame');
  await page.evaluate(() => Object.defineProperty(window, 'CropTarget', { value: undefined }));
  await button('画面批注').click();
  await page.getByRole('alert').filter({ hasText: '区域捕获' }).waitFor();
  await page.getByLabel('选择批注截图').setInputFiles(fileURLToPath(new URL('./fixtures/media/test-crystal.png', import.meta.url)));
  assert.match(await save(), /导入截图 test-crystal.png/);
  assert.deepEqual(errors, []);
  console.log('Visual preview annotation checks passed.');
} finally {
  await browser?.close();
  await vite.close();
}
