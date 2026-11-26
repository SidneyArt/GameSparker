import { uiText } from './language.ts';
import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { defaultDeviceNames, defaultPhoneFrame, deviceGroups, viewportDisplayName, viewportLabel, type BrowserViewport } from './browser-viewport-presets.ts';
import type { BrowserSize } from './desktop.ts';
import { Icon, ToolPopover } from './workspace-chrome.tsx';

const presets = deviceGroups.flatMap(({ icon, devices }) => devices.map(device => ({ device, icon })));
const knownNames = new Set(presets.map(({ device }) => device.name));
const searchName = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, '').replaceAll('×', 'x')
  .replaceAll('苹果', 'iphone').replaceAll('三星', 'galaxy').replaceAll('谷歌', 'pixel')
  .replaceAll('xiaomi', '小米').replaceAll('huawei', '华为').replaceAll('honor', '荣耀').replaceAll('oneplus', '一加');

const storageKey = 'gamesparker-browser-viewport';
// Match the viewport dimensions accepted by the desktop browser surface.
const minDimension = 200;
const maxDimension = 5120;
function validDimension(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= minDimension && value <= maxDimension;
}

interface ViewportPreferences { favorites: string[]; custom?: BrowserSize }

function readPreferences(): ViewportPreferences {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null') as Partial<ViewportPreferences> | null;
    const favorites = Array.isArray(saved?.favorites)
      ? [...new Set(saved.favorites.map(name => name === 'iPhone Duo（外屏）' ? 'iPhone Duo（折叠）' : name)
        .filter(name => knownNames.has(name)))] : [];
    const custom = saved?.custom;
    return { favorites, custom: validDimension(custom?.width) && validDimension(custom?.height) ? custom : undefined };
  } catch {
    return { favorites: [] };
  }
}

function savePreferences(preferences: ViewportPreferences) {
  try { localStorage.setItem(storageKey, JSON.stringify(preferences)); } catch {}
}

export function saveCustomViewport(size: BrowserSize) {
  savePreferences({ ...readPreferences(), custom: size });
}

interface BrowserViewportOptionsProps {
  current?: BrowserViewport;
  onChange(next?: BrowserViewport): void;
  showDeviceFrame: boolean;
  onDeviceFrameChange(show: boolean): void;
  supportsCameraPreview: boolean;
  showDisplayCutout: boolean;
  onDisplayCutoutChange(show: boolean): void;
  supportsFoldCrease: boolean;
  showFoldCrease: boolean;
  onFoldCreaseChange(show: boolean): void;
}

function orderedPresets(favorites: string[], query = '') {
  const search = searchName(query);
  return presets.filter(({ device }) => search ? [device.name, viewportDisplayName(device), viewportLabel(device),
    device.screen && `${device.screen.width}x${device.screen.height}`].some(label => label && searchName(label).includes(search))
    : defaultDeviceNames.has(device.name) || favorites.includes(device.name))
    .sort((a, b) => Number(favorites.includes(b.device.name)) - Number(favorites.includes(a.device.name)));
}

function customViewport(size: BrowserSize): BrowserViewport {
  return { name: '自定义尺寸', size, custom: true, frame: defaultPhoneFrame };
}

function initialCustomSize(current: BrowserViewport | undefined, custom: BrowserSize | undefined): BrowserSize {
  return (current?.custom && current.size) || custom || current?.size || { width: 390, height: 844 };
}

export function BrowserViewportMenu({ current, onChange, onDisplayCutoutChange, onFoldCreaseChange, ...frame }: BrowserViewportOptionsProps) {
  return <ToolPopover label="" title={uiText('设备尺寸')} tooltip={uiText('设备尺寸')} icon="devices" chevron selected={Boolean(current)} menuWidth={416}
    cycle={direction => {
      const { favorites, custom } = readPreferences();
      const sizes = [customViewport(initialCustomSize(current, custom)), ...orderedPresets(favorites).map(({ device }) => device)];
      const index = sizes.findIndex(size => size.name === current?.name) + direction;
      if (index === -1) onChange();
      else if (index >= 0 && index < sizes.length) onChange(sizes[index]);
    }}>
    {(close, open) => open && <BrowserViewportOptions {...frame} current={current} onChange={next => { close(); onChange(next); }}
      onDisplayCutoutChange={show => { close(); onDisplayCutoutChange(show); }}
      onFoldCreaseChange={show => { close(); onFoldCreaseChange(show); }} />}
  </ToolPopover>;
}

function BrowserViewportOptions({ current, onChange, showDeviceFrame, onDeviceFrameChange,
  supportsCameraPreview, showDisplayCutout, onDisplayCutoutChange, supportsFoldCrease, showFoldCrease, onFoldCreaseChange }: BrowserViewportOptionsProps) {
  const [preferences, setPreferences] = useState(readPreferences);
  const [invalid, setInvalid] = useState(false);
  const [query, setQuery] = useState('');
  const widthInput = useRef<HTMLInputElement>(null);
  const heightInput = useRef<HTMLInputElement>(null);
  const { favorites, custom } = preferences;
  const initialSize = initialCustomSize(current, custom);
  const ordered = orderedPresets(favorites, query);

  function update(next: ViewportPreferences) {
    setPreferences(next);
    savePreferences(next);
  }

  function selectCustom() {
    const width = widthInput.current?.valueAsNumber;
    const height = heightInput.current?.valueAsNumber;
    if (!validDimension(width) || !validDimension(height)) {
      setInvalid(true);
      (validDimension(width) ? heightInput : widthInput).current?.focus();
      return;
    }
    onChange(customViewport({ width, height }));
  }

  return <>
    <button type="button" className="browser-device-fit" aria-pressed={!current} onClick={() => onChange()}><Icon name="fullscreen" />{uiText('自适应')}</button>
    <label className="browser-device-option-toggle"><Icon name="devices" />{uiText('显示设备外框')}
      <input type="checkbox" checked={showDeviceFrame} onChange={event => onDeviceFrameChange(event.currentTarget.checked)} />
    </label>
    <label className="browser-device-option-toggle" title={supportsCameraPreview ? undefined : uiText('请更新 Windows 客户端以显示摄像头与开孔')}>
      <Icon name="circle" />{uiText('显示摄像头与开孔')}
      <input type="checkbox" disabled={!supportsCameraPreview} checked={supportsCameraPreview && showDisplayCutout}
        onChange={event => onDisplayCutoutChange(event.currentTarget.checked)} />
    </label>
    {current?.frame?.crease && <label className="browser-device-option-toggle" title={supportsFoldCrease ? undefined : uiText('请更新 Windows 客户端以显示折痕')}>
      <Icon name="split" />{uiText('显示折痕')}
      <input type="checkbox" disabled={!supportsFoldCrease} checked={supportsFoldCrease && showFoldCrease}
        onChange={event => onFoldCreaseChange(event.currentTarget.checked)} />
    </label>}
    <form className="browser-custom-size" noValidate onInput={() => setInvalid(false)} onSubmit={event => { event.preventDefault(); selectCustom(); }}>
      <button type="submit" className="browser-custom-select" aria-pressed={Boolean(current?.custom)}><Icon name="ruler" /><span className="truncate">{uiText("自定义尺寸")}</span></button>
      <div className="browser-custom-fields">
        <input ref={widthInput} type="number" aria-label={uiText("宽度")} title={uiText("宽度 (CSS px)")} min={minDimension} max={maxDimension} step={1} required defaultValue={initialSize.width} />
        <span aria-hidden="true">×</span>
        <input ref={heightInput} type="number" aria-label={uiText("高度")} title={uiText("高度 (CSS px)")} min={minDimension} max={maxDimension} step={1} required defaultValue={initialSize.height} />
      </div>
      {invalid && <small role="alert">{uiText("宽度和高度须为") + " "}{minDimension}–{maxDimension}{" " + uiText("的整数。")}</small>}
    </form>
    <div className="browser-device-filter">
      <Icon name="search" />
      <input type="search" aria-label={uiText("搜索预设或尺寸")} placeholder={uiText("搜索预设或尺寸")} autoComplete="off" value={query} onChange={event => setQuery(event.currentTarget.value)} />
    </div>
    <div className="browser-device-columns">
      <span>{uiText("预设")}</span>
      <span title={uiText("页面布局使用的 CSS 像素。≈ 表示参考视口。")}>{uiText("视口 CSS px")}</span>
      <span title={uiText("厂商标称的屏幕物理像素。")}>{uiText("屏幕 px")}</span>
    </div>
    <div className="browser-device-presets">
      {!ordered.length && <p className="browser-device-empty">{uiText("没有匹配的预设")}</p>}
      {ordered.map(({ device, icon }) => {
        const { name, screen } = device;
        const favorite = favorites.includes(name);
        const displayName = viewportDisplayName(device);
        const label = uiText(favorite ? '取消收藏 ' : '收藏 ') + displayName + ' ' + viewportLabel(device);
        return <div className="browser-device-row" key={name} data-selected={current?.name === name}>
          <button type="button" className="browser-device-option" aria-pressed={current?.name === name} onClick={() => onChange(device)}>
            <Icon name={icon} />
            <span className="truncate" title={displayName}>{displayName}</span>
            <span className="browser-device-view">{viewportLabel(device)}</span>
            <span className="browser-device-screen">{screen ? `${screen.width}×${screen.height}` : '—'}</span>
          </button>
          <button type="button" className="browser-device-favorite" aria-label={label} title={label} aria-pressed={favorite} onClick={event => {
            const button = event.currentTarget;
            const focused = document.activeElement === button;
            flushSync(() => update({ ...preferences, favorites: favorite ? favorites.filter(item => item !== name) : [...favorites, name] }));
            if (focused) button.focus({ preventScroll: true });
            if (!favorite) button.scrollIntoView({ block: 'nearest' });
          }}><Icon name="star" /></button>
        </div>;
      })}
    </div>
  </>;
}
