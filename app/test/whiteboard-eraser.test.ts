import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clipEraserSweep, eraserTarget, sweepHitsDrawing } from '../web/whiteboard-eraser.ts';
import { drawingNode } from '../web/whiteboard-geometry.ts';

test('a fast eraser sweep reaches strokes between the reported pointer positions', () => {
  const stroke = eraserTarget(drawingNode('freehand', 'freehand', [{ x: 40, y: 20 }, { x: 80, y: 60 }, { x: 140, y: 20 }]), 1);
  assert.ok(sweepHitsDrawing(stroke, { x: 81, y: 5 }, { x: 81, y: 120 }));
  assert.ok(!sweepHitsDrawing(stroke, { x: 80, y: 23 }, { x: 91, y: 25 }));
});

test('empty shape interiors stay clear and the eraser radius includes stroke thickness', () => {
  for (const shape of ['ellipse', 'diamond', 'rectangle'] as const) {
    const target = eraserTarget(drawingNode(shape, shape, [{ x: 0, y: 0 }, { x: 120, y: 100 }]), 1);
    assert.ok(!sweepHitsDrawing(target, { x: 49, y: 48 }, { x: 70, y: 52 }));
    assert.ok(sweepHitsDrawing(target, { x: 60, y: 45 }, { x: 60, y: -20 }));
  }
  const line = drawingNode('line', 'line', [{ x: 10, y: 40 }, { x: 110, y: 40 }]);
  const point = { x: 55, y: 53 };
  assert.ok(!sweepHitsDrawing(eraserTarget(line, 1), point, point));
  assert.ok(sweepHitsDrawing(eraserTarget({ ...line, strokeWidth: 12 }, 1), point, point));
});

test('arrow arms can be hit outside the rectangle of a horizontal shaft', () => {
  const arrow = eraserTarget(drawingNode('arrow', 'arrow', [{ x: 10, y: 40 }, { x: 110, y: 40 }]), 3);
  const arm = { x: 98.4, y: 45.6 };
  assert.ok(sweepHitsDrawing(arrow, arm, arm));
  const beyond = { x: 91, y: 48 };
  assert.ok(!sweepHitsDrawing(arrow, beyond, beyond));
});

test('the brush sweep stops at the visible canvas boundary', () => {
  const minimum = { x: 0, y: 0 }, maximum = { x: 100, y: 100 };
  assert.deepEqual(clipEraserSweep({ x: -20, y: 70 }, { x: 120, y: 70 }, minimum, maximum), [{ x: 0, y: 70 }, { x: 100, y: 70 }]);
  assert.equal(clipEraserSweep({ x: 100, y: 110 }, { x: 0, y: 120 }, minimum, maximum), undefined);
});
