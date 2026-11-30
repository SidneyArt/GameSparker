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

async function freezeStartup(page) {
  await page.addInitScript(() => {
    // Sample the shared animation at the same phase regardless of load or audio timing.
    let time = 0;
    const frames = new Set();
    const realNow = performance.now.bind(performance);
    const realFrame = requestAnimationFrame;
    performance.now = () => time;
    window.requestAnimationFrame = frame => frames.add(frame);
    window.AudioContext = class { state = 'suspended'; close() { return Promise.resolve(); } };
    window.sampleStartup = (at) => {
      time = at;
      [...frames].forEach(frame => { frames.delete(frame); frame(at); });
      return document.querySelector('#startup canvas').toDataURL();
    };
    window.resumeStartup = () => {
      performance.now = realNow;
      window.requestAnimationFrame = realFrame;
      frames.forEach(frame => realFrame(frame));
      frames.clear();
    };
  });
}

async function watchSound(page) {
  await page.addInitScript(() => {
    const original = AudioBufferSourceNode.prototype.start;
    window.splashAudio = [];
    AudioBufferSourceNode.prototype.start = function (when, offset) {
      const samples = this.buffer.getChannelData(0);
      window.splashAudio.push({ offset, playing: this.context.state === 'running', audible: samples.some(value => Math.abs(value) > .01) });
      return original.apply(this, arguments);
    };
  });
}

let browser;
try {
  await vite.listen();
  const url = vite.resolvedUrls.local[0];
  browser = await chromium.launch({ channel: 'chrome', args: ['--mute-audio'] });
  const scenarios = [
    { variant: '0', reducedMotion: 'no-preference' },
    { variant: '1', reducedMotion: 'no-preference' },
    { variant: '2', reducedMotion: 'no-preference' },
    { variant: '2', reducedMotion: 'reduce' },
  ];
  for (const { variant, reducedMotion } of scenarios) {
    const bootstrap = Promise.withResolvers();
    const page = await browser.newPage({ reducedMotion });
    const desktopSplash = reducedMotion === 'no-preference' ? await browser.newPage({ reducedMotion }) : undefined;
    try {
      if (desktopSplash) await Promise.all([freezeStartup(page), freezeStartup(desktopSplash)]);
      await page.route('**/api/bootstrap', async route => {
        await bootstrap.promise;
        await route.fulfill({ json: { setup: { status: 'completed', step: 'start', runner: 'pi' }, projects: [], canCreate: true } });
      });
      await Promise.all([page.waitForRequest('**/api/bootstrap'), page.goto(new URL('?variant=' + variant, url).href)]);
      assert.equal(await page.locator('#root').evaluate(root => root.inert), true);
      const canvas = page.locator('#startup canvas');
      assert.equal(await canvas.isVisible(), reducedMotion === 'no-preference');
      if (desktopSplash) {
        await desktopSplash.goto(new URL('desktop/startup.html?variant=' + variant, url).href);
        assert.equal(await desktopSplash.locator('#startup canvas').isVisible(), true);
        const distinctFrames = new Set();
        for (const at of [0, 240, 690, 1060, 1430]) {
          const [webFrame, desktopFrame] = await Promise.all([page, desktopSplash].map(
            target => target.evaluate(at => window.sampleStartup(at), at),
          ));
          assert.ok(webFrame === desktopFrame, `variant ${variant} matches at ${at}ms`);
          distinctFrames.add(webFrame);
        }
        assert.ok(distinctFrames.size >= 3, `variant ${variant} advances through several animation phases`);
        await page.evaluate(() => window.resumeStartup());
      }
      await page.locator('#startup[data-finished]').waitFor({ state: 'visible', timeout: 3000 });
      assert.equal(await page.locator('#root').evaluate(root => root.inert), true);
      bootstrap.resolve();
      await page.locator('#startup').waitFor({ state: 'detached', timeout: 2000 });
      assert.equal(await page.locator('#root').evaluate(root => root.inert), false);
      assert.ok(await page.locator('#root button').count());
    } finally {
      bootstrap.resolve();
      await page.close();
      await desktopSplash?.close();
    }
  }
  console.log('All three web splash variants match the desktop frames and release the workspace after bootstrap, including with reduced motion.');
  await browser.close();
  for (const requiresGesture of [false, true]) {
    browser = await chromium.launch({ channel: 'chrome', args: ['--mute-audio', '--autoplay-policy=' +
      (requiresGesture ? 'document-user-activation-required' : 'no-user-gesture-required')] });
    for (const variant of requiresGesture ? ['2'] : ['0', '1', '2']) {
      const page = await browser.newPage({ reducedMotion: 'no-preference' });
      await watchSound(page);
      await page.goto(new URL('desktop/startup.html?variant=' + variant, url).href);
      if (requiresGesture) {
        assert.deepEqual(await page.evaluate(() => window.splashAudio), []);
        await page.mouse.click(60, 60);
      }
      await page.waitForFunction(() => window.splashAudio.length === 1, { }, { timeout: 2000 });
      await page.locator('#startup[data-finished]').waitFor();
      const [sound, ...additional] = await page.evaluate(() => window.splashAudio);
      assert.equal(additional.length, 0);
      assert.equal(sound.playing && sound.audible, true);
      assert.equal(sound.offset > 0, requiresGesture);
      await page.close();
    }
    await browser.close();
  }
  console.log('The three startup sound buffers play once. Gesture-gated playback resumes at the current animation position.');
} finally {
  await browser?.close();
  await vite.close();
}
