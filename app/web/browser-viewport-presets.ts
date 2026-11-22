import type { BrowserDisplayCutout, BrowserSize } from '../shared/browser-control.ts';
import { displayCutoutGeometry, phoneHardware } from './browser-phone-hardware.ts';

interface PhoneFrameProfile {
  cutout: BrowserDisplayCutout['shape'] | 'none';
  position?: number;
}

export interface BrowserViewport {
  name: string;
  size: BrowserSize;
  screen?: BrowserSize;
  approximate?: true;
  custom?: true;
  phone?: PhoneFrameProfile;
  rotated?: boolean;
}

export const defaultPhoneFrame: PhoneFrameProfile = { cutout: 'punch-hole' };

const notch: PhoneFrameProfile = { cutout: 'notch' };
const island: PhoneFrameProfile = { cutout: 'island' };
const compactIsland: PhoneFrameProfile = { cutout: 'compact-island' };
const waterdrop: PhoneFrameProfile = { cutout: 'waterdrop' };
const uninterruptedDisplay: PhoneFrameProfile = { cutout: 'none' };
const cornerPunchHole: PhoneFrameProfile = { cutout: 'punch-hole', position: .95 };
const tripleHole: PhoneFrameProfile = { cutout: 'triple-hole' };

export function phoneFrameLayout({ name, size: { width, height }, phone, custom, rotated }: BrowserViewport) {
  if (!phone) return;
  // Some foldables start out wide, with their camera still on the top edge.
  const cameraOnLeft = custom ? width > height : rotated === true;
  const referenceWidth = cameraOnLeft ? height : width;
  const hardware = phoneHardware(name, phone.cutout);
  const side = hardware.bezel * referenceWidth;
  const top = (hardware.top ?? hardware.bezel) * referenceWidth;
  const chin = (hardware.chin ?? hardware.bezel) * referenceWidth;
  const insets = cameraOnLeft ? [side, chin, side, top] : [top, side, chin, side];
  const [north, east, south, west] = insets;
  const cutout: BrowserDisplayCutout | undefined = phone.cutout === 'none' ? undefined : {
    shape: phone.cutout, edge: cameraOnLeft ? 'left' : 'top', position: phone.position ?? .5,
    geometry: displayCutoutGeometry(hardware, phone.cutout, referenceWidth),
  };
  const buttons = hardware.buttons?.map(button => ({
    ...button, edge: cameraOnLeft ? button.edge === 'left' ? 'bottom' : 'top' : button.edge,
  }));
  return {
    insets, cutout, buttons, finish: hardware.finish,
    screenRadius: hardware.screenRadius * referenceWidth, bodyRadius: hardware.bodyRadius * referenceWidth,
    rim: hardware.rim * referenceWidth,
    size: { width: width + east + west, height: height + north + south },
  };
}

export function viewportLabel({ size, approximate }: BrowserViewport) {
  return `${approximate ? '≈' : ''}${size.width}×${size.height}`;
}

function swapViewportSize({ width, height }: BrowserSize): BrowserSize {
  return { width: height, height: width };
}

export function rotatedViewport(viewport: BrowserViewport): BrowserViewport {
  const { size, screen } = viewport;
  return { ...viewport, size: swapViewportSize(size), screen: screen && swapViewportSize(screen), rotated: !viewport.rotated };
}

function scaled(name: string, screenWidth: number, screenHeight: number, scale: number): BrowserViewport {
  return { name, size: { width: screenWidth / scale, height: screenHeight / scale }, screen: { width: screenWidth, height: screenHeight } };
}

function iphone(name: string, width: number, height: number, phone = island): BrowserViewport {
  return { ...scaled(name, width, height, 3), phone };
}

// Use reference CSS widths for devices whose effective viewport varies with display settings.
// The screen dimensions are the manufacturers' panel specifications, in the preview orientation.
function approximate(name: string, screenWidth: number, screenHeight: number, width = 412, height = Math.round(screenHeight * width / screenWidth)): BrowserViewport {
  return { name, size: { width, height }, screen: { width: screenWidth, height: screenHeight }, approximate: true };
}

interface DeviceGroup {
  icon: 'phone' | 'tablet' | 'monitor';
  devices: BrowserViewport[];
}

export const defaultDeviceNames = new Set([
  'iPhone 18 Pro', 'iPhone 18 Pro Max', 'iPhone 17', 'iPhone 17e', 'iPhone 16', 'iPhone 15', 'iPhone 14',
  'Galaxy S26', 'Galaxy S26 Ultra', 'Galaxy A57 5G', 'Pixel 11',
  '小米 18 Pro Max', '华为 Mate 90 Pro', '华为 Pura 90 Pro Max', 'vivo X500', 'OPPO Reno17', '荣耀 Magic9', 'REDMI 17C 5G',
  'iPhone Duo（展开）', 'OPPO Find N6（展开）', 'iPad Mini', 'iPad Air', 'iPad Pro 13″',
  '笔记本', '桌面 1080p', '桌面 1440p',
]);

export const deviceGroups: DeviceGroup[] = [
  { icon: 'phone', devices: [
    iphone('iPhone 18 Pro', 1206, 2622, compactIsland),
    iphone('iPhone 18 Pro Max', 1320, 2868, compactIsland),
    iphone('iPhone 17', 1206, 2622),
    iphone('iPhone 17 Pro', 1206, 2622),
    iphone('iPhone 17 Pro Max', 1320, 2868),
    iphone('iPhone 17e', 1170, 2532, notch),
    iphone('iPhone Air', 1260, 2736),
    iphone('iPhone 16', 1179, 2556),
    iphone('iPhone 16 Plus', 1290, 2796),
    iphone('iPhone 16 Pro', 1206, 2622),
    iphone('iPhone 16 Pro Max', 1320, 2868),
    iphone('iPhone 16e', 1170, 2532, notch),
    iphone('iPhone 15', 1179, 2556),
    iphone('iPhone 15 Plus', 1290, 2796),
    iphone('iPhone 15 Pro', 1179, 2556),
    iphone('iPhone 15 Pro Max', 1290, 2796),
    iphone('iPhone 14', 1170, 2532, notch),
    iphone('iPhone 14 Plus', 1284, 2778, notch),
    iphone('iPhone 14 Pro', 1179, 2556),
    iphone('iPhone 14 Pro Max', 1290, 2796),
    approximate('Galaxy S26', 1080, 2340, 393),
    approximate('Galaxy S26+', 1440, 3120),
    approximate('Galaxy S26 Ultra', 1440, 3120, 412, 891),
    approximate('Galaxy A57 5G', 1080, 2340),
    approximate('Pixel 11', 1080, 2424, 412, 924),
    approximate('Pixel 11 Pro', 1280, 2856, 427),
    approximate('Pixel 11 Pro XL', 1344, 2992, 448),
    approximate('小米 18 Pro', 1120, 2436, 400),
    approximate('小米 18 Pro Max', 1208, 2624, 432),
    approximate('华为 Mate 90', 1280, 2832),
    { ...approximate('华为 Mate 90 Pro', 1280, 2832), phone: tripleHole },
    { ...approximate('华为 Mate 90 Pro Max', 1320, 2848, 440), phone: tripleHole },
    approximate('华为 Pura 90 Pro Max', 1308, 2880, 436),
    approximate('vivo X500', 1260, 2750, 420),
    approximate('vivo X500 Pro', 1216, 2660, 405),
    approximate('vivo X500 Pro Max', 1440, 3168, 440),
    approximate('OPPO Find X10', 1272, 2768, 424),
    approximate('OPPO Find X10 Pro Max', 1272, 2772, 424),
    approximate('荣耀 Magic9', 1236, 2664),
    approximate('荣耀 Magic9 Pro Max', 1320, 2868, 440),
    approximate('一加 16', 1272, 2772, 424),
    approximate('iQOO 16', 1440, 3168, 440),
    approximate('Galaxy S26 FE', 1080, 2340),
    approximate('Galaxy A37 5G', 1080, 2340),
    approximate('REDMI K100', 1280, 2772, 427),
    approximate('REDMI Note 17 Pro 5G', 1280, 2772, 427),
    approximate('REDMI Note 17 5G', 1080, 2396),
    approximate('华为 nova 16', 1280, 2800),
    approximate('华为 nova 16 Pro', 1320, 2856, 440),
    approximate('vivo S60', 1260, 2750, 420),
    approximate('OPPO Reno17', 1208, 2624, 403),
    approximate('OPPO Reno17 Pro', 1216, 2640, 405),
    approximate('荣耀 600 Pro', 1264, 2728, 421),
    approximate('一加 Ace 7', 1272, 2772, 424),
    approximate('OnePlus Nord 6', 1272, 2772, 424),
    approximate('iQOO Neo12', 1440, 3200, 440),
    approximate('iQOO Z11 5G', 1260, 2800, 420),
    approximate('realme 16 Pro 5G', 1272, 2772, 424),
    approximate('motorola edge (2026)', 1216, 2640, 400),
    approximate('Infinix NOTE 60 Pro', 1208, 2644),
    approximate('Pixel 10a', 1080, 2424, 412, 924),
    approximate('Galaxy A27 5G', 1080, 2340),
    { ...approximate('Galaxy A07s', 720, 1600, 360), phone: waterdrop },
    { ...approximate('REDMI 17C 5G', 720, 1600, 360), phone: waterdrop },
    approximate('华为 畅享 90', 720, 1604, 360),
    approximate('vivo Y600', 1260, 2800, 420),
    approximate('OPPO A6', 1080, 2372),
    approximate('OPPO A6x', 720, 1570, 360),
    approximate('荣耀 X80i', 1200, 2600, 400),
    approximate('realme C85', 720, 1570, 360),
    approximate('moto g power (2026)', 1080, 2388),
    approximate('TECNO SPARK 50 Pro', 720, 1576, 360),
    iphone('iPhone Duo（外屏）', 1398, 2034),
    iphone('iPhone Duo（展开）', 2670, 1878, uninterruptedDisplay),
    approximate('Galaxy Z Fold8（外屏）', 1248, 1972, 416),
    { ...approximate('Galaxy Z Fold8（展开）', 1848, 2448, 616), phone: { ...defaultPhoneFrame, position: .7 } },
    approximate('Galaxy Z Fold8 Ultra（外屏）', 1080, 2520),
    { ...approximate('Galaxy Z Fold8 Ultra（展开）', 2256, 2504, 752), phone: { ...defaultPhoneFrame, position: .75 } },
    approximate('Galaxy Z Flip8（展开）', 1080, 2520, 393),
    approximate('Pixel 11 Pro Fold（外屏）', 1080, 2342),
    { ...approximate('Pixel 11 Pro Fold（展开）', 2076, 2152, 692), phone: cornerPunchHole },
    approximate('华为 Pura X Max（外屏）', 1264, 1848, 421),
    { ...approximate('华为 Pura X Max（展开）', 2584, 1828, 861), phone: cornerPunchHole },
    approximate('OPPO Find N6（外屏）', 1140, 2616, 396),
    { ...approximate('OPPO Find N6（展开）', 2248, 2480, 749), phone: cornerPunchHole },
    approximate('motorola razr 70 ultra（展开）', 1224, 2992, 408),
  ].map(device => ({ ...device, phone: device.phone ?? defaultPhoneFrame })) },
  { icon: 'tablet', devices: [
    scaled('iPad Mini', 1512, 2316, 2),
    scaled('iPad Air', 1640, 2360, 2),
    scaled('iPad Pro 11″', 1668, 2420, 2),
    scaled('iPad Pro 13″', 2064, 2752, 2),
    approximate('Galaxy Tab S12 Ultra', 1848, 2960, 924),
    approximate('Surface Pro 13″', 1920, 2880, 960),
  ] },
  { icon: 'monitor', devices: [
    { name: '笔记本', size: { width: 1366, height: 768 } },
    { name: '桌面 1080p', size: { width: 1920, height: 1080 } },
    { name: '桌面 1440p', size: { width: 2560, height: 1440 } },
  ] },
];
