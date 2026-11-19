import { useEffect, useState } from 'react';
import type { Capabilities, Capability, Runner, Setup } from '../shared/contracts.ts';
import { api, describeError } from './api.ts';
import { Brand } from './brand.tsx';

export function Connection({ name, status }: { name: string; status?: Capability }) {
  return <div className="connection-status">
    <i data-ready={status?.available} aria-hidden="true" />
    <span><strong>{name}</strong><small>{status ? [status.model, status.detail].filter(Boolean).join(' · ') : '正在检测配置'}</small></span>
  </div>;
}

interface SetupProps {
  setup: Setup;
  canCreate: boolean;
  save(setup: Setup): Promise<void>;
  finish(setup: Setup, choice: 'sample' | 'blank' | 'skip', name?: string): Promise<void>;
}

export function FirstRun({ setup, canCreate, save, finish }: SetupProps) {
  const [caps, setCaps] = useState<Capabilities>();
  const [runner, setRunner] = useState<Runner>(setup.runner);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [makingBlank, setMakingBlank] = useState(false);
  async function check() {
    setCaps(undefined);
    try { setCaps(await api<Capabilities>('/capabilities')); }
    catch (cause) { setError(describeError(cause)); }
  }
  useEffect(() => { if (setup.step === 'connect') void check(); }, [setup.step]);

  async function action(work: () => Promise<void>) {
    setBusy(true); setError('');
    try { await work(); }
    catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }

  const next = (step: Setup['step']) => action(() => save({ ...setup, status: 'pending', runner, step }));
  const open = (choice: 'sample' | 'blank' | 'skip') => action(() => finish({ ...setup, runner, step: 'start', status: choice === 'skip' ? 'skipped' : 'completed' }, choice, name.trim()));
  return <main className="setup-shell">
    <header className="setup-header"><Brand name /><span>DGX 工作区</span></header>
    <div className="setup-card">
      <section className="setup-content" key={setup.step}>
        {setup.step === 'welcome' && <>
          <h1>开始使用 GameSparker</h1>
          <p>在一个工作区管理游戏素材、处理图像，并把确认的版本交给 Godot。</p>
          <div className="setup-actions"><button className="primary" disabled={busy} onClick={() => void next('connect')}>开始设置 <span aria-hidden="true">→</span></button></div>
        </>}
        {setup.step === 'connect' && <>
          <h1>选择 Agent</h1>
          <p>检测 deployment_host 已配置的连接。进入工作区后也可以切换。</p>
          <div className="provider-choices" role="group" aria-label="选择 Agent">
            <button aria-pressed={runner === 'pi'} onClick={() => setRunner('pi')}><Connection name="内置 Agent · Pi" status={caps?.pi} /></button>
            <button aria-pressed={runner === 'pi-local'} onClick={() => setRunner('pi-local')}><Connection name="内置 Agent · deployment_host 本机" status={caps?.['pi-local']} /></button>
            <button aria-pressed={runner === 'codex'} disabled={caps?.codex.available === false} onClick={() => setRunner('codex')}><Connection name="Codex CLI · ACP" status={caps?.codex} /></button>
          </div>
          <Connection name="导入图片时匹配标签" status={caps?.vision} />
          <div className="setup-actions">
            <button className="primary" disabled={busy} onClick={() => void next('start')}>继续 <span aria-hidden="true">→</span></button>
            <button disabled={busy} onClick={() => void check()}>重新检测</button>
            <button disabled={busy} onClick={() => void next('welcome')}>返回</button>
          </div>
        </>}
        {setup.step === 'start' && <>
          <h1>选择起点</h1>
          <p>可以先用 Tiny Swords 示例熟悉素材引用、批注和 Godot 交付。</p>
          {canCreate && <div className="start-choices">
            <button className="primary" disabled={busy} onClick={() => void open('sample')}>打开示例工程</button>
            <button disabled={busy} onClick={() => setMakingBlank(!makingBlank)}>新建空白工程</button>
          </div>}
          {makingBlank && <form className="inline-form" onSubmit={event => { event.preventDefault(); void open('blank'); }}>
            <input aria-label="项目名称" placeholder="项目名称" value={name} onChange={event => setName(event.target.value)} maxLength={80} required />
            <button className="primary" disabled={busy || !name.trim()}>创建</button>
          </form>}
          <div className="setup-actions">
            <button disabled={busy} onClick={() => void next('connect')}>返回</button>
            <button disabled={busy} onClick={() => void open('skip')}>先进入工作区</button>
          </div>
        </>}
        {error && <p role="alert" className="error">{error}</p>}
      </section>
      <aside className="setup-art" aria-hidden="true">
        <div className="asset-illustration"><div /><div /><div /><Brand /></div>
      </aside>
    </div>
    <nav className="setup-steps" aria-label="首次设置进度">
      {(['welcome', 'connect', 'start'] as const).map((step, index) =>
        <button key={step} aria-current={step === setup.step ? 'step' : undefined} onClick={() => void next(step)} disabled={busy}>
          {['开始', '连接 Agent', '选择工程'][index]}
        </button>)}
    </nav>
  </main>;
}
