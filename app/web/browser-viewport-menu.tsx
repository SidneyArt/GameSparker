import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { deviceGroups, viewportLabel, type BrowserViewport } from './browser-viewport-presets.ts';
import type { BrowserSize } from './desktop.ts';
import { Icon, ToolPopover } from './workspace-chrome.tsx';

const presets = deviceGroups.flatMap(({ label, icon, devices }) => devices.map(device => ({ device, label, icon })));
const knownNames = new Set(presets.map(({ device }) => device.name));
const searchName = (value: string) => value.toLowerCase().replace(/\s+/g, '')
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
      ? [...new Set(saved.favorites.filter(name => knownNames.has(name)))] : [];
    const custom = saved?.custom;
    return { favorites, custom: validDimension(custom?.width) && validDimension(custom?.height) ? custom : undefined };
  } catch {
    return { favorites: [] };
  }
}

function savePreferences(preferences: ViewportPreferences) {
  try { localStorage.setItem(storageKey, JSON.stringify(preferences)); } catch {}
}

export function BrowserViewportMenu({ current, onChange }: { current?: BrowserViewport; onChange(next?: BrowserViewport): void }) {
  return <ToolPopover label="" title={current ? '视口尺寸 · ' + current.name : '视口尺寸'} icon="fullscreen" selected={Boolean(current)} menuWidth={368}>
    {(close, open) => open && <BrowserViewportOptions current={current} onChange={next => { close(); onChange(next); }} />}
  </ToolPopover>;
}

function BrowserViewportOptions({ current, onChange }: { current?: BrowserViewport; onChange(next?: BrowserViewport): void }) {
  const [preferences, setPreferences] = useState(readPreferences);
  const [editing, setEditing] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [query, setQuery] = useState('');
  const widthInput = useRef<HTMLInputElement>(null);
  const heightInput = useRef<HTMLInputElement>(null);
  const { favorites, custom } = preferences;
  const initialSize = (current?.custom && current.size) || custom || current?.size || { width: 390, height: 844 };
  const search = searchName(query);
  const matched = presets.filter(({ device }) => searchName(device.name).includes(search));
  const sections = [
    { label: '收藏', items: matched.filter(({ device }) => favorites.includes(device.name)) },
    ...deviceGroups.map(({ label }) => ({
      label, items: matched.filter(row => row.label === label && !favorites.includes(row.device.name)),
    })),
  ].filter(section => section.items.length);

  function update(next: ViewportPreferences) {
    setPreferences(next);
    savePreferences(next);
  }

  return <>
    <button type="button" aria-pressed={!current} onClick={() => onChange()}><Icon name="fullscreen" />自适应</button>
    <button type="button" aria-pressed={Boolean(current?.custom)} aria-expanded={editing} onClick={() => {
      setEditing(!editing);
      setInvalid(false);
    }}>
      <Icon name="ruler" />自定义尺寸<small>{(current?.custom || custom) && `${initialSize.width}×${initialSize.height} `}CSS px</small>
      <Icon name="down" className="browser-device-chevron" />
    </button>
    {editing && <form className="browser-custom-size" noValidate onInput={() => setInvalid(false)} onSubmit={event => {
      event.preventDefault();
      const width = widthInput.current!.valueAsNumber;
      const height = heightInput.current!.valueAsNumber;
      if (!validDimension(width) || !validDimension(height)) {
        setInvalid(true);
        (validDimension(width) ? heightInput : widthInput).current?.focus();
        return;
      }
      const size = { width, height };
      update({ ...preferences, custom: size });
      onChange({ name: '自定义尺寸', size, custom: true });
    }}>
      <div className="browser-custom-fields">
        <label>宽度<input ref={widthInput} type="number" min={minDimension} max={maxDimension} step={1} required autoFocus defaultValue={initialSize.width} /></label>
        <label>高度<input ref={heightInput} type="number" min={minDimension} max={maxDimension} step={1} required defaultValue={initialSize.height} /></label>
        <button type="submit">应用</button>
      </div>
      {invalid && <small role="alert">宽度和高度须为 {minDimension}–{maxDimension} 的整数。</small>}
    </form>}
    <div className="browser-device-filter">
      <Icon name="search" />
      <input type="search" aria-label="查找机型" placeholder="查找机型" autoComplete="off" value={query} onChange={event => setQuery(event.currentTarget.value)} />
    </div>
    <div className="browser-device-columns">
      <span>机型</span>
      <span title="页面布局使用的 CSS 像素。≈ 表示参考视口。">视口 CSS px</span>
      <span title="厂商标称的屏幕物理像素。">屏幕 px</span>
    </div>
    <div className="browser-device-presets">
      {!sections.length && <p className="browser-device-empty">没有匹配的机型</p>}
      {sections.flatMap(section => [
        <div className="browser-device-group" key={section.label}>{section.label}</div>,
        ...section.items.map(({ device, icon }) => {
          const { name, screen } = device;
          const favorite = favorites.includes(name);
          const label = (favorite ? '取消收藏 ' : '收藏 ') + name;
          return <div className="browser-device-row" key={name} data-selected={current?.name === name}>
            <button type="button" className="browser-device-option" aria-pressed={current?.name === name} onClick={() => onChange(device)}>
              <Icon name={icon} />
              <span className="truncate" title={name}>{name}</span>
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
        }),
      ])}
    </div>
  </>;
}
