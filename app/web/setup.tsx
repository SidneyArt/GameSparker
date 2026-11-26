import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AgentProviderConfiguration, providerRows } from './agent-settings.tsx';
import type { HostProviders, ProviderRow } from './agent-settings.tsx';
import { AgentProviderLogo } from './agent-provider-logo.tsx';
import { Brand } from './brand.tsx';
import { api, describeError, json } from './api.ts';
import { saveBuiltinCatalog } from './builtin-model-catalog.tsx';
import { uiText } from './language.ts';
import { Icon } from './workspace-chrome.tsx';
import { isAcpRunner, runnerNames } from '../shared/contracts.ts';
import type { AcpCapability, AcpRunner, Capabilities, Runner } from '../shared/contracts.ts';
import type { BuiltinCatalog } from '../shared/builtin-models.ts';
import pixelFarm from './home-art/pixel-farm.webp';
import './setup.css';

const connectionHints = {
  codex: '绑定 Codex 账号',
  claude: '使用本机 Claude Code 的登录',
  opencode: '使用本机 OpenCode 的模型设置',
  'deepseek-harness': '使用 DeepSeek Harness 的账号或密钥',
} satisfies Record<Exclude<ProviderRow, 'pi'>, string>;

function addedProviders(key: string, runner: ProviderRow) {
  let saved: unknown;
  try { saved = JSON.parse(localStorage.getItem(key) ?? '[]'); } catch { /* Storage may be unavailable. */ }
  return providerRows.filter(id => id === 'pi' || id === runner || Array.isArray(saved) && saved.includes(id));
}

interface SetupProps {
  hostId: string; canCreate: boolean; runner: Runner; finish(runner: Runner): Promise<void>;
}

export function GuideDialog({ close, finish, ...props }: SetupProps & { close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const panel = dialog.current;
    panel?.showModal();
    panel?.querySelector('h1')?.focus();
  }, []);
  function dismiss() { dialog.current?.close(); close(); }
  return <dialog ref={dialog} className="guide-dialog" aria-label={uiText('新手引导')}
    onCancel={event => { event.preventDefault(); dismiss(); }}>
    <FirstRun {...props} close={dismiss} finish={async runner => { await finish(runner); dismiss(); }} />
  </dialog>;
}

export function FirstRun({ hostId, canCreate, runner, finish, close, startAtConnection }: SetupProps & {
  close?(): void; startAtConnection?: boolean;
}) {
  const initial = runner === 'pi-local' ? 'pi' : runner;
  const storageKey = 'gamesparker-setup-providers:' + hostId;
  const [connecting, setConnecting] = useState(Boolean(canCreate && startAtConnection));
  const [visitedConnection, setVisitedConnection] = useState(connecting);
  const [added, setAdded] = useState(() => addedProviders(storageKey, initial));
  const [selected, setSelected] = useState<ProviderRow>(initial);
  const [adding, setAdding] = useState(false);
  const [providers, setProviders] = useState<HostProviders>();
  const [catalog, setCatalog] = useState<BuiltinCatalog>();
  const [capabilities, setCapabilities] = useState<Capabilities>();
  const [checked, setChecked] = useState<Partial<Record<AcpRunner, AcpCapability>>>({});
  const [loadError, setLoadError] = useState('');
  const [probeFailed, setProbeFailed] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'provider' | 'finish'>();
  const [revision, setRevision] = useState(0);
  const firstPick = useRef<HTMLButtonElement>(null);
  const stepTitle = useRef<HTMLHeadingElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const previousStep = useRef(connecting);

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
    if (adding) firstPick.current?.focus();
  }, [adding]);

  useLayoutEffect(() => {
    if (previousStep.current === connecting) return;
    previousStep.current = connecting;
    scroll.current?.scrollTo(0, 0);
    stepTitle.current?.focus({ preventScroll: true });
  }, [connecting]);

  const supported = providerRows.filter(id => id === 'pi' || providers && id in providers.enabled);
  const choices = supported.filter(id => added.includes(id));
  const availableToAdd = supported.filter(id => id !== 'pi').filter(id => !added.includes(id));
  const current = choices.includes(selected) ? selected : 'pi';
  const state = isAcpRunner(current) ? checked[current] ?? capabilities?.acp?.[current] : capabilities?.[current];
  const active = current === 'pi' ? catalog?.enabled : providers?.enabled[current];
  const localFallback = current === 'pi' && capabilities?.['pi-local']?.available;
  const readyRunner = state?.available ? current : localFallback ? 'pi-local' : undefined;
  const usable = active && !loadError ? readyRunner : undefined;
  const stopped = active === false;
  const status = usable ? '可用' : stopped ? '已停用' : state || capabilities ? '未就绪' : probeFailed ? '未检测' : '检测中';
  const loaded = Boolean(providers && catalog);
  const enterRunner = canCreate ? adding ? undefined : usable : runner;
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
      const next = added.includes(id) ? added : [...added, id];
      setAdded(next);
      try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* The current setup still works. */ }
      setSelected(id);
      setAdding(false);
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(undefined); }
  }

  async function enter(value: Runner) {
    if (busy) return;
    setBusy('finish');
    setError('');
    try { await finish(value); }
    catch (cause) { setError(describeError(cause)); setBusy(undefined); }
  }

  return <Surface className="provider-setup">
    <header className="provider-setup-header">
      <div className="provider-setup-brand"><Brand name /><h1 tabIndex={-1}>{uiText('新手引导')}</h1></div>
      {close && <button type="button" className="plain-icon provider-setup-close" onClick={close} aria-label={uiText('关闭新手引导')}>
        <Icon name="close" />
      </button>}
    </header>
    {canCreate && <ol className="provider-setup-steps" aria-label={uiText('引导进度')}>
      <li aria-current={!connecting ? 'step' : undefined} data-done={connecting || undefined}>
        <span>{connecting ? <Icon name="check" /> : '1'}</span>{uiText('认识工作区')}
      </li>
      <li aria-current={connecting ? 'step' : undefined}><span>2</span>{uiText('连接 Agent')}</li>
    </ol>}
    <div className="provider-setup-scroll" ref={scroll}>
      {!connecting ? <section className="provider-setup-welcome provider-setup-step" key="welcome" aria-labelledby="guide-welcome-title">
        <div className="provider-setup-intro">
          <h2 id="guide-welcome-title" ref={stepTitle} tabIndex={-1}>{uiText(canCreate ? '开启第一个游戏工程' : '欢迎使用 Game Sparker')}</h2>
          <p>{uiText(canCreate ? '连接 Agent 后，你可以从模板新建工程，或在已有工程里继续创作。'
            : '在工作区里查看工程、资源与 Agent 会话。')}</p>
          {canCreate && <ul className="provider-setup-highlights">
            <li><Icon name="agent" /><span><strong>Agent</strong><small>{uiText('描述需求，让 Agent 在工程里执行。')}</small></span></li>
            <li><Icon name="layers" /><span><strong>{uiText('资源库')}</strong><small>{uiText('整理、预览素材，随时引用给 Agent。')}</small></span></li>
          </ul>}
        </div>
        <figure className="provider-setup-example">
          <img src={pixelFarm} alt="" width="1280" height="720" />
          <figcaption><Icon name="image" /><span><strong>{uiText('像素农场')}</strong><small>{uiText('模板工程')}</small></span></figcaption>
        </figure>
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
              aria-current={!adding && current === id ? 'true' : undefined} onClick={() => {
                setSelected(id); setAdding(false); setError('');
              }}>
              <AgentProviderLogo runner={id} />
              <span>{runnerNames[id]}</span>
              {!adding && current === id && <Icon name="check" />}
            </button>)}
            {availableToAdd.length > 0 && <button type="button" className="provider-setup-add" disabled={Boolean(busy)}
              aria-expanded={adding} aria-controls="provider-setup-content" onClick={() => {
                setAdding(value => !value); setError('');
              }}><Icon name={adding ? 'close' : 'plus'} />{uiText(adding ? '取消添加' : '添加 Agent')}</button>}
          </nav>
          <section id="provider-setup-content" className="provider-setup-content" aria-labelledby="provider-setup-title">
            {adding ? <>
              <h3 id="provider-setup-title">{uiText('添加 Agent')}</h3>
              <div className="provider-setup-picks">
                {availableToAdd.map((id, index) => <button type="button" key={id} ref={index === 0 ? firstPick : undefined}
                  disabled={!loaded || Boolean(busy)} onClick={() => void enable(id)}>
                  <AgentProviderLogo runner={id} />
                  <span><strong>{runnerNames[id]}</strong><small>{uiText(connectionHints[id])}</small></span>
                  <Icon name="plus" />
                </button>)}
              </div>
            </> : <>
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
            </>}
            {loadError ? <div className="provider-setup-retry">
              <p className="error" role="alert">{uiText(loadError)}</p>
              <button type="button" onClick={() => { setLoadError(''); refresh(); }}>{uiText('重新连接')}</button>
            </div> : !loaded && <p className="muted" role="status">{uiText('正在读取主机配置…')}</p>}
            {probeFailed && !loadError && !adding && <button type="button" disabled={Boolean(busy)}
              onClick={refresh}>{uiText('重新检测')}</button>}
          </section>
        </div>
      </section>}
    </div>
    <footer className="provider-setup-footer">
      {connecting && <button type="button" className="provider-setup-back" disabled={Boolean(busy)} onClick={() => {
        setAdding(false); setError(''); setConnecting(false);
      }}><Icon name="arrow" />{uiText('上一步')}</button>}
      <div className="provider-setup-footer-message">
        {error && <p className="error" role="alert">{uiText(error)}</p>}
        {connecting && !error && <p className="muted">{usable && !adding
          ? uiText('新会话将使用 {0}。', runnerNames[usable])
          : uiText(adding ? '选择要添加的 Agent。' : '配置一个可用的 Agent 后继续。')}</p>}
      </div>
      {canCreate && !connecting ? <button type="button" className="primary provider-setup-enter" onClick={() => {
        setVisitedConnection(true); setConnecting(true);
      }}>
        {uiText('开始连接')}<Icon name="arrow" />
      </button> : <button type="button" className="primary provider-setup-enter" disabled={Boolean(busy || !enterRunner)}
        onClick={() => { if (enterRunner) void enter(enterRunner); }}>
        {uiText(finishLabel)}<Icon name="arrow" />
      </button>}
    </footer>
  </Surface>;
}
