const assert = require('node:assert/strict');
const test = require('node:test');
const { browserUrl, previewRoute } = require('../browser-tabs.cjs');

test('browser navigation allows HTTP and HTTPS, including local development pages', () => {
  assert.equal(browserUrl('https://example.com'), 'https://example.com/');
  assert.equal(browserUrl('http://localhost:5173/?tab=2'), 'http://localhost:5173/?tab=2');
  for (const invalid of ['javascript:alert(1)', 'file:///C:/Windows/', 'data:text/html,x', 'https://user:pass@example.com/', 'gamesparker-preview://document/test']) {
    assert.equal(browserUrl(invalid), undefined);
  }
});

test('browser previews can fetch only the original sandboxed HTML routes', () => {
  const id = '3e81be7c-4036-48d2-811b-94becfa86917';
  const project = '/api/projects/' + id;
  const version = project + '/assets/' + id + '/versions/' + id;
  const run = project + '/conversations/' + id + '/runs/' + id;
  assert(previewRoute.test(version + '/html-preview'));
  assert(previewRoute.test(run + '/html-game'));
  const game = project + '/runs/' + id + '/html-game';
  assert(previewRoute.test(game));
  assert(previewRoute.test(game + '?revision=' + 'a'.repeat(64)));
  for (const invalid of ['/api/bootstrap', version + '/file', run + '/html-game/save', game + '?revision=123',
    game + '?revision=' + 'a'.repeat(64) + '&redirect=1', version + '/html-preview?redirect=1', '//example.com/' + version]) {
    assert.equal(previewRoute.test(invalid), false);
  }
});
