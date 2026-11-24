import { useState } from 'react';
import { HostModelSettings } from './agent-settings.tsx';
import { Brand } from './brand.tsx';
import { describeError } from './api.ts';
import { uiText } from './language.ts';
import type { Runner } from '../shared/contracts.ts';

export function FirstRun({ hostId, canCreate, runner, finish }: {
  hostId: string; canCreate: boolean; runner: Runner; finish(runner: Runner): Promise<void>;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function enter(value: Runner) {
    setBusy(true);
    try { await finish(value); }
    catch (cause) { setError(describeError(cause)); setBusy(false); }
  }
  return <main className="provider-setup">
    <Brand name />
    <h1>{uiText('配置 Agent')}</h1>
    {canCreate ? <>
      <p>{uiText('展开供应商完成配置，然后选择用于新会话的 Agent。')}</p>
      <HostModelSettings hostId={hostId} section="providers" onChoose={enter} choosing={busy} />
    </> : <button disabled={busy} onClick={() => void enter(runner)}>{uiText('进入首页')}</button>}
    {error && <p role="alert">{error}</p>}
  </main>;
}
