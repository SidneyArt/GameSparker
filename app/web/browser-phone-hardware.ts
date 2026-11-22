import type { BrowserDisplayCutout, BrowserSize } from '../shared/browser-control.ts';

type Finish = 'aluminum' | 'silver' | 'graphite';

interface SideButton {
  edge: 'left' | 'right';
  position: number;
  length: number;
  flush?: true;
}

interface PhoneHardware {
  bezel: number;
  top?: number;
  chin?: number;
  screenRadius: number;
  bodyRadius: number;
  rim: number;
  finish: Finish;
  buttons?: SideButton[];
  camera?: BrowserSize & { inset: number };
}

const appleButtons: SideButton[] = [
  { edge: 'left', position: .21, length: .036 },
  { edge: 'left', position: .296, length: .067 },
  { edge: 'left', position: .383, length: .067 },
  { edge: 'right', position: .34, length: .107 },
];
const appleCameraButtons: SideButton[] = [...appleButtons, { edge: 'right', position: .683, length: .107, flush: true }];
const androidButtons: SideButton[] = [
  { edge: 'right', position: .255, length: .115 },
  { edge: 'right', position: .367, length: .057 },
];

// Geometry is relative to the display width in the device's reference orientation.
// Apple chassis dimensions and corner profiles come from the front views in
// https://developer.apple.com/accessories/dimensional-drawings/. The radii fit
// circular arcs to the visible corners of the drawings.
const apple = (bezel: number, screenRadius: number, bodyRadius: number, rim: number, buttons = appleButtons): PhoneHardware =>
  ({ bezel, screenRadius, bodyRadius, rim, finish: 'aluminum', buttons });

const iphone18ProMax = apple((77.98 - 72.86) / (2 * 72.86), .087, .138, .013, appleCameraButtons);
const iphone18Pro = apple(.038, .09, .142, .013, appleCameraButtons);
const iphone17Pro = apple(.038, .095, .142, .012, appleCameraButtons);
const iphone17ProMax = apple(.035, .092, .137, .012, appleCameraButtons);
const iphone16Pro = apple(.036, .095, .138, .011, appleCameraButtons);
const iphone16ProMax = apple(.033, .092, .131, .011, appleCameraButtons);
const iphone16 = apple(.041, .108, .148, .011, appleCameraButtons);
const iphone16Plus = apple(.046, .099, .14, .011, appleCameraButtons);
const iphone15 = apple(.041, .108, .148, .011);
const iphone15Plus = apple(.046, .099, .14, .011);
const iphone14 = apple(.054, .114, .156, .012);
const iphone14Plus = apple(.048, .104, .145, .012);

const foldable: PhoneHardware = { bezel: .016, screenRadius: .037, bodyRadius: .049, rim: .006, finish: 'graphite',
  camera: { width: .023, height: .023, inset: .014 } };
const generic: PhoneHardware = { bezel: .028, top: .029, chin: .035, screenRadius: .087, bodyRadius: .119, rim: .009, finish: 'graphite', buttons: androidButtons };
const waterdrop: PhoneHardware = { ...generic, bezel: .038, top: .035, chin: .073, screenRadius: .077, bodyRadius: .114 };

// Samsung's front renders and display/chassis dimensions, and Google's Pixel
// hardware diagrams, provide the different corner and punch-hole proportions.
const galaxy: PhoneHardware = { ...generic, bezel: .028, top: .026, chin: .03, screenRadius: .088, bodyRadius: .114,
  camera: { width: .052, height: .052, inset: .026 } };
const galaxyUltra: PhoneHardware = { ...galaxy, bezel: .033, top: .031, chin: .034, screenRadius: .053, bodyRadius: .082,
  camera: { width: .052, height: .052, inset: .025 } };
const pixel: PhoneHardware = { ...generic, bezel: .047, top: .042, chin: .042, screenRadius: .106, bodyRadius: .143, rim: .013, finish: 'silver',
  buttons: [{ edge: 'right', position: .312, length: .085 }, { edge: 'right', position: .452, length: .118 }],
  camera: { width: .058, height: .058, inset: .039 } };

const models: ReadonlyMap<string, PhoneHardware> = new Map([
  ['iPhone 18 Pro', iphone18Pro], ['iPhone 18 Pro Max', iphone18ProMax],
  ['iPhone 17', apple(.038, .098, .145, .011, appleCameraButtons)], ['iPhone 17 Pro', iphone17Pro], ['iPhone 17 Pro Max', iphone17ProMax],
  ['iPhone 17e', apple(.054, .121, .174, .012)], ['iPhone 16e', apple(.054, .121, .174, .012)],
  ['iPhone Air', { ...apple(.033, .092, .13, .013), finish: 'silver' }],
  ['iPhone 16', iphone16], ['iPhone 16 Plus', iphone16Plus], ['iPhone 16 Pro', iphone16Pro], ['iPhone 16 Pro Max', iphone16ProMax],
  ['iPhone 15', iphone15], ['iPhone 15 Plus', iphone15Plus], ['iPhone 15 Pro', apple(.034, .109, .141, .011)],
  ['iPhone 15 Pro Max', apple(.031, .103, .135, .011)],
  ['iPhone 14', iphone14], ['iPhone 14 Plus', iphone14Plus], ['iPhone 14 Pro', apple(.043, .109, .147, .012)],
  ['iPhone 14 Pro Max', apple(.042, .103, .143, .012)],
  ['iPhone Duo（外屏）', apple(.039, .09, .132, .01)], ['iPhone Duo（展开）', { ...foldable, finish: 'aluminum' }],
  ['Galaxy S26', galaxy], ['Galaxy S26+', galaxy], ['Galaxy S26 Ultra', galaxyUltra],
  ['Pixel 11', pixel], ['Pixel 11 Pro', { ...pixel, bezel: .031, top: .032, chin: .032 }],
  ['Pixel 11 Pro XL', { ...pixel, bezel: .032, top: .031, chin: .031 }], ['Pixel 10a', pixel],
  ['Pixel 11 Pro Fold（外屏）', { ...pixel, bezel: .04 }],
]);

const cameraShapes: Record<BrowserDisplayCutout['shape'], BrowserSize & { inset: number }> = {
  'notch': { width: .39, height: .081, inset: 0 },
  'island': { width: .281, height: .091, inset: .034 },
  'compact-island': { width: .215, height: .081, inset: .029 },
  'punch-hole': { width: .037, height: .037, inset: .021 },
  'triple-hole': { width: .142, height: .035, inset: .024 },
  'waterdrop': { width: .073, height: .039, inset: 0 },
};

export function phoneHardware(name: string, shape: BrowserDisplayCutout['shape'] | 'none') {
  const hardware = models.get(name);
  if (hardware) return hardware;
  if (shape === 'waterdrop') return waterdrop;
  if (name.endsWith('（展开）') && !/Flip|razr/.test(name)) return foldable;
  return generic;
}

export function displayCutoutGeometry(hardware: PhoneHardware, shape: BrowserDisplayCutout['shape'], width: number) {
  const camera = hardware.camera ?? cameraShapes[shape];
  return { width: camera.width * width, height: camera.height * width, inset: camera.inset * width };
}
