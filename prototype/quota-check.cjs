/* Independent, offline regression checks for the limited-experience prototype.
 * Runs only its own headless Chromium process; never attaches to a user browser.
 * GAMESPARKER_PLAYWRIGHT must name the installed playwright package directory.
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { chromium } = require(process.env.GAMESPARKER_PLAYWRIGHT || 'playwright');
const prototype = path.resolve(__dirname, 'GameSparker-ui.html');
const resultPath = path.resolve(__dirname, '.qa/quota-qa.json');
const MiB = 1024 * 1024;
const results = [];
const network = [];
const pageErrors = [];
const layouts = [];

(async () => {
  const browser = await chromium.launch({
    ...(process.env.GAMESPARKER_CHROME ? {executablePath:process.env.GAMESPARKER_CHROME} : {channel:'chrome'}),
    headless: true,
    args: ['--disable-background-networking', '--disable-component-update', '--no-first-run'],
  });
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, acceptDownloads: true });
  const page = await context.newPage();
  page.on('request', request => {
    if (/^(?:https?|wss?):/i.test(request.url())) network.push({ url: request.url(), method: request.method() });
  });
  page.on('websocket', socket => network.push({ url: socket.url(), method: 'WEBSOCKET' }));
  page.on('pageerror', error => pageErrors.push(error.message));
  page.setDefaultTimeout(6000);
  const fresh = async (edition = 'studio') => {
    await page.goto(pathToFileURL(prototype).href + '?edition=' + edition);
    await page.waitForFunction(() => window.gs?.createDemoCandidate);
  };
  const snapshot = () => page.evaluate(() => ({ assets: gs.getAssets(), quota: gs.quota(), selected: [...gs.state.selected] }));
  const check = async (name, test) => {
    try { await test(); results.push({ name, status: 'passed' }); }
    catch (error) { results.push({ name, status: 'failed', error: error.stack || String(error) }); }
  };
  try {
    await check('limits and initial 24-hour project', async () => {
      await fresh();
      const data = await page.evaluate(() => ({ limits: gs.limits, quota: gs.quota(), now: Date.now(), count: gs.getAssets().length }));
      assert.deepEqual([data.limits.bytes, data.limits.fileBytes, data.limits.versions, data.limits.tasks, data.limits.ttlHours], [100 * MiB, 10 * MiB, 5, 3, 24]);
      assert.equal(data.quota.bytes, 0);
      assert.equal(data.quota.aiUsed, 0);
      assert(data.count > 0, 'shared sample assets must exist');
      assert(data.quota.expiresAt - data.now > 23.99 * 3600000 && data.quota.expiresAt - data.now <= 24 * 3600000);
    });

    await check('visible import demo actually creates a 2 MiB candidate', async () => {
      await fresh();
      const before = await snapshot();
      await page.getByRole('button', { name: '导入素材', exact: true }).click();
      await page.getByRole('button', { name: '添加占用示例', exact: true }).click();
      const after = await snapshot();
      assert.equal(after.assets.length, before.assets.length + 1);
      assert.equal(after.quota.bytes, 2 * MiB);
      assert.equal(after.quota.aiUsed, 0);
      assert.equal(after.quota.events.length, 1);
      assert.deepEqual(after.assets.slice(0, before.assets.length), before.assets, 'shared samples must remain unchanged');
      const candidate = after.assets[after.selected[0]];
      assert(candidate._project && candidate.status === '草稿' && candidate.version === 'V1');
      assert.equal(candidate.projectVersions.length, 1);
      assert.match(await page.getByRole('button', { name: '查看体验额度', exact: true }).innerText(), /2\.0\s*\/\s*100 MiB/);
    });

    await check('single file greater than 10 MiB rejects without partial writes', async () => {
      await fresh();
      const before = await snapshot();
      assert.equal(await page.evaluate(bytes => gs.createDemoCandidate({ bytes, ai: true }), 10 * MiB + 1), false);
      assert.deepEqual(await snapshot(), before);
      assert.match(await page.locator('#toast').innerText(), /10 MiB/);
      assert.equal(await page.evaluate(bytes => gs.createDemoCandidate({ bytes }), 10 * MiB), true);
      assert.equal((await snapshot()).quota.bytes, 10 * MiB);
    });

    await check('all separate candidates count toward 100 MiB and overage is atomic', async () => {
      await fresh();
      for (let i = 0; i < 10; i++) {
        assert.equal(await page.evaluate(bytes => { gs.state.selected = [0]; return gs.createDemoCandidate({ bytes }); }, 10 * MiB), true);
      }
      const before = await snapshot();
      assert.equal(before.quota.bytes, 100 * MiB);
      assert.equal(before.quota.events.length, 10);
      assert.equal(before.assets.filter(a => a._project).length, 10);
      assert.equal(await page.evaluate(() => gs.createDemoCandidate({ bytes: 1 })), false);
      assert.deepEqual(await snapshot(), before);
      assert.match(await page.locator('#toast').innerText(), /100 MiB/);
    });

    await check('five history/candidate versions count and sixth version is atomic', async () => {
      await fresh();
      const sample = (await snapshot()).assets[0];
      for (let i = 0; i < 5; i++) assert.equal(await page.evaluate(() => gs.createDemoCandidate()), true);
      const before = await snapshot();
      const asset = before.assets[before.selected[0]];
      assert.equal(asset.projectVersions.length, 5);
      assert.deepEqual(asset.projectVersions.map(v => v.id), ['V1', 'V2', 'V3', 'V4', 'V5']);
      assert.equal(before.quota.bytes, 10 * MiB, 'all five versions must count, without replacing prior usage');
      assert.deepEqual(before.assets[0], sample);
      assert.equal(await page.evaluate(() => gs.createDemoCandidate({ ai: true })), false);
      assert.deepEqual(await snapshot(), before);
      assert.match(await page.locator('#toast').innerText(), /5 个项目版本/);
    });

    await check('organization preview keeps metadata work separate from image creation', async () => {
      await fresh();
      const before = await snapshot();
      await page.getByRole('button', { name: 'AI 整理', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'AI 整理方案预览', exact: true });
      assert.match(await dialog.innerText(), /命名、描述、分类和标签/);
      assert.match(await dialog.innerText(), /未执行真实 AI/);
      assert.deepEqual(await snapshot(), before);
      await dialog.getByRole('button', { name: '关闭', exact: true }).click();
    });

    await check('visible AI task demo uses three tasks and fourth task rejects atomically', async () => {
      await fresh();
      for (let i = 0; i < 3; i++) {
        await page.getByRole('button', { name: 'AI 创作', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: '核心创作流程预览', exact: true });
        assert.match(await dialog.innerText(), /未运行真实 AI/);
        await dialog.getByRole('button', { name: '演示流程并保存候选', exact: true }).click();
      }
      const before = await snapshot();
      assert.equal(before.quota.aiUsed, 3);
      assert.equal(before.quota.bytes, 6 * MiB);
      assert.equal(await page.evaluate(() => gs.createDemoCandidate({ ai: true })), false);
      assert.deepEqual(await snapshot(), before);
      assert.match(await page.locator('#toast').innerText(), /3 次 AI/);
    });

    await check('cross-instance manifest import, deduplication, invalid-batch rejection', async () => {
      await fresh('local');
      const payload = await page.evaluate(() => gs.buildManifest([0, 1]));
      await page.evaluate(() => gs.setEdition('studio'));
      const before = await snapshot();
      assert.equal(await page.evaluate(payload => gs.importManifest(payload), payload), 2);
      const imported = await snapshot();
      assert.equal(imported.assets.length, before.assets.length + 2);
      assert(imported.quota.bytes > 0, 'imported metadata must consume project storage');
      for (const asset of imported.assets.slice(-2)) {
        assert.equal(asset.origin.instance, 'dgx-private');
        assert.equal(asset.projectVersions.length, 1);
        assert.equal(asset.version, 'V1');
      }
      assert.equal(await page.evaluate(payload => gs.importManifest(payload), payload), 0);
      assert.deepEqual(await snapshot(), imported);
      const invalid = structuredClone(payload);
      invalid.assets[1].sha256 = 'invalid';
      const error = await page.evaluate(async payload => { try { await gs.importManifest(payload); return ''; } catch (error) { return error.message; } }, invalid);
      assert.match(error, /校验失败/);
      assert.deepEqual(await snapshot(), imported);
    });

    await check('expiry blocks writes while viewing and project export stay available', async () => {
      await fresh();
      await page.evaluate(() => { gs.createDemoCandidate(); gs.setDemoExpired(); });
      const before = await snapshot();
      assert.equal(await page.evaluate(() => gs.createDemoCandidate({ ai: true })), false);
      assert.deepEqual(await snapshot(), before);
      assert.match(await page.getByRole('button', { name: '查看体验额度', exact: true }).innerText(), /已到期/);
      await page.getByRole('button', { name: '查看体验额度', exact: true }).click();
      const downloadEvent = page.waitForEvent('download');
      await page.getByRole('button', { name: '导出项目示例清单', exact: true }).click();
      const download = await downloadEvent;
      const payload = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
      assert.equal(payload.schema, 'gamesparker.prototype-manifest/v1');
      assert.equal(payload.assets.length, 1);
      assert.equal(payload.assets[0].sourceVersion, 'V1');
      assert.deepEqual(await snapshot(), before);
    });

    await check('expiry still permits read-only tag filtering', async () => {
      await fresh();
      await page.evaluate(() => gs.setDemoExpired());
      await page.getByRole('button', { name: '按标签筛选', exact: true }).click();
      await page.locator('.popover [data-tag="森林阵营"]').click();
      await page.getByRole('button', { name: '应用标签筛选', exact: true }).click();
      assert.deepEqual(await page.evaluate(() => gs.state.filters.tags), ['森林阵营']);
      assert.equal(await page.locator('.popover').count(), 0);
      assert.equal((await snapshot()).quota.bytes, 0);
    });

    await check('expiry after opening a tag dialog still blocks the final write', async () => {
      await fresh();
      await page.evaluate(() => gs.setView('tags'));
      await page.locator('main').getByRole('button', { name: '新增标签', exact: true }).click();
      await page.getByRole('textbox', { name: '新标签名称', exact: true }).fill('到期后禁止创建');
      await page.evaluate(() => gs.setDemoExpired());
      const before = await snapshot();
      await page.getByRole('button', { name: '创建标签', exact: true }).click();
      assert.equal(await page.locator('.tag-management').getByRole('button', { name: /到期后禁止创建/ }).count(), 0);
      assert.deepEqual(await snapshot(), before);
    });

    await check('expiry with an already selected annotation tool blocks drawing a new annotation', async () => {
      await fresh();
      await page.evaluate(() => gs.openPreview(0));
      await page.getByRole('button', { name: '矩形批注', exact: true }).click();
      await page.evaluate(() => gs.setDemoExpired());
      const before = await page.evaluate(() => JSON.stringify(gs.state.annotationSets || {}));
      const stage = await page.locator('#preview-stage').boundingBox();
      assert(stage);
      await page.mouse.move(stage.x + stage.width * .4, stage.y + stage.height * .4);
      await page.mouse.down();
      await page.mouse.move(stage.x + stage.width * .6, stage.y + stage.height * .6);
      await page.mouse.up();
      assert.equal(await page.evaluate(() => JSON.stringify(gs.state.annotationSets || {})), before);
    });

    await check('private project has no cloud quotas and both datasets remain isolated', async () => {
      await fresh();
      await page.evaluate(() => { gs.createDemoCandidate({ ai: true }); gs.setDemoExpired(); });
      const studio = await snapshot();
      await page.evaluate(() => gs.setEdition('local'));
      const localInitial = await snapshot();
      assert.equal(localInitial.assets.filter(a => a._project).length, 0);
      assert.equal(await page.getByRole('button', { name: '查看体验额度', exact: true }).count(), 0);
      for (let i = 0; i < 6; i++) assert.equal(await page.evaluate(bytes => gs.createDemoCandidate({ bytes, ai: true }), 11 * MiB), true, 'private preview must not inherit the five-version cloud limit');
      const local = await snapshot();
      assert.equal(local.assets[local.selected[0]].projectVersions.length, 6);
      assert.deepEqual(local.quota, localInitial.quota, 'cloud counters must not increment in private preview');
      await page.evaluate(() => gs.setEdition('studio'));
      assert.deepEqual(await snapshot(), studio);
      await page.evaluate(() => gs.setEdition('local'));
      assert.deepEqual(await snapshot(), local);
    });

    await check('private model preview does not claim real installed or connected capability', async () => {
      await fresh('local');
      await page.evaluate(() => gs.setView('models'));
      const actualClaims = await page.evaluate(() => [...document.querySelectorAll('.nav-link,.main-section-title,.badge')].map(el => el.textContent.trim()).filter(text => /^(?:已安装能力|已连接|运行中)(?:\s*\d+)?$/.test(text)));
      assert.deepEqual(actualClaims, [], 'headings/counters must explicitly say preview or unimplemented');
      await page.getByRole('button', { name: '确认安装计划', exact: true }).click();
      assert.match(await page.getByRole('dialog', { name: '确认安装计划', exact: true }).innerText(), /没有真实连接、下载、安装或自检/);
      await page.getByRole('button', { name: '演示安装步骤', exact: true }).click();
      assert.match(await page.locator('.inspector').innerText(), /步骤演示|流程逐步演示/);
      assert.equal(await page.evaluate(() => gs.state.installations.local.running), true);
      assert.equal(await page.evaluate(() => modelCurrent().phase), 'steps');
    });

    await check('private feature status and downloaded plan clearly say no installer', async () => {
      await fresh();
      await page.evaluate(() => gs.localFeatures());
      const text = await page.getByRole('dialog', { name: '私有部署功能与状态', exact: true }).innerText();
      for (const label of ['本机模型一键安装', 'SSH 远程节点', 'SVN', '正式团队与项目权限', 'Codex／Claude Code 接入', '本机 Godot 插件', '复杂资源与更多引擎', '需私有部署', '开发中', '规划中']) assert(text.includes(label), label);
      await page.evaluate(() => gs.featureDetail('models'));
      const dialog = page.getByRole('dialog', { name: '本机模型一键安装', exact: true });
      assert.match(await dialog.innerText(), /没有安装器|不是.*安装包/);
      const downloadEvent = page.waitForEvent('download');
      await dialog.getByRole('button', { name: '下载部署说明', exact: true }).click();
      const download = await downloadEvent;
      assert.match(download.suggestedFilename(), /设计说明\.md$/);
      const downloadedText = fs.readFileSync(await download.path(), 'utf8');
      assert.match(downloadedText, /不是可执行安装包/);
      assert.match(downloadedText, /当前未实现真实部署/);
    });

    for (const width of [1280, 1440, 1600, 1920]) {
      await check('readable fonts and no viewport overflow at ' + width, async () => {
        await page.setViewportSize({ width, height: 1000 });
        await fresh();
        const data = await page.evaluate(() => {
          const textNodes = [];
          const tree = document.createTreeWalker(document.querySelector('#app'), NodeFilter.SHOW_TEXT);
          let node;
          while (node = tree.nextNode()) {
            if (!node.textContent.trim() || node.parentElement.closest('svg')) continue;
            const el = node.parentElement;
            const style = getComputedStyle(el);
            const rect = el.getBoundingClientRect();
            if (rect.width && rect.height && rect.right > 0 && rect.bottom > 0 && rect.left < innerWidth && rect.top < innerHeight && style.visibility !== 'hidden' && style.display !== 'none') textNodes.push({ text: node.textContent.trim().slice(0, 55), size: parseFloat(style.fontSize) });
          }
          const overflow = [...document.querySelectorAll('.appbar,.navigator,.main,.inspector,.global-status,.content-toolbar,.filterbar,.quota-strip')].filter(el => {
            const rect = el.getBoundingClientRect();
            return rect.left < -1 || rect.right > innerWidth + 1 || rect.top < -1 || rect.bottom > innerHeight + 1 || el.scrollWidth > el.clientWidth + 2;
          }).map(el => ({ class: el.className, clientWidth: el.clientWidth, scrollWidth: el.scrollWidth }));
          const grid = document.querySelector('.grid');
          return { width: innerWidth, columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length, overflow, smallText: textNodes.filter(t => t.size < 12), bodySize: parseFloat(getComputedStyle(document.body).fontSize), titleSize: parseFloat(getComputedStyle(document.querySelector('.asset-name')).fontSize), rootWidth: document.documentElement.scrollWidth };
        });
        layouts.push(data);
        assert.equal(data.bodySize, 14);
        assert.equal(data.titleSize, 14);
        assert.deepEqual(data.smallText, []);
        assert.equal(data.rootWidth, width);
        assert.deepEqual(data.overflow, []);
        if (width === 1600) assert.equal(data.columns, 4, '1600px should show four asset columns');
      });
    }
    await check('page performs no HTTP or WebSocket requests', async () => assert.deepEqual(network, []));
    await check('no uncaught browser errors', async () => assert.deepEqual(pageErrors, []));
  } finally {
    await browser.close();
    const summary = { prototype, passed: results.filter(r => r.status === 'passed').length, failed: results.filter(r => r.status === 'failed').length, results, layouts, network, pageErrors };
    fs.mkdirSync(path.dirname(resultPath), { recursive: true });
    fs.writeFileSync(resultPath, JSON.stringify(summary, null, 2));
    console.log(JSON.stringify(summary, null, 2));
    process.exitCode = summary.failed ? 1 : 0;
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
