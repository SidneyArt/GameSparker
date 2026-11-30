import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, mkdtempDisposable, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.GAMESPARKER_PLAYWRIGHT || 'playwright');
const target = new URL(process.env.GAMESPARKER_STUDIO_TEST_URL || 'http://127.0.0.1:7860/');
const browser = await chromium.launch({ channel: 'chrome', args: ['--mute-audio', '--disable-extensions'] });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  let clipboard = [];
  await page.context().exposeBinding('writeFixtureClipboard', (_source, items) => { clipboard = items; });
  await page.context().exposeBinding('readFixtureClipboard', () => clipboard);
  await page.context().addInitScript(() => {
    const blocked = () => { if (window.blockFixtureClipboard) throw new DOMException('Fixture permission denied', 'NotAllowedError'); };
    const write = async items => {
      blocked();
      await window.writeFixtureClipboard(await Promise.all(items.map(item => Promise.all(item.types.map(async name => {
        const blob = await item.getType(name);
        return { name, mime: blob.type, bytes: [...new Uint8Array(await blob.arrayBuffer())] };
      })))));
    };
    Object.defineProperty(navigator, 'clipboard', { value: {
      write,
      async read() {
        blocked();
        const items = await window.readFixtureClipboard();
        return items.map(entries => new ClipboardItem(Object.fromEntries(entries.map(({ name, mime, bytes }) =>
          [name, new Blob([Uint8Array.from(bytes)], { type: mime })]))));
      },
      writeText: value => write([new ClipboardItem({ 'text/plain': new Blob([value], { type: 'text/plain' }) })]),
    } });
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => {
    if (response.url().startsWith(target.origin) && response.status() >= 400) errors.push(`${response.status()} ${new URL(response.url()).pathname}`);
  });
  await page.addInitScript(() => {
    // Keep the real FileSystemHandle and IndexedDB behavior while replacing the OS pickers for this profile.
    const fixtureDirectory = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('farm-exports', { create: true });
    window.showDirectoryPicker = fixtureDirectory;
    window.showSaveFilePicker = async ({ startIn, suggestedName }) => {
      if (!startIn || !await startIn.isSameEntry(await fixtureDirectory())) throw new Error('The save picker did not start in the connected directory.');
      return startIn.getFileHandle(suggestedName, { create: true });
    };
    window.showOpenFilePicker = async () => [await (await navigator.storage.getDirectory()).getFileHandle('local-preview.html')];
  });
  const rail = page.getByRole('navigation', { name: '项目', exact: true });
  const versionHeading = page.getByRole('heading', { name: '版本管理', exact: true });
  const game = page.locator('.browser-viewport iframe');

  await page.goto(target.href);
  const skipSetup = page.getByRole('button', { name: '跳过', exact: true });
  const startSetup = page.getByRole('button', { name: '开始连接', exact: true });
  async function matchingSetupActions(primary) {
    await primary.waitFor();
    const [secondaryBounds, primaryBounds] = await Promise.all([skipSetup.boundingBox(), primary.boundingBox()]);
    assert(secondaryBounds && primaryBounds);
    assert.equal(secondaryBounds.width, primaryBounds.width);
    assert.equal(secondaryBounds.height, primaryBounds.height);
    assert.equal(secondaryBounds.y, primaryBounds.y);
    assert(primaryBounds.x + primaryBounds.width <= page.viewportSize().width);
  }
  await page.setViewportSize({ width: 320, height: 667 });
  await matchingSetupActions(startSetup);
  await startSetup.click();
  await page.getByRole('heading', { name: '连接 Agent', exact: true }).waitFor();
  const finishSetup = page.locator('.provider-setup-actions .provider-setup-enter');
  await matchingSetupActions(finishSetup);
  await page.setViewportSize({ width: 1440, height: 900 });
  await matchingSetupActions(finishSetup);
  await page.getByRole('button', { name: '上一步', exact: true }).click();
  await matchingSetupActions(startSetup);
  await startSetup.click();
  await skipSetup.click();
  for (const [name, selector, viewport] of [
    ['像素农场', '#landscape', '956×440'],
    ['窗畔晨昏', '#scene'],
    ['糖果三消', '#reset', '440×956'],
  ]) {
    const tile = rail.getByRole('button', { name, exact: true });
    const icon = tile.locator('.project-icon img');
    await icon.waitFor();
    await page.waitForFunction(element => element.naturalWidth === 128 && element.naturalHeight === 128, await icon.elementHandle());
    await tile.click();
    await game.contentFrame().locator(selector).waitFor({ state: 'attached' });
    if (viewport) await page.getByText(`视口 ${viewport} CSS px`, { exact: true }).waitFor();
  }
  await rail.getByRole('button', { name: '像素农场', exact: true }).click();
  const farm = new URL(page.url());
  assert.equal(farm.searchParams.get('view'), 'workspace');
  await page.getByRole('button', { name: '资产库', exact: true }).click();
  await page.getByRole('article', { name: '游戏设计.md', exact: true }).waitFor();
  const library = page.getByRole('main', { name: '资产库', exact: true });
  await library.getByRole('navigation', { name: '资源目录路径' }).getByText('根目录', { exact: true }).waitFor();
  const materialsFolder = library.getByRole('button', { name: '打开文件夹 素材', exact: true });
  const assetsOnly = library.getByRole('switch', { name: '仅展示资源', exact: true });
  const imageFilter = library.getByRole('button', { name: '按类型筛选', exact: true });
  const nestedImage = library.getByRole('article', { name: '农场扩建图集.webp', exact: true });
  await materialsFolder.waitFor();
  assert.equal(await assetsOnly.isChecked(), false);
  assert.equal(await nestedImage.count(), 0);
  async function filterImages() {
    await imageFilter.click();
    await library.getByRole('button', { name: '图片', exact: true }).click();
    await nestedImage.waitFor();
    assert.equal(await assetsOnly.isChecked(), true);
    assert.equal(await materialsFolder.count(), 0);
  }
  await filterImages();
  await library.getByRole('button', { name: '清除类型', exact: true }).click();
  await materialsFolder.waitFor();
  assert.equal(await assetsOnly.isChecked(), false);
  await filterImages();
  await library.getByRole('button', { name: '清空筛选', exact: true }).click();
  await materialsFolder.waitFor();
  assert.equal(await assetsOnly.isChecked(), false);
  const allAssets = page.getByRole('complementary', { name: '资产库目录', exact: true })
    .getByRole('button', { name: '全部资源', exact: true });
  await allAssets.click();
  const sourceDesign = await page.evaluate(async projectId => {
    const gallery = await fetch('/api/projects/' + projectId + '/gallery').then(r => r.json());
    return gallery.assets.find(asset => asset.latest.filename === '游戏设计.md').latest.sha256;
  }, farm.searchParams.get('project'));

  await page.getByRole('article', { name: '农场扩建图集.webp', exact: true }).dblclick();
  await page.getByRole('button', { name: '小工具', exact: true }).click();
  await page.getByRole('button', { name: '像素风格处理工具', exact: true }).click();
  const dither = page.getByRole('checkbox', { name: '抖动', exact: true });
  assert.equal(await dither.isChecked(), false);
  await dither.check();
  assert.equal(await dither.isChecked(), true);
  await page.getByRole('button', { name: '返回原图预览', exact: true }).click();
  await page.getByRole('button', { name: '小工具', exact: true }).click();
  await page.getByRole('button', { name: '像素风格处理工具', exact: true }).click();
  assert.equal(await dither.isChecked(), false);
  await page.getByRole('button', { name: '返回原图预览', exact: true }).click();
  await page.getByRole('button', { name: '返回资产库', exact: true }).click();

  const farmId = farm.searchParams.get('project');
  {
    await using fixture = await mkdtempDisposable(join(tmpdir(), 'gs-web-folder-drop-'));
    const pack = join(fixture.path, '素材包');
    const sibling = join(fixture.path, '说明.md');
    await mkdir(join(pack, '场景'), { recursive: true });
    await mkdir(join(pack, '空目录'));
    await writeFile(join(pack, '场景', '布置.md'), '# Nested asset');
    await writeFile(sibling, '# Separate file');
    const gallery = page.getByRole('main', { name: '资产库', exact: true });
    const bounds = await gallery.boundingBox();
    assert(bounds);
    const client = await context.newCDPSession(page);
    try {
      const drop = { x: Math.round(bounds.x + bounds.width / 2), y: Math.round(bounds.y + bounds.height / 2),
        data: { items: [], files: [pack, sibling], dragOperationsMask: 1 } };
      for (const type of ['dragEnter', 'dragOver', 'drop']) await client.send('Input.dispatchDragEvent', { ...drop, type });
      await page.locator('.library-toast').getByText(/已创建 1 个文件夹/).waitFor();
      const imported = await (await page.request.get(new URL('/api/projects/' + farmId + '/gallery', target).href)).json();
      assert(imported.folders.includes('素材包/空目录'));
      const asset = imported.assets.find(item => item.folder === '素材包/场景' && item.latest.filename === '布置.md');
      assert(asset);
      assert.equal(await (await page.request.get(new URL(asset.latest.fileUrl, target).href)).text(), '# Nested asset');
      assert(imported.assets.some(item => item.folder === '' && item.latest.filename === '说明.md'));
    } finally {
      await client.detach();
    }
  }

  const farmActors = page.getByRole('article', { name: '农夫与小动物动作图集.png', exact: true });
  const loadActors = () => page.evaluate(async id => {
    const { assets } = await (await fetch(`/api/projects/${id}/gallery`)).json();
    return assets.find(asset => asset.latest.filename === '农夫与小动物动作图集.png');
  }, farmId);
  const originalActors = await loadActors();
  await farmActors.dblclick();
  const detailToggle = page.getByRole('button', { name: '切换详情面板', exact: true });
  if (await detailToggle.getAttribute('aria-expanded') === 'false') await detailToggle.click();
  const inspectorTabs = page.getByRole('navigation', { name: '资源详情页签', exact: true });
  await inspectorTabs.getByRole('button', { name: '版本', exact: true }).click();
  const originalRow = page.locator('.version-item').filter({ hasText: 'V1' });
  const publishVersion = page.getByRole('button', { name: '确认提交资源库', exact: true });
  await publishVersion.click();
  await originalRow.getByText('库内当前版', { exact: true }).waitFor();
  const picker = page.waitForEvent('filechooser');
  await page.locator('.detail-scroll').getByRole('button', { name: '导入更新草稿', exact: true }).click();
  await (await picker).setFiles({ name: originalActors.latest.filename, mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGOUWJfKwMDAxAAGAA3hAS/dfm4LAAAAAElFTkSuQmCC', 'base64') });
  const versionBadge = page.locator('.version-label');
  await versionBadge.getByText('V2', { exact: true }).waitFor();
  assert.equal(await inspectorTabs.getByRole('button', { name: '版本', exact: true }).getAttribute('aria-pressed'), 'true');
  const draftActors = await loadActors();
  assert.equal(draftActors.id, originalActors.id);
  assert.equal(draftActors.publishedId, originalActors.latest.id);
  assert.equal(draftActors.latest.state, 'draft');
  assert.notEqual(draftActors.latest.sha256, originalActors.latest.sha256);

  await originalRow.getByRole('button', { name: '与当前选中对比' }).click();
  const match = page.getByRole('group', { name: '图像对比设置' });
  const versionPair = [await match.getByLabel('左侧版本').inputValue(), await match.getByLabel('右侧版本').inputValue()];
  assert.deepEqual(new Set(versionPair), new Set([originalActors.latest.id, draftActors.latest.id]));
  await match.getByLabel('对比方式').selectOption('wipe');
  assert.equal(await page.locator('.comparison').getAttribute('data-mode'), 'wipe');
  await page.locator('.comparison img').evaluateAll(images => Promise.all(images.map(image => image.decode())));
  if (versionPair[0] !== draftActors.latest.id) await match.getByRole('button', { name: '交换版本' }).click();
  await page.getByRole('button', { name: '返回预览', exact: true }).click();
  const v2 = page.locator('.version-item').filter({ hasText: 'V2' });
  await publishVersion.click();
  await v2.getByText('库内当前版', { exact: true }).waitFor();
  await originalRow.getByText('历史版', { exact: true }).waitFor();
  await originalRow.getByRole('button', { name: '恢复为草稿', exact: true }).click();
  await versionBadge.getByText('V3', { exact: true }).waitFor();
  const restoredActors = await loadActors();
  assert.equal(restoredActors.folder, originalActors.folder);
  assert.equal(restoredActors.latest.sha256, originalActors.latest.sha256);
  assert.equal(restoredActors.latest.state, 'draft');
  assert.equal(restoredActors.publishedId, draftActors.latest.id);
  const oldActorsFile = await page.request.get(new URL(originalActors.latest.fileUrl, target).href);
  const restoredActorsFile = await page.request.get(new URL(restoredActors.latest.fileUrl, target).href);
  assert(oldActorsFile.ok() && restoredActorsFile.ok());
  assert.deepEqual(await restoredActorsFile.body(), await oldActorsFile.body());
  await page.getByRole('button', { name: '返回资产库', exact: true }).click();

  const folderDialog = page.getByRole('dialog', { name: '资源管理器目录', exact: true });
  const openFolderConnections = async () => {
    await page.getByRole('button', { name: '更多导入方式', exact: true }).click();
    await page.getByRole('button', { name: '资源管理器目录', exact: true }).click();
  };
  await openFolderConnections();
  await folderDialog.getByRole('button', { name: '连接本机目录', exact: true }).click();
  await folderDialog.getByRole('button', { name: '选择目录', exact: true }).click();
  await folderDialog.getByRole('combobox', { name: '资产库目录', exact: true }).selectOption(originalActors.folder);
  await folderDialog.getByRole('button', { name: '连接目录', exact: true }).click();
  await folderDialog.getByRole('region', { name: 'farm-exports', exact: true }).waitFor();
  await folderDialog.getByRole('button', { name: '关闭资源管理器目录', exact: true }).click();
  await page.reload();
  await materialsFolder.waitFor();
  await allAssets.click();
  await farmActors.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '保存到本机…', exact: true }).click();
  await page.locator('.library-toast').filter({ hasText: `已将 ${originalActors.latest.filename} 保存到本机。` }).waitFor();
  const exportedActors = await page.evaluate(async filename => {
    const root = await navigator.storage.getDirectory();
    const folder = await root.getDirectoryHandle('farm-exports');
    const file = await (await folder.getFileHandle(filename)).getFile();
    const bytes = await file.arrayBuffer();
    return { length: bytes.byteLength, sha256: Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('') };
  }, originalActors.latest.filename);
  assert.deepEqual(exportedActors, { length: originalActors.latest.bytes, sha256: originalActors.latest.sha256 });
  await openFolderConnections();
  await folderDialog.getByRole('region', { name: 'farm-exports', exact: true }).getByRole('button', { name: '断开', exact: true }).click();
  await folderDialog.getByText('还没有连接目录', { exact: true }).waitFor();
  await folderDialog.getByRole('button', { name: '关闭资源管理器目录', exact: true }).click();

  const farmDesign = page.getByRole('article', { name: '游戏设计.md', exact: true });
  await farmDesign.click();
  await page.getByRole('article', { name: originalActors.latest.filename, exact: true }).click({ modifiers: ['Control'] });
  await farmDesign.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '复制文件', exact: true }).click();
  await page.locator('.library-toast').filter({ hasText: '已复制 2 个文件' }).waitFor();
  await page.getByRole('button', { name: '版本管理', exact: true }).click();
  await versionHeading.waitFor();
  await rail.getByRole('button', { name: '窗畔晨昏', exact: true }).click();
  await page.waitForURL(url => url.searchParams.get('project') !== farm.searchParams.get('project'));
  await rail.getByRole('button', { name: '像素农场', exact: true }).click();
  await versionHeading.waitFor();
  await page.goBack();
  await page.goForward();
  await versionHeading.waitFor();

  await page.getByRole('button', { name: '打开主页', exact: true }).click();
  await page.getByRole('region', { name: '模板工程', exact: true })
    .getByRole('button', { name: /像素农场/ }).click();
  const create = page.getByRole('dialog', { name: '创建模板工程' });
  await create.getByLabel('项目名称').fill('白板验证农场');
  await create.getByRole('button', { name: '创建模板工程' }).click();
  await game.waitFor();
  const copy = new URL(page.url());
  assert.notEqual(copy.searchParams.get('project'), farm.searchParams.get('project'));
  await rail.getByRole('button', { name: '白板验证农场', exact: true }).waitFor();

  const pasteTab = await page.context().newPage();
  await pasteTab.goto(copy.href);
  await pasteTab.getByRole('button', { name: '资产库', exact: true }).click();
  await pasteTab.getByRole('article', { name: '游戏设计.md', exact: true }).click({ button: 'right' });
  await pasteTab.getByRole('menuitem', { name: '粘贴文件', exact: true }).click();
  await pasteTab.getByRole('article', { name: '游戏设计 (2).md', exact: true }).waitFor();
  const pastedFiles = await pasteTab.evaluate(async ({ projectId, actors, actorFolder }) => {
    const gallery = await fetch('/api/projects/' + projectId + '/gallery').then(r => r.json());
    const design = gallery.assets.find(asset => asset.latest.filename === '游戏设计 (2).md');
    const pastedActors = actorFolder === design.folder ? actors.replace(/\.png$/, ' (2).png') : actors;
    const image = gallery.assets.find(asset => asset.folder === design.folder && asset.latest.filename === pastedActors);
    return [design.latest.sha256, image?.latest.sha256];
  }, { projectId: copy.searchParams.get('project'), actors: originalActors.latest.filename, actorFolder: originalActors.folder });
  assert.deepEqual(pastedFiles, [sourceDesign, originalActors.latest.sha256]);
  await pasteTab.close();
  await page.reload();
  await page.getByRole('button', { name: '资产库', exact: true }).click();
  await page.getByRole('article', { name: '游戏设计 (2).md', exact: true }).waitFor();
  const copyTarget = page.getByRole('article', { name: '游戏设计.md', exact: true });
  await copyTarget.click();
  await page.keyboard.press('Control+c');
  await page.locator('.library-toast').filter({ hasText: '已复制 1 个文件' }).waitFor();
  await copyTarget.evaluate(card => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', 'existing text');
    card.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
  });
  await page.getByRole('article', { name: '游戏设计 (3).md', exact: true }).waitFor();
  await page.locator('.library-toast').filter({ hasText: /已保存 1 项(素材|草稿)/ }).waitFor();
  const pasteIntoLibrary = async () => {
    await page.getByRole('complementary', { name: '资产库目录' }).getByRole('button', { name: '全部资源', exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '粘贴文件', exact: true }).click();
  };
  await page.evaluate(async url => {
    const response = await fetch(url);
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': await response.blob() })]);
  }, originalActors.latest.fileUrl);
  await pasteIntoLibrary();
  const pastedImage = page.getByRole('article', { name: '剪贴板图片.png', exact: true });
  await pastedImage.waitFor();
  await page.locator('.library-toast').filter({ hasText: /已保存 1 项(素材|草稿)/ }).waitFor();
  await pastedImage.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '复制文件', exact: true }).click();
  await page.locator('.library-toast').filter({ hasText: '已复制 1 个文件' }).waitFor();
  assert.deepEqual(clipboard[0].map(({ name }) => name).sort(), ['image/png', 'web application/x-gamesparker-assets+json']);
  await page.evaluate(() => navigator.clipboard.writeText('Plain text'));
  await pasteIntoLibrary();
  await page.locator('.library-toast').filter({ hasText: '剪贴板中没有文件。' }).waitFor();
  assert.equal(await page.getByRole('article', { name: '剪贴板图片 (2).png', exact: true }).count(), 0);
  await page.evaluate(() => { window.blockFixtureClipboard = true; });
  await copyTarget.click();
  await page.keyboard.press('Control+c');
  await page.locator('.library-toast').filter({ hasText: '已复制 1 个文件' }).waitFor();
  await pasteIntoLibrary();
  await page.getByRole('article', { name: '游戏设计 (4).md', exact: true }).waitFor();
  await page.evaluate(() => { window.blockFixtureClipboard = false; });
  await page.getByRole('article', { name: '像素农场素材工作板.canvas', exact: true }).dblclick();
  const board = page.getByRole('toolbar', { name: '白板工具' });
  const canvas = page.getByLabel('白板画布', { exact: true });
  await canvas.waitFor();
  const cards = canvas.locator('.wb-file-card');
  assert.equal(await cards.count(), 4);
  assert.equal(await board.getByRole('button', { name: '素材模板' }).isEnabled(), true);
  await cards.first().getByRole('button', { name: '在白板中打开图片' }).click();
  const image = page.getByRole('dialog');
  await image.waitFor();
  await page.keyboard.press('Escape');
  await image.waitFor({ state: 'hidden' });

  await board.getByRole('button', { name: '绘制矩形' }).click();
  const point = await canvas.evaluate(element => {
    const area = element.getBoundingClientRect();
    for (let y = area.top + 90; y < area.bottom - 90; y += 35) {
      for (let x = area.left + 24; x < area.right - 100; x += 40) {
        const empty = document.elementFromPoint(x, y);
        if (empty && element.contains(empty) && !empty.closest('.wb-node, [data-wb-ui]')) return { x, y };
      }
    }
  });
  assert(point, 'whiteboard has space for a drawing');
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + 44, point.y + 32, { steps: 4 });
  await page.mouse.up();
  const drawn = canvas.locator('.wb-node[aria-label="绘制矩形"]');
  await drawn.waitFor();
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await drawn.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '重做', exact: true }).click();
  await drawn.waitFor();

  await board.getByRole('button', { name: '生成素材' }).click();
  await page.getByRole('button', { name: '生成图片', exact: true }).click();
  const generator = canvas.getByRole('textbox', { name: '生成描述' });
  await generator.fill('一张冬季像素农场素材');
  await page.locator('.wb-status').getByText('已保存', { exact: true }).waitFor();
  const persisted = await page.evaluate(async id => {
    const gallery = await fetch(`/api/projects/${id}/gallery`).then(response => response.json());
    const board = gallery.assets.find(asset => asset.latest.filename === '像素农场素材工作板.canvas');
    if (!board) return false;
    const content = await fetch(board.latest.fileUrl).then(response => response.json());
    return content.nodes.some(node => node.prompt === '一张冬季像素农场素材') && content.nodes.some(node => node.shape === 'rectangle');
  }, copy.searchParams.get('project'));
  assert.equal(persisted, true);
  await page.reload();
  const boardTab = page.getByRole('button', { name: '像素农场素材工作板.canvas', exact: true });
  await boardTab.click();
  await canvas.waitFor();
  assert.equal(await canvas.locator('textarea[aria-label="生成描述"]').inputValue(), '一张冬季像素农场素材');
  await drawn.waitFor();

  async function projectSettings() {
    await rail.getByRole('button', { name: '白板验证农场', exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '工程设置', exact: true }).click();
    return page.getByRole('dialog', { name: '工程设置', exact: true });
  }
  const settings = await projectSettings();
  const versionChoice = settings.getByRole('combobox', { name: '版本管理', exact: true });
  assert.equal(await versionChoice.inputValue(), 'none');
  await versionChoice.selectOption('svn');
  await settings.getByRole('button', { name: '主机管理', exact: true }).waitFor();
  assert(await settings.getByRole('button', { name: '保存设置', exact: true }).isDisabled());
  await versionChoice.selectOption('git');
  await settings.getByRole('button', { name: '保存设置', exact: true }).click();
  await settings.waitFor({ state: 'hidden' });
  const initializedSettings = await projectSettings();
  await initializedSettings.getByText('Git · main', { exact: true }).waitFor();
  await initializedSettings.getByRole('button', { name: '关闭工程设置', exact: true }).click();
  await page.getByRole('button', { name: '版本管理', exact: true }).click();
  const stageAll = page.getByRole('button', { name: '暂存全部更改', exact: true });
  await stageAll.click();
  await page.getByRole('button', { name: '取消暂存全部更改', exact: true }).click();
  await stageAll.click();
  await page.getByRole('textbox', { name: '提交说明' }).fill('保存农场白板');
  await page.locator('.sc-commit').getByRole('button', { name: /提交/ }).click();
  await page.getByRole('button', { name: '提交历史' }).click();
  await page.getByRole('button', { name: /保存农场白板/ }).waitFor();

  const navigationFiles = await page.evaluate(async id => {
    const files = ['notes.html', 'demo.htm'];
    return Promise.all(files.map(async name => {
      const query = new URLSearchParams({ filename: name, folder: '试玩验证', operationId: crypto.randomUUID() });
      const response = await fetch(`/api/projects/${id}/assets?${query}`, { method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' }, body: `<!doctype html><title>${name}</title><h1>${name}</h1>` });
      return response.status;
    }));
  }, farmId);
  assert.deepEqual(navigationFiles, [201, 201]);
  farm.searchParams.set('view', 'portrait');
  await page.goto(farm.href);
  await page.getByText('视口 440×956 CSS px', { exact: true }).waitFor();
  await page.getByRole('button', { name: '手机预览', exact: true }).click();
  const phonePreview = page.getByRole('region', { name: '手机预览', exact: true });
  const qrCode = phonePreview.getByRole('img', { name: '手机预览二维码' });
  assert.equal(await qrCode.evaluate(async image => { await image.decode(); return image.naturalWidth; }), 256);
  const phoneUrl = await phonePreview.getByRole('textbox', { name: '手机预览地址' }).inputValue();
  const phone = await browser.newPage({ viewport: { width: 440, height: 956 }, isMobile: true, hasTouch: true });
  assert.equal((await phone.context().cookies()).length, 0);
  assert.equal((await phone.goto(phoneUrl)).status(), 200);
  assert.match(await phone.title(), /像素农场/);
  await phonePreview.getByRole('button', { name: '停止手机预览' }).click();
  await phonePreview.waitFor({ state: 'hidden' });
  assert.equal((await phone.context().request.get(phoneUrl)).status(), 404);
  await phone.close();
  await page.getByRole('button', { name: '网页截图', exact: true }).click();
  await page.getByRole('button', { name: '截取当前视口', exact: true }).click();
  const capture = page.getByRole('region', { name: '网页截图预览', exact: true });
  const screenshot = capture.getByRole('img', { name: '网页截图', exact: true });
  const size = await screenshot.evaluate(async image => {
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 12;
    canvas.height = 12;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const colors = new Set();
    for (let index = 0; index < pixels.length; index += 4) colors.add(pixels[index] + ',' + pixels[index + 1] + ',' + pixels[index + 2]);
    if (colors.size < 4) throw new Error('Expected a rendered game frame in the screenshot.');
    return [image.naturalWidth, image.naturalHeight];
  });
  assert.deepEqual(size, [440, 956]);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: target.origin });
  await capture.getByRole('button', { name: '复制图片', exact: true }).click();
  await capture.getByText('已复制', { exact: true }).waitFor();
  assert.equal(await page.evaluate(async () => (await navigator.clipboard.read()).some(item => item.types.includes('image/png'))), true);
  const png = page.waitForEvent('download');
  await capture.getByRole('button', { name: '保存 PNG', exact: true }).click();
  const download = await png;
  assert.match(download.suggestedFilename(), /\.png$/);
  assert.equal((await readFile(await download.path())).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  await capture.getByRole('button', { name: '画面批注', exact: true }).click();
  const note = page.getByRole('dialog', { name: '画面批注', exact: true });
  await note.getByRole('button', { name: '矩形', exact: true }).waitFor();
  await note.getByRole('button', { name: '关闭批注', exact: true }).click();
  await capture.getByRole('button', { name: '关闭截图预览', exact: true }).click();

  const pickElement = page.getByRole('button', { name: '选择网页元素', exact: true });
  const gameDocument = game.contentFrame();
  const pickerOverlay = gameDocument.locator('html > div[aria-hidden="true"]');
  const guideSkip = gameDocument.getByRole('button', { name: '跳过引导', exact: true });
  async function clickGuidePosition() {
    const frameBounds = await game.boundingBox();
    assert(frameBounds);
    const position = await guideSkip.evaluate(button => {
      const bounds = button.getBoundingClientRect();
      return { x: (bounds.left + bounds.width / 2) / innerWidth, y: (bounds.top + bounds.height / 2) / innerHeight };
    });
    await page.mouse.click(frameBounds.x + position.x * frameBounds.width, frameBounds.y + position.y * frameBounds.height);
  }
  await pickElement.click();
  await pickerOverlay.waitFor({ state: 'attached' });
  await page.keyboard.press('Escape');
  await pickerOverlay.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '选择网页元素', exact: true, pressed: false }).waitFor();
  await pickElement.click();
  await pickerOverlay.waitFor({ state: 'attached' });
  await clickGuidePosition();
  const selectedElement = page.getByRole('region', { name: '网页元素批注', exact: true });
  await selectedElement.getByText(/\.guide-skip|button/).first().waitFor();
  await selectedElement.getByRole('textbox', { name: '网页批注', exact: true }).fill('请检查这个按钮在竖屏上的位置。');
  const clippedWidth = await selectedElement.getByRole('img', { name: '网页截图', exact: true }).evaluate(async image => {
    await image.decode();
    return image.naturalWidth;
  });
  assert(clippedWidth > 0 && clippedWidth < 440);
  assert.equal(await guideSkip.isVisible(), true);
  await selectedElement.getByRole('button', { name: '添加到会话', exact: true }).click();
  await page.getByText('已添加到会话', { exact: true }).waitFor();
  await page.getByRole('button', { name: '网页截图', exact: true }).click();
  await page.getByRole('button', { name: '截取网页元素', exact: true }).click();
  await pickerOverlay.waitFor({ state: 'attached' });
  await clickGuidePosition();
  await capture.getByRole('img', { name: '网页截图', exact: true }).waitFor();
  await capture.getByRole('button', { name: '关闭截图预览', exact: true }).click();

  const toolsToggle = page.getByRole('button', { name: '开发者工具', exact: true });
  await gameDocument.locator('body').evaluate(() => {
    console.warn('Playtest diagnostics check');
    window.dispatchEvent(new ErrorEvent('error', { message: 'Sample runtime error', filename: 'game.js', lineno: 12 }));
    window.dispatchEvent(new SecurityPolicyViolationEvent('securitypolicyviolation', {
      blockedURI: 'https://example.invalid/asset.png?private=placeholder', effectiveDirective: 'img-src',
    }));
  });
  await toolsToggle.click();
  const diagnostics = page.getByRole('region', { name: '试玩开发者工具', exact: true });
  await diagnostics.getByText('Playtest diagnostics check', { exact: true }).waitFor();
  await diagnostics.getByText('Sample runtime error', { exact: true }).waitFor();
  await diagnostics.getByRole('button', { name: '清空控制台', exact: true }).click();
  await diagnostics.getByText('暂无控制台消息。', { exact: true }).waitFor();
  await diagnostics.getByRole('button', { name: '元素', exact: true }).click();
  await diagnostics.getByText(/<canvas /).first().waitFor();
  await diagnostics.getByRole('button', { name: '网络', exact: true }).click();
  await diagnostics.getByText('https://example.invalid/asset.png', { exact: true }).waitFor();
  assert.equal(await diagnostics.getByText(/private=placeholder/).count(), 0);
  await diagnostics.getByRole('button', { name: '关闭开发者工具', exact: true }).click();
  assert.equal(await toolsToggle.getAttribute('aria-expanded'), 'false');

  const address = page.getByRole('textbox', { name: '网址', exact: true });
  const currentPreview = page.locator('.html-browser:visible .browser-viewport iframe').contentFrame();
  async function goTo(value) { await address.fill(value); await address.press('Enter'); }
  await goTo('/试玩验证/notes.html');
  await currentPreview.getByRole('heading', { name: 'notes.html', exact: true }).waitFor();
  await goTo('./demo.htm');
  await currentPreview.getByRole('heading', { name: 'demo.htm', exact: true }).waitFor();
  await goTo('missing.html');
  await page.getByRole('alert').getByText('工程中找不到该 HTML 文件。', { exact: true }).waitFor();
  await currentPreview.getByRole('heading', { name: 'demo.htm', exact: true }).waitFor();
  await address.press('Escape');
  const external = 'https://preview.example.invalid/test';
  await page.route(external, route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><h1>External demo</h1><p></p>
    <script>try { parent.document; } catch { document.querySelector('p').textContent = 'Isolated'; }</script>` }));
  await goTo(external);
  await currentPreview.getByRole('heading', { name: 'External demo', exact: true }).waitFor();
  await currentPreview.getByText('Isolated', { exact: true }).waitFor();
  assert.deepEqual(await currentPreview.locator('body').evaluate(() => [innerWidth, innerHeight]), [440, 956]);
  assert.equal(await page.getByRole('link', { name: '在系统浏览器打开', exact: true }).getAttribute('href'), external);
  await page.getByRole('button', { name: '后退', exact: true }).click();
  await currentPreview.getByRole('heading', { name: 'demo.htm', exact: true }).waitFor();
  await page.getByRole('button', { name: '前进', exact: true }).click();
  await currentPreview.getByRole('heading', { name: 'External demo', exact: true }).waitFor();
  await page.getByRole('button', { name: '重新加载网页', exact: true }).click();
  await currentPreview.getByRole('heading', { name: 'External demo', exact: true }).waitFor();

  await page.getByRole('button', { name: '资产库', exact: true }).click();
  let localNetworkRequests = 0;
  await page.route('https://preview.example.invalid/local-check', route => {
    localNetworkRequests++;
    return route.fulfill({ status: 204 });
  });
  async function writeLocalFixture(title) {
    await page.evaluate(async title => {
      const handle = await (await navigator.storage.getDirectory()).getFileHandle('local-preview.html', { create: true });
      const writer = await handle.createWritable();
      await writer.write(`<!doctype html><h1>${title}</h1><p></p><button id="local-action">本机试玩按钮</button>
        <script>
          try { parent.document; } catch { document.querySelector('p').textContent = 'Local HTML isolated'; }
          console.info('Local file runtime check');
          fetch('https://preview.example.invalid/local-check').catch(() => {});
        </script>`);
      await writer.close();
    }, title);
  }
  await writeLocalFixture('Local file V1');
  const localShortcuts = page.getByRole('region', { name: '快捷入口', exact: true });
  await localShortcuts.getByRole('button', { name: '添加快捷入口', exact: true }).click();
  await page.getByRole('button', { name: '选择本机 HTML', exact: true }).click();
  await localShortcuts.getByRole('button', { name: 'local-preview.html', exact: true }).click();
  const localFrame = currentPreview.locator('iframe').contentFrame();
  await localFrame.getByRole('heading', { name: 'Local file V1', exact: true }).waitFor();
  await localFrame.getByText('Local HTML isolated', { exact: true }).waitFor();
  await writeLocalFixture('Local file V2');
  await page.getByRole('button', { name: '重新加载网页', exact: true }).click();
  await localFrame.getByRole('heading', { name: 'Local file V2', exact: true }).waitFor();
  let localShares = 0;
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/studio/local-html-preview/phone-link') localShares++;
  });
  await page.getByRole('button', { name: '手机预览', exact: true }).click();
  const shareLocal = phonePreview.getByRole('button', { name: '共享到手机', exact: true });
  await shareLocal.waitFor();
  assert.equal(localShares, 0);
  await shareLocal.click();
  await qrCode.waitFor();
  assert.equal(localShares, 1);
  const localPhoneUrl = await phonePreview.getByRole('textbox', { name: '手机预览地址' }).inputValue();
  const localPhone = await browser.newPage({ viewport: { width: 440, height: 956 }, isMobile: true, hasTouch: true });
  assert.equal((await localPhone.context().cookies()).length, 0);
  assert.equal((await localPhone.goto(localPhoneUrl)).status(), 200);
  await localPhone.getByRole('heading', { name: 'Local file V2', exact: true }).waitFor();
  await phonePreview.getByRole('button', { name: '停止手机预览' }).click();
  await phonePreview.waitFor({ state: 'hidden' });
  assert.equal((await localPhone.context().request.get(localPhoneUrl)).status(), 404);
  await localPhone.close();
  await toolsToggle.click();
  await diagnostics.getByText('Local file runtime check', { exact: true }).waitFor();
  await diagnostics.getByRole('button', { name: '元素', exact: true }).click();
  await diagnostics.getByText('<button id="local-action">', { exact: true }).waitFor();
  await diagnostics.getByRole('button', { name: '网络', exact: true }).click();
  await diagnostics.getByText('https://preview.example.invalid/local-check', { exact: true }).waitFor();
  assert.equal(localNetworkRequests, 0);
  await diagnostics.getByRole('button', { name: '关闭开发者工具', exact: true }).click();
  await page.getByRole('button', { name: '设备尺寸', exact: true }).click();
  await page.getByRole('button', { name: /^iPhone 18 Pro Max/ }).click();
  await page.locator('.html-browser:visible').getByText('视口 440×956 CSS px', { exact: true }).waitFor();
  assert.deepEqual(await localFrame.locator('body').evaluate(() => [innerWidth, innerHeight]), [440, 956]);
  await page.getByRole('button', { name: '网页截图', exact: true }).click();
  await page.getByRole('button', { name: '截取当前视口', exact: true }).click();
  assert.deepEqual(await capture.getByRole('img', { name: '网页截图', exact: true }).evaluate(async image => {
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  }), [440, 956]);
  await capture.getByRole('button', { name: '关闭截图预览', exact: true }).click();
  await pickElement.click();
  await localFrame.locator('html > div[aria-hidden="true"]').waitFor({ state: 'attached' });
  const localBounds = await page.locator('.html-browser:visible .browser-viewport iframe').boundingBox();
  assert(localBounds);
  const localButton = await localFrame.getByRole('button', { name: '本机试玩按钮', exact: true }).evaluate(button => {
    const bounds = button.getBoundingClientRect();
    return { x: (bounds.left + bounds.width / 2) / innerWidth, y: (bounds.top + bounds.height / 2) / innerHeight };
  });
  await page.mouse.click(localBounds.x + localButton.x * localBounds.width, localBounds.y + localButton.y * localBounds.height);
  await selectedElement.getByText('#local-action', { exact: true }).waitFor();
  await selectedElement.getByRole('button', { name: '关闭截图预览', exact: true }).click();
  const fileStillPrivate = await page.evaluate(async id => {
    const gallery = await (await fetch(`/api/projects/${id}/gallery`)).json();
    return !gallery.assets.some(asset => asset.latest.filename === 'local-preview.html');
  }, farmId);
  assert.equal(fileStillPrivate, true);

  const chooseHostIcon = async () => {
    await page.getByRole('button', { name: '主机配置', exact: true }).click();
    await page.locator('.host-manager-list').getByRole('button', { name: /更换主机图标/ }).first().click();
    return page.getByRole('button', { name: '蓝色', exact: true });
  };
  await (await chooseHostIcon()).click();
  await page.reload();
  assert.equal(await (await chooseHostIcon()).getAttribute('aria-pressed'), 'true');
  const customIcon = page.getByRole('button', { name: '上传自定义图标', exact: true });
  const openIcon = page.waitForEvent('filechooser');
  await customIcon.click();
  await (await openIcon).setFiles({
    name: 'host-icon.png',
    mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGOUWJfKwMDAxAAGAA3hAS/dfm4LAAAAAElFTkSuQmCC', 'base64'),
  });
  await page.locator('.host-manager-list .host-logo img[src^="data:image/png;"]').first().waitFor();

  await context.addInitScript(() => {
    window.fixtureNotices = [];
    Object.defineProperty(window, 'Notification', { value: class {
      static get permission() { return localStorage.getItem('fixture-notification-permission') ?? 'default'; }
      static async requestPermission() {
        localStorage.setItem('fixture-notification-permission', 'granted');
        return 'granted';
      }
      constructor(title, options) {
        window.fixtureNotices.push({ title, options });
        queueMicrotask(() => this.onshow?.());
      }
      close() {}
    } });
  });
  const notificationTab = await context.newPage();
  const otherNotificationTab = await context.newPage();
  async function openNotifications(tab) {
    await tab.goto(farm.href);
    await tab.getByRole('button', { name: '应用设置', exact: true }).click();
    await tab.getByRole('navigation', { name: '设置导航' }).getByRole('button', { name: '通知', exact: true }).click();
    await tab.getByRole('heading', { name: '桌面通知', exact: true }).waitFor();
  }
  await openNotifications(notificationTab);
  await openNotifications(otherNotificationTab);
  await notificationTab.getByRole('button', { name: '允许通知', exact: true }).click();
  await otherNotificationTab.getByRole('button', { name: '已授权', exact: true }).waitFor();
  await notificationTab.getByRole('switch', { name: '播放声音' }).click();
  await otherNotificationTab.waitForFunction(() =>
    document.querySelector('[role="switch"][aria-label="播放声音"]')?.getAttribute('aria-checked') === 'false');
  await notificationTab.getByRole('button', { name: '发送', exact: true }).click();
  await notificationTab.getByText('测试通知已发送。', { exact: true }).waitFor();
  assert.equal(await notificationTab.evaluate(() => window.fixtureNotices[0].options.silent), true);
  await notificationTab.getByRole('button', { name: '已授权', exact: true }).click();
  await otherNotificationTab.getByRole('button', { name: '允许通知', exact: true }).waitFor();
  assert.equal(await otherNotificationTab.getByRole('button', { name: '发送', exact: true }).isDisabled(), true);
  assert.equal(await otherNotificationTab.evaluate(() => Notification.permission), 'granted');
  await openNotifications(notificationTab);
  assert.equal(await notificationTab.getByRole('button', { name: '发送', exact: true }).isDisabled(), true);
  await notificationTab.getByRole('button', { name: '允许通知', exact: true }).click();
  await otherNotificationTab.getByRole('button', { name: '已授权', exact: true }).waitFor();
  await notificationTab.close();
  await otherNotificationTab.close();

  const restricted = await browser.newPage({ reducedMotion: 'reduce' });
  restricted.on('pageerror', error => errors.push(error.message));
  await restricted.addInitScript(() => {
    Object.defineProperty(window, 'showOpenFilePicker', { value: undefined });
    Object.defineProperty(window, 'localStorage', {
      get() { throw new DOMException('Browser storage is blocked', 'SecurityError'); },
    });
  });
  await restricted.goto(target.href);
  await restricted.getByRole('button', { name: '跳过', exact: true }).click();
  const restrictedRail = restricted.getByRole('navigation', { name: '项目', exact: true });
  await restrictedRail.getByRole('button', { name: '像素农场', exact: true }).click();
  await restricted.getByRole('button', { name: '版本管理', exact: true }).click();
  await restricted.getByRole('heading', { name: '版本管理', exact: true }).waitFor();
  await restrictedRail.getByRole('button', { name: '窗畔晨昏', exact: true }).click();
  await restrictedRail.getByRole('button', { name: '像素农场', exact: true }).click();
  await restricted.getByRole('heading', { name: '版本管理', exact: true }).waitFor();
  await restricted.getByRole('button', { name: '资产库', exact: true }).click();
  const fallbackShortcuts = restricted.getByRole('region', { name: '快捷入口', exact: true });
  await fallbackShortcuts.getByRole('button', { name: '添加快捷入口', exact: true }).click();
  const selectHtml = restricted.waitForEvent('filechooser');
  await restricted.getByRole('button', { name: '选择本机 HTML', exact: true }).click();
  await (await selectHtml).setFiles({ name: 'local-copy.htm', mimeType: 'text/html', buffer: Buffer.from('<!doctype html><h1>Browser copy</h1>') });
  await fallbackShortcuts.getByRole('button', { name: 'local-copy.htm', exact: true }).click();
  const fallbackFrame = restricted.locator('.html-browser:visible .browser-viewport iframe').contentFrame().locator('iframe').contentFrame();
  await fallbackFrame.getByRole('heading', { name: 'Browser copy', exact: true }).waitFor();
  await restricted.reload();
  await restricted.getByRole('button', { name: '资产库', exact: true }).click();
  await fallbackShortcuts.getByRole('button', { name: 'local-copy.htm', exact: true }).click();
  await fallbackFrame.getByRole('heading', { name: 'Browser copy', exact: true }).waitFor();
  await restricted.getByRole('button', { name: '资产库', exact: true }).click();
  await fallbackShortcuts.getByRole('button', { name: '移除快捷入口 local-copy.htm', exact: true }).click();
  await fallbackShortcuts.getByRole('button', { name: 'local-copy.htm', exact: true }).waitFor({ state: 'detached' });
  await restricted.getByRole('button', { name: '应用设置', exact: true }).click();
  await restricted.getByRole('button', { name: '外观', exact: true }).waitFor();
  await restricted.getByRole('button', { name: '技能管理', exact: true }).click();
  const skillChooser = restricted.waitForEvent('filechooser');
  await restricted.getByRole('button', { name: '选择 SKILL.md', exact: true }).click();
  await (await skillChooser).setFiles({ name: 'SKILL.md', mimeType: 'text/markdown',
    buffer: Buffer.from('---\nname: farm-review\ndescription: Review farm layout.\n---\nCheck the touch targets.') });
  await restricted.getByRole('button', { name: '安装到此主机', exact: true }).click();
  const skillRow = restricted.getByRole('listitem').filter({ hasText: 'farm-review' });
  await skillRow.getByRole('button', { name: '停用', exact: true }).click();
  await skillRow.getByRole('button', { name: '启用', exact: true }).click();
  await skillRow.getByRole('button', { name: '停用', exact: true }).waitFor();
  await restricted.getByRole('button', { name: '返回工作区', exact: true }).click();
  await restricted.getByRole('textbox', { name: 'Agent 需求', exact: true }).fill('/skills farm');
  await restricted.getByRole('option', { name: /farm-review/ }).click();
  await restricted.locator('.composer').getByText('farm-review', { exact: true }).waitFor();
  await restricted.getByRole('button', { name: '应用设置', exact: true }).click();
  await restricted.getByRole('button', { name: '技能管理', exact: true }).click();
  await skillRow.getByRole('button', { name: '卸载', exact: true }).click();
  await skillRow.getByRole('button', { name: '确认卸载', exact: true }).click();
  await restricted.getByText('这台主机还没有技能。', { exact: true }).waitFor();
  await restricted.getByRole('button', { name: '插件管理', exact: true }).click();
  const blender = restricted.getByRole('article').filter({ has: restricted.getByRole('heading', { name: 'Blender', exact: true }) });
  await blender.getByText('托管工作区未配置 Blender 执行环境。', { exact: true }).waitFor();
  assert.equal(await blender.getByRole('switch').isDisabled(), true);
  await blender.getByRole('button', { name: '设置', exact: true }).click();
  await restricted.getByRole('button', { name: '返回插件列表', exact: true }).waitFor();
  await restricted.getByText('托管工作区未配置 Blender 执行环境。', { exact: true }).waitFor();

  assert.deepEqual(errors, []);
  console.log('Verified onboarding, pixel defaults, asset versions and local folders, cross-project clipboard, templates, whiteboard persistence, Git changes, project and local HTML phone previews, screenshots, element picking, playtest diagnostics, browser navigation, local HTML shortcuts, host icons, notifications, skills, and plugins.');
} finally {
  await browser.close();
}
