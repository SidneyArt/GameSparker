import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { DesktopUpdate, DesktopUpdateState } from './desktop.ts';
import { uiText, useLanguage } from './language.ts';
import { Icon } from './workspace-chrome.tsx';
import './update-button.css';

const NotesMarkdown = lazy(() => import('./agent-markdown.tsx'));

function useDesktopUpdate(bridge?: DesktopUpdate) {
  const [state, setState] = useState<DesktopUpdateState>();
  const revision = useRef(0);
  useLanguage();

  useEffect(() => {
    if (!bridge) return;
    let active = true;
    const before = revision.current;
    const unsubscribe = bridge.subscribe(next => {
      if (!active) return;
      revision.current++;
      setState(next);
    });
    void bridge.state().then(next => { if (active && before === revision.current) setState(next); }).catch(() => {});
    return () => { active = false; unsubscribe(); };
  }, [bridge]);

  async function check() {
    const before = revision.current;
    const next = await bridge?.check();
    if (next && before === revision.current) {
      revision.current++;
      setState(next);
    }
  }

  return { state, setState, check };
}

function updateInstallLabel(version?: string) {
  return version ? uiText('下载并安装 v{0}', version) : uiText('下载并安装更新');
}

function downloadPercent(progress?: number) {
  return typeof progress === 'number' && Number.isFinite(progress) ? Math.round(Math.max(0, Math.min(100, progress))) : undefined;
}

function updateDownloadLabel(percent?: number) {
  return percent === undefined ? uiText('正在下载更新…') : uiText('正在下载更新（{0}%）', percent);
}

export function UpdateButton({ bridge }: { bridge: DesktopUpdate }) {
  const { state, setState, check } = useDesktopUpdate(bridge);
  const [pending, setPending] = useState(false);

  const phase = state?.phase;
  const version = state?.version;
  const available = phase === 'available';
  const failed = phase === 'error';
  const downloading = phase === 'downloading';
  const installing = phase === 'installing';
  const percent = downloading ? downloadPercent(state?.progress) : undefined;
  const label = available
    ? updateInstallLabel(version)
    : failed ? uiText('重试更新')
    : downloading ? updateDownloadLabel(percent)
    : installing ? uiText('正在安装更新…') : '';

  async function update() {
    if (pending) return;
    setPending(true);
    try {
      await (available || version ? bridge.install() : check());
    } catch {
      setState({ phase: 'error', version, error: '无法启动更新，请重试。' });
    } finally {
      setPending(false);
    }
  }

  const message = failed && state?.error ? uiText(state.error) : label;
  return <>
    {label && <div className="rail-update" data-phase={phase}>
      {downloading || installing || (pending && available)
        ? <div className="rail-update-indicator" title={label}
          role={downloading ? 'progressbar' : undefined} aria-label={downloading ? uiText('正在下载更新…') : undefined}
          aria-valuenow={percent} aria-hidden={installing || undefined}
          style={percent === undefined ? undefined : { '--update-progress': percent + '%' } as CSSProperties}>
          <span className="rail-update-ring" data-indeterminate={percent === undefined || undefined} aria-hidden="true" />
        </div>
        : <button className="rail-update-indicator" type="button" aria-label={label}
          title={failed ? message + ' · ' + label : label} disabled={pending} onClick={() => void update()}>
          <Icon name={failed ? 'refresh' : 'download'} />
        </button>}
    </div>}
    <span className="rail-update-announcement" role="status">{downloading ? uiText('正在下载更新…') : message}</span>
  </>;
}

function updateStatusText(state?: DesktopUpdateState) {
  switch (state?.phase) {
    case 'checking': return uiText('正在检查更新…');
    case 'available': return state.version ? uiText('v{0} 可更新。', state.version) : uiText('有可安装的更新。');
    case 'downloading': return updateDownloadLabel(downloadPercent(state.progress));
    case 'installing': return uiText('正在安装更新…');
    case 'disabled': return uiText('此客户端不支持应用内更新。');
    case 'blocked':
    case 'error': return uiText(state.error || '检查更新失败，请稍后重试。');
    default: return uiText(state?.error ?? (state?.checked ? '当前已是最新版本。' : '尚未确认最新版本。'));
  }
}

export function UpdateSettings({ bridge }: { bridge?: DesktopUpdate }) {
  const { state, check } = useDesktopUpdate(bridge);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const phase = bridge ? state?.phase : 'disabled';
  const install = phase === 'available' || phase === 'error' && Boolean(state?.version);
  const locked = pending || phase === 'checking' || phase === 'downloading' || phase === 'installing';

  async function run(action: () => Promise<void>, failure: string) {
    if (pending) return;
    setPending(true);
    setError('');
    try { await action(); }
    catch { setError(failure); }
    finally { setPending(false); }
  }

  return <section className="account-update">
    <h3>{uiText('软件更新')}</h3>
    <p role="status" className={phase === 'error' ? 'error' : 'muted'}>{updateStatusText(bridge ? state : { phase: 'disabled' })}</p>
    {state?.notes && <details className="account-update-notes" key={state.version}>
      <summary>{uiText('更新内容')}</summary>
      <div className="account-update-notes-body">
        <Suspense fallback={<p>{state.notes}</p>}><NotesMarkdown answer={state.notes} /></Suspense>
      </div>
    </details>}
    <div className="account-update-actions">
      <button type="button" disabled={locked || phase === 'disabled'} className={install ? 'primary' : undefined}
        onClick={() => { if (bridge) void run(install ? bridge.install : check, '无法启动更新，请重试。'); }}>
        <Icon name={install ? 'download' : 'refresh'} />
        {phase === 'downloading' || phase === 'installing' ? updateStatusText(state)
          : install ? updateInstallLabel(state?.version) : uiText('检查更新')}
      </button>
      {bridge?.openReleases && phase !== 'disabled' && <button type="button" disabled={pending}
        onClick={() => void run(async () => { await bridge.openReleases?.(); }, '无法打开 GitHub 发布页。')}>
        {uiText('在 GitHub 查看版本')}
      </button>}
    </div>
    {error && <p role="alert" className="error">{uiText(error)}</p>}
  </section>;
}
