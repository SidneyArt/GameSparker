export interface BrowserDocument { filename: string; previewUrl: string; locationSuffix?: string }
export type BrowserTarget = { kind: 'url'; url: string } | { kind: 'document'; document: BrowserDocument };
export interface BrowserSize { width: number; height: number }
export interface BrowserDisplayCutout {
  shape: 'notch' | 'island' | 'compact-island' | 'punch-hole' | 'triple-hole' | 'waterdrop';
  edge: 'top' | 'left';
  position: number;
  geometry?: BrowserSize & { inset: number };
}
export interface BrowserFoldCrease {
  axis: 'vertical' | 'horizontal';
  soft?: true;
}
export interface BrowserSurface {
  bounds: BrowserSize & { x: number; y: number };
  device?: BrowserSize;
  cornerRadius?: number;
  cutout?: BrowserDisplayCutout;
  crease?: BrowserFoldCrease;
}

export type BrowserClickTarget = { ref: string } | { x: number; y: number };
type PageInteraction =
  | { action: 'open'; target: BrowserTarget }
  | { action: 'snapshot' }
  | { action: 'click'; target: BrowserClickTarget }
  | { action: 'type'; text: string; ref?: string }
  | { action: 'press'; key: string; holdMs?: number }
  | { action: 'screenshot' };

export type BrowserOrientation = 'portrait' | 'landscape';
export interface BrowserDeviceSelection {
  name: string | null;
  orientation?: BrowserOrientation;
}
export type BrowserCommand = PageInteraction
  | { action: 'listDevices' }
  | { action: 'setDevice'; selection: BrowserDeviceSelection }
  | { action: 'checkLayout'; selection?: BrowserDeviceSelection };

export type BrowserPageCommand = PageInteraction
  | { action: 'viewport'; expected: BrowserSize | null }
  | { action: 'checkLayout'; expected: BrowserSize | null; cutout?: BrowserDisplayCutout };

export interface BrowserToolImage { mimeType: 'image/jpeg'; data: string }
export type BrowserAnswer = { value: Record<string, unknown>; image?: BrowserToolImage } | { error: string };
export interface BrowserRequest { id: string; command: BrowserCommand }
export interface BrowserNext { request?: BrowserRequest; done?: true }
