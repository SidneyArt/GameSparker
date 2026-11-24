import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const { chromium } = createRequire(import.meta.url)(process.env.GAMESPARKER_PLAYWRIGHT || 'playwright');
const vite = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  server: { host: '127.0.0.1', port: 0 },
  logLevel: 'error',
});
const bootstrap = Promise.withResolvers();
let browser;
try {
  await vite.listen();
  const url = vite.resolvedUrls.local[0];
  browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage({ reducedMotion: 'no-preference' });
  await page.route(url, async route => {
    const response = await route.fetch();
    const body = (await response.text()).replace('</head>',
      '<style>#startup[data-playing] * { animation-duration: 30s !important; }</style></head>');
    await route.fulfill({ response, body });
  });
  await page.route('**/api/bootstrap', async route => {
    await bootstrap.promise;
    await route.fulfill({ json: { setup: { status: 'completed', step: 'start', runner: 'pi' }, projects: [], canCreate: true } });
  });
  await Promise.all([page.waitForRequest('**/api/bootstrap'), page.goto(url)]);
  assert.equal(await page.locator('#root').evaluate(root => root.inert), true);
  assert.ok(await page.locator('#startup').evaluate(screen =>
    screen.getAnimations({ subtree: true }).some(animation => animation.effect.getTiming().duration === 30_000)));
  bootstrap.resolve();
  await page.waitForFunction(() => !document.querySelector('#root').inert, undefined, { timeout: 2000 });
  await page.locator('#startup').waitFor({ state: 'detached', timeout: 2000 });
  assert.ok(await page.locator('#root button').count());
  console.log('Workspace controls become interactive as soon as bootstrap completes.');
} finally {
  bootstrap.resolve();
  await browser?.close();
  await vite.close();
}
