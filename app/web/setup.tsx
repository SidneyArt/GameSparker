import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AccountPanel } from './account-menu.tsx';
import { AgentProviderConfiguration } from './agent-settings.tsx';
import type { HostProviders, ProviderRow } from './agent-settings.tsx';
import { AgentProviderLogo } from './agent-provider-logo.tsx';
import { Brand } from './brand.tsx';
import { api, apiList, describeError, json } from './api.ts';
import { saveBuiltinCatalog } from './builtin-model-catalog.tsx';
import type { AccountState, DesktopAccount } from './desktop.ts';
import { uiText } from './language.ts';
import { Icon } from './workspace-chrome.tsx';
import { agentProviderOrder, isAcpRunner, runnerNames } from '../shared/contracts.ts';
import type { AcpCapability, AcpRunner, Capabilities, Runner } from '../shared/contracts.ts';
import type { BuiltinCatalog } from '../shared/builtin-models.ts';
import pixelFarm from './home-art/pixel-farm.webp';
import './setup.css';

type DetectedAgent = Exclude<ProviderRow, 'pi'>;
type SetupStep = 'welcome' | 'account' | 'connect';

interface SetupProps {
  hostId: string; canCreate: boolean; desktopPresentation?: boolean; runner: Runner; account?: DesktopAccount;
  finish(runner: Runner): Promise<void>; skip?(runner: Runner): Promise<void>;
}

export function GuideDialog({ close, finish, skip, ...props }: SetupProps & { close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const panel = dialog.current;
    panel?.showModal();
    panel?.querySelector('h1')?.focus();
  }, []);
  function dismiss() { dialog.current?.close(); close(); }
  return <dialog ref={dialog} className="guide-dialog" aria-label={uiText('新手引导')}
    onCancel={event => { event.preventDefault(); dismiss(); }}>
    <FirstRun {...props} close={dismiss} finish={async runner => { await finish(runner); dismiss(); }}
      skip={skip ? async runner => { await skip(runner); dismiss(); } : undefined} />
  </dialog>;
}

export function FirstRun({ hostId, canCreate, desktopPresentation, runner, account, finish, skip, close, startAtConnection }: SetupProps & {
  close?(): void; startAtConnection?: boolean;
}) {
  const hasAccountStep = Boolean(canCreate && account);
  const [step, setStep] = useState<SetupStep>(canCreate && startAtConnection ? 'connect' : 'welcome');
  const [visitedConnection, setVisitedConnection] = useState(step === 'connect');
  const [accountState, setAccountState] = useState<AccountState>();
  const [selected, setSelected] = useState<ProviderRow>('pi');
  const [scan, setScan] = useState<{ agents: DetectedAgent[]; state: 'scanning' | 'done' | 'failed' }>({ agents: [], state: 'scanning' });
  const [scanRevision, setScanRevision] = useState(0);
  const [providers, setProviders] = useState<HostProviders>();
  const [catalog, setCatalog] = useState<BuiltinCatalog>();
  const [capabilities, setCapabilities] = useState<Capabilities>();
  const [checked, setChecked] = useState<Partial<Record<AcpRunner, AcpCapability>>>({});
  const [loadError, setLoadError] = useState('');
  const [probeFailed, setProbeFailed] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'provider' | 'finish'>();
  const [revision, setRevision] = useState(0);
  const stepTitle = useRef<HTMLHeadingElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const previousStep = useRef(step);
  const connecting = step === 'connect';
  const accountStep = step === 'account';

  const prefix = '/hosts/' + encodeURIComponent(hostId);
  const endpoint = prefix + '/agent-settings';
  const refresh = useCallback(() => {
    setCapabilities(undefined);
    setChecked({});
    setProbeFailed(false);
    setRevision(value => value + 1);
  }, []);

  useEffect(() => {
    if (!canCreate) return;
    const request = new AbortController();
    const signal = request.signal;
    void Promise.all([api<HostProviders>(endpoint + '/providers', { signal }), api<BuiltinCatalog>(endpoint + '/builtin', { signal })])
      .then(([next, builtin]) => {
        if (signal.aborted) return;
        setProviders(next);
        setCatalog(builtin);
        setLoadError('');
      }).catch(cause => { if (!signal.aborted) setLoadError(describeError(cause)); });
    return () => request.abort();
  }, [canCreate, endpoint, revision]);

  useEffect(() => {
    if (!canCreate) return;
    const request = new AbortController();
    void api<Capabilities>(prefix + '/capabilities', { signal: request.signal })
      .then(next => { if (!request.signal.aborted) setCapabilities(next); })
      .catch(() => { if (!request.signal.aborted) setProbeFailed(true); });
    return () => request.abort();
  }, [canCreate, prefix, revision]);

  useEffect(() => {
    if (!visitedConnection) return;
    const request = new AbortController();
    setScan(current => ({ ...current, state: 'scanning' }));
    void apiList<DetectedAgent>(endpoint + '/agents/scan', { signal: request.signal }).then(agents => {
      if (request.signal.aborted) return;
      setScan({ agents, state: 'done' });
      setSelected(current => current === 'pi' || agents.includes(current) ? current : 'pi');
    }).catch(() => {
      if (!request.signal.aborted) setScan(current => ({ ...current, state: 'failed' }));
    });
    return () => request.abort();
  }, [visitedConnection, endpoint, scanRevision]);

  useLayoutEffect(() => {
    if (previousStep.current === step) return;
    previousStep.current = step;
    scroll.current?.scrollTo(0, 0);
    stepTitle.current?.focus({ preventScroll: true });
  }, [step]);

  const choices = agentProviderOrder.filter(id => id === 'pi' || scan.agents.includes(id) && providers && id in providers.enabled);
  const current = choices.includes(selected) ? selected : 'pi';
  const state = isAcpRunner(current) ? checked[current] ?? capabilities?.acp?.[current] : capabilities?.[current];
  const active = current === 'pi' ? catalog?.enabled : providers?.enabled[current];
  const localFallback = current === 'pi' && capabilities?.['pi-local']?.available;
  const readyRunner = state?.available ? current : localFallback ? 'pi-local' : undefined;
  const usable = active && !loadError ? readyRunner : undefined;
  const stopped = active === false;
  const status = usable ? '可用' : stopped ? '已停用' : state || capabilities ? '未就绪' : probeFailed ? '未检测' : '检测中';
  const loaded = Boolean(providers && catalog);
  const enterRunner = canCreate ? usable : runner;
  const finishLabel = close ? (busy === 'finish' ? '正在保存…' : '完成') : (busy === 'finish' ? '正在进入首页…' : '进入首页');
  const Surface = close ? 'div' : 'main';

  async function enable(id: ProviderRow) {
    if (!providers || !catalog || busy) return;
    setBusy('provider');
    setError('');
    try {
      if (id === 'pi') {
        setCatalog(await saveBuiltinCatalog(endpoint, catalog, catalog.providers, true));
        refresh();
      } else if (!providers.enabled[id]) {
        const next = await api<HostProviders>(endpoint + '/providers', json('PUT', { runner: id, enabled: true }));
        if (!next.enabled[id]) throw new Error(uiText('此主机无法启用 {0}。', runnerNames[id]));
        setProviders(next);
        refresh();
      }
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(undefined); }
  }

  async function enter(value: Runner, save = finish) {
    if (busy) return;
    setBusy('finish');
    setError('');
    try { await save(value); }
    catch (cause) { setError(describeError(cause)); setBusy(undefined); }
  }

  return <Surface className="provider-setup">
    <div className="provider-setup-drag-region" aria-hidden="true" />
    <header className="provider-setup-header">
      <div className="provider-setup-brand"><Brand name /><h1 tabIndex={-1}>{uiText('新手引导')}</h1></div>
      {close && <button type="button" className="plain-icon provider-setup-close" onClick={close} aria-label={uiText('关闭新手引导')}>
        <Icon name="close" />
      </button>}
    </header>
    {(canCreate || desktopPresentation) && <ol className="provider-setup-steps" aria-label={uiText('引导进度')}>
      <li aria-current={step === 'welcome' ? 'step' : undefined} data-done={step !== 'welcome' || undefined}>
        <span>{step !== 'welcome' ? <Icon name="check" /> : '1'}</span>{uiText('认识工作区')}
      </li>
      {hasAccountStep && <li aria-current={accountStep ? 'step' : undefined} data-done={connecting || undefined}>
        <span>{connecting ? <Icon name="check" /> : '2'}</span>{uiText('登录账号')}
      </li>}
      <li aria-current={connecting ? 'step' : undefined}><span>{hasAccountStep ? '3' : '2'}</span>{uiText('连接 Agent')}</li>
    </ol>}
    <div className="provider-setup-scroll" ref={scroll}>
      {step === 'welcome' ? <section className="provider-setup-welcome provider-setup-step" key="welcome" aria-labelledby="guide-welcome-title">
        <div className="provider-setup-intro">
          <h2 id="guide-welcome-title" ref={stepTitle} tabIndex={-1}>{uiText(canCreate || desktopPresentation ? '开启第一个游戏工程' : '欢迎使用 Game Sparker')}</h2>
          <p>{uiText(canCreate || desktopPresentation ? '连接 Agent 后，你可以从模板新建工程，或在已有工程里继续创作。'
            : '在工作区里查看工程、资源与 Agent 会话。')}</p>
          {(canCreate || desktopPresentation) && <ul className="provider-setup-highlights">
            <li><Icon name="agent" /><span><strong>Agent</strong><small>{uiText('描述需求，让 Agent 在工程里执行。')}</small></span></li>
            <li><Icon name="layers" /><span><strong>{uiText('资源库')}</strong><small>{uiText('整理、预览素材，随时引用给 Agent。')}</small></span></li>
          </ul>}
        </div>
        <figure className="provider-setup-example">
          <img src={pixelFarm} alt="" width="1280" height="720" />
          <figcaption><Icon name="image" /><span><strong>{uiText('像素农场')}</strong><small>{uiText('模板工程')}</small></span></figcaption>
        </figure>
      </section> : null}
      {accountStep && account ? <section className="provider-setup-account provider-setup-step" key="account" aria-labelledby="guide-account-title">
        <div className="provider-setup-intro">
          <h2 id="guide-account-title" ref={stepTitle} tabIndex={-1}>{uiText('登录 Game Sparker 账号')}</h2>
          <p>{uiText('现在登录可关联你的账号身份，也可以先跳过，稍后随时在左下角账号菜单中登录。')}</p>
          <ul className="provider-setup-highlights">
            <li><Icon name="user" /><span><strong>{uiText('账号身份关联')}</strong><small>{uiText('支持 Google 或 GitHub 登录，并在桌面端安全保存登录状态。')}</small></span></li>
            <li><Icon name="shieldCheck" /><span><strong>{uiText('随时可选跳过')}</strong><small>{uiText('不登录也可以继续配置本地 Agent 并使用完整工作区功能。')}</small></span></li>
          </ul>
        </div>
        <div className="provider-setup-account-card">
          <div className="provider-setup-account-card-head">
            <Brand />
            <h3>{uiText('Game Sparker 账号')}</h3>
          </div>
          <AccountPanel bridge={account} onStateChange={setAccountState} />
        </div>
      </section> : null}
      {visitedConnection && <section className="provider-setup-step" key="connect" hidden={!connecting} aria-labelledby="guide-connect-title">
        <div className="provider-setup-step-heading">
          <h2 id="guide-connect-title" ref={connecting ? stepTitle : undefined} tabIndex={-1}>{uiText('连接 Agent')}</h2>
          <p>{uiText(close ? '添加或重新连接要使用的 Agent。' : '添加要使用的 Agent，配置完成后即可进入首页。')}</p>
        </div>
        <div className="provider-setup-grid">
          <nav className="provider-setup-list" aria-label={uiText('你的 Agent')}>
            <h3>{uiText('你的 Agent')}</h3>
            {choices.map(id => <button type="button" key={id} className="provider-setup-choice" disabled={Boolean(busy)}
              aria-current={current === id ? 'true' : undefined} onClick={() => {
                setSelected(id); setError('');
              }}>
              <AgentProviderLogo runner={id} />
              <span>{runnerNames[id]}</span>
              {current === id && <Icon name="check" />}
            </button>)}
            <div className="provider-setup-scan">
              {scan.state === 'scanning' ? <small role="status"><Icon name="refresh" />{uiText('正在扫描 Agent…')}</small> : <>
                {scan.state === 'failed' ? <small className="error" role="alert">{uiText('扫描 Agent 失败。')}</small>
                  : <small role="status">{uiText(scan.agents.length ? '检测到 {0} 个 Agent' : '未检测到其他 Agent', scan.agents.length)}</small>}
                <button type="button" className="plain" disabled={Boolean(busy)} onClick={() => setScanRevision(value => value + 1)}>
                  <Icon name="refresh" />{uiText('重新扫描')}
                </button>
              </>}
            </div>
          </nav>
          <section id="provider-setup-content" className="provider-setup-content" aria-labelledby="provider-setup-title">
            <div className="provider-setup-title">
              <AgentProviderLogo runner={current} />
              <h3 id="provider-setup-title">{runnerNames[current]}</h3>
              {loaded && <span className="provider-setup-status" data-ready={Boolean(usable)} role="status">{uiText(status)}</span>}
            </div>
            {loaded && !stopped && <AgentProviderConfiguration key={current} runner={current} hostId={hostId}
              catalog={catalog} state={state} onChanged={refresh} onCatalogSaved={next => {
                setCatalog(next); refresh();
              }} onChecked={next => {
                if (next && isAcpRunner(current)) {
                  setChecked(previous => ({ ...previous, [current]: next }));
                } else refresh();
              }} />}
            {loaded && stopped && <button type="button" className="primary" disabled={Boolean(busy)}
              onClick={() => void enable(current)}>{uiText('启用 {0}', runnerNames[current])}</button>}
            {loadError ? <div className="provider-setup-retry">
              <p className="error" role="alert">{uiText(loadError)}</p>
              <button type="button" onClick={() => { setLoadError(''); refresh(); }}>{uiText('重新连接')}</button>
            </div> : !loaded && <p className="muted" role="status">{uiText('正在读取主机配置…')}</p>}
            {probeFailed && !loadError && <button type="button" disabled={Boolean(busy)}
              onClick={refresh}>{uiText('重新检测')}</button>}
          </section>
        </div>
      </section>}
    </div>
    <footer className="provider-setup-footer">
      {step !== 'welcome' && <button type="button" className="provider-setup-back" disabled={Boolean(busy)} onClick={() => {
        setError('');
        setStep(connecting && hasAccountStep ? 'account' : 'welcome');
      }}><Icon name="arrow" />{uiText('上一步')}</button>}
      <div className="provider-setup-footer-message">
        {error && <p className="error" role="alert">{uiText(error)}</p>}
        {accountStep && !error && <p className="muted">{accountState?.profile
          ? uiText('已登录 {0}，可以继续连接 Agent。', accountState.profile.name)
          : accountState?.provider
            ? uiText('等待浏览器完成登录，也可以先跳过此步。')
            : uiText('登录为可选项，你也可以先跳过并继续配置 Agent。')}</p>}
        {connecting && !error && <p className="muted">{usable
          ? uiText('新会话将使用 {0}。', runnerNames[usable])
          : uiText(skip ? '可以稍后在设置里连接模型。' : '配置一个可用的 Agent 后继续。')}</p>}
      </div>
      <div className="provider-setup-actions">
        {skip && !accountStep && <button type="button" className="plain" disabled={Boolean(busy)} onClick={() => void enter(runner, skip)}>{uiText('跳过')}</button>}
        {(canCreate || desktopPresentation) && step === 'welcome' ? <button type="button" disabled={!canCreate} className="primary provider-setup-enter" onClick={() => {
          if (hasAccountStep) {
            setStep('account');
          } else {
            setVisitedConnection(true); setStep('connect');
          }
        }}>
          {uiText(hasAccountStep ? '下一步' : '开始连接')}<Icon name="arrow" />
        </button> : accountStep ? <button type="button"
          className={accountState?.profile ? 'primary provider-setup-enter' : 'provider-setup-skip'}
          onClick={() => { setVisitedConnection(true); setStep('connect'); }}>
          {uiText(accountState?.profile ? '继续连接 Agent' : '暂时跳过')}<Icon name="arrow" />
        </button> : <button type="button" className="primary provider-setup-enter" disabled={Boolean(busy || !enterRunner)}
          onClick={() => { if (enterRunner) void enter(enterRunner); }}>
          {uiText(finishLabel)}<Icon name="arrow" />
        </button>}
      </div>
    </footer>
  </Surface>;
}
