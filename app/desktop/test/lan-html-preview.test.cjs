const assert = require('node:assert/strict');
const { request } = require('node:http');
const test = require('node:test');
const { startHtmlPreview } = require('../lan-html-preview.cjs');

test('phone preview serves only the shared HTML and closes its link', async t => {
  const html = Buffer.from('<html><button onclick="this.textContent=1">Play</button></html>');
  const policy = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'";
  const preview = await startHtmlPreview({ address: '127.0.0.1', prefix: 8 }, html, policy, 'camera=()');
  t.after(preview.close);

  assert.match(preview.qr, /^data:image\/png;base64,/);
  const page = await fetch(preview.url);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('Content-Security-Policy'), policy);
  assert.equal(page.headers.get('Permissions-Policy'), 'camera=()');
  assert.equal(page.headers.get('Referrer-Policy'), 'no-referrer');
  assert.equal(page.headers.get('Cache-Control'), 'no-store');
  assert.equal(page.headers.get('Set-Cookie'), null);
  const document = Buffer.from(await page.arrayBuffer());
  assert.deepEqual(document.subarray(0, html.length), html);
  const touchRules = document.subarray(html.length).toString();
  assert.match(touchRules, /any-pointer: coarse/);
  assert.match(touchRules, /user-select: none/);
  assert.match(touchRules, /textarea[^}]+user-select: text/);

  const head = await fetch(preview.url, { method: 'HEAD' });
  assert.equal(head.headers.get('Content-Length'), String(document.length));
  assert.equal(await head.text(), '');
  assert.equal((await fetch(new URL('/api/bootstrap', preview.url))).status, 404);
  assert.equal((await fetch(preview.url + '-wrong')).status, 404);
  assert.equal((await fetch(preview.url, { method: 'POST' })).status, 405);
  const foreignHost = await new Promise((resolve, reject) => {
    request(preview.url, { headers: { Host: 'other.example' } }, response => {
      response.resume();
      resolve(response.statusCode);
    }).once('error', reject).end();
  });
  assert.equal(foreignHost, 404);

  preview.close();
  await assert.rejects(fetch(preview.url));
});
