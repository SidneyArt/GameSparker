import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { describeError } from './api.ts';
import { Brand } from './brand.tsx';
import type { AccountProvider, AccountState, DesktopAccount, DesktopUpdate } from './desktop.ts';
import { uiText } from './language.ts';
import { Icon } from './workspace-chrome.tsx';
import { UpdateSettings } from './update-button.tsx';
import googleMark from './google-sign-in.png';
import githubMark from './github-sign-in.svg';
import './account-menu.css';

const providers = {
  google: { name: 'Google', mark: googleMark },
  github: { name: 'GitHub', mark: githubMark },
} as const;

function ProfileAvatar({ profile }: { profile: NonNullable<AccountState['profile']> }) {
  const [failedUrl, setFailedUrl] = useState<string>();
  const { avatarUrl, name } = profile;
  return avatarUrl && avatarUrl !== failedUrl
    ? <img className="account-profile-image" src={avatarUrl} alt="" referrerPolicy="no-referrer"
      onError={() => setFailedUrl(avatarUrl)} />
    : Array.from(name)[0]?.toUpperCase();
}

export function AccountPanel({ bridge, onStateChange }: {
  bridge?: DesktopAccount;
  onStateChange?(state: AccountState | undefined): void;
}) {
  const [state, setState] = useState<AccountState>();
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const onChangeRef = useRef(onStateChange);
  onChangeRef.current = onStateChange;

  useEffect(() => {
    if (!bridge) {
      setState(undefined);
      onChangeRef.current?.(undefined);
      return;
    }
    let active = true;
    let updated = false;
    const unsubscribe = bridge.subscribe(next => {
      updated = true;
      setState(next);
      onChangeRef.current?.(next);
    });
    void bridge.state().then(next => {
      if (active && !updated) {
        setState(next);
        onChangeRef.current?.(next);
      }
    }).catch(cause => {
      if (active) setError(describeError(cause));
    });
    return () => { active = false; unsubscribe(); };
  }, [bridge]);

  async function perform(action: () => Promise<void>, logout = false) {
    if (pending.current) return;
    pending.current = true;
    setError('');
    if (logout) setSigningOut(true);
    try { await action(); }
    catch (cause) { setError(describeError(cause)); }
    finally { pending.current = false; if (logout) setSigningOut(false); }
  }

  const profile = state?.profile;
  return <div className="account-content">
    {bridge && state?.provider ? <>
      <p role="status">{uiText(state.exchanging ? '正在验证登录…' : '请在系统浏览器完成 {0} 登录。', providers[state.provider].name)}</p>
      <button type="button" disabled={state.exchanging} onClick={() => void perform(bridge.cancel)}>{uiText('取消登录')}</button>
    </> : bridge && profile ? <>
      <div className="account-profile">
        <div className="account-profile-avatar" aria-hidden="true"><ProfileAvatar profile={profile} /></div>
        <div className="account-profile-details"><strong>{profile.name}</strong>
          {profile.email && profile.email !== profile.name && <span>{profile.email}</span>}
        </div>
      </div>
      <button type="button" disabled={signingOut} onClick={() => void perform(bridge.signOut, true)}>
        {uiText(signingOut ? '正在退出…' : '退出登录')}
      </button>
    </> : !bridge || state?.available ? <div className="account-providers">
      {(Object.keys(providers) as AccountProvider[]).map(provider => <button key={provider} type="button" data-provider={provider}
        disabled={!bridge} title={!bridge ? uiText('请使用 Windows 客户端') : undefined}
        onClick={() => { if (bridge) void perform(() => bridge.start(provider)); }}>
        <span className="account-provider-mark"><img src={providers[provider].mark} alt="" /></span>
        <span>{uiText('使用 {0} 登录', providers[provider].name)}</span>
      </button>)}
    </div> : !state && !error && <p role="status">{uiText('正在读取账号…')}</p>}
    {(error || state?.error) && <p role={state?.available === false ? 'status' : 'alert'}
      className={state?.available === false ? 'muted' : 'error'}>{uiText(error || state?.error || '')}</p>}
  </div>;
}

export function AccountMenu({ bridge, update }: { bridge?: DesktopAccount; update?: DesktopUpdate }) {
  const [state, setState] = useState<AccountState>();
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();

  useEffect(() => {
    if (!bridge) return;
    let active = true;
    let updated = false;
    const unsubscribe = bridge.subscribe(next => { updated = true; setState(next); });
    void bridge.state().then(next => { if (active && !updated) setState(next); }).catch(() => {});
    return () => { active = false; unsubscribe(); };
  }, [bridge]);

  useLayoutEffect(() => { if (open) dialog.current?.showModal(); }, [open]);

  const profile = state?.profile;
  return <>
    <button className="account-avatar" type="button" aria-label={uiText('Game Sparker 账号')}
      title={profile?.name || uiText('Game Sparker 账号')} aria-haspopup="dialog" data-signed-in={!!profile}
      onClick={() => setOpen(true)}>
      {profile ? <ProfileAvatar profile={profile} /> : <Icon name="user" />}
    </button>
    {open && <dialog className="agent-settings-dialog account-dialog" ref={dialog} aria-labelledby={id} onClose={() => setOpen(false)}>
      <header className="agent-settings-title">
        <h2 id={id}><Brand />{uiText('Game Sparker 账号')}</h2>
        <form method="dialog"><button type="submit" className="plain-icon" aria-label={uiText('关闭')}><Icon name="close" /></button></form>
      </header>
      <AccountPanel bridge={bridge} />
      {(update || !bridge) && <UpdateSettings bridge={update} />}
    </dialog>}
  </>;
}
