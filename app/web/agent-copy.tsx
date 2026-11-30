import { useEffect, useRef, useState } from 'react';
import { Icon } from './workspace-chrome.tsx';
import { uiText } from './language.ts';

export async function copyText(text: string) {
  if (navigator.clipboard) {
    try { await navigator.clipboard.writeText(text); return; } catch { /* Desktop and private HTTP workspaces may use native copy instead. */ }
  }
  const focus = document.activeElement as HTMLElement | null;
  const fallback = document.createElement('textarea');
  fallback.value = text;
  fallback.readOnly = true;
  fallback.style.cssText = 'position:fixed;inset:0 auto auto -9999px';
  document.body.append(fallback);
  try {
    fallback.select();
    if (!document.execCommand('copy')) throw new Error('Copy unavailable');
  } finally {
    fallback.remove();
    focus?.focus({ preventScroll: true });
  }
}

export function AgentCopy({ text, label }: { text: string; label: string }) {
  const [status, setStatus] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return <button className="plain-icon agent-copy" aria-label={label} title={status ? uiText(status) : label} onClick={async () => {
    clearTimeout(timer.current);
    try { await copyText(text); setStatus('已复制'); }
    catch { setStatus('无法访问剪贴板'); }
    timer.current = setTimeout(() => setStatus(''), 1500);
  }}>
    <Icon name={status === '已复制' ? 'check' : 'copy'} />
    <span className="agent-sr-status" role="status">{uiText(status)}</span>
  </button>;
}
