import { getLanguage, uiText } from './language.ts';
import { captureHtmlFrame } from './html-frame-capture.ts';
import type { VisualNote, VisualNoteInput } from '../shared/visual-annotations.ts';
import { annotationPrompt } from '../shared/visual-annotations.ts';
import { AnnotationButton, VisualNoteList, annotatedFile, frozen, viewCanvas, type AnnotationActions } from './visual-annotation.tsx';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { flushSync } from 'react-dom';
import type { BrowserPageCommand, BrowserSurface } from '../shared/browser-control.ts';
import { describeError } from './api.ts';
import type { BrowserWork } from './agent-browser.ts';
import { studioFrameUrl, studioPlaytest, studioPlaytestDocument } from './studio-playtest.ts';
import { StudioPreviewTools } from './studio-preview-tools.tsx';
import { localHtmlId, openLocalHtml } from './studio-local-shortcuts.ts';
import { BrowserLanPreview } from './browser-lan-preview.tsx';
import { BrowserViewportMenu, saveCustomViewport } from './browser-viewport-menu.tsx';
import { deviceFrameLayout, deviceOrientation, resolvePreviewDevice, rotatedViewport, viewportDisplayName, viewportLabel, viewportPresetId, type BrowserViewport } from './browser-viewport-presets.ts';
import { desktop } from './desktop.ts';
import type { BrowserAction, BrowserCapture, BrowserDocument, BrowserSize, BrowserState, BrowserTarget } from './desktop.ts';
import { Icon, ToolPopover } from './workspace-chrome.tsx';
import '../desktop/browser-display-overlay.css';
import './html-browser.css';

export type { BrowserDocument } from './desktop.ts';
export interface BrowserTab { id: string; initial?: BrowserTarget; initialViewport?: BrowserViewport; target?: BrowserTarget; title?: string; agent?: true }

const bridge = desktop?.browser;
const supportsDisplayCutout = !bridge || bridge.supportsDisplayCutout === true;
const supportsFoldCrease = !bridge || bridge.supportsFoldCrease === true;
const supportsRoundedScreen = !bridge || bridge.supportsRoundedPhoneScreen === true;
const blank: BrowserState = { title: '', loading: false, back: false, forward: false };

export function browserTabLabel(tab: BrowserTab) {
  const target = tab.target ?? tab.initial;
  return tab.title || (target?.kind === 'document' ? target.document.filename : target ? URL.parse(target.url)?.hostname : undefined) ||
    (tab.agent ? uiText('Agent 浏览器页') : uiText('新浏览器页'));
}

function parseAddress(value: string) {
  const text = value.trim();
  if (!text || text.length > 8192 || /[\u0000-\u0020\u007f]/.test(text) || /^(?:javascript|file|data|blob|about|chrome|ftp):/i.test(text)) return;
  const explicit = /^[a-z][\w+.-]*:\/\//i.test(text);
  const local = /^(?:localhost|\[[\da-f:.]+\]|(?:\d+\.){3}\d+)(?:[:/?#]|$)/i.test(text) || /^[\w-]+:\d+(?:[/?#]|$)/.test(text);
  const url = URL.parse(explicit ? text : (local ? 'http://' : 'https://') + text);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
  return url.href;
}

const browserError = (cause: unknown) => describeError(cause).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');

const afterLayout = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const overlays = '#startup, dialog[open], .visual-pane-layer, [popover]:popover-open, .workspace-backdrop[data-visible="true"], .browser-floats';

type BrowserSurfaceOptions = Pick<BrowserSurface, 'device' | 'cutout' | 'crease' | 'cornerRadius'>;

function browserSurface(element: HTMLDivElement | null, options: BrowserSurfaceOptions) {
  const rect = element?.getBoundingClientRect();
  if (!rect || rect.width < 1 || rect.height < 1) return null;
  const covered = Array.from(document.querySelectorAll(overlays)).some(overlay => {
    if (overlay.matches('dialog:modal')) return true;
    const above = overlay.getBoundingClientRect();
    return above.width > 0 && above.height > 0 && above.left < rect.right && above.right > rect.left && above.top < rect.bottom && above.bottom > rect.top;
  });
  return { covered, layout: { bounds: { x: rect.left, y: rect.top, width: rect.width, height: rect.height }, ...options } };
}

function useBrowserSurface(id: string, visible: boolean, native: boolean, { device, cutout, crease, cornerRadius }: BrowserSurfaceOptions) {
  const container = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const nativeOptions = useRef<BrowserSurfaceOptions>({});
  const scheduleNativeLayout = useRef<() => void>(undefined);
  const [space, setSpace] = useState<BrowserSize>();
  useLayoutEffect(() => {
    const box = container.current;
    if (!box || !visible) return;
    function measure() {
      if (!box) return;
      const width = Math.max(0, box.clientWidth - 20);
      const height = Math.max(0, box.clientHeight - 20);
      setSpace(previous => previous?.width === width && previous.height === height ? previous : { width, height });
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [visible]);

  useLayoutEffect(() => {
    nativeOptions.current = { device, cutout, crease, cornerRadius };
    scheduleNativeLayout.current?.();
  }, [device, cutout, crease, cornerRadius]);
  useLayoutEffect(() => {
    const element = surface.current;
    const viewport = container.current;
    const browser = bridge;
    if (!browser || !visible || !native || !element || !viewport) return;
    let frame = 0, revision = 0, previous = '';
    const clearImage = () => element.style.removeProperty('background-image');
    const cover = async (current: number) => {
      // The native view sits above HTML menus. Keep its last frame behind the menu.
      const capture = await browser.capture(id).catch(() => undefined);
      if (current !== revision || !browserSurface(element, nativeOptions.current)?.covered) return;
      if (capture) element.style.backgroundImage = 'url("' + capture.png + '")';
      await browser.surface(id, null);
    };
    const update = () => {
      frame = 0;
      const next = browserSurface(element, nativeOptions.current);
      const key = next?.covered ? 'covered' : JSON.stringify([next?.layout, window.devicePixelRatio]);
      if (key === previous) return;
      previous = key;
      const current = ++revision;
      if (next?.covered) {
        void cover(current).catch(() => {});
        return;
      }
      void browser.surface(id, next?.layout ?? null).then(() => {
        if (current === revision) clearImage();
      }).catch(() => {});
    };
    function schedule() { if (!frame) frame = requestAnimationFrame(update); }
    scheduleNativeLayout.current = schedule;
    const size = new ResizeObserver(() => {
      if (frame) cancelAnimationFrame(frame);
      update();
    });
    size.observe(element);
    // A fixed-size preview can change position when its pane changes width.
    size.observe(viewport);
    const tree = new MutationObserver(schedule);
    tree.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'data-visible', 'data-side'] });
    document.addEventListener('toggle', schedule, true);
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);
    update();
    return () => {
      scheduleNativeLayout.current = undefined;
      revision++;
      clearImage();
      cancelAnimationFrame(frame); size.disconnect(); tree.disconnect();
      document.removeEventListener('toggle', schedule, true);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
      void browser.surface(id, null).catch(() => {});
    };
  }, [id, visible, native]);
  async function show() {
    const next = browserSurface(surface.current, nativeOptions.current);
    if (!bridge || !visible || !native || !next || next.covered) throw new Error('请在当前网页操作。');
    await bridge.surface(id, next.layout);
  }
  return { container, surface, space, show };
}

export function HtmlBrowser({ tab, visible, focused, work, onChange, onViewportChange, onOpen, onActivate, onAttach, latestDocument, annotationActions, notes,
  findProjectDocument, localProjectId, showDeviceFrame, onDeviceFrameChange, showDisplayCutout, onDisplayCutoutChange, showFoldCrease, onFoldCreaseChange, desktopPresentation = false }: {
  tab: BrowserTab; visible: boolean; focused: boolean; work?: BrowserWork;
  desktopPresentation?: boolean;
  showDeviceFrame: boolean;
  onDeviceFrameChange(show: boolean): void;
  showDisplayCutout: boolean;
  onDisplayCutoutChange(show: boolean): void;
  showFoldCrease: boolean;
  onFoldCreaseChange(show: boolean): void;
  onChange(id: string, state: BrowserState): void;
  onViewportChange?(id: string, viewport?: BrowserViewport): void;
  onOpen(url: string, sourceId: string): void;
  onActivate(id: string): void;
  onAttach?(files: File[], context?: string): boolean;
  latestDocument(document: BrowserDocument): Promise<BrowserDocument | undefined>;
  findProjectDocument?(path: string, current?: BrowserDocument, fromPage?: boolean): BrowserDocument | undefined;
  localProjectId?: string;
  annotationActions?: AnnotationActions;
  notes?: VisualNote[];
}) {
  const id = tab.id;
  const address = useRef<HTMLInputElement>(null);
  const initial = useRef(tab.target ?? tab.initial);
  const initialUrl = initial.current?.kind === 'url' ? initial.current.url : '';
  const [input, setInput] = useState(initialUrl);
  const [state, setState] = useState<BrowserState>(() => ({ ...blank, target: initial.current }));
  const [native, setNative] = useState(false);
  const [history, setHistory] = useState(() => ({ items: initial.current ? [initial.current] : [] as BrowserTarget[], index: initial.current ? 0 : -1 }));
  const [reload, setReload] = useState(0);
  const [studioFrame, setStudioFrame] = useState<{ key: string; status: 'loaded' | 'stopped' }>();
  const [localSource, setLocalSource] = useState<{ key: string; html: string }>();
  const [previewToolsOpen, setPreviewToolsOpen] = useState(false);
  const [checkingVersion, setCheckingVersion] = useState(false);
  const versionCheck = useRef<{ previewUrl: string }>(undefined);
  const [preset, setPreset] = useState<BrowserViewport | undefined>(tab.initialViewport);
  const rotateLabel = uiText(preset && preset.size.width > preset.size.height ? '切换为竖屏' : '切换为横屏');
  function selectViewport(next?: BrowserViewport) {
    if (next?.custom) saveCustomViewport(next.size);
    setPreset(next);
    onViewportChange?.(id, next);
  }
  const [capture, setCapture] = useState<BrowserCapture>();
  const [annotation, setAnnotation] = useState(false);
  const [picking, setPicking] = useState<'element' | 'screenshot'>();
  const [comment, setComment] = useState('');
  const [notice, setNotice] = useState('');
  const [copyConfirmation, setCopyConfirmation] = useState<{ capture: BrowserCapture }>();
  const [error, setError] = useState('');
  const pickVersion = useRef(0);
  const studioPick = useRef<AbortController>(null);
  const lastWork = useRef<string>(undefined);
  const previewFrame = useRef<HTMLIFrameElement>(null);
  const target = bridge ? state.target : history.items[history.index];
  const [monitorFullscreen, setMonitorFullscreen] = useState(false);
  const device = monitorFullscreen ? undefined : preset?.size;
  const deviceFrame = useMemo(() => preset && !monitorFullscreen ? deviceFrameLayout(preset) : undefined, [preset, monitorFullscreen]);
  const frame = showDeviceFrame ? deviceFrame : undefined;
  const cutout = showDisplayCutout && supportsDisplayCutout ? deviceFrame?.cutout : undefined;
  const crease = showFoldCrease && supportsFoldCrease ? deviceFrame?.crease : undefined;
  const bezelCamera = showDisplayCutout ? frame?.bezelCamera : undefined;
  const cornerRadius = supportsRoundedScreen ? frame?.screenRadius : undefined;
  const viewport = useBrowserSurface(id, visible, native && Boolean(target) && !state.error, { device, cutout, crease, cornerRadius });
  const previewSize = frame?.size ?? device;
  const fit = previewSize && viewport.space ? Math.min(1, viewport.space.width / previewSize.width, viewport.space.height / previewSize.height) : 1;
  const frameStyle = frame && {
    padding: frame.insets.map(size => `${size * fit}px`).join(' '),
    '--device-rim': `${frame.rim * fit}px`,
    '--device-body-radius': `${(supportsRoundedScreen ? frame.bodyRadius : Math.min(...frame.insets) * 2.6) * fit}px`,
    '--device-hinge-width': frame.hinge && `${frame.hinge.width * fit}px`,
  } as CSSProperties;
  const cutoutGeometry = cutout?.geometry;
  const html = target?.kind === 'document' ? target.document : undefined;
  const studioPreview = desktopPresentation && !bridge;
  const localId = studioPreview && localProjectId && html ? localHtmlId(html.previewUrl) : undefined;
  const localKey = localId && `${localId}:${reload}`;
  const localReady = !localId || localSource?.key === localKey;
  const studioControl = studioPreview && Boolean(tab.agent);
  const studioDiagnostics = studioPreview && Boolean(localId || html && studioPlaytestDocument(html));
  const studioCapture = studioDiagnostics && Boolean(onAttach);
  const url = target?.kind === 'url' ? parseAddress(target.url) : undefined;
  const external = studioPreview && url ? URL.parse(url) : null;
  const canEmbedExternal = external && external.origin !== location.origin && (location.protocol !== 'https:' || external.protocol === 'https:');
  const frameUrl = localId ? html?.previewUrl : html && !bridge
    ? studioFrameUrl(html, studioControl || studioDiagnostics)
    : canEmbedExternal ? external?.href : html?.previewUrl;
  const frameKey = frameUrl ? `${frameUrl}:${reload}` : undefined;
  const currentFrame = studioFrame?.key === frameKey ? studioFrame : undefined;
  const failedLocal = Boolean(localId && error && !localReady);
  const studioLoading = studioPreview && Boolean(frameKey) && !currentFrame && !failedLocal;
  const studioStopped = studioPreview && currentFrame?.status === 'stopped';
  const paneLabel = html?.filename ?? state.title ?? url;

  useEffect(() => () => studioPick.current?.abort(), [frameKey, visible]);
  useEffect(() => {
    const key = frameKey;
    if (!localId || !key) return;
    const ready = (event: MessageEvent) => {
      const frame = previewFrame.current;
      if (!frame || event.source !== frame.contentWindow || event.origin !== location.origin || event.data?.type !== 'gamesparker:local-html-ready') return;
      frame.dataset.agentReady = 'yes';
      setStudioFrame(previous => previous?.status === 'stopped' && previous.key === key ? previous : { key, status: 'loaded' });
    };
    window.addEventListener('message', ready);
    return () => window.removeEventListener('message', ready);
  }, [localId, frameKey]);
  useEffect(() => {
    if (!localId || !localKey || !localProjectId || !visible) return;
    let cancelled = false;
    void openLocalHtml(localProjectId, localId).then(file => file.text()).then(html => {
      if (!cancelled) setLocalSource({ key: localKey, html });
    }).catch(cause => {
      if (!cancelled) setError(browserError(cause));
    });
    return () => { cancelled = true; };
  }, [localId, localKey, localProjectId, visible]);

  function cancelVersionCheck() {
    if (!versionCheck.current) return;
    versionCheck.current = undefined;
    setCheckingVersion(false);
  }

  useEffect(() => () => { versionCheck.current = undefined; }, []);
  useEffect(() => {
    if (bridge) return;
    const sync = () => setMonitorFullscreen(document.fullscreenElement === viewport.container.current);
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, [viewport.container]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 2600);
    return () => window.clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    if (!copyConfirmation) return;
    const timer = window.setTimeout(() => setCopyConfirmation(undefined), 2200);
    return () => window.clearTimeout(timer);
  }, [copyConfirmation]);

  useEffect(() => {
    if (!bridge) return;
    const remove = bridge.subscribe(event => {
      if (event.id !== id) return;
      if (event.type === 'focus') { address.current?.focus(); address.current?.select(); return; }
      if (event.type === 'activate') { onActivate(id); return; }
      if (event.type === 'open') { onOpen(event.url, id); return; }
      const check = versionCheck.current, next = event.state.target;
      if (check && (next?.kind !== 'document' || next.document.previewUrl !== check.previewUrl)) cancelVersionCheck();
      if (event.state.target) setNative(true);
      setState(event.state);
      onChange(id, event.state);
      if (document.activeElement !== address.current) setInput(event.state.target?.kind === 'url' ? event.state.target.url : '');
    });
    if (initial.current) void bridge.navigate(id, initial.current, tab.agent).then(() => setNative(true)).catch(cause => setError(browserError(cause)));
    return () => { remove(); void bridge.close(id).catch(() => {}); };
  }, [id, onChange, onOpen, onActivate, tab.agent]);

  useEffect(() => {
    if (bridge) return;
    onChange(id, { ...blank, target, back: history.index > 0, forward: history.index < history.items.length - 1 });
  }, [history, target, id, onChange]);
  useEffect(() => {
    if (visible && focused && !target && !tab.agent) address.current?.focus();
    if (!visible) { pickVersion.current++; setPicking(undefined); }
  }, [visible, focused, target, tab.agent]);

  useEffect(() => {
    if (!visible || !studioDiagnostics || localId || !findProjectDocument) return;
    function follow(event: MessageEvent) {
      if (event.origin !== 'null' || event.source !== previewFrame.current?.contentWindow
        || event.data?.type !== 'gamesparker:studio-project-link' || typeof event.data.href !== 'string') return;
      const next = findProjectDocument?.(event.data.href, html, true);
      if (!next) { setError('工程中找不到该 HTML 文件。'); return; }
      navigate({ kind: 'document', document: next });
      setReload(value => value + 1);
    }
    window.addEventListener('message', follow);
    return () => window.removeEventListener('message', follow);
  }, [html, localId, studioDiagnostics, visible, findProjectDocument]);

  useEffect(() => {
    const control = bridge?.control;
    if ((!control && !studioControl) || !visible || !work || lastWork.current === work.id) return;
    lastWork.current = work.id;
    void (async () => {
      const command = work.command;
      work.signal.throwIfAborted();
      if (studioControl) {
        if (command.action === 'open') {
          const next = command.target;
          if (next.kind !== 'document' || !studioPlaytestDocument(next.document)) throw new Error('请选择当前工程中的 HTML 试玩文件。');
          flushSync(() => { navigate(next); setReload(value => value + 1); });
        }
        const selecting = command.action === 'setDevice' || command.action === 'checkLayout';
        const selected = selecting && command.selection ? resolvePreviewDevice(command.selection) : preset;
        if (selecting && command.selection && selected !== preset) flushSync(() => selectViewport(selected));
        await afterLayout();
        const frame = previewFrame.current;
        if (!frame) throw new Error('请先打开游戏试玩。');
        const pageCommand: BrowserPageCommand = command.action === 'checkLayout' ? { action: 'checkLayout', expected: selected?.size ?? null,
          cutout: selected && showDisplayCutout ? deviceFrameLayout(selected)?.cutout : undefined }
          : command.action === 'open' || command.action === 'setDevice' ? { action: 'viewport', expected: selected?.size ?? null } : command;
        const result = await studioPlaytest(frame, pageCommand, work.signal);
        if ('error' in result) { work.finish(result); return; }
        if ((command.action === 'click' || command.action === 'press') && typeof result.value.projectLink === 'string') {
          const document = findProjectDocument?.(result.value.projectLink, html, true);
          if (!document) throw new Error('工程中找不到该 HTML 文件。');
          flushSync(() => { navigate({ kind: 'document', document }); setReload(value => value + 1); });
          await afterLayout();
          const next = previewFrame.current;
          if (!next || next === frame) throw new Error('试玩画面尚未打开。');
          const loaded = await studioPlaytest(next, { action: 'viewport', expected: selected?.size ?? null }, work.signal);
          work.finish('error' in loaded ? loaded : { value: { ...loaded.value, performed: command.action, opened: true, filename: document.filename } });
          return;
        }
        if (selecting && selected) {
          const size = result.value.viewport as typeof selected.size | undefined;
          if (size?.width !== selected.size.width || size?.height !== selected.size.height) throw new Error('设备视口尚未应用，请退出全屏后重试。');
        }
        work.finish({ ...result, value: { ...result.value, ...(selecting ? { device: selected ? {
          name: viewportPresetId(selected), orientation: deviceOrientation(selected), approximate: selected.approximate,
        } : null } : {}), ...(command.action === 'open' ? { opened: true, filename: command.target.kind === 'document' ? command.target.document.filename : '' } : {}) } });
        return;
      }
      if (!control) throw new Error('当前无法操作试玩画面。');
      if (command.action === 'open') {
        cancelVersionCheck();
        const next = command.target;
        setInput(next.kind === 'url' ? next.url : '');
        pickVersion.current++; setPicking(undefined); setCapture(undefined); setError(''); setNotice('');
        work.finish(await control(id, command));
        return;
      }
      await afterLayout();
      work.signal.throwIfAborted();
      if (command.action === 'setDevice' || command.action === 'checkLayout') {
        if (!bridge?.supportsLayoutCheck) throw new Error('请更新 Windows 客户端后使用 Agent 设备预览。');
        const selected = command.selection ? resolvePreviewDevice(command.selection) : preset;
        if (command.selection && selected !== preset) {
          flushSync(() => selectViewport(selected));
          await afterLayout();
          work.signal.throwIfAborted();
        }
        await viewport.show();
        work.signal.throwIfAborted();
        const expected = selected?.size ?? null;
        const nativeCommand: BrowserPageCommand = command.action === 'setDevice' ? { action: 'viewport', expected }
          : { action: 'checkLayout', expected, cutout: selected && deviceFrameLayout(selected)?.cutout };
        const result = await control(id, nativeCommand);
        work.finish('error' in result ? result : { ...result, value: { ...result.value, device: selected ? {
          name: viewportPresetId(selected), orientation: deviceOrientation(selected), approximate: selected.approximate,
        } : null } });
        return;
      }
      await viewport.show();
      work.signal.throwIfAborted();
      work.finish(await control(id, command));
    })().catch(cause => work.finish({ error: browserError(cause).slice(0, 600) }));
  }, [id, studioControl, visible, work]);

  function navigate(next: BrowserTarget) {
    cancelVersionCheck();
    setInput(next.kind === 'url' ? next.url : '');
    pickVersion.current++; setPicking(undefined); setCapture(undefined); setError(''); setNotice('');
    if (bridge) {
      void bridge.navigate(id, next, tab.agent).then(() => setNative(true)).catch(cause => setError(browserError(cause)));
    } else {
      setHistory(previous => ({ items: [...previous.items.slice(0, previous.index + 1), next], index: previous.index + 1 }));
    }
  }

  const action = useCallback((command: BrowserAction) => {
    if (command === 'back' || command === 'forward') cancelVersionCheck();
    setError('');
    if (bridge) { void bridge.action(id, command).catch(cause => setError(browserError(cause))); return; }
    if (command === 'reload') setReload(value => value + 1);
    if (command === 'back' || command === 'forward') {
      const index = history.index + (command === 'back' ? -1 : 1), next = history.items[index];
      if (!next) return;
      pickVersion.current++; setPicking(undefined); setCapture(undefined); setNotice('');
      setHistory({ ...history, index });
      setInput(next.kind === 'url' ? next.url : '');
    }
  }, [history, id]);

  async function reloadPage() {
    if (!html) { action('reload'); return; }
    if (versionCheck.current) return;
    const check = { previewUrl: html.previewUrl };
    versionCheck.current = check;
    setCheckingVersion(true);
    setError('');
    try {
      const latest = await latestDocument(html);
      if (versionCheck.current !== check) return;
      if (!latest || latest.previewUrl === html.previewUrl) { action('reload'); return; }

      pickVersion.current++; setPicking(undefined); setCapture(undefined); setNotice('');
      const next: BrowserTarget = { kind: 'document', document: latest };
      if (bridge?.reloadDocument) await bridge.reloadDocument(id, html.previewUrl, latest);
      else if (bridge) await bridge.navigate(id, next, tab.agent);
      else setHistory(previous => {
        const items = previous.items.slice();
        items[previous.index] = next;
        return { ...previous, items };
      });
    } catch (cause) {
      if (versionCheck.current === check) setError(browserError(cause));
    } finally {
      if (versionCheck.current === check) cancelVersionCheck();
    }
  }

  useEffect(() => {
    if (!visible || !focused) return;
    function shortcut(event: KeyboardEvent) {
      if (event.ctrlKey && !event.shiftKey && event.key.toLowerCase() === 'l') {
        event.preventDefault(); address.current?.focus(); address.current?.select();
      }
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [visible, focused]);

  async function take(mode: 'element' | 'screenshot' | 'viewport') {
    if (!bridge && !studioCapture) return;
    if (picking) {
      pickVersion.current++;
      studioPick.current?.abort();
      action('cancel-pick'); setPicking(undefined);
      return;
    }
    const run = ++pickVersion.current;
    const selection = !bridge && mode !== 'viewport' ? new AbortController() : undefined;
    if (selection) studioPick.current = selection;
    setError(''); setNotice(''); setCapture(undefined);
    if (mode !== 'viewport') setPicking(mode);
    try {
      await afterLayout();
      let result: BrowserCapture | null;
      if (bridge) {
        await viewport.show();
        result = await (mode === 'viewport' ? bridge.capture(id) : bridge.pick(id));
      } else {
        const frame = previewFrame.current;
        if (!frame || !html) return;
        if (selection) frame.focus();
        const command = selection ? { action: 'pickElement' as const, label: uiText('选取网页元素'), cancelLabel: uiText('Esc 取消') }
          : { action: 'screenshot' as const };
        const screenshot = await studioPlaytest(frame, command, selection?.signal ?? AbortSignal.timeout(12000));
        if ('error' in screenshot) throw new Error(screenshot.error);
        if (screenshot.value.cancelled === true) return;
        if (!screenshot.image) throw new Error('无法读取当前试玩截图。');
        const metadata = screenshot.value.element as Partial<NonNullable<BrowserCapture['element']>> | undefined;
        const element = metadata && typeof metadata.selector === 'string' && typeof metadata.text === 'string'
          && typeof metadata.viewportWidth === 'number' && typeof metadata.viewportHeight === 'number'
          ? { selector: metadata.selector.slice(0, 1000), text: metadata.text.slice(0, 1000),
            viewportWidth: metadata.viewportWidth, viewportHeight: metadata.viewportHeight } : undefined;
        const image = new Image();
        image.src = 'data:image/jpeg;base64,' + screenshot.image.data;
        await image.decode();
        if (frame !== previewFrame.current) return;
        const canvas = viewCanvas(image.naturalWidth, image.naturalHeight);
        canvas.getContext('2d')!.drawImage(image, 0, 0);
        result = { png: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height, url: html.filename, title: html.filename, element };
      }
      if (!result || pickVersion.current !== run) return;
      setAnnotation(mode === 'element'); setComment(''); setCapture(result);
    } catch (cause) { if (pickVersion.current === run && !selection?.signal.aborted) setError(browserError(cause)); }
    finally {
      if (selection && studioPick.current === selection) studioPick.current = null;
      if (pickVersion.current === run) setPicking(undefined);
    }
  }

  async function exportImage(mode: 'copy' | 'save') {
    if (!capture) return;
    setError(''); setNotice('');
    try {
      if (bridge) {
        if (!await bridge.export(id, mode, capture.png)) return;
      } else if (mode === 'copy') {
        if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('当前浏览器不支持复制图片。');
        const png = fetch(capture.png).then(response => response.blob());
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      } else {
        const link = document.createElement('a');
        link.href = capture.png;
        link.download = uiText('网页截图.png');
        link.click();
      }
      if (mode === 'copy') setCopyConfirmation({ capture });
      else setNotice('已保存截图');
    } catch (cause) { setError(browserError(cause)); }
  }

  async function attach() {
    if (!capture || !onAttach) return;
    try {
      const image = new File([await (await fetch(capture.png)).blob()], uiText(capture.element ? '网页元素.png' : '网页截图.png'), { type: 'image/png' });
      const element = capture.element;
      const report = annotation ? [comment.trim() && uiText('批注：') + comment.trim(), uiText('网页：') + capture.url, uiText('标题：') + capture.title,
        element && uiText('元素：') + element.selector, element?.text && uiText('文字：') + element.text,
        element && uiText('视口：{0} × {1}', element.viewportWidth, element.viewportHeight)].filter(Boolean).join('\n') : undefined;
      const files = report ? [new File([report], uiText('网页元素与批注.txt'), { type: 'text/plain' }), image] : [image];
      if (!onAttach(files, report)) {
        throw new Error('当前会话无法接收此截图，请检查附件数量或大小。');
      }
      setCapture(undefined); setNotice('已添加到会话');
    } catch (cause) { setError(browserError(cause)); }
  }

  const sendMarked = onAttach ? async (input: VisualNoteInput) => {
    const image = await annotatedFile(input);
    if (!onAttach([image], annotationPrompt(input, undefined, getLanguage()))) throw new Error('当前会话无法接收此批注，请检查附件数量或大小。');
    setCapture(undefined); setNotice('已添加到会话');
  } : undefined;

  const canUsePage = Boolean(bridge && native && target && !state.loading && !state.error);
  const desktopToolTitle = (label: string) => studioPreview ? uiText('{0} · 仅桌面客户端可用', uiText(label)) : uiText(label);
  const loading = state.loading || studioLoading;
  const canCaptureStudio = studioCapture && !loading && !studioStopped;
  const canDebugStudio = studioDiagnostics && !loading && !studioStopped;
  const canFullscreen = bridge ? Boolean(bridge.fullscreen && canUsePage) : Boolean(frameUrl && !loading && !studioStopped && document.fullscreenEnabled);
  async function enterFullscreen() {
    try {
      if (bridge?.fullscreen) {
        await afterLayout();
        await viewport.show();
        await bridge.fullscreen(id);
      } else await viewport.container.current?.requestFullscreen();
    } catch (cause) { setError(browserError(cause)); }
  }
  const back = bridge ? state.back : history.index > 0, forward = bridge ? state.forward : history.index < history.items.length - 1;
  const reloadLabel = uiText(checkingVersion ? '正在检查最新版本' : loading ? '停止加载' : '重新加载网页');
  return <section className="html-browser" aria-label={paneLabel || uiText("浏览器页")} hidden={!visible}>
    <header className="html-browser-toolbar">
      <div className="browser-navigation" role="group" aria-label={uiText("网页导航")}>
        <button type="button" className="plain-icon browser-back" aria-label={uiText("后退")} title={uiText("后退")} disabled={!back} onClick={() => action('back')}><Icon name="arrow" /></button>
        <button type="button" className="plain-icon" aria-label={uiText("前进")} title={uiText("前进")} disabled={!forward} onClick={() => action('forward')}><Icon name="arrow" /></button>
        <button type="button" className="plain-icon" aria-label={reloadLabel} title={reloadLabel}
          disabled={!target || checkingVersion} onClick={() => {
            if (studioLoading && frameKey) setStudioFrame({ key: frameKey, status: 'stopped' });
            else if (state.loading) action('stop');
            else void reloadPage();
          }}><Icon name={loading ? 'close' : 'reload'} /></button>
      </div>
      <form className="browser-address" onSubmit={event => {
        event.preventDefault();
        const path = input.trim();
        if (studioPreview && findProjectDocument && !/^[a-z][\w+.-]*:/i.test(path) && /\.html?(?:[?#]|$)/i.test(path)) {
          const document = findProjectDocument(path, html);
          if (document) { address.current?.blur(); navigate({ kind: 'document', document }); }
          else setError('工程中找不到该 HTML 文件。');
          return;
        }
        const next = parseAddress(input);
        if (next) { address.current?.blur(); navigate({ kind: 'url', url: next }); }
        else setError('请输入有效的 HTTP 或 HTTPS 网址。');
      }}>
        <Icon name={html ? 'code' : 'globe'} />
        <input ref={address} type="text" aria-label={uiText("网址")} placeholder={html?.filename ?? uiText('输入网址')} value={input}
          autoComplete="off" autoCapitalize="none" spellCheck={false} inputMode="url" onChange={event => setInput(event.currentTarget.value)}
          onKeyDown={event => { if (event.key === 'Escape') { setInput(url ?? ''); setError(''); address.current?.blur(); } }} />
        <button type="submit" className="plain-icon" aria-label={uiText("访问网址")} title={uiText('访问网址')} disabled={!input.trim()}><Icon name="arrow" /></button>
      </form>
      <div className="html-browser-tools" role="group" aria-label={uiText("网页工具")}>
        <BrowserViewportMenu current={preset} onChange={selectViewport} showDeviceFrame={showDeviceFrame} onDeviceFrameChange={onDeviceFrameChange}
          supportsCameraPreview={supportsDisplayCutout || Boolean(deviceFrame?.bezelCamera)}
          showDisplayCutout={showDisplayCutout} onDisplayCutoutChange={onDisplayCutoutChange}
          supportsFoldCrease={supportsFoldCrease} showFoldCrease={showFoldCrease} onFoldCreaseChange={onFoldCreaseChange} />
        {html && (studioCapture || canUsePage && bridge?.shareLan
          ? <BrowserLanPreview key={html.previewUrl} id={id} previewUrl={html.previewUrl} hosted={studioCapture}
            localFile={localId ? { html: !loading && !studioStopped && localReady ? localSource?.html : undefined } : undefined} />
          : studioPreview && <button type="button" className="plain-icon" aria-label={uiText('手机预览')} title={desktopToolTitle('手机预览')} disabled><Icon name="qrCode" /></button>)}
        {(bridge || studioPreview) && <>
          <button type="button" className="plain-icon" aria-label={uiText("开发者工具")}
            title={canDebugStudio ? uiText('开发者工具') : desktopToolTitle('开发者工具')} disabled={!canUsePage && !canDebugStudio}
            aria-expanded={studioDiagnostics ? previewToolsOpen && canDebugStudio : undefined}
            aria-controls={canDebugStudio && previewToolsOpen ? `preview-tools-${id}` : undefined}
            onClick={() => {
              if (canDebugStudio) setPreviewToolsOpen(open => !open);
              else action('devtools');
            }}><Icon name="wrench" /></button>
          <button type="button" className="plain-icon" aria-label={uiText("选择网页元素")} title={canCaptureStudio ? uiText("选择网页元素并批注")
            : desktopToolTitle('选择网页元素并批注')} disabled={!canUsePage && !canCaptureStudio}
            aria-pressed={picking === 'element'} onClick={() => void take('element')}><Icon name="pointer" /></button>
          {canUsePage || canCaptureStudio ? <ToolPopover label="" title={uiText("网页截图")} icon="camera" selected={picking === 'screenshot'}>{close => <>
            <button type="button" onClick={() => { close(); void take('viewport'); }}><Icon name="camera" />{uiText("截取当前视口")}</button>
            <button type="button" onClick={() => { close(); void take('screenshot'); }}><Icon name="pointer" />{uiText("截取网页元素")}</button>
          </>}</ToolPopover> : studioPreview && <button type="button" className="plain-icon" aria-label={uiText('网页截图')} title={desktopToolTitle('网页截图')} disabled><Icon name="camera" /></button>}
        </>}
        {!bridge && !studioPreview && html && <AnnotationButton actions={annotationActions} importSource={html.filename} submitFile={annotationActions ? undefined : sendMarked}
          capture={() => captureHtmlFrame(viewport.surface.current!, html.filename)} />}
        {url && (bridge ? <button type="button" className="plain-icon" aria-label={uiText("在系统浏览器打开")} title={uiText("在系统浏览器打开")} onClick={() => action('external')}><Icon name="openExternal" /></button>
          : <a href={url} className="browser-external-link" aria-label={uiText("在系统浏览器打开")} title={uiText("在系统浏览器打开")} target="_blank" rel="noopener noreferrer"><Icon name="openExternal" /></a>)}
        <button type="button" className="plain-icon" aria-label={uiText("显示器全屏")} disabled={!canFullscreen}
          title={bridge && !bridge.fullscreen ? uiText("请更新 Windows 客户端以使用全屏") : uiText("显示器全屏 · 按 Esc 退出")}
          onClick={() => void enterFullscreen()}><Icon name="fullscreen" /></button>
      </div>
    </header>
    {Boolean(notes?.length) && <details className="browser-visual-notes">
      <summary>{uiText("画面批注（")}{notes?.length}）</summary>
      <VisualNoteList notes={notes} actions={annotationActions} />
    </details>}
    {preset && <div className="browser-device-size">
      <span>{viewportDisplayName(preset)}</span><span>{uiText("视口") + " "}{viewportLabel(preset)} CSS px</span>
      {preset.screen && <span>{uiText("屏幕") + " "}{preset.screen.width}×{preset.screen.height} px</span>}
      <button type="button" className="browser-rotate-viewport" aria-label={rotateLabel} title={rotateLabel}
        disabled={preset.size.width === preset.size.height} onClick={() => selectViewport(rotatedViewport(preset))}><Icon name="rotateViewport" /></button>
      <button type="button" onClick={() => selectViewport()}>{uiText("自适应")}</button>
    </div>}
    {(error || notice || capture) && <div className="browser-floats">
      {error && <div className="browser-feedback error" role="alert"><span>{uiText(error)}</span>
        <button type="button" className="plain-icon" title={uiText("关闭提示")} aria-label={uiText("关闭提示")} onClick={() => setError('')}><Icon name="close" /></button>
      </div>}
      {notice && <p className="browser-feedback" role="status">{uiText(notice)}</p>}
      {capture && <section className="browser-capture" aria-label={annotation ? uiText("网页元素批注") : uiText("网页截图预览")}>
        <img src={capture.png} alt={uiText("网页截图")} />
        <div className="browser-capture-fields">
          <strong className="truncate" title={capture.element?.selector ?? capture.title}>{capture.element?.selector ?? (capture.title || uiText("网页截图"))}</strong>
          {annotation && <textarea aria-label={uiText("网页批注")} placeholder={uiText("添加批注…")} value={comment} maxLength={2000} onChange={event => setComment(event.currentTarget.value)} />}
          <div className="row">
            <div className="browser-copy-action">
              <button type="button" onClick={() => void exportImage('copy')}><Icon name="copy" />{uiText("复制图片")}</button>
              {copyConfirmation?.capture === capture && <span className="browser-copy-confirmation" role="status">{uiText("已复制")}</span>}
            </div>
            <button type="button" onClick={() => void exportImage('save')}><Icon name="download" />{uiText("保存 PNG")}</button>
            <AnnotationButton actions={annotationActions} initialText={comment} capture={async () => {
              const img = new Image();
              img.src = capture.png; await img.decode();
              const canvas = viewCanvas(img.naturalWidth, img.naturalHeight);
              canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
              return frozen(canvas, [capture.title, capture.url, capture.element?.selector].filter(Boolean).join(' · '));
            }} submitFile={annotationActions ? undefined : sendMarked} />
            {onAttach && <button type="button" className="primary" onClick={() => void attach()}><Icon name="chat" />{uiText("添加到会话")}</button>}
          </div>
        </div>
        <button type="button" className="plain-icon" title={uiText("关闭截图预览")} aria-label={uiText("关闭截图预览")} onClick={() => setCapture(undefined)}><Icon name="close" /></button>
      </section>}
    </div>}
    <div className="browser-viewport" ref={viewport.container} data-device={Boolean(device) || undefined}>
      {(bridge && target && !state.error) || (!bridge && frameUrl && !studioStopped && !failedLocal) ? <div className="browser-preview-frame"
        data-device-frame={Boolean(frame) || undefined} data-device-finish={frame?.finish} data-device-hinge={frame?.hinge?.edge} style={frameStyle}>
        {frame?.buttons?.map(({ edge, position, length, flush }) => <span key={edge + position} className="browser-device-key" aria-hidden="true"
          data-edge={edge} data-flush={flush} style={{ '--key-position': `${position * 100}%`, '--key-length': `${length * 100}%` } as CSSProperties} />)}
        {bezelCamera && <span className="browser-bezel-camera" aria-hidden="true" data-edge={bezelCamera.edge} style={{
          '--camera-position': `${bezelCamera.position * 100}%`, '--camera-offset': `${bezelCamera.offset * fit}px`,
          width: bezelCamera.diameter * fit,
        } as CSSProperties} />}
        <div ref={viewport.surface} className="browser-surface" style={device ? {
          width: device.width * fit, height: device.height * fit, borderRadius: cornerRadius === undefined ? undefined : cornerRadius * fit,
        } : undefined}>
          {!bridge && frameUrl && localReady && <iframe key={frameKey} ref={previewFrame} title={html ? uiText('试玩与预览 · ') + html.filename : url} src={frameUrl} data-loading={studioLoading || undefined}
            onLoad={studioPreview && frameKey ? event => {
              if (localId && localSource) {
                event.currentTarget.contentWindow?.postMessage({ type: 'gamesparker:local-html', html: localSource.html }, location.origin);
                return;
              }
              if (studioControl || studioDiagnostics) event.currentTarget.dataset.agentReady = 'yes';
              setStudioFrame(previous => previous?.key === frameKey && previous.status === 'stopped' ? previous : { key: frameKey, status: 'loaded' });
            } : undefined}
            sandbox={localId ? undefined : html ? 'allow-scripts' : 'allow-scripts allow-forms'} referrerPolicy="no-referrer" style={device ? { width: device.width, height: device.height, transform: `scale(${fit})` } : undefined} />}
          {studioLoading && <span className="browser-frame-loading" role="status">{uiText('正在加载网页…')}</span>}
          {!bridge && crease && <div className="browser-display-crease" aria-hidden="true" data-axis={crease.axis} data-soft={crease.soft} />}
          {!bridge && device && cutout && <div className="browser-display-cutout" aria-hidden="true" data-shape={cutout.shape} data-edge={cutout.edge}
            style={{ ...device, transform: `scale(${fit})`, '--cutout-position': `${cutout.position * 100}%`,
              ...(cutoutGeometry && { '--cutout-width': `${cutoutGeometry.width}px`, '--cutout-height': `${cutoutGeometry.height}px`,
                '--cutout-inset': `${cutoutGeometry.inset}px` }),
            } as CSSProperties}><span /></div>}
        </div>
      </div> : <div className="html-browser-empty" data-hint={!state.error && !url && !studioStopped && !failedLocal || undefined}>
        <Icon name="globe" />
        {state.error ? <><strong>{uiText("网页加载失败")}</strong><p>{uiText(state.error)}</p><button type="button" onClick={() => action('reload')}>{uiText("重试")}</button></>
          : studioStopped || failedLocal ? <><strong role="status">{uiText(failedLocal ? '网页加载失败' : '已停止加载网页')}</strong><p><button type="button" onClick={() => void reloadPage()}>{uiText('重试')}</button></p></>
          : url ? <><strong>{url}</strong>{!studioPreview && <p>{uiText("网页内嵌浏览需要新版 Windows 客户端。")}</p>}
            <a href={url} className="button" target="_blank" rel="noopener noreferrer">{uiText("在系统浏览器打开")}</a></>
          : <span>{uiText('输入网址，或从资产库打开 HTML 文件。')}</span>}
      </div>}
    </div>
    {visible && canDebugStudio && previewToolsOpen && <StudioPreviewTools key={frameKey} id={`preview-tools-${id}`} frame={previewFrame}
      close={() => setPreviewToolsOpen(false)} />}
  </section>;
}
