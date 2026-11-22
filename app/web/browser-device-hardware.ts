import type { BrowserDisplayCutout, BrowserSize } from '../shared/browser-control.ts';

type Finish = 'aluminum' | 'silver' | 'graphite';

export interface FrameFeature {
  edge: 'top' | 'right' | 'bottom' | 'left';
  position: number;
}

interface FrameButton extends FrameFeature {
  length: number;
  flush?: true;
}

interface DeviceHardware {
  bezel: number;
  top?: number;
  chin?: number;
  hingeBezel?: number;
  screenRadius: number;
  bodyRadius: number;
  rim: number;
  finish: Finish;
  buttons?: FrameButton[];
  bezelCamera?: FrameFeature & { diameter: number };
  camera?: BrowserSize & { inset: number };
}

const appleButtons: FrameButton[] = [
  { edge: 'left', position: .21, length: .036 },
  { edge: 'left', position: .296, length: .067 },
  { edge: 'left', position: .383, length: .067 },
  { edge: 'right', position: .34, length: .107 },
];
const appleCameraButtons: FrameButton[] = [...appleButtons, { edge: 'right', position: .683, length: .107, flush: true }];
const androidButtons: FrameButton[] = [
  { edge: 'right', position: .255, length: .115 },
  { edge: 'right', position: .367, length: .057 },
];

// Geometry is relative to the display width in the device's reference orientation.
// Apple chassis dimensions and corner profiles come from the front views in
// https://developer.apple.com/accessories/dimensional-drawings/. The radii fit
// circular arcs to the visible corners of the drawings.
const apple = (bezel: number, screenRadius: number, bodyRadius: number, rim: number, buttons = appleButtons): DeviceHardware =>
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

const foldable: DeviceHardware = { bezel: .016, screenRadius: .037, bodyRadius: .049, rim: .006, finish: 'graphite',
  camera: { width: .023, height: .023, inset: .014 } };

// Folded dimensions and panel density: https://www.apple.com/iphone-duo/specs/.
// The front view shows the wider hinge bezel at the left and the lens at the top right.
const duoCoverWidth = 1398 * 25.4 / 460;
const duoCoverHeight = 2034 * 25.4 / 460;
const duoCoverBezel = (117.8 - duoCoverHeight) / (2 * duoCoverWidth);
const duoFolded: DeviceHardware = {
  ...apple(duoCoverBezel, .078, .151, .009, [
    { edge: 'top', position: .52, length: .1 }, { edge: 'top', position: .69, length: .1 },
    { edge: 'right', position: .34, length: .107 },
  ]),
  hingeBezel: (84.1 - duoCoverWidth) / duoCoverWidth - duoCoverBezel,
  camera: { width: .076, height: .076, inset: .061 },
};
const generic: DeviceHardware = { bezel: .028, top: .029, chin: .035, screenRadius: .087, bodyRadius: .119, rim: .009, finish: 'graphite', buttons: androidButtons };
const waterdrop: DeviceHardware = { ...generic, bezel: .038, top: .035, chin: .073, screenRadius: .077, bodyRadius: .114 };

// Samsung's front renders and display/chassis dimensions, and Google's Pixel
// hardware diagrams, provide the different corner and punch-hole proportions.
const galaxy: DeviceHardware = { ...generic, bezel: .028, top: .026, chin: .03, screenRadius: .088, bodyRadius: .114,
  camera: { width: .052, height: .052, inset: .026 } };
const galaxyUltra: DeviceHardware = { ...galaxy, bezel: .033, top: .031, chin: .034, screenRadius: .053, bodyRadius: .082,
  camera: { width: .052, height: .052, inset: .025 } };
const pixel: DeviceHardware = { ...generic, bezel: .047, top: .042, chin: .042, screenRadius: .106, bodyRadius: .143, rim: .013, finish: 'silver',
  buttons: [{ edge: 'right', position: .312, length: .085 }, { edge: 'right', position: .452, length: .118 }],
  camera: { width: .058, height: .058, inset: .039 } };

const ipadButtons: FrameButton[] = [
  { edge: 'top', position: .87, length: .086 },
  { edge: 'right', position: .135, length: .044 },
  { edge: 'right', position: .192, length: .044 },
];

interface IPadDimensions {
  body: BrowserSize;
  display: BrowserSize;
  pixelsPerInch: number;
  screenRadius: number;
  bodyRadius: number;
  buttons?: FrameButton[];
}

function ipad({ body, display, pixelsPerInch, screenRadius, bodyRadius, buttons = ipadButtons }: IPadDimensions): DeviceHardware {
  // Chassis dimensions and radii are in mm. Convert the panel pixels using Apple's published density.
  const width = display.width * 25.4 / pixelsPerInch;
  const height = display.height * 25.4 / pixelsPerInch;
  const vertical = (body.height - height) / (2 * width);
  return {
    bezel: (body.width - width) / (2 * width), top: vertical, chin: vertical,
    screenRadius: screenRadius / width, bodyRadius: bodyRadius / width, rim: 1.25 / width,
    finish: 'aluminum', buttons, bezelCamera: { edge: 'right', position: .5, diameter: 3 / width },
  };
}

const models: ReadonlyMap<string, DeviceHardware> = new Map([
  ['iPhone 18 Pro', iphone18Pro], ['iPhone 18 Pro Max', iphone18ProMax],
  ['iPhone 17', apple(.038, .098, .145, .011, appleCameraButtons)], ['iPhone 17 Pro', iphone17Pro], ['iPhone 17 Pro Max', iphone17ProMax],
  ['iPhone 17e', apple(.054, .121, .174, .012)], ['iPhone 16e', apple(.054, .121, .174, .012)],
  ['iPhone Air', { ...apple(.033, .092, .13, .013), finish: 'silver' }],
  ['iPhone 16', iphone16], ['iPhone 16 Plus', iphone16Plus], ['iPhone 16 Pro', iphone16Pro], ['iPhone 16 Pro Max', iphone16ProMax],
  ['iPhone 15', iphone15], ['iPhone 15 Plus', iphone15Plus], ['iPhone 15 Pro', apple(.034, .109, .141, .011)],
  ['iPhone 15 Pro Max', apple(.031, .103, .135, .011)],
  ['iPhone 14', iphone14], ['iPhone 14 Plus', iphone14Plus], ['iPhone 14 Pro', apple(.043, .109, .147, .012)],
  ['iPhone 14 Pro Max', apple(.042, .103, .143, .012)],
  ['iPhone Duo（折叠）', duoFolded],
  ['iPhone Duo（展开）', { ...foldable, finish: 'aluminum' }],
  ['iPad Mini', ipad({ body: { width: 132.6, height: 195.3 }, display: { width: 1512, height: 2316 }, pixelsPerInch: 326,
    screenRadius: 5.5, bodyRadius: 11, buttons: [
      { edge: 'top', position: .85, length: .105 }, { edge: 'top', position: .18, length: .072 },
      { edge: 'top', position: .27, length: .072 },
    ] })],
  ['iPad Air', ipad({ body: { width: 178.5, height: 247.6 }, display: { width: 1640, height: 2360 }, pixelsPerInch: 264,
    screenRadius: 5.6, bodyRadius: 12.5 })],
  ['iPad Pro 11″', ipad({ body: { width: 177.5, height: 249.7 }, display: { width: 1668, height: 2420 }, pixelsPerInch: 264,
    screenRadius: 6, bodyRadius: 12.5 })],
  ['iPad Pro 13″', ipad({ body: { width: 215.5, height: 281.6 }, display: { width: 2064, height: 2752 }, pixelsPerInch: 264,
    screenRadius: 6, bodyRadius: 12.5 })],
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

export function deviceHardware(name: string, shape?: BrowserDisplayCutout['shape']) {
  const hardware = models.get(name);
  if (hardware) return hardware;
  if (shape === 'waterdrop') return waterdrop;
  if (name.endsWith('（展开）') && !/Flip|razr/.test(name)) return foldable;
  return generic;
}

export function displayCutoutGeometry(hardware: DeviceHardware, shape: BrowserDisplayCutout['shape'], width: number) {
  const camera = hardware.camera ?? cameraShapes[shape];
  return { width: camera.width * width, height: camera.height * width, inset: camera.inset * width };
}
