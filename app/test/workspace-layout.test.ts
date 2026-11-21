import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addBrowserTab, closeBrowserTab, layoutKey, moveTab, readLayout, selectTab } from '../web/workspace-layout.ts';

const project = 'eb05c920-07bb-4c94-9aa9-21a679b47626';
const browser = 'aaf060d8-fc03-461e-9d42-0242d014ca99';
const initial = () => readLayout(project, { getItem: () => null });

test('moving and sorting singleton tabs preserves the opposite pane and its empty state', () => {
  let layout = initial();
  layout = moveTab(layout, 'versions', 'left', 'agent');
  assert.deepEqual(layout.left, { ids: ['versions', 'agent'], active: 'versions' });
  assert.deepEqual(layout.right, { ids: ['assets'], active: 'assets' });
  layout = moveTab(layout, 'versions', 'left');
  assert.deepEqual(layout.left.ids, ['agent', 'versions']);
  layout = selectTab(layout, 'agent');
  layout = moveTab(layout, 'assets', 'left', 'versions');
  assert.deepEqual(layout.right, { ids: [], active: null });
  assert.deepEqual(layout.left.ids, ['agent', 'assets', 'versions']);
  assert.equal(moveTab(layout, 'unknown', 'right'), layout);
});

test('per-project tab persistence restores browser placement, width and selection', () => {
  let layout = addBrowserTab(initial(), { id: browser, initial: { kind: 'url', url: 'https://example.org/' } }, 'left');
  layout = { ...moveTab(layout, 'assets', 'left'), width: 410 };
  layout = selectTab(layout, browser);
  const storage = { getItem: (key: string) => key === layoutKey(project) ? JSON.stringify(layout) : null };
  const restored = readLayout(project, storage);
  assert.deepEqual(restored.left, layout.left);
  assert.equal(restored.width, 410);
  assert.equal(restored.focus, 'left');
  assert.deepEqual(restored.browsers[0].initial, layout.browsers[0].initial);
  assert.deepEqual(readLayout('another', storage), initial());
  assert.deepEqual(closeBrowserTab(restored, browser).left, { ids: ['agent', 'assets'], active: 'assets' });
});

test('malformed storage repairs duplicates and missing built-ins without reloading foreign previews', () => {
  const layout = { ...initial(), browsers: [{ id: browser, target: { kind: 'document', document: { filename: 'other', previewUrl: '/api/bootstrap' } } }],
    left: { ids: ['assets', 'assets', 'ghost', browser], active: 'ghost' }, right: { ids: ['assets'], active: null } };
  const result = readLayout(project, { getItem: () => JSON.stringify(layout) });
  assert.deepEqual(result.left, { ids: ['assets', browser, 'agent'], active: 'assets' });
  assert.deepEqual(result.right, { ids: ['versions'], active: 'versions' });
  assert.equal(result.browsers[0].initial, undefined);
});
