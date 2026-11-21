import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Asset, Project, Reference, Review, ReviewOutcome } from '../shared/contracts.ts';
import { projectUsesVersions } from '../shared/contracts.ts';
import { mediaKind } from '../shared/media.ts';
import { MediaThumbnail } from './media-thumbnail.tsx';
import { api, describeError, json, operationId } from './api.ts';
import { Icon } from './workspace-chrome.tsx';

interface DeliveryReceipt {
  id: string;
  manifest: { assets: Array<Reference & { name: string; ordinal: number; path: string; sha256: string }> };
  engineCheck: { engine: string; output: string; count: number } | null;
  createdAt: string;
}

const reviewLabel = { pending: '待评审', changes: '待修改', approved: '已通过' };

export function Reviews({ project, focusId, detailTarget, onInspect, onDelivery, onShowDetails, onRequestReview, beforeFileAction, readOnly }: {
  project: Project;
  focusId?: string;
  detailTarget: HTMLElement | null;
  onInspect(ref: Reference): void;
  onDelivery(id?: string): void;
  onShowDetails(): void;
  onRequestReview?: () => void;
  beforeFileAction?: () => Promise<void>;
  readOnly?: boolean;
}) {
  const [rows, setRows] = useState<Review[]>([]);
  const [selected, setSelected] = useState(focusId);
  const [filter, setFilter] = useState('all');
  const [author, setAuthor] = useState('');
  const [mine, setMine] = useState(false);
  const [layout, setLayout] = useState('list');
  const [note, setNote] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const prefix = `/projects/${project.id}`;
  const versioned = projectUsesVersions(project);
  const load = () => api<Review[]>(prefix + '/reviews').then(setRows).catch(error => setStatus(describeError(error)));
  useEffect(() => { void load(); }, [prefix]);
  useEffect(() => { setSelected(focusId); }, [focusId]);
  const authors = [...new Set(rows.map(row => row.version.author))];
  const visible = rows.filter(row => (filter === 'all' || row.state === filter) && (!author || row.version.author === author)
    && (!mine || (row.assignedToYou && row.state === 'pending')));
  const review = visible.find(item => item.versionId === selected) ?? visible[0];
  async function decide(action: 'changes' | 'approved') {
    if (!review || !note.trim() || busy) return;
    setBusy(true); setStatus('');
    try {
      await beforeFileAction?.();
      const outcome = await api<ReviewOutcome>(`${prefix}/assets/${review.assetId}/versions/${review.versionId}/review`, json('POST', { action, note }));
      setNote('');
      if (outcome.state === 'approved' && !outcome.deliveryError) onDelivery(outcome.deliveryId ?? undefined);
      else await load();
    } catch (error) { setStatus(describeError(error)); }
    finally { setBusy(false); }
  }
  const detail = review ? <section className="review-history detail-scroll" key={review.versionId}>
      <button className="detail-preview review-preview" aria-label="查看素材与批注" onClick={() => onInspect(review)}>
        <MediaThumbnail version={review.version} /><span><Icon name="eye" />{mediaKind(review.version.mime) === 'image' ? '大图预览' : '预览素材'}</span>
      </button>
      <h3>{review.name}</h3><p className="muted">{versioned ? `V${review.version.ordinal}` : review.current ? '当前文件' : '送审时的文件'} · {reviewLabel[review.state]}</p>
      <strong className="detail-label">评审信息</strong>
      <dl className="file-facts"><dt>负责人</dt><dd>{review.version.author}</dd><dt>评审人</dt><dd>{review.reviewer}</dd>
        {!versioned && <><dt>文件哈希</dt><dd title={review.version.sha256}>{review.version.sha256.slice(0, 12)}</dd></>}</dl>
      <strong className="detail-label">评审记录</strong>
      <ol className="review-events">{review.events.map(event => <li key={event.id}><strong>{reviewLabel[event.action]}</strong> <small>{event.actor}</small><p className="preserve">{event.text}</p></li>)}</ol>
      {review.deliveryId && <button onClick={() => onDelivery(review.deliveryId!)}>{versioned ? '查看该版本交付包' : '查看交付包'}</button>}
      {review.deliveryError && <p className="error">{!versioned && review.version.mime !== 'image/png' ? 'Godot 交付需要 PNG 文件。' : review.deliveryError}</p>}
      {versioned && review.state === 'approved' && review.version.state === 'draft' && <p className="muted">
        {review.current ? '评审已通过，等待作者在资源库确认入库。' : '该素材已有更新草稿。'}
      </p>}
      {review.state === 'pending' && !review.current && <p className="muted">{versioned ? '该素材已有更新草稿。' : '文件已在送审后更新，请重新送审当前文件。'}</p>}
      {review.state === 'pending' && review.assignedToYou && project.role === 'reviewer' && !readOnly && <>
        <textarea aria-label="评审意见" placeholder="填写评审意见" value={note} onChange={event => setNote(event.target.value)} />
        <div className="row">
          <button disabled={busy || !note.trim()} onClick={() => void decide('changes')}>退回修改</button>
          <button className="primary" disabled={busy || !note.trim() || !review.current} onClick={() => void decide('approved')}>通过评审</button>
        </div>
      </>}
    </section> : <p className="empty-note">{versioned ? '选择一个版本查看评审记录。' : '选择一项评审查看记录。'}</p>;

  return <>
    <header className="project-section-toolbar">
      <div className="project-section-heading"><h2>评审</h2><small className="edge">{visible.length} {versioned ? '个版本' : '条评审'}</small>
        {review && <button className="outline-control" onClick={() => onInspect(review)}><Icon name="chat" />批注</button>}
        {onRequestReview && <button className="primary" onClick={onRequestReview}>发起评审</button>}</div>
      <div className="project-section-controls">
        <label>状态 <select aria-label="评审状态" value={filter} onChange={event => { setFilter(event.target.value); setNote(''); }}>
          <option value="all">全部</option>{Object.entries(reviewLabel).map(([key, value]) => <option key={key} value={key}>{value}</option>)}</select></label>
        <label>负责人 <select aria-label="负责人" value={author} onChange={event => { setAuthor(event.target.value); setNote(''); }}>
          <option value="">全部</option>{authors.map(name => <option key={name}>{name}</option>)}</select></label>
        {project.role === 'reviewer' && <label><input type="checkbox" checked={mine} onChange={event => { setMine(event.target.checked); setNote(''); }} />待我评审</label>}
        <div className="view-controls edge"><button className="outline-control plain-icon" aria-label="列表" aria-pressed={layout === 'list'} onClick={() => setLayout('list')}><Icon name="list" /></button>
          <button className="outline-control plain-icon" aria-label="网格" aria-pressed={layout === 'grid'} onClick={() => setLayout('grid')}><Icon name="grid" /></button></div>
      </div>
    </header>
    <div className="work-section">
      {status && <p role="alert" className="error">{status}</p>}
      {visible.length === 0 && <p className="empty-note">{rows.length ? '没有匹配的评审。' : versioned ? '暂无评审。可从素材详情选择一个版本送审。' : '暂无评审。可在资源详情中将当前文件送审。'}</p>}
      <div className={`review-items ${layout}`}>
        {layout === 'list' && visible.length > 0 && <div className="review-table-row review-table-head"><span>{versioned ? '资源与版本' : '送审文件'}</span><span>状态</span><span>负责人</span><span>评审人</span></div>}
        {visible.map(row => <button key={row.versionId} className="review-item review-table-row" data-active={row.versionId === review?.versionId}
          onClick={() => { setSelected(row.versionId); setNote(''); onShowDetails(); }} onDoubleClick={() => onInspect(row)}>
          <span className="review-resource"><MediaThumbnail version={row.version} /><span className="truncate"><strong>{row.name}</strong>
            <small>{versioned ? `V${row.version.ordinal}` : row.version.filename}</small></span></span>
          <span><span className="badge" data-review-state={row.state}>{reviewLabel[row.state]}</span></span>
          {layout === 'list' && <><span className="truncate" title={row.version.author}>{row.version.author}</span><span className="truncate" title={row.reviewer}>{row.reviewer}</span></>}
        </button>)}
      </div>
    </div>
    {detailTarget && createPortal(detail, detailTarget)}
  </>;
}

export function Deliveries({ project, assets, focusId, onInspect, onImport, beforeFileAction, readOnly }: {
  project: Project; assets: Asset[]; focusId?: string; onInspect(ref: Reference): void; onImport?: () => void; readOnly?: boolean;
  beforeFileAction?: () => Promise<void>;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [tab, setTab] = useState<'waiting' | 'receipts'>(focusId ? 'receipts' : 'waiting');
  const [rows, setRows] = useState<DeliveryReceipt[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const prefix = `/projects/${project.id}/deliveries`;
  const versioned = projectUsesVersions(project);
  const deliverable = assets.filter(item => versioned ? item.publishedId : item.latest.mime === 'image/png'
    && item.latest.reviewState !== 'pending' && item.latest.reviewState !== 'changes');
  const awaitingConfirmation = versioned ? assets.filter(({ latest }) =>
    latest.state === 'draft' && latest.reviewState === 'approved' && latest.mime === 'image/png') : [];
  useEffect(() => { void api<DeliveryReceipt[]>(prefix).then(setRows).catch(cause => setError(describeError(cause))); }, [prefix]);

  async function work(action: () => Promise<DeliveryReceipt>) {
    setBusy(true); setError('');
    try {
      const receipt = await action();
      setRows(previous => [receipt, ...previous.filter(row => row.id !== receipt.id)]);
      setTab('receipts');
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }

  const checked = deliverable.filter(item => selected.includes(item.id));
  return <>
    <header className="project-section-toolbar delivery-toolbar">
      <div className="project-section-heading"><h2>交付</h2>
        {project.role === 'owner' && !readOnly && tab === 'waiting' && <button className="primary edge" disabled={busy || !checked.length}
          onClick={() => void work(async () => {
            await beforeFileAction?.();
            return api(prefix, json('POST', { id: operationId(), references: checked.map(item =>
              ({ assetId: item.id, versionId: versioned ? item.publishedId : item.latest.id })) }));
          })}>生成交付包</button>}</div>
      <div className="project-section-controls">
        <button className="plain" aria-pressed={tab === 'waiting'} onClick={() => setTab('waiting')}>待交付</button>
        <button className="plain" aria-pressed={tab === 'receipts'} onClick={() => setTab('receipts')}>{versioned ? '提交方案' : '交付记录'}</button>
        {onImport && <button className="outline-control edge" onClick={onImport}><Icon name="upload" />导入交付 ZIP</button>}
      </div>
    </header>
    <section className="work-section delivery-content" key={tab}>
      {error && <p role="alert" className="error">{error}</p>}
      {tab === 'waiting' ? <>
        <div className="delivery-context"><strong>Godot · {project.name}</strong><small className="edge">res://assets/gamesparker/</small></div>
        <p className="muted">{versioned ? '选择已入库的图片，生成固定版本、文件哈希与工程路径的交付包。' : '选择要交付的 PNG 文件。交付包会记录文件哈希和工程路径。'}</p>
        {deliverable.length === 0 && awaitingConfirmation.length === 0 && <p className="empty-note">{versioned ? '从资源详情确认提交 PNG 后，即可在这里交付。' : '当前没有可交付的 PNG 文件。'}</p>}
        <div className="delivery-list">
          {awaitingConfirmation.map(item => <div className="delivery-pending" key={item.latest.id}>
            <span className="truncate" title={item.name}><strong>{item.name}</strong><small>V{item.latest.ordinal} · 待确认入库</small></span>
            <button className="outline-control" onClick={() => onInspect({ assetId: item.id, versionId: item.latest.id })}>查看资源</button>
          </div>)}
          {deliverable.map(item => <label key={item.id}>
            <input type="checkbox" disabled={readOnly || project.role !== 'owner'} checked={selected.includes(item.id)} onChange={event => setSelected(values => event.target.checked ? [...values, item.id] : values.filter(id => id !== item.id))} />
            <span><strong>{item.name}</strong><small>{versioned ? item.latest.id === item.publishedId ? `V${item.latest.ordinal} · 已入库` : '已入库' : `文件哈希 · ${item.latest.sha256.slice(0, 12)}`}</small></span>
            <code>res://assets/gamesparker/{item.id}/texture.png</code>
          </label>)}
        </div>
      </> : <div className="receipt-list">
        {rows.length === 0 && <p className="empty-note">尚未生成交付包。</p>}
        {rows.map(row => <article key={row.id} data-active={row.id === focusId}
      ref={node => { if (node && row.id === focusId) node.scrollIntoView({ block: 'nearest' }); }}>
      <header className="row"><strong>{row.manifest.assets.length} 项素材</strong><span className="muted">{new Date(row.createdAt).toLocaleString('zh-CN')}</span></header>
      <ul>{row.manifest.assets.map(item => <li key={item.assetId}>{item.name} {versioned && `V${item.ordinal}`} <small title={item.sha256}>{item.sha256.slice(0, 12)}</small></li>)}</ul>
      <div className="row"><a className="button" href={`/api${prefix}/${row.id}/zip`}>下载 ZIP</a>
        {row.engineCheck ? <span className="success" role="status">Godot 已加载 {row.engineCheck.count} 张 PNG</span>
          : project.role === 'owner' && !readOnly && <button disabled={busy} onClick={() => void work(() => api(`${prefix}/${row.id}/verify`, json('POST', {})))}>验证 Godot 导入</button>}
      </div>
      {row.engineCheck && <details className="disclosure"><summary>查看导入记录</summary><pre>{row.engineCheck.output}</pre></details>}
    </article>)}</div>}
    </section>
  </>;
}
