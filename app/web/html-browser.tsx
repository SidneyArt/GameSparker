import { useState } from 'react';
import type { Asset } from '../shared/contracts.ts';
import { Icon } from './workspace-chrome.tsx';
import './html-browser.css';

export interface BrowserDocument { filename: string; previewUrl: string }
export interface BrowserTab { id: string; document?: BrowserDocument }

export function browserDocument(asset: Asset): BrowserDocument {
  return { filename: asset.latest.filename, previewUrl: asset.latest.fileUrl.replace(/\/file$/, '/html-preview') };
}

export function HtmlBrowser({ tab, assets, visible, onChoose }: {
  tab: BrowserTab; assets: Asset[]; visible: boolean; onChoose(page: BrowserDocument): void;
}) {
  const [reload, setReload] = useState(0);
  const files = assets.filter(item => item.latest.mime === 'text/html');
  const current = tab.document;
  return <section className="html-browser" aria-label={current?.filename || '浏览器页'} hidden={!visible}>
    <header className="html-browser-toolbar">
      <Icon name="globe" />
      <select aria-label="选择要预览的 HTML 资源" value={current?.previewUrl ?? ''} onChange={event => {
        const file = files.find(item => browserDocument(item).previewUrl === event.target.value);
        if (file) onChoose(browserDocument(file));
      }}>
        {!current && <option value="">选择 HTML 资源</option>}
        {current && !files.some(item => browserDocument(item).previewUrl === current.previewUrl) && <option value={current.previewUrl}>{current.filename}</option>}
        {files.map(item => <option key={item.id} value={browserDocument(item).previewUrl}>{[item.folder, item.latest.filename].filter(Boolean).join('/')}</option>)}
      </select>
      <button className="plain-icon" title="重新加载预览" aria-label="重新加载预览" disabled={!current} onClick={() => setReload(value => value + 1)}><Icon name="refresh" /></button>
    </header>
    {current ? <iframe key={current.previewUrl + ':' + reload} title={'试玩与预览 · ' + current.filename} src={current.previewUrl}
      sandbox="allow-scripts" referrerPolicy="no-referrer" /> :
      <div className="html-browser-empty"><Icon name="code" /><strong>{files.length ? '选择 HTML 资源开始预览' : '当前项目还没有 HTML 资源'}</strong>
        {!files.length && <p>可以导入 HTML 文件，或让 Agent 制作一个小游戏。</p>}</div>}
  </section>;
}
