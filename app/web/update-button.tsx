import { useEffect, useState } from 'react';
import type { DesktopUpdate, DesktopUpdateState } from './desktop.ts';
import { uiText, useLanguage } from './language.ts';
import { Icon } from './workspace-chrome.tsx';
import './update-button.css';

export function UpdateButton({ bridge }: { bridge: DesktopUpdate }) {
  const [state, setState] = useState<DesktopUpdateState>();
  const [pending, setPending] = useState(false);
  useLanguage();

  useEffect(() => {
    let active = true, changed = false;
    const unsubscribe = bridge.subscribe(next => { changed = true; setState(next); });
    void bridge.state().then(next => { if (active && !changed) setState(next); }).catch(() => {});
    return () => { active = false; unsubscribe(); };
  }, [bridge]);

  const phase = state?.phase;
  const version = state?.version;
  const available = phase === 'available';
  const failed = phase === 'error';
  const downloading = phase === 'downloading';
  const installing = phase === 'installing';
  const progress = state?.progress;
  const percent = downloading && typeof progress === 'number' && Number.isFinite(progress)
    ? Math.round(Math.max(0, Math.min(100, progress))) : undefined;
  const label = available
    ? version ? uiText('下载并安装 v{0}', version) : uiText('下载并安装更新')
    : failed ? uiText('重试更新')
    : downloading ? percent === undefined ? uiText('正在下载更新…') : uiText('正在下载更新（{0}%）', percent)
    : installing ? uiText('正在安装更新…') : '';

  async function update() {
    if (pending) return;
    setPending(true);
    try {
      await (available || version ? bridge.install() : bridge.check());
    } catch {
      setState({ phase: 'error', version, error: '无法启动更新，请重试。' });
    } finally {
      setPending(false);
    }
  }

  const message = failed && state?.error ? uiText(state.error) : label;
  return <>
    {label && <div className="rail-update" data-phase={phase}>
      {downloading || installing
        ? <div className="rail-update-indicator" title={label}
          role={downloading ? 'progressbar' : undefined} aria-label={downloading ? uiText('正在下载更新…') : undefined}
          aria-valuenow={percent} aria-hidden={installing || undefined}>
          {percent === undefined ? <Icon name={installing ? 'refresh' : 'download'} /> : <>
            <progress aria-hidden="true" max={100} value={percent} />
            <span>{percent}%</span>
          </>}
        </div>
        : <button className="rail-update-indicator" type="button" aria-label={label}
          title={failed ? message + ' · ' + label : label} disabled={pending} onClick={() => void update()}>
          <Icon name={failed ? 'refresh' : 'download'} />
        </button>}
    </div>}
    <span className="rail-update-announcement" role="status">{downloading ? uiText('正在下载更新…') : message}</span>
  </>;
}
