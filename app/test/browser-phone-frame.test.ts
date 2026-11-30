import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultDeviceNames, defaultPhoneFrame, deviceFrameLayout, deviceGroups, inferTemplatePreviewViewport, resolvePreviewDevice, restoreBrowserViewport, rotatedViewport, templatePreviewViewport, viewportDisplayName, viewportPresetId } from '../web/browser-viewport-presets.ts';

const presets = deviceGroups.flatMap(group => group.devices);
test('viewport preset labels show each device model, including models with the same size', () => {
  for (const device of presets) assert.equal(viewportDisplayName(device), device.name);
});

test('public viewport names are unique and resolve to the existing frame profiles', () => {
  const names = presets.map(viewportPresetId);
  assert.equal(new Set(names).size, presets.length);
  for (const device of presets) {
    const name = viewportPresetId(device);
    assert.match(name, /^(phone|tablet|monitor)-[\d.]+x[\d.]+-\d+$/);
    assert.equal(resolvePreviewDevice({ name }), device);
    assert.equal(resolvePreviewDevice({ name: device.name }), device);
  }
});
function preset(name: string) {
  const device = presets.find(item => item.name === name);
  assert(device);
  return device;
}

test('phone frames preserve the device viewport and use their own corner and camera geometry', () => {
  for (const [name, cutout] of [
    ['iPhone 14', 'notch'], ['iPhone 17e', 'notch'], ['iPhone 14 Pro', 'island'], ['iPhone 15', 'island'],
    ['iPhone 18 Pro', 'compact-island'], ['Galaxy S26', 'punch-hole'], ['Galaxy A07s', 'waterdrop'],
    ['华为 Mate 90 Pro', 'triple-hole'], ['iPhone Duo（折叠）', 'punch-hole'],
  ] as const) {
    const device = preset(name);
    const frame = deviceFrameLayout(device)!;
    const [top, right, bottom, left] = frame.insets;
    assert.equal(frame.cutout?.shape, cutout, name);
    assert.deepEqual(frame.size, { width: device.size.width + right + left, height: device.size.height + top + bottom }, name);
    assert(frame.screenRadius > 0 && frame.bodyRadius > frame.screenRadius, name);
  }
  const proMax = deviceFrameLayout(preset('iPhone 18 Pro Max'))!;
  const expectedBezel = 440 * (77.98 - 72.86) / (2 * 72.86);
  assert(proMax.insets.every(inset => Math.abs(inset - expectedBezel) < .001));
  assert(proMax.screenRadius > deviceFrameLayout(preset('Galaxy S26 Ultra'))!.screenRadius);
  assert(proMax.cutout!.geometry!.width < deviceFrameLayout(preset('iPhone 17 Pro Max'))!.cutout!.geometry!.width);
  const waterdrop = preset('REDMI 17C 5G');
  const waterdropFrame = deviceFrameLayout(waterdrop)!;
  assert(waterdropFrame.insets[2] > waterdropFrame.insets[0]);
  const rotatedWaterdrop = deviceFrameLayout(rotatedViewport(waterdrop))!;
  assert.equal(rotatedWaterdrop.insets[1], waterdropFrame.insets[2]);
  assert.equal(rotatedWaterdrop.insets[3], waterdropFrame.insets[0]);
  assert.equal(deviceFrameLayout(preset('桌面 1080p')), undefined);
  assert.equal(deviceFrameLayout(preset('Galaxy Tab S12 Ultra')), undefined);
  const custom = { name: '自定义尺寸', size: { width: 844, height: 390 }, custom: true, frame: defaultPhoneFrame } as const;
  assert.equal(deviceFrameLayout(custom)?.cutout?.edge, 'left');
});

test('an off-center camera follows the physical edge when rotating an unfolded device', () => {
  const device = preset('华为 Pura X Max（展开）');
  assert(device.size.width > device.size.height);
  const original = deviceFrameLayout(device)!;
  assert.equal(original.cutout?.shape, 'punch-hole');
  assert.equal(original.cutout?.edge, 'top');
  assert.equal(original.cutout?.position, .95);
  for (const [name, position] of [
    ['Pixel 11 Pro Fold', .95], ['OPPO Find N6', .95], ['Galaxy Z Fold8', .7], ['Galaxy Z Fold8 Ultra', .75],
  ] as const) {
    assert.equal(deviceFrameLayout(preset(`${name}（外屏）`))?.cutout?.position, .5, name);
    assert.equal(deviceFrameLayout(preset(`${name}（展开）`))?.cutout?.position, position, name);
  }
  const rotated = rotatedViewport(device);
  const landscape = deviceFrameLayout(rotated)!;
  assert.deepEqual(landscape.cutout, { ...original.cutout, edge: 'left' });
  assert.equal(landscape.size.width, original.size.height);
  assert.equal(landscape.size.height, original.size.width);
  assert.deepEqual(rotatedViewport(rotated).size, device.size);
});

test('iPad front cameras sit in the long bezel and turn with their frames', () => {
  for (const [name, width, height] of [
    ['iPad Mini', 756, 1158], ['iPad Air', 820, 1180], ['iPad Pro 11″', 834, 1210], ['iPad Pro 13″', 1032, 1376],
  ] as const) {
    const device = preset(name);
    assert.deepEqual(device.size, { width, height });
    const portrait = deviceFrameLayout(device)!;
    const camera = portrait.bezelCamera!;
    assert(portrait.screenRadius > 0 && portrait.bodyRadius > portrait.screenRadius, name);
    assert.equal(portrait.cutout, undefined, name);
    assert.equal(camera.edge, 'right', name);
    assert.equal(camera.position, .5, name);
    assert.equal(camera.offset, portrait.insets[1] / 2, name);
    assert(camera.diameter < portrait.insets[1], name);
    const landscape = deviceFrameLayout(rotatedViewport(device))!;
    assert.deepEqual(landscape.bezelCamera, { ...camera, edge: 'top' }, name);
    assert.deepEqual(landscape.size, { width: portrait.size.height, height: portrait.size.width }, name);
    assert.equal(landscape.buttons?.[0].edge, 'left', name);
    assert.equal(landscape.buttons?.[0].position, 1 - portrait.buttons![0].position, name);
  }
});

test('the iPhone Duo hides its inner camera and has a separate folded frame with an outer camera and hinge', () => {
  const unfolded = preset('iPhone Duo（展开）');
  assert.equal(deviceFrameLayout(unfolded)?.cutout, undefined);
  assert.equal(deviceFrameLayout(rotatedViewport(unfolded))?.cutout, undefined);
  assert.deepEqual(deviceFrameLayout(unfolded)?.crease, { axis: 'vertical', soft: true });

  const folded = preset('iPhone Duo（折叠）');
  assert(defaultDeviceNames.has(folded.name));
  assert.deepEqual(folded.size, { width: 466, height: 678 });
  const frame = deviceFrameLayout(folded)!;
  assert.equal(frame.crease, undefined);
  assert.equal(frame.cutout?.shape, 'punch-hole');
  assert.equal(frame.cutout?.edge, 'top');
  assert.equal(frame.cutout?.position, .9);
  assert.equal(frame.hinge?.edge, 'left');
  assert(frame.insets[3] > frame.insets[1]);
  const turned = deviceFrameLayout(rotatedViewport(folded))!;
  assert.deepEqual(turned.cutout, { ...frame.cutout, edge: 'left' });
  assert.deepEqual(turned.hinge, { ...frame.hinge, edge: 'bottom' });
  assert.deepEqual(turned.size, { width: frame.size.height, height: frame.size.width });
});

test('creases follow the physical fold direction of each unfolded device when it rotates', () => {
  for (const device of presets.filter(device => device.name.endsWith('（展开）'))) {
    const clamshell = /Flip|razr/.test(device.name);
    assert.equal(deviceFrameLayout(device)?.crease?.axis, clamshell ? 'horizontal' : 'vertical', device.name);
    assert.equal(deviceFrameLayout(rotatedViewport(device))?.crease?.axis, clamshell ? 'vertical' : 'horizontal', device.name);
  }
  for (const device of presets.filter(device => !device.name.endsWith('（展开）'))) {
    assert.equal(deviceFrameLayout(device)?.crease, undefined, device.name);
  }
});

test('pixel-farm and cartoon-match templates default to iPhone 18 Pro Max landscape and portrait', () => {
  const farm = templatePreviewViewport('pixel-farm');
  assert.equal(farm?.name, 'iPhone 18 Pro Max');
  assert.deepEqual(farm?.size, { width: 956, height: 440 });
  assert.deepEqual(farm?.screen, { width: 2868, height: 1320 });
  assert.equal(farm?.rotated, true);

  const match = templatePreviewViewport('cartoon-match');
  assert.equal(match?.name, 'iPhone 18 Pro Max');
  assert.deepEqual(match?.size, { width: 440, height: 956 });
  assert.deepEqual(match?.screen, { width: 1320, height: 2868 });
  assert.equal(match?.rotated, undefined);

  assert.equal(templatePreviewViewport('realistic-interior'), undefined);
  assert.deepEqual(templatePreviewViewport('pixel-farm', 'portrait')?.size, { width: 440, height: 956 });
  assert.deepEqual(inferTemplatePreviewViewport(['index.html', '素材/农具与界面图集.png']), farm);
  assert.deepEqual(inferTemplatePreviewViewport(['index.html', '素材/糖果UI图集.png']), match);
  assert.equal(inferTemplatePreviewViewport(['index.html', 'models/浅木柜.glb']), undefined);

  assert.deepEqual(restoreBrowserViewport(JSON.parse(JSON.stringify(farm))), farm);
  assert.deepEqual(restoreBrowserViewport(JSON.parse(JSON.stringify(match))), match);
  assert.deepEqual(restoreBrowserViewport({ name: '自定义尺寸', size: { width: 844, height: 390 }, custom: true }),
    { name: '自定义尺寸', size: { width: 844, height: 390 }, custom: true, frame: defaultPhoneFrame });
  assert.equal(restoreBrowserViewport({ name: 'Unknown Device', size: { width: 400, height: 800 } }), undefined);
});
