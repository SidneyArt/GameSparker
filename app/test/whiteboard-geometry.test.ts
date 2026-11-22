import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drawingNode, resizeNode } from '../web/whiteboard-geometry.ts';

test('Shift and Alt keep the drawing proportional and centered when resizing a corner', () => {
  const original = drawingNode('rectangle', 'rectangle', [{ x: 20, y: 10 }, { x: 220, y: 110 }]);
  const resized = resizeNode(original, 'se', 80, 25, true, true);
  assert.ok(resized.width > original.width);
  assert.equal(resized.width / resized.height, 2);
  assert.equal(resized.x + resized.width / 2, original.x + original.width / 2);
  assert.equal(resized.y + resized.height / 2, original.y + original.height / 2);
  const fromLeft = resizeNode(original, 'w', -60, 0, true, false);
  assert.equal(fromLeft.x + fromLeft.width, original.x + original.width);
  assert.equal(fromLeft.y + fromLeft.height / 2, original.y + original.height / 2);
});
