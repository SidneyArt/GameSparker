import { getLanguage, uiText } from './language.ts';
import { useState } from 'react';
import type { TrialStatus } from '../shared/contracts.ts';
import { fileSize, operationId } from './api.ts';
import { Brand } from './brand.tsx';

function minutes(value: number) {
  return value % 60 === 0 ? uiText('{0} 小时', value / 60) : uiText('{0} 分钟', value);
}

export function TrialEntry({ trial, error, enter, appSettings }: {
  trial: TrialStatus; error: string; enter(id: string): Promise<void>; appSettings(): void;
}) {
  const [busy, setBusy] = useState(false);
  const reclaiming = trial.state === 'cleanup_pending' || trial.state === 'reclaiming';
  async function submit() {
    setBusy(true);
    const storageKey = 'gamesparker-trial-operation';
    const id = sessionStorage.getItem(storageKey) ?? operationId();
    sessionStorage.setItem(storageKey, id);
    try { await enter(id); sessionStorage.removeItem(storageKey); }
    catch (error) {
      if (error instanceof Error && error.cause === 410) sessionStorage.removeItem(storageKey);
    }
    finally { setBusy(false); }
  }
  return <main className="splash trial-entry">
    <section className="trial-card">
    <Brand name />
    <h1>{uiText("限额试用")}</h1>
      <p>{uiText("打开林地营地示例，试用素材预览、智能搜索和 Agent 创作。")}</p>
      <p className="muted">{fileSize(trial.bytes.limit)} · {trial.versions.limit}{" " + uiText("个版本 ·") + " "}{trial.modelCalls.limit}{" " + uiText("次 AI 调用")}</p>
      <p className="muted">{uiText("试用") + " "}{minutes(trial.activeMinutes)}{" " + uiText("· 到期后") + " "}{minutes(trial.exportMinutes)}{uiText("内可导出")}</p>
    {reclaiming && <p role="status">{uiText("试用已结束，项目正在回收。")}</p>}
    {trial.state === 'reclaimed' && <p role="status">{uiText("上次试用项目已回收。")}</p>}
    {error && <p className="error" role="alert">{uiText(error)}</p>}
    <button className="primary" disabled={busy || (reclaiming)} onClick={() => void submit()}>
      {trial.state === 'reclaimed' ? uiText("开始新试用") : uiText("开始试用")}
    </button>
    <button type="button" onClick={appSettings}>{uiText('应用设置')}</button>
    </section>
  </main>;
}

export function TrialFooter({ trial, projectId }: { trial: TrialStatus; projectId: string }) {
  const readonly = trial.state !== 'active';
  const date = readonly ? trial.exportUntil : trial.expiresAt;
  return <>
    <span className="trial-state">{readonly ? uiText("试用已到期 · 只读") : uiText("限额试用")}</span>
    <span className="trial-usage" title={trial.modelCalls.reserved + uiText(" 次 AI 排队预留")}>
      {fileSize(trial.bytes.used)} / {fileSize(trial.bytes.limit)}{" " + uiText("· 版本") + " "}{trial.versions.used}/{trial.versions.limit} · AI {trial.modelCalls.used}/{trial.modelCalls.limit}
      {trial.modelCalls.reserved > 0 && ' +' + trial.modelCalls.reserved + uiText(" 排队")}
    </span>
    {date && <span className="trial-expiry">{readonly ? uiText("可导出至") : uiText("试用至")} {new Date(date).toLocaleString(getLanguage(), {
      month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
    })}</span>}
    <a className="button trial-export" href={'/api/projects/' + projectId + '/trial-export'}>{uiText("导出素材 ZIP")}</a>
  </>;
}
