import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addBrowserTab, addTerminalTab, closeBrowserTab, closeTerminalTab, layoutKey, moveTab, readLayout, selectTab, splitTab } from '../web/workspace-layout.ts';

const project = 'eb05c920-07bb-4c94-9aa9-21a679b47626';
const browser = 'aaf060d8-fc03-461e-9d42-0242d014ca99';
const initial = () => readLayout(project, { getItem: () => null });

test('moving and sorting workspace tabs keeps their insertion order and leaves the source empty after its last move', () => {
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

test('splitting a merged pane places one tab on the chosen side and keeps the other tabs in order', () => {
  for (const mergedSide of ['left', 'right'] as const) {
    let merged = moveTab(initial(), 'agent', 'right');
    if (mergedSide === 'left') {
      for (const id of ['assets', 'versions', 'agent']) merged = moveTab(merged, id, 'left');
    }
    merged = { ...selectTab(merged, 'assets'), width: 410 };
    for (const splitSide of ['left', 'right'] as const) {
      const split = splitTab(merged, 'agent', splitSide);
      const remaining = splitSide === 'left' ? 'right' : 'left';
      assert.deepEqual(split[splitSide], { ids: ['agent'], active: 'agent' });
      assert.deepEqual(split[remaining], { ids: ['assets', 'versions'], active: 'assets' });
      assert.equal(split.focus, splitSide);
      assert.equal(split.width, 410);
      assert.equal(splitTab(split, 'versions', splitSide), split);
    }
  }
});

test('closing the only browser or terminal in a pane focuses the remaining pane', () => {
  const merged = moveTab(initial(), 'agent', 'right');
  const layouts = [closeBrowserTab(addBrowserTab(merged, { id: browser }, 'left'), browser),
    closeTerminalTab(addTerminalTab(merged, { id: 'terminal', title: '终端' }, 'left'), 'terminal')];
  for (const layout of layouts) assert.deepEqual(layout, merged);
  const saved = { ...merged, focus: 'left' };
  assert.deepEqual(readLayout(project, { getItem: () => JSON.stringify(saved) }), merged);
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
