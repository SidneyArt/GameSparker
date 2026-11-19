import { useEffect, useRef, useState } from 'react';
import type { Asset, Comment, Gallery, ImportedPackage, PackagePlan, Project, Reference, Region, Runner, Version } from '../shared/contracts.ts';
import { api, describeError, fileSize, json, operationId } from './api.ts';
import { AgentPanel } from './agent-panel.tsx';
import type { ComposerReference, ComposerSuggestion } from './agent-panel.tsx';
import { Preview } from './preview.tsx';
import { Deliveries, Reviews } from './project-panels.tsx';
import { Brand } from './brand.tsx';

interface Props {
  project: Project;
  projects: Project[];
  runner: Runner;
  choose(id: string): void;
  create(): void;
  help(): void;
  canCreate: boolean;
}

const empty: Gallery = { assets: [], tags: [], folders: [], quota: { limit: 1, used: 0 } };
const tagStatus = { queued: '等待匹配标签', running: '正在识别图片', matched: '已匹配项目标签', empty: '没有匹配的标签', failed: '标签匹配失败', superseded: '已保留手动标签' };
const spritePrompt = '用引用素材制作一张 128 × 128 的透明 PNG 道具图标，保留像素边缘，检查实际尺寸和透明区域。';
const versionLabel = (item: Version) => `V${item.ordinal}`;

export function Workspace({ project, projects, runner, choose, create, help, canCreate }: Props) {
  const [gallery, setGallery] = useState<Gallery>(empty);
  const [view, setView] = useState<'assets' | 'reviews' | 'delivery'>('assets');
  const [reviewFocus, setReviewFocus] = useState<string>();
  const [deliveryFocus, setDeliveryFocus] = useState<string>();
  const [layout, setLayout] = useState<'grid' | 'list'>('grid');
  const [folder, setFolder] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [format, setFormat] = useState('');
  const [filterTags, setFilterTags] = useState<string[]>([]);
  const [selection, select] = useState<Reference>();
  const [versions, setVersions] = useState<Version[]>([]);
  const [comments, setComments] = useState<Comment[]>([]);
  const [palette, setPalette] = useState<string[]>([]);
  const [large, setLarge] = useState(false);
  const [compare, setCompare] = useState<Version | null>(null);
  const [tab, setTab] = useState<'info' | 'comments' | 'versions'>('info');
  const [highlight, setHighlight] = useState<string | null>(null);
  const [region, setRegion] = useState<Region | null>(null);
  const [feedback, setFeedback] = useState('');
  const [refs, setRefs] = useState<ComposerReference[]>([]);
  const [suggestion, suggest] = useState<ComposerSuggestion>();
  const [collapseAgent, toggleAgent] = useState(false);
  const [collapseDetail, toggleDetail] = useState(false);
  const [pane, setPane] = useState<'projects' | 'tags' | 'folder' | 'member' | 'review' | null>(null);
  const [packageImport, setPackageImport] = useState<{ file: File; plan: PackagePlan; operation: string }>();
  const [formText, setFormText] = useState('');
  const [formAux, setFormAux] = useState('');
  const [members, setMembers] = useState<{ login: string; role: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [tour, setTour] = useState(project.tutorial && !localStorage.getItem(`gamesparker-tour:${project.id}`) ? 1 : 0);
  const uploadInput = useRef<HTMLInputElement>(null);
  const packageInput = useRef<HTMLInputElement>(null);
  const versionInput = useRef<HTMLInputElement>(null);
  const reviewRow = useRef<HTMLDivElement>(null);
  const prefix = `/projects/${project.id}`;
  const asset = gallery.assets.find(item => item.id === selection?.assetId);
  const version = asset?.latest.id === selection?.versionId ? asset?.latest : versions.find(item => item.id === selection?.versionId);
  const assetPath = asset && `${prefix}/assets/${asset.id}`;
  const versionPath = version && `${assetPath}/versions/${version.id}`;
  const editable = project.role === 'owner';
  const waiting = gallery.assets.some(item => item.tagStatus === 'queued' || item.tagStatus === 'running');

  async function refresh() { const next = await api<Gallery>(prefix + '/gallery'); setGallery(next); return next; }
  useEffect(() => { void refresh().catch(cause => setError(describeError(cause))); }, [prefix]);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void refresh().catch(cause => setError(describeError(cause))), 1200);
    return () => clearInterval(timer);
  }, [prefix, waiting]);
  useEffect(() => {
    if (!selection) { setVersions([]); return; }
    const controller = new AbortController();
    void api<Version[]>(`${prefix}/assets/${selection.assetId}/versions`, { signal: controller.signal }).then(setVersions)
      .catch(cause => { if (!controller.signal.aborted) setError(describeError(cause)); });
    return () => controller.abort();
  }, [prefix, selection?.assetId, selection?.versionId]);
  useEffect(() => {
    setComments([]); setPalette([]); setFeedback(''); setRegion(null); setHighlight(null); setCompare(null);
    if (!selection) return;
    const controller = new AbortController();
    const url = `${prefix}/assets/${selection.assetId}/versions/${selection.versionId}`;
    void api<Comment[]>(url + '/comments', { signal: controller.signal }).then(rows => {
      setComments(rows); setRefs(items => items.map(item => item.versionId === selection.versionId ? { ...item, count: rows.length } : item));
    }).catch(cause => { if (!controller.signal.aborted) setError(describeError(cause)); });
    void api<string[]>(url + '/palette', { signal: controller.signal }).then(setPalette).catch(() => {});
    return () => controller.abort();
  }, [prefix, selection?.assetId, selection?.versionId]);

  function open(ref: Reference, preview = true, details: typeof tab = 'info') {
    setView('assets'); setLarge(preview); setTab(details); toggleDetail(false); select(ref);
  }
  function pick(item: Asset, preview = false) { open({ assetId: item.id, versionId: item.latest.id }, preview); }
  function attach(ref: ComposerReference) {
    toggleAgent(false);
    setRefs(old => old.some(item => item.versionId === ref.versionId) || old.length >= 6 ? old : [...old, ref]);
  }
  async function attachRef(ref: Reference) {
    const item = gallery.assets.find(entry => entry.id === ref.assetId);
    if (!item) return;
    const source = `/projects/${project.id}/assets/${ref.assetId}/versions`;
    const [rows, notes] = await Promise.all([api<Version[]>(source), api<Comment[]>(`${source}/${ref.versionId}/comments`)]);
    const selectedVersion = rows.find(entry => entry.id === ref.versionId);
    if (selectedVersion) attach({ ...ref, name: item.name, ordinal: selectedVersion.ordinal, preview: selectedVersion.fileUrl, count: notes.length });
  }
  const selected = asset && version && selection ? { ...selection, name: asset.name, ordinal: version.ordinal, preview: version.fileUrl, count: comments.length } : null;

  async function perform(work: () => Promise<void>) {
    setError(''); setNotice(''); setBusy(true);
    try { await work(); } catch (cause) { setError(describeError(cause)); } finally { setBusy(false); }
  }

  async function importImages(files: File[], updated?: Reference) {
    if (!files.length || !editable || busy) return;
    const selectedFolder = asset?.folder ?? folder ?? '';
    await perform(async () => {
      let last: Reference | undefined;
      const failures: string[] = [];
      const list = updated ? files.slice(0, 1) : files;
      let imported = 0, duplicates = 0;
      for (const file of list) {
        const params = new URLSearchParams({ filename: file.name, folder: updated ? selectedFolder : (folder ?? ''), operationId: operationId() });
        if (updated) params.set('baseVersionId', updated.versionId);
        try {
          const result = await api<Reference & { deduplicated: boolean }>(`${updated ? `${prefix}/assets/${updated.assetId}/versions` : `${prefix}/assets`}?${params}`,
            { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' } });
          if (result.deduplicated) duplicates++; else imported++;
          last = result;
        } catch (cause) { failures.push(`${file.name} · ${describeError(cause)}`); }
      }
      await refresh();
      if (last) open(last, Boolean(updated));
      if (imported || duplicates) setNotice([imported ? `已保存 ${imported} 项草稿` : '', duplicates ? `复用 ${duplicates} 项已有素材` : ''].filter(Boolean).join(' · '));
      if (failures.length) setError(failures.join('\n'));
    });
  }

  async function inspectPackage(file: File, target = folder ?? 'imports') {
    if (!editable || busy) return;
    await perform(async () => {
      const params = new URLSearchParams({ folder: target });
      const plan = await api<PackagePlan>(prefix + '/import-package/check?' + params, {
        method: 'POST', body: file, headers: { 'Content-Type': 'application/zip' },
      });
      setPackageImport({ file, plan, operation: operationId() });
    });
  }

  async function confirmPackage() {
    if (!packageImport || busy) return;
    const { file, plan, operation } = packageImport;
    await perform(async () => {
      const params = new URLSearchParams({ folder: plan.folder, confirmation: plan.confirmation, operationId: operation });
      const receipt = await api<ImportedPackage>(prefix + '/import-package?' + params, {
        method: 'POST', body: file, headers: { 'Content-Type': 'application/zip' },
      });
      await refresh();
      setPackageImport(undefined);
      changeFolder(plan.folder);
      open(receipt.drafts[0], false, 'versions');
      setNotice('已导入 ' + receipt.drafts.length + ' 项草稿');
    });
  }

  function changeFolder(next: string | null) { setFolder(next); setLarge(false); select(undefined); }
  function newDialog(next: typeof pane) { setFormText(''); setFormAux(''); setPane(next); }
  function navigate(next: typeof view) { setView(next); setLarge(false); }
  function showReview(versionId: string) { setReviewFocus(versionId); navigate('reviews'); }
  function showDelivery(id: string) {
    setDeliveryFocus(id); navigate('delivery');
    void refresh().catch(cause => setError(describeError(cause)));
  }
  async function saveDialog() {
    await perform(async () => {
      if (pane === 'folder') await api(prefix + '/folders', json('POST', { folder: [folder, formText.trim()].filter(Boolean).join('/') }));
      if (pane === 'tags') await api(prefix + '/tags', json('POST', { name: formText, group: formAux || '用途' }));
      if (pane === 'member') await api(prefix + '/members', json('POST', { login: formText }));
      if (pane === 'review' && versionPath) await api(versionPath + '/review', json('POST', { action: 'pending', note: formText, reviewer: formAux }));
      setPane(null); await refresh();
      if (pane === 'review' && version) showReview(version.id);
    });
  }
  function openReview() {
    void api<typeof members>(prefix + '/members').then(rows => { setMembers(rows.filter(member => member.role === 'reviewer')); newDialog('review'); })
      .catch(cause => setError(describeError(cause)));
  }
  function locate(id: string) { setTab('comments'); toggleDetail(false); setHighlight(id); setTimeout(() => reviewRow.current?.scrollIntoView({ block: 'nearest' }), 0); }
  async function saveComment() {
    if (!versionPath || !feedback.trim()) return;
    const url = versionPath;
    await perform(async () => {
      const note = await api<Comment>(url + '/comments', json('POST', { text: feedback, region }));
      setComments(rows => [...rows, note]);
      setRefs(items => items.map(ref => ref.versionId === version?.id ? { ...ref, count: ref.count + 1 } : ref));
      setFeedback(''); setRegion(null);
    });
  }

  const searching = Boolean(query.trim() || format || filterTags.length);
  const canConfirm = editable && version?.id === asset?.latest.id && version?.state === 'draft'
    && version.reviewState !== 'pending' && version.reviewState !== 'changes';
  const term = query.trim().toLowerCase();
  const visible = gallery.assets.filter(item => {
    const inFolder = folder === null || (searching ? item.folder === folder || item.folder.startsWith(`${folder}/`) : item.folder === folder);
    return inFolder && (!format || item.latest.mime === format) && filterTags.every(id => item.tags.some(tag => tag.id === id)) &&
      (!term || [item.name, item.latest.filename, item.description, ...item.tags.map(tag => tag.name)].some(value => value.toLowerCase().includes(term)));
  });
  const childFolders = folder === null || searching ? [] : gallery.folders.filter(item => item.split('/').slice(0, -1).join('/') === folder);

  return <div className={`workspace ${collapseAgent ? 'agent-closed' : ''} ${collapseDetail ? 'detail-closed' : ''}`}>
    <header className="topbar">
      <button className="logo-button" aria-label={collapseAgent ? '展开 Agent' : '收起 Agent'} onClick={() => toggleAgent(!collapseAgent)}><Brand /></button>
      <button className="project-switch" onClick={() => newDialog('projects')}>{project.name} <span aria-hidden="true">⌄</span></button>
      <nav aria-label="工作区"><button data-active={view === 'assets'} onClick={() => navigate('assets')}>资产</button><button data-active={view === 'reviews'} onClick={() => navigate('reviews')}>评审</button><button data-active={view === 'delivery'} onClick={() => navigate('delivery')}>交付</button></nav>
      <input type="search" className="global-search" aria-label="搜索资源" placeholder="搜索素材、文件名、标签…" value={query} onChange={event => { setQuery(event.target.value); navigate('assets'); }} />
      <button className="icon-button" aria-label="显示或收起详情" onClick={() => toggleDetail(!collapseDetail)}>▣</button>
    </header>
    <AgentPanel project={project} defaultRunner={runner} references={refs} selected={selected} onReference={attach}
      onRemove={id => setRefs(items => items.filter(item => item.versionId !== id))} onInspect={ref => open(ref, true, 'comments')}
      onSaved={ref => { void refresh().then(() => open(ref, true, 'versions')); }} folder={folder ?? ''} suggestion={suggestion}
      onDropReference={ref => void attachRef(ref).catch(cause => setError(describeError(cause)))} />
    {view === 'assets' && !large && <aside className="directory" aria-label="资产库目录">
      {editable && <div className="asset-actions">
        <button className="primary" disabled={busy} onClick={() => uploadInput.current?.click()}>↑　导入素材</button>
        <button disabled={busy} onClick={() => { toggleAgent(false); suggest({ id: operationId(), templateMode: 'generate' }); }}>从模板创作</button>
        <button disabled={busy} onClick={() => packageInput.current?.click()}>导入交付 ZIP</button>
      </div>}
      <button data-active={folder === null} onClick={() => changeFolder(null)}>全部资源 <small>{gallery.assets.length}</small></button>
      <header className="pane-heading"><strong>目录</strong>{editable && <button aria-label="新建文件夹" onClick={() => newDialog('folder')}>＋</button>}</header>
      <button data-active={folder === ''} onClick={() => changeFolder('')}>▱　项目根目录</button>
      {gallery.folders.map(path => <button key={path} data-active={path === folder} onClick={() => changeFolder(path)} style={{ paddingLeft: 10 + (path.split('/').length - 1) * 12 }} title={path}>▱　{path.split('/').at(-1)}</button>)}
      <header className="pane-heading"><strong>标签</strong>{editable && <button aria-label="新建标签" onClick={() => newDialog('tags')}>＋</button>}</header>
      <div className="tag-list">{gallery.tags.map(tag => <button key={tag.id} aria-pressed={filterTags.includes(tag.id)} onClick={() => setFilterTags(ids => ids.includes(tag.id) ? ids.filter(id => id !== tag.id) : [...ids, tag.id])}>{tag.name}</button>)}</div>
    </aside>}
    <main className={`workspace-main ${view !== 'assets' || large ? 'wide' : ''}`} aria-label="资产工作区" onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
      onDrop={event => { if (event.dataTransfer.files.length) { event.preventDefault(); void importImages(Array.from(event.dataTransfer.files)); } }}>
      {error && !packageImport && <p className="main-alert error" role="alert">{error} <button aria-label="关闭提示" onClick={() => setError('')}>×</button></p>}
      {notice && <p className="main-alert" role="status">{notice} <button aria-label="关闭提示" onClick={() => setNotice('')}>×</button></p>}
      {tour > 0 && <div className="tour" role="region" aria-label="示例工程引导">
        <strong>{['预览一张素材', '交给 Agent', '检查 Godot 交付'][tour - 1]}</strong>
        <span>{['打开购物车图标，查看源文件与版本。', '将图标固定到会话，试做透明道具。', '已入库的素材可以生成 ZIP，并在 deployment_host 检查导入。'][tour - 1]}</span>
        <button onClick={() => {
          const sample = gallery.assets.find(item => item.latest.filename === 'regular_07.png');
          if (tour === 1 && sample) pick(sample, true);
          if (tour === 2 && sample) { void attachRef({ assetId: sample.id, versionId: sample.latest.id }); suggest({ id: operationId(), text: spritePrompt }); }
          if (tour === 3) { navigate('delivery'); localStorage.setItem(`gamesparker-tour:${project.id}`, 'done'); setTour(0); }
          else setTour(tour + 1);
        }}>{['打开素材', '引用示例', '打开交付'][tour - 1]}</button>
        <button aria-label="结束引导" onClick={() => { localStorage.setItem(`gamesparker-tour:${project.id}`, 'done'); setTour(0); }}>×</button>
      </div>}
      {view === 'reviews' ? <Reviews project={project} focusId={reviewFocus} onInspect={ref => open(ref, true, 'comments')} onDelivery={showDelivery} />
        : view === 'delivery' ? <Deliveries project={project} assets={gallery.assets} focusId={deliveryFocus} /> : large && asset && version ? <>
        <header className="gallery-heading"><button onClick={() => { setLarge(false); setCompare(null); }}>← 返回资产库</button><strong>{asset.name}</strong><span className="badge">{versionLabel(version)}</span></header>
        <Preview version={version} comments={comments} highlighted={highlight} highlight={setHighlight} locate={locate} region={region}
          onRegion={next => { setRegion(next); setTab('comments'); toggleDetail(false); }} comparing={compare} onCompare={setCompare} />
      </> : <>
        <header className="gallery-heading"><h2>{folder === null ? '全部资源' : folder || '项目根目录'}</h2><span className="badge">{visible.length}</span>
          <select className="edge" aria-label="文件格式" value={format} onChange={event => setFormat(event.target.value)}><option value="">所有格式</option><option value="image/png">PNG</option><option value="image/jpeg">JPEG</option><option value="image/webp">WebP</option></select>
          <button onClick={() => setLayout(layout === 'grid' ? 'list' : 'grid')}>{layout === 'grid' ? '列表' : '网格'}</button>
        </header>
        {filterTags.length > 0 && <div className="selected-filters">{gallery.tags.filter(tag => filterTags.includes(tag.id)).map(tag => <button key={tag.id} onClick={() => setFilterTags(items => items.filter(id => id !== tag.id))}>{tag.name} ×</button>)}</div>}
        <div className={`asset-gallery ${layout}`}>{childFolders.map(path => <button className="folder-card" key={path} onDoubleClick={() => changeFolder(path)} onKeyDown={event => { if (event.key === 'Enter') changeFolder(path); }}>▱　{path.split('/').at(-1)}</button>)}
          {visible.map(item => <button className="asset-card" key={item.id} data-asset={item.id} data-active={selection?.assetId === item.id} draggable
            onDragStart={event => event.dataTransfer.setData('application/x-gamesparker-ref', JSON.stringify({ assetId: item.id, versionId: item.latest.id }))}
            onClick={() => pick(item)} onDoubleClick={() => pick(item, true)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); pick(item, true); } }}>
            <span className="thumbnail checker"><img src={item.latest.fileUrl} alt="" loading="lazy" /><small>{item.latest.mime.split('/')[1].toUpperCase()}</small></span>
            <span className="asset-card-title"><strong>{item.name}</strong><small>{versionLabel(item.latest)} · {item.latest.width} × {item.latest.height}</small></span>
          </button>)}
        </div>
        {!visible.length && !childFolders.length && <p className="empty-note">{searching ? '没有找到匹配的素材。' : '将 PNG、JPEG 或 WebP 拖到这里，或点击导入素材。'}</p>}
      </>}
    </main>
    {view === 'assets' && <aside className="inspector" aria-label="资源详情">
      <header className="pane-heading"><strong>资源详情</strong></header>
      {!asset || !version ? <p className="empty-note">选中素材查看详情。</p> : <>
        <nav className="detail-tabs" aria-label="资源详情页签">{(['info', 'comments', 'versions'] as const).map((item, index) => <button key={item} data-active={tab === item} onClick={() => setTab(item)}>{['信息', '批注', '版本'][index]}{item === 'comments' && comments.length > 0 && ` ${comments.length}`}</button>)}</nav>
        <div className="detail-scroll">
          {tab === 'info' && <>
            {!large && <button className="detail-preview checker" aria-label="打开大图预览" onClick={() => setLarge(true)}><img src={version.fileUrl} alt={asset.name} /></button>}
            {palette.length > 0 && <div className="palette" aria-label="素材主色">{palette.map(color => <span key={color} style={{ background: color }} title={color} />)}</div>}
            <h3>{asset.name}</h3>
            <p className="muted">{versionLabel(version)} · {version.width} × {version.height} · {fileSize(version.bytes)} · {version.state === 'draft' ? '草稿' : '已入库'}</p>
            <div className="tag-list">{asset.tags.map(tag => <button key={tag.id} onClick={() => { setLarge(false); setFilterTags(ids => [...new Set([...ids, tag.id])]); }}>{tag.name}</button>)}</div>
            {editable && <details><summary>编辑标签</summary><div className="tag-picks">{gallery.tags.map(tag => <label key={tag.id}><input type="checkbox" checked={asset.tags.some(item => item.id === tag.id)} onChange={event => void perform(async () => {
              const ids = asset.tags.map(item => item.id); await api(assetPath! + '/tags', json('PUT', { tags: event.target.checked ? [...ids, tag.id] : ids.filter(id => id !== tag.id) })); await refresh();
            })} /> {tag.name}</label>)}</div></details>}
            {asset.tagStatus && <p className="muted" role="status">{tagStatus[asset.tagStatus]}{asset.tagError ? ` · ${asset.tagError}` : ''}</p>}
            {asset.tagStatus === 'failed' && editable && <button onClick={() => void perform(async () => { await api(assetPath! + '/match-tags', json('POST', {})); await refresh(); })}>重新匹配标签</button>}
            <textarea aria-label="资源描述" key={asset.id} defaultValue={asset.description} placeholder="添加描述" disabled={!editable} onBlur={event => {
              const description = event.target.value;
              if (description !== asset.description) void perform(async () => { await api(assetPath!, json('PATCH', { description })); await refresh(); });
            }} />
            <dl className="file-facts"><dt>源文件</dt><dd>{version.filename}</dd><dt>目录</dt><dd>{asset.folder || '项目根目录'}</dd><dt>SHA-256</dt><dd title={version.sha256}><code>{version.sha256.slice(0, 12)}</code></dd></dl>
            <a className="button" href={`${version.fileUrl}?download=1`}>下载原图</a>
          </>}
          {tab === 'comments' && <>
            <h3>{asset.name}</h3><p className="muted">{versionLabel(version)} · {comments.length} 条批注</p>
            {comments.map(comment => <div key={comment.id} ref={highlight === comment.id ? reviewRow : undefined} className="comment" data-active={highlight === comment.id}
              onPointerEnter={() => comment.region && setHighlight(comment.id)} onPointerLeave={() => setHighlight(null)}>
              <header>{comment.number && <b>{comment.number}</b>}<strong>{comment.author}</strong><small>{comment.resolved ? '已解决' : '待处理'}</small></header><p className="preserve">{comment.text}</p>
              <div className="row">{comment.region && <button onClick={() => { setLarge(true); locate(comment.id); }}>查看标记</button>}
                <button onClick={() => void perform(async () => { await api(`${versionPath}/comments/${comment.id}`, json('PATCH', { resolved: !comment.resolved })); setComments(rows => rows.map(row => row.id === comment.id ? { ...row, resolved: !row.resolved } : row)); })}>{comment.resolved ? '重新打开' : '标记已解决'}</button></div>
            </div>)}
            <label className="field">{region ? '填写区域意见' : '新增批注'}<textarea aria-label={region ? '区域意见' : '新增批注'} value={feedback} onChange={event => setFeedback(event.target.value)} maxLength={4000} /></label>
            <div className="row"><button className="primary" disabled={!feedback.trim() || busy} onClick={() => void saveComment()}>{region ? '保存标记与意见' : '发送批注'}</button>{region && <button onClick={() => setRegion(null)}>取消框选</button>}</div>
          </>}
          {tab === 'versions' && <>
            <h3>{asset.name}</h3>
            {version.source && <p className="muted" title={version.source.versionId}>来自交付包 · 源版本 {version.source.versionId.slice(0, 8)}</p>}
            {editable && <button disabled={busy} onClick={() => versionInput.current?.click()}>导入更新草稿</button>}
            <div className="version-list">{versions.map(item => <div key={item.id} className="version-item" data-active={version.id === item.id}>
              <button onClick={() => open({ assetId: asset.id, versionId: item.id }, true, 'versions')}><img src={item.fileUrl} alt="" /><span>{versionLabel(item)} <small>{item.id === asset.publishedId ? '库内当前版' : item.state === 'draft' ? '草稿' : '历史版'}</small></span></button>
              {item.note && <p>{item.note}</p>}{item.id !== version.id && <div className="row"><button onClick={() => { setLarge(true); setCompare(item); }}>与当前选中对比</button>
                {editable && <button onClick={() => void perform(async () => { const ref = await api<Reference>(`${assetPath}/versions/${item.id}/restore`, json('POST', { operationId: operationId(), baseVersionId: asset.latest.id })); await refresh(); open(ref, true, 'versions'); })}>恢复为草稿</button>}</div>}
            </div>)}</div>
          </>}
        </div>
        <footer className="detail-actions">
          {selected && <button onClick={() => attach(selected)}>引用给 Agent</button>}
          {version.reviewState ? <button onClick={() => showReview(version.id)}>查看评审</button>
            : canConfirm && <button onClick={openReview}>送审</button>}
          {canConfirm && <button className="primary" disabled={busy} onClick={() => void perform(async () => {
            await api(versionPath! + '/publish', json('POST', {})); await refresh(); setVersions(await api<Version[]>(assetPath! + '/versions')); setNotice('已确认提交资源库。');
          })}>确认提交资源库</button>}
          {editable && <button onClick={() => {
            if (!selected) return;
            setRefs([selected]); toggleAgent(false);
            suggest({ id: operationId(), templateMode: 'edit' });
          }}>像素道具模板</button>}
        </footer>
      </>}
    </aside>}
    <footer className="statusbar"><span>deployment_host · 私有工作区</span><span className="edge">{fileSize(gallery.quota.used)} / {fileSize(gallery.quota.limit)}</span><button onClick={help}>首次设置与帮助</button></footer>
    <input ref={uploadInput} type="file" accept="image/png,image/jpeg,image/webp" hidden multiple onChange={event => { void importImages(Array.from(event.target.files ?? [])); event.target.value = ''; }} />
    <input ref={packageInput} type="file" aria-label="选择交付 ZIP" accept=".zip,application/zip" hidden onChange={event => {
      const file = event.target.files?.[0];
      if (file) void inspectPackage(file);
      event.target.value = '';
    }} />
    <input ref={versionInput} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={event => { if (asset) void importImages(Array.from(event.target.files ?? []), { assetId: asset.id, versionId: asset.latest.id }); event.target.value = ''; }} />
    {packageImport && <div className="modal-backdrop" onClick={event => { if (!busy && event.currentTarget === event.target) setPackageImport(undefined); }}>
      <section className="modal" role="dialog" aria-modal="true" aria-label="预检交付包">
        <header className="section-heading"><h3>预检交付包</h3><button aria-label="关闭" disabled={busy} onClick={() => setPackageImport(undefined)}>×</button></header>
        <p className="muted">目标目录 {packageImport.plan.folder || '项目根目录'}</p>
        <ul className="package-preview">{packageImport.plan.entries.map(entry => <li key={entry.sourceVersionId}>
          <strong>{entry.name}</strong> <small>{entry.width} × {entry.height}</small>
          {entry.sourceName !== entry.name && <small className="package-rename">原名 {entry.sourceName} · 同名已重命名</small>}
        </li>)}</ul>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="row">
          <button className="primary" disabled={busy} onClick={() => void confirmPackage()}>导入为草稿</button>
          <button disabled={busy} onClick={() => void inspectPackage(packageImport.file, packageImport.plan.folder)}>重新检查</button>
        </div>
      </section>
    </div>}
    {pane && <div className="modal-backdrop" onClick={event => { if (event.currentTarget === event.target) setPane(null); }}>
      <section className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <header className="section-heading"><h3 id="modal-title">{{ projects: '项目', tags: '新建标签', folder: '新建文件夹', member: '添加评审人', review: '提交评审' }[pane]}</h3><button aria-label="关闭" onClick={() => setPane(null)}>×</button></header>
        {pane === 'projects' ? <>
          <div className="project-options">{projects.map(item => <button key={item.id} data-active={project.id === item.id} onClick={() => { setPane(null); choose(item.id); }}>{item.name}</button>)}</div>
          {canCreate && <button className="primary" onClick={create}>新建工程</button>}{editable && <button onClick={() => newDialog('member')}>添加评审人</button>}
        </> : <form onSubmit={event => { event.preventDefault(); void saveDialog(); }}>
          <label className="field">{{ tags: '标签名称', folder: '目录名（小写英文）', member: 'Tailscale 登录名', review: '评审说明' }[pane]}<input value={formText} onChange={event => setFormText(event.target.value)} required /></label>
          {pane === 'tags' && <label className="field">分组<input placeholder="用途" value={formAux} onChange={event => setFormAux(event.target.value)} /></label>}
          {pane === 'review' && <label className="field">评审人<select required value={formAux} onChange={event => setFormAux(event.target.value)}><option value="">选择评审人</option>{members.map(item => <option key={item.login}>{item.login}</option>)}</select>
            {members.length === 0 && <button type="button" onClick={() => newDialog('member')}>先添加评审人</button>}
          </label>}
          {error && <p className="error" role="alert">{error}</p>}
          <button className="primary" disabled={busy || (pane === 'review' && !formAux)}>确认</button>
        </form>}
      </section>
    </div>}
  </div>;
}
