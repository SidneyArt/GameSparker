import { uiText } from './language.ts';
import { useEffect, useState } from 'react';
import type { Asset } from '../shared/contracts.ts';
import { describeError } from './api.ts';
import { assetDropReferences, hasAssetDrag } from './asset-drop.ts';
import { desktop } from './desktop.ts';
import type { FileShortcut } from './desktop.ts';
import { Icon, ToolPopover } from './workspace-chrome.tsx';

type AssetShortcut = { id: string; name: string; kind: 'asset' };
type Shortcut = AssetShortcut | FileShortcut;

export function useDirectoryShortcuts(projectId: string, assets: Asset[], showError: (message: string) => void) {
  const storageKey = 'gamesparker-asset-shortcuts:' + projectId;
  const [assetEntries, setAssetEntries] = useState<AssetShortcut[]>(() => {
    try {
      const entries: unknown = JSON.parse(localStorage.getItem(storageKey) || '[]');
      return Array.isArray(entries) ? entries.filter(entry => entry?.kind === 'asset' && typeof entry.id === 'string' && typeof entry.name === 'string') : [];
    } catch { return []; }
  });
  const [localEntries, setLocalEntries] = useState<FileShortcut[]>([]);
  const bridge = desktop?.fileShortcuts;
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(assetEntries)); } catch {}
  }, [storageKey, assetEntries]);
  useEffect(() => {
    let active = true;
    void bridge?.list(projectId).then(entries => { if (active) setLocalEntries(entries); })
      .catch(cause => { if (active) showError(describeError(cause)); });
    return () => { active = false; };
  }, [bridge, projectId, showError]);

  function addAssets(ids: string[]) {
    const matches = assets.filter(asset => ids.includes(asset.id));
    setAssetEntries(current => [...current, ...matches.filter(asset => !current.some(entry => entry.id === asset.id))
      .map(asset => ({ id: asset.id, name: asset.latest.filename, kind: 'asset' as const }))]);
  }
  async function choose() {
    try {
      const entry = await bridge!.choose(projectId);
      if (entry) setLocalEntries(current => current.some(item => item.id === entry.id) ? current : [...current, entry]);
    } catch (cause) { showError(describeError(cause)); }
  }
  async function open(entry: Shortcut, preview: (asset: Asset) => void) {
    if (entry.kind === 'asset') {
      const asset = assets.find(item => item.id === entry.id);
      if (asset) preview(asset);
      else showError('工程中已找不到此资源，可以移除它的快捷入口。');
      return;
    }
    try { await bridge!.open(projectId, entry.id); } catch (cause) { showError(describeError(cause)); }
  }
  async function remove(entry: Shortcut) {
    if (entry.kind === 'asset') { setAssetEntries(current => current.filter(item => item.id !== entry.id)); return; }
    try {
      await bridge!.remove(projectId, entry.id);
      setLocalEntries(current => current.filter(item => item.id !== entry.id));
    } catch (cause) { showError(describeError(cause)); }
  }
  const entries: Shortcut[] = [...assetEntries.map(entry => ({ ...entry, name: assets.find(asset => asset.id === entry.id)?.latest.filename ?? entry.name })), ...localEntries];
  return { entries, addAssets, choose: bridge ? choose : undefined, open, remove };
}

export type DirectoryShortcuts = ReturnType<typeof useDirectoryShortcuts>;

export function ShortcutSection({ shortcuts, selected, open, collapsed, expand }: {
  shortcuts: DirectoryShortcuts; selected: string[]; open(asset: Asset): void; collapsed: boolean; expand(): void;
}) {
  const [dragging, setDragging] = useState(false);
  return <section id="directory-shortcuts" className="directory-shortcuts directory-favorites" aria-label={uiText("快捷入口")}
    data-dragging={dragging || undefined}
    onDragOver={event => {
      if (!hasAssetDrag(event.dataTransfer)) return;
      event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; setDragging(true);
    }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
    onDrop={event => {
      setDragging(false);
      try {
        const refs = assetDropReferences(event.dataTransfer);
        if (!refs) return;
        event.preventDefault();
        shortcuts.addAssets(refs.map(ref => ref.assetId)); expand();
      } catch {}
    }}>
    <div className="directory-shortcuts-heading">
      <span className="directory-scope directory-favorites-heading"><Icon name="bolt" /><span>{uiText("快捷入口")}</span></span>
      <ToolPopover label="" title={uiText("添加快捷入口")} icon="plus" placement="above">{close => <>
        <button disabled={!selected.length} onClick={() => { shortcuts.addAssets(selected); expand(); close(); }}><Icon name="link" />{uiText("添加选中资源")}</button>
        <button disabled={!shortcuts.choose} title={shortcuts.choose ? undefined : uiText("在 Windows 客户端添加本机文件")}
          onClick={() => { close(); expand(); void shortcuts.choose?.(); }}><Icon name="monitor" />{uiText("选择本机 HTML 或 EXE")}</button>
      </>}</ToolPopover>
    </div>
    {!collapsed && (shortcuts.entries.length ? <ul className="directory-favorite-items">
      {shortcuts.entries.map(entry => <li className="directory-shortcut-item" key={entry.kind + entry.id}>
        <button type="button" className="directory-favorite-row directory-scope" title={(entry.kind === 'exe' ? uiText("启动 ") : uiText("预览 ")) + entry.name}
          onClick={() => void shortcuts.open(entry, open)}><Icon name={entry.kind === 'exe' ? 'monitor' : entry.kind === 'html' ? 'code' : 'link'} />
          <span className="truncate">{entry.name}</span></button>
        <button type="button" className="directory-shortcut-remove" aria-label={uiText("移除快捷入口 ") + entry.name} title={uiText("移除快捷入口")}
          onClick={() => void shortcuts.remove(entry)}><Icon name="close" /></button>
      </li>)}
    </ul> : <small className="directory-favorite-empty">{uiText("拖入资源，或点击 + 添加")}</small>)}
  </section>;
}
