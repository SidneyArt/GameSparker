import type { BrowserAnswer, BrowserDocument, BrowserPageCommand } from '../shared/browser-control.ts';
import { maxProjectPath, validProjectNamePart } from '../shared/project-paths.ts';

export type PreviewDiagnosticsSection = 'console' | 'elements' | 'network';
type StudioPageCommand = BrowserPageCommand | { action: 'pickElement'; label: string; cancelLabel: string }
  | { action: 'previewDiagnostics'; section: PreviewDiagnosticsSection; clear?: boolean };

export function studioPlaytestDocument(document: BrowserDocument) {
  return /^\/api\/projects\/[a-f\d-]{36}\/(?:assets\/[a-f\d-]{36}\/versions\/[a-f\d-]{36}\/html-preview|runs\/[a-f\d-]{36}\/html-game)(?:\?[^#]*)?$/i.test(document.previewUrl);
}

export function previewLocationSuffix(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= 2048 && /^(?:\?[^#\p{Cc}]*)?(?:#[^\p{Cc}]*)?$/u.test(value) ? value : undefined;
}

export function projectHtmlPath(href: string, folder: string) {
  if (href.length > 2048 || /^[a-z][\w+.-]*:|^[/\\]{2}/i.test(href)) return;
  const suffixIndex = href.search(/[?#]/);
  const raw = (suffixIndex < 0 ? href : href.slice(0, suffixIndex)).replaceAll('\\', '/');
  const suffix = suffixIndex < 0 ? '' : previewLocationSuffix(href.slice(suffixIndex));
  if (suffix === undefined) return;
  const absolute = raw.startsWith('/');
  const parts = !absolute && folder ? folder.split('/') : [];
  try {
    for (const encoded of raw.replace(/^\//, '').split('/')) {
      const segment = decodeURIComponent(encoded);
      if (segment === '.') continue;
      if (segment === '..') {
        if (!parts.length) return;
        parts.pop();
      } else if (validProjectNamePart(segment)) parts.push(segment);
      else return;
    }
  } catch { return; }
  const path = parts.join('/');
  return path.length <= maxProjectPath && /\.html?$/i.test(path) ? { path, suffix } : undefined;
}

export function studioFrameUrl(document: BrowserDocument, control: boolean) {
  const url = new URL(document.previewUrl, location.origin);
  const suffix = previewLocationSuffix(document.locationSuffix);
  if (suffix) {
    const requested = new URL(suffix, location.origin);
    for (const [name, value] of requested.searchParams) url.searchParams.append(name, value);
    url.hash = requested.hash;
  }
  url.searchParams.set('embed', '1');
  if (control) url.searchParams.set('agent', '1');
  return url.href;
}

export async function studioPlaytest(frame: HTMLIFrameElement, command: StudioPageCommand, signal: AbortSignal): Promise<BrowserAnswer> {
  signal.throwIfAborted();
  if (!frame.contentWindow) throw new Error('试玩画面尚未打开。');
  if (!frame.dataset.agentReady) {
    await new Promise<void>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      frame.addEventListener('load', () => { signal.removeEventListener('abort', abort); resolve(); }, { once: true, signal });
    });
  }
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const stop = () => {
      if (command.action === 'pickElement') channel.port1.postMessage('cancel');
      channel.port1.close();
      reject(signal.reason);
    };
    signal.addEventListener('abort', stop, { once: true });
    channel.port1.onmessage = ({ data }) => {
      signal.removeEventListener('abort', stop);
      channel.port1.close();
      if (!frame.isConnected) reject(new Error('当前试玩页已关闭或重新打开。'));
      else if (data && typeof data.error === 'string') resolve({ error: data.error.slice(0, 600) });
      else if (data?.value && typeof data.value === 'object' && !Array.isArray(data.value)) {
        const image = data.image?.mimeType === 'image/jpeg' && typeof data.image.data === 'string' && data.image.data.length <= 720 * 1024
          && /^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(data.image.data) ? data.image : undefined;
        const compact = JSON.stringify(data.value);
        if (compact.length > 24 * 1024) reject(new Error('试玩返回的页面信息超出大小限制。'));
        else resolve({ value: data.value, image });
      } else reject(new Error('无法读取试玩结果。'));
    };
    // The game has an opaque sandbox origin. Only the iframe receives the reply port.
    frame.contentWindow!.postMessage({ type: 'gamesparker:studio-playtest', command }, '*', [channel.port2]);
  });
}
