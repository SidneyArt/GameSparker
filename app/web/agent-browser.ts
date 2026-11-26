import { useCallback, useEffect, useRef, useState } from 'react';
import type { BrowserAnswer, BrowserCommand, BrowserNext, BrowserRequest } from '../shared/browser-control.ts';
import type { AgentRun } from '../shared/contracts.ts';
import { api, describeError, json, operationId } from './api.ts';
import { defaultDeviceNames, deviceGroups, viewportPresetId } from './browser-viewport-presets.ts';

export interface BrowserWork extends BrowserRequest {
  command: Exclude<BrowserRequest['command'], { action: 'listDevices' }>;
  signal: AbortSignal;
  finish(answer: BrowserAnswer): void;
}

export function useAgentBrowser(projectId: string, enabled: boolean, addTab: (id: string) => void, revealTab: (id: string) => void) {
  const tabs = useRef(new Map<string, string>());
  const clients = useRef(new Map<string, AbortController>());
  const pending = useRef(new Map<string, BrowserWork>());
  const [workByTab, setWorkByTab] = useState<ReadonlyMap<string, BrowserWork>>(new Map());

  useEffect(() => {
    const connections = clients.current;
    return () => { for (const client of connections.values()) client.abort(); };
  }, [projectId, enabled]);

  const start = useCallback((run: AgentRun, key: string) => {
    if (!enabled || clients.current.has(run.id) || (run.status !== 'queued' && run.status !== 'running')) return;
    const controller = new AbortController();
    const { signal } = controller;
    clients.current.set(run.id, controller);
    const path = `/projects/${projectId}/runs/${run.id}/browser`;
    const headers = { 'X-GameSparker-Browser': key };

    async function execute({ id, command }: BrowserRequest) {
      signal.throwIfAborted();
      if (command.action === 'listDevices') return { value: { groups: deviceGroups.map(({ icon, devices }) => ({
        group: icon, devices: devices.map(device => ({
          name: viewportPresetId(device), size: device.size, approximate: device.approximate, cutout: device.frame?.cutout,
          recommended: defaultDeviceNames.has(device.name) || undefined,
        })),
      })) } };
      let tabId = tabs.current.get(run.conversationId);
      if (!tabId) {
        if (command.action !== 'open') return { error: '请先打开网页或本轮游戏。' };
        tabId = operationId();
        tabs.current.set(run.conversationId, tabId);
        addTab(tabId);
      }
      if (pending.current.has(tabId)) return { error: '当前 Agent 页签正在处理另一项操作。' };
      const tab = tabId;
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(18_000)]);
      let cancel: (() => void) | undefined;
      try {
        return await new Promise<BrowserAnswer>(resolve => {
          cancel = () => resolve({ error: '当前 Agent 页签未完成操作。' });
          timeout.addEventListener('abort', cancel, { once: true });
          pending.current.set(tab, { id, command, signal: timeout, finish: resolve });
          setWorkByTab(new Map(pending.current));
          revealTab(tab);
        });
      } finally {
        if (cancel) timeout.removeEventListener('abort', cancel);
        pending.current.delete(tab);
        setWorkByTab(new Map(pending.current));
      }
    }

    void (async () => {
      while (!signal.aborted) {
        const { request, done } = await api<BrowserNext>(path, { headers, signal });
        if (done) break;
        if (!request) continue;
        const answer = await execute(request).catch(error => ({ error: describeError(error).slice(0, 600) }));
        signal.throwIfAborted();
        const body = json('POST', answer);
        await api(path + '/' + request.id, { ...body, signal, headers: { ...body.headers, ...headers } });
      }
    })().catch(() => {
      // A lost window or connection leaves the server's bounded command deadline in charge.
    }).finally(() => clients.current.delete(run.id));
  }, [projectId, enabled, addTab, revealTab]);

  const close = useCallback((id: string) => {
    for (const [conversation, tab] of tabs.current) if (tab === id) tabs.current.delete(conversation);
    pending.current.get(id)?.finish({ error: '用户关闭了 Agent 页签。' });
  }, []);
  return { start, close, workByTab };
}
