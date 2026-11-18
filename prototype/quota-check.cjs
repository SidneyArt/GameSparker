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
fs.mkdirSync(path.resolve(__dirname,'.qa'), {recursive:true});
const resultPath = path.resolve(__dirname, '.qa', 'quota-qa.json');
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
  const click = name => page.getByRole('button',{name,exact:true}).click();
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

    await check('image intake preserves pixels, charges actual bytes and skips identical files', async () => {
      await fresh();
      const before = await snapshot();
      const base64 = await page.evaluate(() => {
        const canvas = document.createElement('canvas'); canvas.width = 12; canvas.height = 8;
        const ctx = canvas.getContext('2d'); ctx.fillStyle = '#dc7033'; ctx.fillRect(0,0,12,8);
        return canvas.toDataURL('image/png').split(',')[1];
      });
      const buffer = Buffer.from(base64, 'base64');
      await page.getByRole('button', { name: '导入素材', exact: true }).click();
      await page.getByLabel('选择素材文件').setInputFiles({ name:'painted-icon.png', mimeType:'image/png', buffer });
      await page.getByRole('button', {name:'导入 1 项',exact:true}).click();
      await page.getByRole('dialog',{name:'导入素材'}).waitFor({state:'hidden'});
      const after = await snapshot();
      assert.equal(after.assets.length, before.assets.length + 1);
      assert.equal(after.quota.bytes, buffer.length);
      assert.equal(after.quota.aiUsed, 0);
      assert.equal(after.quota.events.length, 1);
      assert.deepEqual(after.assets.slice(0, before.assets.length), before.assets, 'shared samples must remain unchanged');
      const candidate = after.assets[after.selected[0]];
      assert(candidate._project && candidate.status === '草稿' && candidate.version === 'V1');
      assert.equal(candidate.projectVersions.length, 1);
      assert.equal(candidate.dim,'12 × 8'); assert.equal(candidate.localFile.name,'painted-icon.png');
      await page.getByRole('button', {name:'导入素材', exact:true}).click();
      await page.getByLabel('选择素材文件').setInputFiles({name:'renamed.png',mimeType:'image/png',buffer});
      await page.getByRole('button', {name:'导入 1 项',exact:true}).click();
      await page.getByRole('dialog',{name:'导入素材'}).waitFor({state:'hidden'});
      const duplicate = await snapshot();
      assert.equal(duplicate.quota.bytes,buffer.length); assert.equal(duplicate.assets.length,after.assets.length);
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
      assert.equal(await page.evaluate(() => gs.createDemoCandidate()), false);
      assert.deepEqual(await snapshot(), before);
      assert.match(await page.locator('#toast').innerText(), /5 个项目版本/);
      assert.equal(await page.evaluate(() => gs.createDemoCandidate({ai:true})),true);
      const derived = await snapshot(), portrait = derived.assets[derived.selected[0]];
      assert.notEqual(portrait.id,asset.id); assert.equal(portrait.version,'V1');
      assert.equal(portrait.origin.asset,asset.id);
      assert.deepEqual(derived.assets[before.selected[0]],asset);
    });

    await check('metadata review charges only after confirmation without creating a file version', async () => {
      await fresh();
      const before = await snapshot();
      await click('整理资源标签'); await click('发送 Agent 需求');
      await page.locator('.agent-suggestions summary').click();
      assert.match(await page.locator('.agent-suggestions').innerText(), /标签[\s\S]*描述/);
      assert.deepEqual(await snapshot(), before);
      await click('确认应用建议');
      const after = await snapshot();
      assert.equal(after.assets.length,before.assets.length);
      assert.equal(after.assets[0].version,before.assets[0].version);
      assert.notEqual(after.assets[0].description,before.assets[0].description);
      assert.equal(after.quota.aiUsed,1); assert(after.quota.bytes>0&&after.quota.bytes<MiB);
    });

    await check('agent previews checked PNGs directly and limits saved tasks', async () => {
      await fresh();
      for (let i = 0; i < 3; i++) {
        await page.getByLabel('Agent 需求',{exact:true}).fill('制作头像候选 '+(i+1)+'，输出 80 × 64 的透明 PNG');
        await click('发送 Agent 需求');
        const result = page.locator('.agent-result img').nth(i);
        await result.waitFor();
        await page.waitForFunction(index => document.querySelectorAll('.agent-result img')[index]?.naturalWidth === 80,i);
        assert.deepEqual(await result.evaluate(img => [img.naturalWidth,img.naturalHeight]),[80,64]);
        const log = page.locator('.agent-worklog').nth(i);
        assert.equal(await log.getAttribute('open'),null);
        await log.locator('summary').click();
        assert.match(await log.innerText(), /自动缩放[\s\S]*复检通过/);
        assert.equal(await page.getByRole('button',{ name:/按反馈修正方案|演示检查/ }).count(),0);
        assert.equal((await snapshot()).quota.aiUsed,i);
        await click('保存候选');
        await page.waitForFunction(count => gs.quota().aiUsed === count,i+1);
      }
      const before = await snapshot();
      assert.equal(before.quota.aiUsed, 3);
      assert.equal(before.quota.bytes,before.assets.filter(a => a.agentPortrait).reduce((sum,a) => sum+a.localFile.size,0));
      await page.getByLabel('Agent 需求',{exact:true}).fill('制作第四个头像'); await click('发送 Agent 需求');
      assert.deepEqual(await snapshot(), before);
      assert.match(await page.locator('.agent-error').innerText(), /3 次 AI/);
    });

    await check('agent accepts asset drags and reads local text and binary references', async () => {
      await fresh();
      const before = await snapshot();
      const target = page.locator('#agent-panel .agent-session-heading');
      for (const [layout, index] of [['grid',1],['list',2]]) {
        await page.evaluate(layout => { S.layout=layout; shell(); },layout);
        const data = await page.evaluateHandle(() => new DataTransfer());
        await page.locator('[draggable="true"]').nth(index).dispatchEvent('dragstart',{dataTransfer:data});
        await target.dispatchEvent('dragover',{dataTransfer:data});
        assert.equal(await page.locator('#agent-panel.agent-drop-over').count(),1);
        await target.dispatchEvent('drop',{dataTransfer:data});
        assert.equal(await page.getByRole('button',{
          name:'查看 '+before.assets[index].name+' '+before.assets[index].version,exact:true,
        }).count(),1);
      }
      const files = await page.evaluateHandle(() => {
        const data = new DataTransfer();
        data.items.add(new File(['# 关卡目标\n找到入口'],'level.md',{type:'text/markdown'}));
        data.items.add(new File([new Uint8Array([0,12,255])],'material.bin',{type:'application/octet-stream'}));
        return data;
      });
      await click('收起 Agent 面板');
      await page.locator('#agent-rail-toggle').dispatchEvent('drop',{dataTransfer:files});
      await target.waitFor();
      assert.equal(await page.locator('.agent-context-chip').count(),4);
      await page.getByLabel('Agent 需求',{exact:true}).fill('读取这些文件');
      await click('发送 Agent 需求');
      await page.locator('.agent-reference-result pre').filter({hasText:'找到入口'}).waitFor();
      assert.match(await page.locator('.agent-reference-result').filter({hasText:'material.bin'}).innerText(),/00 0c ff/);
      assert.deepEqual(await snapshot(),before);
    });

    await check('agent processes a dropped PNG and sends the saved version to review', async () => {
      await fresh();
      const file = await page.evaluateHandle(async () => {
        const canvas = document.createElement('canvas');
        canvas.width=96;
        canvas.height=48;
        const paint = canvas.getContext('2d');
        paint.fillStyle='#ce2518';
        paint.fillRect(0,0,96,48);
        const blob = await new Promise(resolve => canvas.toBlob(resolve));
        const data = new DataTransfer();
        data.items.add(new File([blob],'external.png',{type:'image/png'}));
        return data;
      });
      await page.locator('#agent-prompt').dispatchEvent('drop',{dataTransfer:file});
      await page.getByLabel('Agent 需求',{exact:true}).fill('处理为 40 × 32 的透明 PNG');
      await click('发送 Agent 需求');
      await page.waitForFunction(() => document.querySelector('.agent-result img')?.naturalWidth===40);
      const pixels = await page.locator('.agent-result img').evaluate(img => {
        const canvas = document.createElement('canvas');
        canvas.width=img.naturalWidth;
        canvas.height=img.naturalHeight;
        const paint=canvas.getContext('2d');
        paint.drawImage(img,0,0);
        return [paint.getImageData(0,0,1,1).data[3],...paint.getImageData(20,16,1,1).data];
      });
      assert.deepEqual(pixels,[0,206,37,24,255]);
      await click('保存候选');
      await page.getByRole('button',{name:'查看候选',exact:true}).waitFor();
      const asset = (await snapshot()).assets.at(-1);
      assert.equal(asset.origin.asset,'external.png');
      assert.equal(asset.projectVersions[0].file.width,40);
      await click('送审');
      await page.getByLabel('评审提交说明').fill('核对 PNG 尺寸和透明边缘');
      await click('提交评审示例');
      await page.waitForFunction(id => gs.state.teamWorkflow.reviews[id+'@V1']?.status==='待评审',asset.id);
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
      assert.match(await page.getByRole('button',{name:'查看体验额度'}).innerText(), /已到期/);
      await click('查看体验额度');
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
      await page.getByRole('button', { name: '框选批注', exact: true }).click();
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
      assert(!/100 MiB|AI\s*\d\s*\/\s*3|24 小时内到期/.test(await page.locator('.global-status').innerText()));
      assert.match(await page.locator('.global-status').innerText(),/DGX 私有工作区/);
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
      await click('运行配置'); await click('模型中心');
      const actualClaims = await page.evaluate(() => [...document.querySelectorAll('.nav-link,.main-section-title,.badge')].map(el => el.textContent.trim()).filter(text => /^(?:已安装能力|已连接|运行中)(?:\s*\d+)?$/.test(text)));
      assert.deepEqual(actualClaims, [], 'headings/counters must explicitly say preview or unimplemented');
      await click('确认安装计划');
      assert.match(await page.getByRole('dialog').innerText(), /原型演示/);
      await click('演示安装步骤');
      assert.match(await page.locator('.inspector').innerText(), /步骤演示/);
      assert.equal(await page.evaluate(() => modelCurrent().phase),'steps');
      await click('取消演示'); await click('确认取消演示');
      assert.equal(await page.evaluate(() => modelCurrent().phase),'cancelled');
    });

    await check('private feature status and downloaded plan clearly say no installer', async () => {
      await fresh();
      await click('查看体验额度');
      await page.getByRole('button',{name:/长期保存与完整部署/}).click();
      const text = await page.getByRole('dialog', { name: '私有部署功能与状态', exact: true }).innerText();
      for (const label of ['本机模型一键安装', 'SSH 远程节点', 'SVN 可选部署与接入', '正式团队与项目权限', 'Codex／Claude Code 接入', '本机 Godot 插件', '复杂资源与更多引擎', '需私有部署', '开发中', '规划中']) assert(text.includes(label), label);
      await page.getByRole('button',{name:/本机模型一键安装/}).click();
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
          const overflow = [...document.querySelectorAll('.agent-panel,.workspace-tabs,.navigator,.main,.inspector,.global-status,.library-toolbar,.filterbar')].filter(el => {
            const rect = el.getBoundingClientRect();
            return rect.left < -1 || rect.right > innerWidth + 1 || rect.top < -1 || rect.bottom > innerHeight + 1 || el.scrollWidth > el.clientWidth + 2;
          }).map(el => ({ class: el.className, clientWidth: el.clientWidth, scrollWidth: el.scrollWidth }));
          const grid = document.querySelector('.grid');
          const directoryDocked = document.querySelector('.navigator').getClientRects().length > 0;
          return { width: innerWidth, directoryDocked, columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length, overflow, smallText: textNodes.filter(t => t.size < 12), workspaceFontSize: parseFloat(getComputedStyle(document.querySelector('#app')).fontSize), titleSize: parseFloat(getComputedStyle(document.querySelector('.asset-name')).fontSize), rootWidth: document.documentElement.scrollWidth };
        });
        layouts.push(data);
        assert.equal(data.workspaceFontSize, 13);
        assert.equal(data.titleSize, 13);
        assert.deepEqual(data.smallText, []);
        assert.equal(data.rootWidth, width);
        assert.deepEqual(data.overflow, []);
        assert(data.columns >= 2,'Desktop asset grid must support scanning across columns');
        const previous = layouts.at(-2);
        if (previous?.directoryDocked === data.directoryDocked) assert(data.columns >= previous.columns,'Grid loses columns at the same panel arrangement');
        if (width === 1920) assert(data.columns >= 4,'Wide desktop should expose at least four asset columns');
      });
    }

    await check('compact grid and adjustable thumbnails at a 1280 × 713 viewport', async () => {
      await page.setViewportSize({ width: 1280, height: 713 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const grid = page.locator('.grid');
      const thumbnail = grid.locator('.asset .thumb').first();
      const columns = () => grid.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length);
      const thumbnailHeight = async () => (await thumbnail.boundingBox()).height;

      await fresh();
      await click('切换详情面板');
      assert(await columns() >= 4, 'Default panels should leave room for four columns');
      assert(await thumbnailHeight() < 130, 'Default thumbnail should fit the compact grid');

      await page.evaluate(() => localStorage.setItem('gamesparker.agentPanelWidth.v1', '448'));
      await fresh();
      await click('切换详情面板');
      assert.equal((await page.locator('.agent-panel').boundingBox()).width, 448);
      assert(await columns() >= 3, 'Previously widened Agent panel should still leave room for three columns');

      await click('显示设置');
      const size = page.getByRole('slider', { name: '缩略图大小' });
      await size.press('End');
      const largeHeight = await thumbnailHeight();
      const largeColumns = await columns();
      await size.press('Home');
      assert(await thumbnailHeight() < largeHeight && await columns() > largeColumns, 'Size control should resize both the tracks and the thumbnails');
    });
    await check('page performs no HTTP or WebSocket requests', async () => assert.deepEqual(network, []));
    await check('no uncaught browser errors', async () => assert.deepEqual(pageErrors, []));
  } finally {
    await browser.close();
    const summary = { prototype, passed: results.filter(r => r.status === 'passed').length, failed: results.filter(r => r.status === 'failed').length, results, layouts, network, pageErrors };
    fs.writeFileSync(resultPath, JSON.stringify(summary, null, 2));
    console.log(JSON.stringify(summary, null, 2));
    process.exitCode = summary.failed ? 1 : 0;
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
