import assert from 'node:assert/strict';

export async function checkMeasurement(page) {
  const canvas = page.locator('.model-canvas-area canvas');
  const overlay = page.locator('.model-measure-lines');
  const lines = overlay.locator('> line[data-segment]');
  const labels = page.locator('.model-measure-result[data-distance][data-segment]');
  const snap = page.getByRole('combobox', { name: '吸附', exact: true });
  const editor = page.getByRole('dialog', { name: '画面批注', exact: true });
  const startAnnotation = async () => {
    await page.getByRole('button', { name: '画面批注', exact: true }).click();
    await editor.waitFor();
    return editor.locator('.visual-note-frame img').getAttribute('src');
  };
  const closeAnnotation = () => editor.getByRole('button', { name: '关闭批注', exact: true }).click();
  const endpoint = index => page.getByRole('button', { name: `测量点 ${index}`, exact: true });
  const screenPoint = location => location.evaluate(circle => {
    const p = new DOMPoint(circle.cx.baseVal.value, circle.cy.baseVal.value).matrixTransform(circle.getScreenCTM());
    return [p.x, p.y];
  });
  const segmentPoints = () => lines.evaluateAll(items => items.map(line => [1, 2].map(n => {
    const p = new DOMPoint(line[`x${n}`].baseVal.value, line[`y${n}`].baseVal.value).matrixTransform(line.getScreenCTM());
    return [p.x, p.y];
  })));
  const distances = async () => (await labels.locator('output').allTextContents())
    .map(text => Number.parseFloat(text.replaceAll(',', '')));
  const drag = async (from, to) => {
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(...to, { steps: 6 });
    await page.mouse.up();
  };
  const validateLabelPlacement = async () => {
    const segments = await segmentPoints();
    for (let i = 0; i < segments.length; i++) {
      const [[x1, y1], [x2, y2]] = segments[i];
      const bounds = await labels.nth(i).boundingBox();
      assert(Math.abs(bounds.x + bounds.width / 2 - (x1 + x2) / 2) < 2, `measurement ${i + 1} centers above its own line`);
      assert(bounds.y + bounds.height < (y1 + y2) / 2, `measurement ${i + 1} is above its midpoint`);
    }
  };

  await page.getByRole('button', { name: '重置相机', exact: true }).press('Enter');
  const baseImage = await startAnnotation();
  assert(baseImage?.startsWith('data:image/'));
  await closeAnnotation();
  await page.getByRole('button', { name: '两点测量', exact: true }).click();
  assert.equal(await snap.inputValue(), 'face');
  const picks = await canvas.evaluate(el => {
    const scene = window.testModelScene;
    const bounds = el.getBoundingClientRect();
    return [[.36, .61], [.50, .57], [.64, .61]].map(([u, v]) => {
      const xy = [Math.round(bounds.x + u * bounds.width), Math.round(bounds.y + v * bounds.height)];
      return { xy, world: scene.measurePoint(...xy, 'face')?.toArray() };
    });
  });
  assert(picks.every(point => point.world), 'the fixture supplies three distinct measurement positions');
  for (const { xy } of picks) await page.mouse.click(...xy);
  assert.equal(await lines.count(), 2);
  assert.equal(await labels.count(), 2);
  const initial = await segmentPoints();
  assert.deepEqual(initial[0][1], initial[1][0], 'the second click joins both segments');
  const initialDistances = await distances();
  await validateLabelPlacement();

  await snap.selectOption('vertex');
  const vertex = await canvas.evaluate((el, before) => {
    const scene = window.testModelScene;
    const bounds = el.getBoundingClientRect();
    for (let v = .4; v <= .62; v += .03) {
      for (let u = .48; u <= .6; u += .02) {
        const xy = [Math.round(bounds.x + u * bounds.width), Math.round(bounds.y + v * bounds.height)];
        const point = scene.measurePoint(...xy, 'vertex', false);
        const face = scene.measurePoint(...xy, 'face', false);
        if (!point || !face || point.distanceTo(face) < scene.size * .005) continue;
        const projected = point.clone().project(scene.camera);
        const screen = [bounds.x + (projected.x + 1) * bounds.width / 2, bounds.y + (1 - projected.y) * bounds.height / 2];
        if (Math.hypot(screen[0] - before[0], screen[1] - before[1]) > 24) return { xy, screen, world: point.toArray() };
      }
    }
  }, initial[0][1]);
  assert(vertex, 'a visible mesh vertex can be distinguished from the face hit');
  await drag(await screenPoint(endpoint(2)), vertex.xy);
  const afterFreeDrag = await segmentPoints();
  assert(afterFreeDrag[0][1].every((value, i) => Math.abs(value - vertex.screen[i]) < 2));
  assert.deepEqual(afterFreeDrag[0][1], afterFreeDrag[1][0], 'free dragging the joint updates both connected segments');
  const snappedDistances = await distances();
  assert(snappedDistances.every((value, i) => Math.abs(value - initialDistances[i]) > .0001));
  await validateLabelPlacement();

  await snap.selectOption('edge');
  assert.equal(await snap.inputValue(), 'edge');
  await snap.selectOption('off');
  await page.mouse.click(...await screenPoint(endpoint(2)));
  let joint = vertex.world;
  for (const axis of ['x', 'y', 'z']) {
    const handle = page.locator(`.model-measure-axis-hit[data-axis="${axis}"]`);
    const geometry = await handle.evaluate(line => {
      const transform = line.getScreenCTM();
      const start = new DOMPoint(line.x1.baseVal.value, line.y1.baseVal.value).matrixTransform(transform);
      const end = new DOMPoint(line.x2.baseVal.value, line.y2.baseVal.value).matrixTransform(transform);
      const length = Math.hypot(end.x - start.x, end.y - start.y);
      for (const t of [.65, .8, .9, .5]) {
        const p = [start.x + (end.x - start.x) * t, start.y + (end.y - start.y) * t];
        if (document.elementFromPoint(...p) === line) return { p, axis: [(end.x - start.x) / length, (end.y - start.y) / length] };
      }
    });
    assert(geometry, `visible ${axis.toUpperCase()} axis handle`);
    const before = await screenPoint(endpoint(2));
    await drag(geometry.p, geometry.p.map((p, i) => p + geometry.axis[i] * 17));
    const after = await screenPoint(endpoint(2));
    const dx = after[0] - before[0], dy = after[1] - before[1];
    assert(Math.hypot(dx, dy) > 6, `${axis.toUpperCase()} drag changes the endpoint`);
    assert(Math.abs(dx * geometry.axis[1] - dy * geometry.axis[0]) < 1, `${axis.toUpperCase()} drag follows only the projected world axis`);
    // Intersect the observed screen ray with the original world-coordinate axis. Both displayed
    // lengths must agree with that 3D point, independently of the component's drag calculation.
    const expected = await canvas.evaluate((el, { after, joint, axis, fixed }) => {
      const scene = window.testModelScene;
      const bounds = el.getBoundingClientRect();
      const origin = scene.camera.position.clone();
      const direction = origin.clone().set(2 * (after[0] - bounds.x) / bounds.width - 1, 1 - 2 * (after[1] - bounds.y) / bounds.height, .5)
        .unproject(scene.camera).sub(origin).normalize();
      const center = origin.clone().set(...joint);
      const vector = origin.clone().set(0, 0, 0); vector[axis] = 1;
      const offset = origin.sub(center);
      const dot = vector.dot(direction);
      const amount = (offset.dot(vector) - dot * offset.dot(direction)) / (1 - dot * dot);
      const world = center.addScaledVector(vector, amount);
      return { point: world.toArray(), distance: fixed.map(entry => world.distanceTo(vector.clone().set(...entry))), size: scene.size };
    }, { after, joint, axis, fixed: [picks[0].world, picks[2].world] });
    const actual = await distances();
    assert(actual.every((value, i) => Math.abs(value - expected.distance[i]) < expected.size * .003), `${axis.toUpperCase()} drag preserves the other world coordinates`);
    joint = expected.point;
  }
  await validateLabelPlacement();

  const remaining = (await segmentPoints())[1];
  await labels.first().getByRole('button', { name: '删除测量线段', exact: true }).click();
  assert.deepEqual(await segmentPoints(), [remaining], 'deleting one segment retains the neighboring segment and joint');
  assert.equal(await labels.count(), 1);
  await validateLabelPlacement();

  assert(await startAnnotation() === baseImage, 'the frozen annotation base excludes all measurement graphics');
  await overlay.waitFor({ state: 'hidden' });
  assert(await labels.first().isHidden(), 'the distance is hidden in annotation mode');
  await page.keyboard.press('Escape');
  await overlay.waitFor();
  assert.deepEqual(await segmentPoints(), [remaining], 'existing measurements return after closing annotation');
  await labels.first().waitFor();

  const freshGroupPrompt = page.getByText('点击选取测量点', { exact: true });
  assert(await freshGroupPrompt.isHidden(), 'closing annotation with Escape leaves the measurement group active');
  await page.keyboard.press('Escape');
  await freshGroupPrompt.waitFor();
  assert.deepEqual(await segmentPoints(), [remaining], 'ending a group keeps the finished segments');
  const measurementPoints = overlay.locator('circle[data-point]');
  const previousPointCount = await measurementPoints.count();
  await snap.selectOption('face');
  const groupPicks = await canvas.evaluate(el => {
    const bounds = el.getBoundingClientRect();
    const points = [];
    for (const y of [.55, .58, .62, .65]) {
      for (const x of [.29, .38, .49, .58, .68]) {
        const xy = [Math.round(bounds.x + x * bounds.width), Math.round(bounds.y + y * bounds.height)];
        if (document.elementFromPoint(...xy) !== el || !window.testModelScene.measurePoint(...xy, 'face')) continue;
        if (points.every(point => Math.hypot(xy[0] - point[0], xy[1] - point[1]) > 34)) points.push(xy);
        if (points.length === 2) return points;
      }
    }
    return points;
  });
  assert.equal(groupPicks.length, 2, 'two new model hits avoid the previous measurement controls');
  await page.mouse.click(...groupPicks[0]);
  assert.deepEqual(await segmentPoints(), [remaining], 'the first click does not join the previous group');
  assert.equal(await measurementPoints.count(), previousPointCount + 1);
  await page.keyboard.press('Escape');
  assert.equal(await measurementPoints.count(), previousPointCount, 'the unfinished point is discarded');
  assert.deepEqual(await segmentPoints(), [remaining], 'ending an unfinished group preserves earlier segments');

  for (const xy of groupPicks) await page.mouse.click(...xy);
  const grouped = await segmentPoints();
  assert.equal(grouped.length, 2);
  assert.deepEqual(grouped[0], remaining);
  assert(grouped[1].every((point, i) => point.every((value, j) => Math.abs(value - groupPicks[i][j]) < 2)),
    'the new segment connects the two new points');
}
