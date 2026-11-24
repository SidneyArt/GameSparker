import assert from 'node:assert/strict';
import test from 'node:test';
import { assetSlices } from '../web/asset-window.ts';

test('asset windows keep out-of-view focused and dragged rows at their original positions', () => {
  assert.deepEqual(assetSlices(40, 4, 3, 6, 25, 5, [4, 28]), [
    { space: 25 }, { start: 4, end: 8 },
    { space: 25 }, { start: 12, end: 24 },
    { space: 25 }, { start: 28, end: 32 },
    { space: 55 },
  ]);
});

test('asset windows merge adjacent rows and clamp to the new size after filtering', () => {
  assert.deepEqual(assetSlices(11, 3, 2, 3, 25, 5, [3, 5, 9, -1, 200]), [
    { space: 25 }, { start: 3, end: 11 },
  ]);
  assert.deepEqual(assetSlices(7, 3, 200, 220, 25, 5, []), [{ space: 55 }, { start: 6, end: 7 }]);
  assert.deepEqual(assetSlices(0, 3, 200, 220, 25, 5, []), []);
});
