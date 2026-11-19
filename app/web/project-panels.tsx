import { useEffect, useState } from 'react';
import type { Asset, Project, Reference, Review, ReviewOutcome } from '../shared/contracts.ts';
import { api, describeError, json, operationId } from './api.ts';

interface DeliveryReceipt {
  id: string;
  manifest: { assets: Array<Reference & { name: string; ordinal: number; path: string; sha256: string }> };
  engineCheck: { engine: string; output: string; count: number } | null;
  createdAt: string;
}

const reviewLabel = { pending: '待评审', changes: '待修改', approved: '已通过' };

export function Reviews({ project, focusId, onInspect, onDelivery }: {
  project: Project; focusId?: string; onInspect(ref: Reference): void; onDelivery(id: string): void;
}) {
  const [rows, setRows] = useState<Review[]>([]);
  const [selected, setSelected] = useState(focusId);
  const [filter, setFilter] = useState('all');
  const [layout, setLayout] = useState('list');
  const [note, setNote] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const prefix = `/projects/${project.id}`;
  const load = () => api<Review[]>(prefix + '/reviews').then(setRows).catch(error => setStatus(describeError(error)));
  useEffect(() => { void load(); }, [prefix]);
  const visible = rows.filter(row => filter === 'all' || (filter === 'mine' ? row.assignedToYou && row.state === 'pending' : row.state === filter));
  const review = visible.find(item => item.versionId === selected);
  async function decide(action: 'changes' | 'approved') {
    if (!review || !note.trim() || busy) return;
    setBusy(true); setStatus('');
    try {
      const outcome = await api<ReviewOutcome>(`${prefix}/assets/${review.assetId}/versions/${review.versionId}/review`, json('POST', { action, note }));
      setNote('');
      if (outcome.deliveryId) onDelivery(outcome.deliveryId);
      else await load();
    } catch (error) { setStatus(describeError(error)); }
    finally { setBusy(false); }
  }
  return <section className="work-section">
    <header className="section-heading"><h2>评审</h2><div className="row">
      <select aria-label="评审状态" value={filter} onChange={event => setFilter(event.target.value)}><option value="all">全部状态</option>
        {project.role === 'reviewer' && <option value="mine">待我评审</option>}
        {Object.entries(reviewLabel).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
      </select>
      <button onClick={() => setLayout(layout === 'list' ? 'grid' : 'list')}>{layout === 'list' ? '网格' : '列表'}</button>
    </div></header>
    {status && <p role="alert" className="error">{status}</p>}
    {visible.length === 0 && <p className="empty-note">暂无评审。可从素材详情选择一个版本送审。</p>}
    <div className={`review-items ${layout}`}>{visible.map(row => <button key={row.versionId} className="review-item" data-active={row.versionId === selected}
      onClick={() => { setSelected(row.versionId); setNote(''); }} onDoubleClick={() => onInspect(row)}>
      <img src={row.version.fileUrl} alt="" /><span><strong>{row.name}</strong><small>V{row.version.ordinal} · {row.reviewer}</small></span><span className="badge">{reviewLabel[row.state]}</span>
    </button>)}</div>
    {review && <section className="review-history"><h3>{review.name} · V{review.version.ordinal}</h3><button onClick={() => onInspect(review)}>查看素材与批注</button>
      <ul>{review.events.map(event => <li key={event.id}><strong>{reviewLabel[event.action]}</strong> <small>{event.actor}</small><p>{event.text}</p></li>)}</ul>
      {review.deliveryId && <button onClick={() => onDelivery(review.deliveryId!)}>查看该版本交付包</button>}
      {review.deliveryError && <p className="error">{review.deliveryError}</p>}
      {review.state === 'pending' && !review.current && <p className="muted">该素材已有更新草稿。</p>}
      {review.state === 'pending' && review.assignedToYou && project.role === 'reviewer' && <>
        <textarea aria-label="评审意见" placeholder="填写评审意见" value={note} onChange={event => setNote(event.target.value)} />
        <div className="row">
          <button disabled={busy || !note.trim()} onClick={() => void decide('changes')}>退回修改</button>
          <button className="primary" disabled={busy || !note.trim() || !review.current} onClick={() => void decide('approved')}>通过并入库</button>
        </div>
      </>}
    </section>}
  </section>;
}

export function Deliveries({ project, assets, focusId }: { project: Project; assets: Asset[]; focusId?: string }) {
  const [selected, setSelected] = useState<string[]>([]);
  const [rows, setRows] = useState<DeliveryReceipt[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const prefix = `/projects/${project.id}/deliveries`;
  const published = assets.filter(item => item.publishedId);
  useEffect(() => { void api<DeliveryReceipt[]>(prefix).then(setRows).catch(cause => setError(describeError(cause))); }, [prefix]);

  async function work(action: () => Promise<DeliveryReceipt>) {
    setBusy(true); setError('');
    try {
      const receipt = await action();
      setRows(previous => [receipt, ...previous.filter(row => row.id !== receipt.id)]);
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }

  return <section className="work-section">
    <header className="section-heading"><h2>Godot 交付</h2></header>
    <p className="muted">选择已入库的 PNG。交付包固定版本、文件哈希与工程路径。</p>
    {error && <p role="alert" className="error">{error}</p>}
    {published.length === 0 && <p className="empty-note">从资源详情确认提交 PNG 后，即可在这里交付。</p>}
    <div className="delivery-list">{published.map(item => <label key={item.id}>
      <input type="checkbox" checked={selected.includes(item.id)} onChange={event => setSelected(values => event.target.checked ? [...values, item.id] : values.filter(id => id !== item.id))} />
      <span>{item.name}</span><code>res://assets/gamesparker/{item.id}/texture.png</code>
    </label>)}</div>
    {project.role === 'owner' && <button className="primary" disabled={busy || !selected.length} onClick={() => void work(() => api(prefix, json('POST', {
      id: operationId(), references: published.filter(item => selected.includes(item.id)).map(item => ({ assetId: item.id, versionId: item.publishedId })),
    })))}>生成交付包</button>}
    <div className="receipt-list">{rows.map(row => <article key={row.id} data-active={row.id === focusId}
      ref={node => { if (node && row.id === focusId) node.scrollIntoView({ block: 'nearest' }); }}>
      <header className="row"><strong>{row.manifest.assets.length} 项素材</strong><span className="muted">{new Date(row.createdAt).toLocaleString('zh-CN')}</span></header>
      <ul>{row.manifest.assets.map(item => <li key={item.assetId}>{item.name} V{item.ordinal} <small>{item.sha256.slice(0, 12)}</small></li>)}</ul>
      <div className="row"><a className="button" href={`/api${prefix}/${row.id}/zip`}>下载 ZIP</a>
        {row.engineCheck ? <span className="success" role="status">Godot 已加载 {row.engineCheck.count} 张 PNG</span>
          : project.role === 'owner' && <button disabled={busy} onClick={() => void work(() => api(`${prefix}/${row.id}/verify`, json('POST', {})))}>在 deployment_host 验证 Godot 导入</button>}
      </div>
      {row.engineCheck && <details><summary>查看导入记录</summary><pre>{row.engineCheck.output}</pre></details>}
    </article>)}</div>
  </section>;
}
