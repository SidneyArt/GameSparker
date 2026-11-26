import { z } from 'zod';
import type { AgentSubagent, AgentSubagentEntry, AgentSubagentStatus } from '../shared/contracts.ts';
import type { CodexRpc } from './codex-rpc.ts';

const id = z.string().regex(/^[a-z0-9-]{1,128}$/i);
export const maxTurnSubagents = 20;
const maxEntries = 48;
const entryTextLimit = 3600;
const metadata = z.string().max(240).optional();
export const subagentSnapshot = z.object({
  id, parentId: id.optional(), name: metadata, role: metadata, model: metadata,
  task: z.string().max(entryTextLimit).optional(),
  status: z.enum(['pending', 'running', 'completed', 'failed', 'stopped', 'unknown']),
  entries: z.array(z.discriminatedUnion('kind', [
    z.object({ id: z.string().max(220), kind: z.literal('message'), text: z.string().max(entryTextLimit) }),
    z.object({ id: z.string().max(220), kind: z.literal('task'), text: z.string().max(entryTextLimit) }),
    z.object({ id: z.string().max(220), kind: z.literal('tool'), name: z.string().max(240), detail: z.string().max(1000).optional(),
      phase: z.enum(['started', 'finished']), failed: z.boolean().optional() }),
  ])).max(maxEntries),
});

type NativeItem = {
  id?: string; type?: string; status?: string; text?: string; content?: { type?: string; text?: string }[];
  command?: string; changes?: { path?: string }[]; query?: string; server?: string; tool?: string;
  senderThreadId?: string; receiverThreadIds?: string[]; prompt?: string; model?: string;
  agentsStates?: Record<string, { status?: string; message?: string }>;
  kind?: string; agentThreadId?: string; agentPath?: string;
};
type NativeTurn = { id: string; status: string; items?: NativeItem[]; error?: { message?: string } };
type NativeThread = {
  id: string; parentThreadId?: string; name?: string; agentNickname?: string; agentRole?: string; model?: string; preview?: string;
  source?: { subAgent?: { thread_spawn?: { parent_thread_id?: string; agent_path?: string; agent_nickname?: string; agent_role?: string } } };
  turns?: NativeTurn[];
};
type Notification = { thread?: NativeThread; threadId?: string; turn?: NativeTurn; turnId?: string; item?: NativeItem;
  itemId?: string; delta?: string; status?: { type?: string } };

const clean = (value: unknown, limit = 240) => typeof value === 'string' ? value.replaceAll('\u0000', '').slice(0, limit) || undefined : undefined;
const nativeId = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9-]{1,128}$/i.test(value);
const labelOfPath = (value: unknown) => typeof value === 'string' ? clean(value.split('/').filter(Boolean).at(-1)) : undefined;
const statuses = new Map<string, AgentSubagentStatus>([
  ['pendingInit', 'pending'], ['running', 'running'], ['inProgress', 'running'], ['completed', 'completed'],
  ['errored', 'failed'], ['failed', 'failed'], ['interrupted', 'stopped'], ['shutdown', 'stopped'], ['notFound', 'unknown'],
]);

function toolLabel(item: NativeItem): { name: string; detail?: string } | undefined {
  switch (item.type) {
    case 'commandExecution': return { name: '运行命令', detail: item.command };
    case 'fileChange': return { name: '更改文件', detail: item.changes?.map(change => change.path).join('\n') };
    case 'mcpToolCall': return { name: [item.server, item.tool].filter(Boolean).join(' / ') || 'MCP' };
    case 'dynamicToolCall': return { name: item.tool || '工作区工具' };
    case 'webSearch': return { name: '搜索网页', detail: item.query };
    case 'imageGeneration': return { name: 'Codex Image' };
  }
}

export class CodexSubagents {
  private readonly root: string;
  private readonly publish: (agent: AgentSubagent) => void;
  private readonly agents = new Map<string, AgentSubagent>();
  private readonly changed = new Set<string>();
  private readonly touched = new Set<string>();
  private readonly childTurns = new Map<string, string>();
  private readonly completedEntries = new Set<string>();
  private readonly early: { method: string; event: Notification }[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;

  constructor(root: string, publish: (agent: AgentSubagent) => void, previous: AgentSubagent[] = []) {
    this.root = root;
    this.publish = publish;
    for (const child of previous.slice(-maxTurnSubagents)) this.agents.set(child.id, child);
  }

  owns(id: string | undefined) { return id !== undefined && this.agents.has(id); }

  ownsTurn(id: string | undefined, turn: string | undefined) {
    return id !== undefined && this.owns(id) && Boolean(turn) && (!this.childTurns.has(id) || this.childTurns.get(id) === turn);
  }

  private update(child: AgentSubagent, patch: Partial<Omit<AgentSubagent, 'id'>>) {
    if (this.closed || Object.entries(patch).every(([key, value]) => child[key as keyof AgentSubagent] === value)) return;
    this.agents.set(child.id, { ...child, ...patch });
    this.touched.add(child.id);
    this.changed.add(child.id);
    this.timer ??= setTimeout(() => this.flush(), 160);
  }

  private flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    for (const id of this.changed) this.publish(this.agents.get(id)!);
    this.changed.clear();
  }

  private register(childId: unknown, parent: string, info: { name?: string; role?: string; model?: string; task?: string }) {
    if (!nativeId(childId) || childId === parent || childId === this.root || (parent !== this.root && !this.owns(parent))) return;
    const parentId = parent === this.root ? undefined : parent;
    let child = this.agents.get(childId);
    if (child && child.parentId !== parentId) return;
    if (!child) {
      if (this.agents.size >= maxTurnSubagents) {
        const older = [...this.agents.keys()].find(id => id !== parent && !this.touched.has(id));
        if (!older) return;
        this.agents.delete(older);
      }
      child = { id: childId, parentId, status: 'pending', entries: [] };
      this.agents.set(childId, child);
      this.changed.add(childId);
      this.timer ??= setTimeout(() => this.flush(), 160);
    }
    this.touched.add(childId);
    this.update(child, { name: info.name ?? child.name, role: info.role ?? child.role, model: info.model ?? child.model, task: info.task ?? child.task });
    const buffered = this.early.filter(frame => frame.event.threadId === childId);
    for (let index = this.early.length - 1; index >= 0; index--) {
      if (this.early[index].event.threadId === childId) this.early.splice(index, 1);
    }
    for (const frame of buffered) this.observe(frame.method, frame.event);
    return this.agents.get(childId);
  }

  private updateThread(thread: NativeThread) {
    const spawn = thread.source?.subAgent?.thread_spawn;
    const parent = thread.parentThreadId || spawn?.parent_thread_id;
    if (!parent) return;
    return this.register(thread.id, parent, { name: clean(thread.agentNickname ?? spawn?.agent_nickname ?? thread.name) ?? labelOfPath(spawn?.agent_path),
      role: clean(thread.agentRole ?? spawn?.agent_role), model: clean(thread.model), task: clean(thread.preview, entryTextLimit) });
  }

  private buffer(method: string, event: Notification) {
    if (JSON.stringify(event).length > 12_000) return;
    this.early.push({ method, event });
    if (this.early.length > 96) this.early.shift();
  }

  private put(id: string, entry: AgentSubagentEntry) {
    const child = this.agents.get(id);
    if (!child) return;
    const entries = [...child.entries];
    const index = entries.findIndex(item => item.id === entry.id);
    const previous = entries[index];
    if (previous?.kind === 'tool' && entry.kind === 'tool') {
      if (previous.phase === 'finished' && entry.phase === 'started') return;
      entry.detail ??= previous.detail;
    }
    if (previous && JSON.stringify(previous) === JSON.stringify(entry)) return;
    if (index === -1) entries.push(entry);
    else entries[index] = entry;
    this.update(child, { entries: entries.slice(-maxEntries) });
  }

  private state(id: string, status?: AgentSubagentStatus) {
    const child = this.agents.get(id);
    if (child && status) this.update(child, { status });
  }

  private delegate(threadId: string, item: NativeItem, started: boolean) {
    if (item.type === 'subAgentActivity' && nativeId(item.agentThreadId)) {
      const id = item.agentThreadId;
      if (item.kind === 'started') {
        if (this.register(id, threadId, { name: this.agents.get(id)?.name ?? labelOfPath(item.agentPath), model: clean(item.model) }) &&
          this.agents.get(id)?.status === 'pending') this.state(id, 'running');
      } else if (this.owns(id) && !started) {
        if (item.kind === 'interrupted') this.state(id, 'stopped');
        if (item.kind === 'completed' && this.agents.get(id)?.status !== 'failed') this.state(id, 'completed');
      }
    }
    if (item.type !== 'collabAgentToolCall' || (item.senderThreadId && item.senderThreadId !== threadId)) return;
    const receivers = Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : [];
    const prompt = clean(item.prompt, entryTextLimit);
    for (const id of receivers) {
      if (item.tool === 'spawnAgent') {
        const child = this.register(id, threadId, { task: prompt, model: clean(item.model) });
        if (child && !started && child.status === 'pending') this.state(id, item.status === 'failed' ? 'failed' : 'running');
      }
      if (this.owns(id) && prompt && item.id && ['sendInput', 'sendMessage', 'followupTask'].includes(item.tool ?? '')) {
        this.put(id, { id: 'task:' + item.id.slice(0, 180), kind: 'task', text: prompt });
      }
    }
    if (started) return;
    for (const [id, state] of Object.entries(item.agentsStates ?? {})) {
      if (!this.owns(id) || !state) continue;
      const current = this.agents.get(id)?.status;
      if (state.status !== 'shutdown' || current !== 'completed' && current !== 'failed') this.state(id, statuses.get(state.status ?? ''));
      const result = clean(state.message, entryTextLimit);
      if (result && !this.agents.get(id)?.entries.some(entry => entry.kind === 'message' && entry.text === result)) {
        this.put(id, { id: 'result:' + (item.id ?? id).slice(0, 180), kind: 'message', text: result });
      }
    }
  }

  private item(id: string, item: NativeItem, started: boolean) {
    this.delegate(id, item, started);
    const entryId = clean(item.id, 180);
    if (!entryId) return;
    if (item.type === 'agentMessage' && !started) {
      const text = clean(item.text, entryTextLimit);
      if (text) {
        if (this.completedEntries.size < maxTurnSubagents * maxEntries * 4) this.completedEntries.add(id + ':' + entryId);
        // A legacy wait may have exposed the result before the child's final item arrived.
        const child = this.agents.get(id);
        if (child?.entries.some(entry => entry.id.startsWith('result:') && entry.kind === 'message' && entry.text === text)) {
          this.update(child, { entries: child.entries.filter(entry => !(entry.id.startsWith('result:') && entry.kind === 'message' && entry.text === text)) });
        }
        this.put(id, { id: entryId, kind: 'message', text });
      }
    } else if (item.type === 'userMessage' && !started && Array.isArray(item.content)) {
      const text = clean(item.content.filter(part => part.type === 'text').map(part => part.text).join('\n'), entryTextLimit);
      const child = this.agents.get(id);
      if (text && child && !child.task) this.update(child, { task: text });
      else if (text && child?.task !== text && !child?.entries.some(entry => entry.kind === 'task' && entry.text === text)) {
        this.put(id, { id: entryId, kind: 'task', text });
      }
    } else {
      const tool = toolLabel(item);
      if (tool) this.put(id, { id: entryId, kind: 'tool', name: clean(tool.name) ?? '工作区工具', detail: clean(tool.detail, 1000),
        phase: started ? 'started' : 'finished', failed: !started && ['failed', 'declined'].includes(item.status ?? '') });
    }
  }

  observe(method: string, raw: unknown, rootTurn?: string) {
    if (this.closed || !raw || typeof raw !== 'object') return;
    const event = raw as Notification;
    if (method === 'thread/started' && event.thread) {
      const thread = event.thread;
      const parent = thread.parentThreadId ?? thread.source?.subAgent?.thread_spawn?.parent_thread_id;
      if (nativeId(parent) && parent !== this.root && !this.owns(parent)) this.buffer(method, { threadId: parent, thread });
      else this.updateThread(thread);
      return;
    }
    const id = event.threadId;
    if (!nativeId(id)) return;
    const isItem = event.item && (method === 'item/started' || method === 'item/completed');
    if (id === this.root) {
      if (isItem && (!rootTurn || !event.turnId || rootTurn === event.turnId)) this.delegate(id, event.item!, method === 'item/started');
      return;
    }
    const turn = method === 'turn/started' || method === 'turn/completed' ? event.turn : undefined;
    const delta = method === 'item/agentMessage/delta' && clean(event.delta, entryTextLimit);
    const entryId = clean(event.itemId, 180);
    if (!this.owns(id)) {
      if (turn || isItem || (delta && entryId)) {
        // The child can emit its first events before the parent's spawn result names it.
        const buffered = isItem ? { threadId: id, item: event.item } : turn
          ? { threadId: id, turn: { id: turn.id, status: turn.status } } : { threadId: id, itemId: entryId, delta: delta || undefined };
        this.buffer(method, buffered);
      }
      return;
    }
    if (turn) {
      if (method === 'turn/started') this.childTurns.set(id, turn.id);
      if (method === 'turn/completed' && this.childTurns.get(id) === turn.id) this.childTurns.delete(id);
      for (const item of turn.items?.slice(-maxEntries) ?? []) this.item(id, item, method === 'turn/started');
      this.state(id, turn.error ? 'failed' : statuses.get(turn.status));
      const error = clean(turn.error?.message, entryTextLimit);
      if (error) this.put(id, { id: 'error:' + turn.id, kind: 'message', text: error });
    }
    if (isItem) this.item(id, event.item!, method === 'item/started');
    if (delta && entryId && !this.completedEntries.has(id + ':' + entryId)) {
      const previous = this.agents.get(id)?.entries.find(entry => entry.id === entryId);
      const text = (previous?.kind === 'message' ? previous.text : '') + delta;
      this.put(id, { id: entryId, kind: 'message', text: text.slice(0, entryTextLimit) });
    }
    if (method === 'thread/status/changed' && event.status?.type === 'systemError') this.state(id, 'failed');
  }

  async complete(rpc: CodexRpc, signal: AbortSignal) {
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(1800)]);
    try {
      // Codex versions differ in which child notifications they publish. Read only IDs proved by this parent.
      await Promise.allSettled([...this.touched].map(id => this.agents.get(id)!).filter(child => !child.name || this.needsHistory(child)).map(async child => {
        const result = await rpc.request<{ thread: NativeThread }>('thread/read', { threadId: child.id, includeTurns: false }, timeout).catch(() => undefined);
        if (result?.thread?.id === child.id) this.updateThread(result.thread);
        if (!this.needsHistory(this.agents.get(child.id)!)) return;
        let turns = await rpc.request<{ data: NativeTurn[] }>('thread/turns/list', {
          threadId: child.id, limit: 2, sortDirection: 'desc', itemsView: 'full',
        }, timeout).then(result => Array.isArray(result?.data) ? [...result.data].reverse() : undefined, () => undefined);
        if (!turns) {
          const history = await rpc.request<{ thread: NativeThread }>('thread/read', { threadId: child.id, includeTurns: true }, timeout)
            .catch(() => undefined);
          if (history?.thread?.id === child.id) turns = history.thread.turns?.slice(-2);
        }
        if (!turns) return;
        for (const turn of turns) for (const item of turn.items?.slice(-maxEntries) ?? []) this.item(child.id, item, false);
        const latest = turns.at(-1);
        if (latest && this.agents.get(child.id)?.status !== 'failed') this.state(child.id, statuses.get(latest.status));
      }));
    } finally { this.close(); }
  }

  private needsHistory(child: AgentSubagent) {
    return child.status === 'pending' || child.status === 'running' ||
      !child.entries.some(entry => entry.kind === 'message' && !entry.id.startsWith('result:') && !entry.id.startsWith('error:'));
  }

  close() {
    if (this.closed) return;
    for (const id of this.touched) {
      const child = this.agents.get(id)!;
      if (child.status === 'running' || child.status === 'pending') this.update(child, { status: 'unknown' });
    }
    this.flush();
    this.closed = true;
  }
}
