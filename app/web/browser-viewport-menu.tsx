import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { BrowserSize } from './desktop.ts';
import { Icon, ToolPopover } from './workspace-chrome.tsx';

const presets = [
  ['iPhone 18 Pro', 402, 874], ['iPhone 18 Pro Max', 440, 956], ['iPhone 17', 402, 874],
  ['iPhone 16', 393, 852], ['iPhone 14', 390, 844], ['iPhone 14 Pro Max', 430, 932], ['iPhone SE', 375, 667],
  ['Pixel 11', 412, 924], ['Pixel 10', 412, 924], ['Pixel 9 Pro', 427, 952], ['Pixel 7', 412, 915],
  ['Galaxy S26 Ultra', 412, 891], ['Galaxy S20', 360, 800],
  ['iPad Mini', 768, 1024], ['iPad Air', 820, 1180], ['iPad Pro 11″', 834, 1194], ['iPad Pro 13″', 1032, 1376], ['iPad Pro 12.9″', 1024, 1366],
  ['Surface Pro 10', 960, 1440], ['Surface Pro', 912, 1368], ['笔记本', 1366, 768], ['桌面 1080p', 1920, 1080], ['桌面 1440p', 2560, 1440],
] as const;

export interface BrowserViewport { name: string; size: BrowserSize; custom?: true }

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
      ? [...new Set(saved.favorites.filter(name => presets.some(([preset]) => name === preset)))] : [];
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
  return <ToolPopover label="" title={current ? '视口尺寸 · ' + current.name : '视口尺寸'} icon="fullscreen" selected={Boolean(current)} menuWidth={264}>
    {(close, open) => open && <BrowserViewportOptions current={current} onChange={next => { close(); onChange(next); }} />}
  </ToolPopover>;
}

function BrowserViewportOptions({ current, onChange }: { current?: BrowserViewport; onChange(next?: BrowserViewport): void }) {
  const [preferences, setPreferences] = useState(readPreferences);
  const [editing, setEditing] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const widthInput = useRef<HTMLInputElement>(null);
  const heightInput = useRef<HTMLInputElement>(null);
  const { favorites, custom } = preferences;
  const initialSize = (current?.custom && current.size) || custom || current?.size || { width: 390, height: 844 };
  const ordered = [...presets].sort(([first], [second]) => Number(favorites.includes(second)) - Number(favorites.includes(first)));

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
      <Icon name="ruler" />自定义尺寸{(current?.custom || custom) && <small>{initialSize.width}×{initialSize.height}</small>}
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
    <div className="browser-device-presets">
      {ordered.map(([name, width, height]) => {
        const favorite = favorites.includes(name);
        const label = (favorite ? '取消收藏 ' : '收藏 ') + name;
        return <div className="browser-device-row" key={name} data-selected={current?.name === name}>
          <button type="button" className="browser-device-option" aria-pressed={current?.name === name}
            onClick={() => onChange({ name, size: { width, height } })}>
            <Icon name={width < 600 ? 'phone' : width < 1100 ? 'tablet' : 'monitor'} />
            <span className="truncate" title={name}>{name}</span><small>{width}×{height}</small>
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
