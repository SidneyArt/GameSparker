import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultPhoneFrame, deviceGroups, phoneFrameLayout, rotatedViewport } from '../web/browser-viewport-presets.ts';

const presets = deviceGroups.flatMap(group => group.devices);
function preset(name: string) {
  const device = presets.find(item => item.name === name);
  assert(device);
  return device;
}

test('phone frames preserve the device viewport and use their own corner and camera geometry', () => {
  for (const [name, cutout] of [
    ['iPhone 14', 'notch'], ['iPhone 17e', 'notch'], ['iPhone 14 Pro', 'island'], ['iPhone 15', 'island'],
    ['iPhone 18 Pro', 'compact-island'], ['Galaxy S26', 'punch-hole'], ['Galaxy A07s', 'waterdrop'],
    ['华为 Mate 90 Pro', 'triple-hole'], ['iPhone Duo（展开）', undefined],
  ] as const) {
    const device = preset(name);
    const frame = phoneFrameLayout(device)!;
    const [top, right, bottom, left] = frame.insets;
    assert.equal(frame.cutout?.shape, cutout, name);
    assert.deepEqual(frame.size, { width: device.size.width + right + left, height: device.size.height + top + bottom }, name);
    assert(frame.screenRadius > 0 && frame.bodyRadius > frame.screenRadius, name);
  }
  const proMax = phoneFrameLayout(preset('iPhone 18 Pro Max'))!;
  const expectedBezel = 440 * (77.98 - 72.86) / (2 * 72.86);
  assert(proMax.insets.every(inset => Math.abs(inset - expectedBezel) < .001));
  assert(proMax.screenRadius > phoneFrameLayout(preset('Galaxy S26 Ultra'))!.screenRadius);
  assert(proMax.cutout!.geometry!.width < phoneFrameLayout(preset('iPhone 17 Pro Max'))!.cutout!.geometry!.width);
  const waterdrop = preset('REDMI 17C 5G');
  const waterdropFrame = phoneFrameLayout(waterdrop)!;
  assert(waterdropFrame.insets[2] > waterdropFrame.insets[0]);
  const rotatedWaterdrop = phoneFrameLayout(rotatedViewport(waterdrop))!;
  assert.equal(rotatedWaterdrop.insets[1], waterdropFrame.insets[2]);
  assert.equal(rotatedWaterdrop.insets[3], waterdropFrame.insets[0]);
  assert.equal(phoneFrameLayout(preset('iPad Mini')), undefined);
  assert.equal(phoneFrameLayout(preset('桌面 1080p')), undefined);
  const custom = { name: '自定义尺寸', size: { width: 844, height: 390 }, custom: true, phone: defaultPhoneFrame } as const;
  assert.equal(phoneFrameLayout(custom)?.cutout?.edge, 'left');
});

test('an off-center camera follows the physical edge when rotating an unfolded device', () => {
  const device = preset('华为 Pura X Max（展开）');
  assert(device.size.width > device.size.height);
  const original = phoneFrameLayout(device)!;
  assert.equal(original.cutout?.shape, 'punch-hole');
  assert.equal(original.cutout?.edge, 'top');
  assert.equal(original.cutout?.position, .95);
  for (const [name, position] of [
    ['Pixel 11 Pro Fold', .95], ['OPPO Find N6', .95], ['Galaxy Z Fold8', .7], ['Galaxy Z Fold8 Ultra', .75],
  ] as const) {
    assert.equal(phoneFrameLayout(preset(`${name}（外屏）`))?.cutout?.position, .5, name);
    assert.equal(phoneFrameLayout(preset(`${name}（展开）`))?.cutout?.position, position, name);
  }
  const rotated = rotatedViewport(device);
  const landscape = phoneFrameLayout(rotated)!;
  assert.deepEqual(landscape.cutout, { ...original.cutout, edge: 'left' });
  assert.equal(landscape.size.width, original.size.height);
  assert.equal(landscape.size.height, original.size.width);
  assert.deepEqual(rotatedViewport(rotated).size, device.size);
});
