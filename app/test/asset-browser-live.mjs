import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const { chromium } = createRequire(import.meta.url)(process.env.GAMESPARKER_PLAYWRIGHT || 'playwright');
const vite = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  server: { host: '127.0.0.1', port: 0 },
  logLevel: 'error',
});
let browser;
try {
  await vite.listen();
  browser = await chromium.launch({ channel: 'chrome', args: ['--mute-audio'] });
  for (const layout of ['grid', 'list']) {
    const page = await browser.newPage({ viewport: { width: 1260, height: 830 }, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(vite.resolvedUrls.local[0] + 'test/asset-browser.fixture.html?layout=' + layout);
    await page.waitForFunction(() => window.assetFixture?.count === 5000);
    const filterbar = page.getByRole('group', { name: '资源筛选', exact: true });
    assert.deepEqual(await filterbar.locator('.tool-trigger').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label'))),
      ['按颜色筛选', '按标签筛选', '按尺寸筛选', '按批注筛选', '按日期筛选', '按类型筛选', '按格式筛选', '筛选设置']);
    await filterbar.getByRole('button', { name: '筛选设置' }).click();
    const statusFilter = filterbar.getByRole('checkbox', { name: '状态', exact: true });
    assert.equal(await statusFilter.isChecked(), false);
    await statusFilter.check();
    assert.equal(await filterbar.getByRole('button', { name: '按状态筛选', exact: true }).count(), 1);
    await statusFilter.uncheck();
    await page.keyboard.press('Escape');
    const scroll = page.locator('.asset-scroll');
    assert.equal(await scroll.getAttribute('data-windowed'), 'true');
    assert.ok(await scroll.locator('[data-asset]').count() < 180);
    if (layout === 'list') assert.equal(await scroll.getByRole('table').getAttribute('aria-rowcount'), '5012');
    const asset = number => scroll.locator('[data-asset="asset-' + number + '"]');
    const activate = row => layout === 'list' ? row.locator('.asset-list-name') : row;
    const focusedAsset = () => page.evaluate(() => document.activeElement.closest('[data-asset]')?.getAttribute('data-asset'));
    const jumpTo = async number => {
      await page.evaluate(number => window.assetFixture.highlight('asset-' + number), number);
      await page.waitForFunction(number => document.activeElement.closest('[data-asset]')?.dataset.asset === 'asset-' + number, number);
    };
    const scrollEnd = async () => {
      await scroll.evaluate(node => node.scrollTop = node.scrollHeight);
      await asset(5000).waitFor({ state: 'visible' });
      assert.ok(await scroll.locator('[data-asset]').count() < 180);
      const last = await asset(5000).boundingBox();
      const view = await scroll.boundingBox();
      assert.ok(last.y >= view.y && last.y + last.height <= view.y + view.height + 1, 'no blank tail beyond the last card');
    };

    async function startMarquee(number) {
      const view = await scroll.boundingBox();
      const card = await asset(number).boundingBox();
      await page.mouse.move(view.x + 3, card.y + 5);
      await page.mouse.down();
      await page.mouse.move(card.x + 15, card.y + 18, { steps: 4 });
      await scroll.locator('.asset-marquee').waitFor();
      await asset(number).waitFor({ state: 'visible' });
      return { view, card };
    }
    await startMarquee(1);
    assert.equal(await asset(1).getAttribute('data-active'), 'true');
    await page.mouse.up();
    await page.waitForFunction(() => window.assetFixture.selected.join() === 'asset-1');
    await page.keyboard.down('Control');
    await startMarquee(1);
    await page.mouse.up();
    await page.keyboard.up('Control');
    await page.waitForFunction(() => window.assetFixture.selected.length === 0);
    const marqueeStart = await startMarquee(1);
    await page.mouse.move(marqueeStart.card.x + 18, marqueeStart.view.y + marqueeStart.view.height - 3);
    await page.waitForFunction(() => document.querySelector('.asset-scroll').scrollTop > 650);
    await page.mouse.up();
    await page.waitForFunction(() => window.assetFixture.selected.length > 8);
    assert.equal(await page.evaluate(() => window.assetFixture.selected[0]), 'asset-1');
    await scroll.evaluate(node => node.scrollTo(0, 0));
    await asset(1).waitFor({ state: 'visible' });

    await activate(asset(1)).click();
    await scrollEnd();
    await activate(asset(5000)).click({ modifiers: ['Shift'] });
    await page.waitForFunction(() => window.assetFixture.selected.length === 5000);
    assert.equal(await page.evaluate(() => window.assetFixture.selected[0]), 'asset-1');

    await jumpTo(2400);
    const lastMountedIndex = await scroll.evaluate(node => {
      const item = [...node.querySelectorAll('[data-asset]')].at(-1);
      [...item.querySelectorAll('button')].at(-1).focus({ preventScroll: true });
      return Number(item.dataset.asset.slice(6));
    });
    assert.equal(await asset(lastMountedIndex + 1).count(), 0);
    await page.keyboard.press('Tab');
    await page.waitForFunction(number => document.activeElement.closest('[data-asset]')?.dataset.asset === 'asset-' + number,
      lastMountedIndex + 1);

    await jumpTo(1800);
    const firstMountedIndex = await scroll.evaluate(node => {
      const item = node.querySelector('[data-asset]');
      (item.tabIndex >= 0 ? item : item.querySelector('button')).focus({ preventScroll: true });
      return Number(item.dataset.asset.slice(6));
    });
    assert.equal(await asset(firstMountedIndex - 1).count(), 0);
    await page.keyboard.press('Shift+Tab');
    await page.waitForFunction(number => document.activeElement.closest('[data-asset]')?.dataset.asset === 'asset-' + number,
      firstMountedIndex - 1);
    assert.equal(await focusedAsset(), 'asset-' + (firstMountedIndex - 1));

    const dragged = asset(firstMountedIndex - 1);
    const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
    await dragged.dispatchEvent('dragstart', { dataTransfer });
    // Move keyboard focus off the item. Its source must stay in the DOM until dragend.
    await page.getByRole('textbox', { name: 'Fixture search' }).focus();
    await scrollEnd();
    assert.equal(await dragged.count(), 1);
    await dragged.dispatchEvent('dragend', { dataTransfer });
    await dragged.waitFor({ state: 'detached' });
    await dataTransfer.dispose();

    await page.setViewportSize({ width: 450, height: 650 });
    await page.evaluate(() => window.assetFixture.size(212));
    await jumpTo(4821);
    const located = await asset(4821).boundingBox();
    const view = await scroll.boundingBox();
    assert.ok(located.y >= view.y && located.y + located.height <= view.y + view.height + 1);
    await asset(4821).click({ button: 'right' });
    assert.equal(await page.locator('[data-fixture-notice]').textContent(), 'asset-4821');
    await page.getByRole('textbox', { name: 'Fixture search' }).fill('asset-4821');
    await page.waitForFunction(() => window.assetFixture.visibleCount === 1);
    assert.equal(await scroll.getAttribute('data-windowed'), null);
    assert.equal(await scroll.locator('[data-asset]').count(), 1);
    await startMarquee(4821);
    await page.mouse.up();
    await page.waitForFunction(() => window.assetFixture.selected.join() === 'asset-4821');
    assert.deepEqual(errors, []);
    if (layout === 'grid') {
      const verdict = await page.evaluate(async () => {
        const { readGitStatus, readRepositoryStatus, readSvnRevisionFiles } = await import('/web/repository-status.ts');
        const source = `<status><target path=".">
          <entry path="Assets/Edit &amp; Review.md"><wc-status item="modified" props="none"/></entry>
          <entry path="Assets/Properties.md"><wc-status item="normal" props="modified"/></entry>
          <entry path="Assets/Conflict.md"><wc-status item="normal" props="normal" tree-conflicted="true"/></entry>
          <entry path="New Folder"><wc-status item="unversioned" props="none"/></entry>
          <entry path="Cache"><wc-status item="ignored" props="none"/></entry>
          <entry path="Vendor"><wc-status item="external" props="none"/></entry>
          <entry path="Removed Folder"><wc-status item="missing" props="none"/></entry>
          <entry path="OneExternal.md"><wc-status item="normal" props="none" file-external="true"/></entry>
        </target></status>`;
        const paths = [
          'Assets/Clean.md','Assets/Edit & Review.md','Assets/Properties.md','Assets/Conflict.md',
          'New Folder/Sub/New.md','Cache/Ignored.md','Vendor/External.md','Removed Folder/Previous.md','OneExternal.md',
        ];
        const assets = paths.map(path => {
          const components = path.split('/');
          const filename = components.pop();
          return { folder: components.join('/'), latest: { filename } };
        });
        const status = readRepositoryStatus({ provider: 'svn', output: source, changesOnly: true }, assets);
        const legacy = readRepositoryStatus({ provider: 'svn', output: source, changesOnly: false }, assets);
        const gitPaths = ['\uFEFFB.md', 'A.md', 'Cache/Tracked.md', 'Cache/Ignore.md', 'Submodule/External.md'];
        const gitAssets = gitPaths.map(path => {
          const components = path.split('/');
          const filename = components.pop();
          return { folder: components.join('/'), latest: { filename } };
        });
        const compress = async text => {
          const compressed = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
          const bytes = new Uint8Array(await new Response(compressed).arrayBuffer());
          return btoa(String.fromCharCode(...bytes));
        };
        const trackedHash = 'a'.repeat(64);
        const trackedGzip = await compress('\uFEFFB.md\0Cache/Tracked.md\0Submodule\0');
        const changes = '?? A.md\0!! Cache/\0';
        const firstGit = await readGitStatus(JSON.stringify({ changes, trackedHash, trackedGzip, branch: 'main' }));
        const unchangedGit = await readGitStatus(JSON.stringify({ changes, trackedHash, branch: 'main' }), firstGit);
        const nextGit = await readGitStatus(JSON.stringify({ changes: ' M A.md\0!! Cache/\0',
          trackedHash: 'b'.repeat(64), trackedGzip: await compress('A.md\0Cache/Tracked.md\0Submodule\0'), branch: 'feature/art' }), unchangedGit);
        const missingSnapshot = await readGitStatus(JSON.stringify({ changes, trackedHash, branch: 'main' }), nextGit)
          .then(() => false, () => true);
        const legacyGit = await readGitStatus(JSON.stringify({ changes, tracked: '\uFEFFB.md\0Cache/Tracked.md\0Submodule\0', branch: 'main' }));
        const flags = snapshot => {
          const { marks } = readRepositoryStatus(snapshot, gitAssets);
          return gitPaths.map(path => marks.get(path) ?? null);
        };
        return {
          flags: paths.map(path => status.marks.get(path) ?? null),
          changed: status.rows.map(row => [row.path, row.flag]),
          legacyClean: legacy.marks.has('Assets/Clean.md'),
          svnFiles: readSvnRevisionFiles('<log><logentry><paths><path action="M">/trunk#season/图集@2x.md</path>'
            + '<path action="D">/trunk#season/Old &amp; unused.md</path><path action="A">/trunk#season-other/Elsewhere.md</path></paths></logentry></log>',
          '^/trunk%23season'),
          git: flags(firstGit),
          nextGit: flags(nextGit),
          nextBranch: nextGit.branch,
          sameSnapshot: firstGit === unchangedGit,
          missingSnapshot,
          legacyGit: flags(legacyGit),
        };
      });
      assert.deepEqual(verdict.flags, ['=', 'M', 'M', 'C', '?', 'I', null, null, '=']);
      assert.deepEqual(verdict.changed, [
        ['Assets/Edit & Review.md','M'], ['Assets/Properties.md','M'], ['Assets/Conflict.md','C'],
        ['New Folder/Sub/New.md','?'], ['Removed Folder','!'],
      ]);
      assert.equal(verdict.legacyClean, false);
      assert.deepEqual(verdict.svnFiles, [
        { path: '图集@2x.md', repoPath: 'trunk#season/图集@2x.md', flag: 'M' },
        { path: 'Old & unused.md', repoPath: 'trunk#season/Old & unused.md', flag: 'D' },
      ]);
      assert.deepEqual(verdict.git, ['=', '?', '=', 'I', null]);
      assert.deepEqual(verdict.legacyGit, verdict.git);
      assert.deepEqual(verdict.nextGit, [null, 'M', '=', 'I', null]);
      assert.equal(verdict.nextBranch, 'feature/art');
      assert.equal(verdict.sameSnapshot, true);
      assert.equal(verdict.missingSnapshot, true);
      console.log('SVN sparse replies keep clean, ignored, external, missing and untracked states distinct.');
    }
    console.log(layout + ': bounded rendering, full-range selection, focus, drag, narrow layout, and filtering passed.');
    await page.close();
  }

  const gitPage = await browser.newPage({ viewport: { width: 1260, height: 830 } });
  const gitRequests = [];
  const mainHash = 'c'.repeat(64);
  const otherHash = 'd'.repeat(64);
  const mainPaths = gzipSync('asset-1.md\0').toString('base64');
  const otherPaths = gzipSync('asset-2.html\0').toString('base64');
  let edited = false;
  await gitPage.route('**/api/projects/*/directory/vcs', async route => {
    const project = new URL(route.request().url()).pathname.split('/')[3];
    const { provider, action, value } = route.request().postDataJSON();
    gitRequests.push({ project, provider, action, value });
    const main = project === 'fixture-main';
    const reply = {
      branch: main ? 'main' : 'other',
      changes: main ? (edited ? ' M asset-1.md\0' : '?? asset-2.html\0') : '',
      trackedHash: main ? mainHash : otherHash,
    };
    if (value !== reply.trackedHash) reply.trackedGzip = main ? mainPaths : otherPaths;
    await route.fulfill({ json: { output: JSON.stringify(reply) } });
  });
  await gitPage.goto(vite.resolvedUrls.local[0] + 'test/asset-browser.fixture.html?repository=git');
  await gitPage.bringToFront();
  const badge = (asset, status) => gitPage.locator('[data-asset="' + asset + '"] .file-status-icon[data-status="' + status + '"]');
  await badge('asset-1', '=').waitFor();
  await badge('asset-2', '?').waitFor();
  assert.deepEqual(gitRequests[0], { project: 'fixture-main', provider: 'git', action: 'fileStatus', value: 'snapshot' });
  edited = true;
  await gitPage.evaluate(() => window.repositoryFixture.refresh());
  await badge('asset-1', 'M').waitFor();
  assert.ok(gitRequests.some(request => request.project === 'fixture-main' && request.value === mainHash));
  await gitPage.evaluate(() => window.repositoryFixture.switchProject('fixture-other'));
  await badge('asset-2', '=').waitFor();
  assert.equal(await gitPage.locator('[data-asset="asset-1"] .file-status-icon').count(), 0);
  assert.equal(gitRequests.find(request => request.project === 'fixture-other')?.value, 'snapshot');
  console.log('Git status fetches a new tracking list for each project and refreshes badges from incremental replies.');
  await gitPage.close();
} finally {
  await browser?.close();
  await vite.close();
}
