import { unlimitedDesktopAssets } from './desktop.ts';
import type { Version } from '../shared/contracts.ts';
import { maxWhiteboardBytes, parseWhiteboard, type WhiteboardDocument } from '../shared/whiteboard.ts';
import { describeError, operationId } from './api.ts';
import { uiText } from './language.ts';

export type SaveWhiteboard = (source: string, baseVersionId: string, operation: string) => Promise<string>;
type Snapshot = { board?: WhiteboardDocument; phase: 'loading' | 'saved' | 'dirty' | 'saving' | 'error'; message?: string };

// Retain an unsaved session when a project switch unmounts its workspace.
const drafts = new Map<string, WhiteboardSession>();

export function whiteboardSession(key: string) {
  return drafts.get(key) ?? new WhiteboardSession(key);
}

export class WhiteboardSession {
  private key: string;
  private listeners = new Set<() => void>();
  private saved?: WhiteboardDocument;
  private past: WhiteboardDocument[] = [];
  private future: WhiteboardDocument[] = [];
  private lastGroup?: { key: string; time: number };
  private base = '';
  private ordinal = 0;
  private pending?: { board: WhiteboardDocument; id: string };
  private timer?: ReturnType<typeof setTimeout>;
  private loading?: AbortController;
  private writing?: Promise<void>;
  private state: Snapshot = { phase: 'loading' };
  save?: SaveWhiteboard;

  constructor(key: string) { this.key = key; }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  get dirty() { return Boolean(this.pending || (this.state.board && this.state.board !== this.saved)); }
  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }

  private update(state: Snapshot) {
    this.state = state;
    for (const listener of this.listeners) listener();
  }

  async load(version: Pick<Version, 'id' | 'ordinal' | 'fileUrl'>, discard = false) {
    if (this.writing || (!discard && (this.dirty || version.ordinal < this.ordinal || version.id === this.base))) return;
    const controller = new AbortController();
    this.loading?.abort();
    this.loading = controller;
    if (!this.state.board) this.update({ phase: 'loading' });
    try {
      const response = await fetch(version.fileUrl, { signal: controller.signal, cache: 'no-store' });
      if (!response.ok) throw new Error(uiText('无法读取白板（{0}）', response.status));
      const bytes = await response.arrayBuffer();
      let source: string;
      try { source = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch { throw new Error('白板文件的文字编码无效，需要 UTF-8。'); }
      const board = parseWhiteboard(source, unlimitedDesktopAssets);
      if (controller.signal.aborted) return;
      this.base = version.id;
      this.ordinal = version.ordinal;
      this.pending = undefined;
      this.saved = board;
      this.past = []; this.future = []; this.lastGroup = undefined;
      drafts.delete(this.key);
      this.update({ phase: 'saved', board });
    } catch (cause) {
      if (!controller.signal.aborted) this.update({ ...this.state, phase: 'error', message: describeError(cause) });
    }
  }

  change = (board: WhiteboardDocument, group?: string) => {
    const current = this.state.board;
    if (!current || board === current) return;
    const time = Date.now();
    if (!group || group !== this.lastGroup?.key || time - this.lastGroup.time > 1200) {
      this.past.push(current);
      // Snapshots share unchanged nodes. Bound the amount of distinct text and
      // attachment data retained when large files are repeatedly replaced.
      const payloads = new Set<string>();
      let bytes = 0;
      for (let i = this.past.length - 1; i >= 0; i--) {
        for (const node of this.past[i].nodes) {
          const value = node.type === 'file' ? node.data : node.type === 'text' ? node.text : undefined;
          if (value && !payloads.has(value)) { payloads.add(value); bytes += value.length; }
        }
        if (this.past.length - i > 32 || bytes > 2 * maxWhiteboardBytes) { this.past.splice(0, i + 1); break; }
      }
    }
    this.lastGroup = group ? { key: group, time } : undefined;
    this.future = [];
    this.apply(board);
  };

  undo = () => {
    const previous = this.past.pop();
    if (!previous || !this.state.board) return;
    this.future.push(this.state.board);
    this.lastGroup = undefined;
    this.apply(previous);
  };

  redo = () => {
    const next = this.future.pop();
    if (!next || !this.state.board) return;
    this.past.push(this.state.board);
    this.lastGroup = undefined;
    this.apply(next);
  };

  setGenerationJob = (nodeId: string, jobId: string | undefined, expected?: string) => {
    const board = this.state.board;
    const node = board?.nodes.find(item => item.id === nodeId);
    if (!board || node?.type !== 'generation' || expected !== undefined && node.jobId !== expected) return false;
    const update = (document: WhiteboardDocument) => {
      let changed = false;
      const nodes = document.nodes.map(item => {
        if (item.id !== nodeId || item.type !== 'generation' || item.jobId === jobId) return item;
        changed = true;
        return { ...item, jobId };
      });
      return changed ? { ...document, nodes } : document;
    };
    // This is execution state. Undoing an output should not start its completed job again.
    this.past = this.past.map(update);
    this.future = this.future.map(update);
    this.lastGroup = undefined;
    this.apply(update(board));
    return true;
  };

  private apply(board: WhiteboardDocument) {
    this.loading?.abort();
    clearTimeout(this.timer);
    if (!this.pending && board === this.saved) {
      drafts.delete(this.key);
      this.update({ board, phase: 'saved' });
      return;
    }
    this.update({ board, phase: 'dirty' });
    drafts.set(this.key, this);
    this.timer = setTimeout(() => { void this.flush().catch(() => {}); }, 750);
  }

  flush = (): Promise<void> => {
    clearTimeout(this.timer);
    if (this.writing) return this.writing;
    if (!this.dirty) return Promise.resolve();
    const write = async () => {
      try {
        while (this.dirty && this.state.board) {
          // An interrupted response may already have committed on the host. Replay
          // that exact operation before sending edits made while it was in flight.
          const board: WhiteboardDocument = this.pending?.board ?? this.state.board;
          const source = JSON.stringify(board);
          if (!unlimitedDesktopAssets && new Blob([source]).size > maxWhiteboardBytes) throw new Error('白板超过 24 MiB，请移除部分内嵌附件后再保存。');
          if (!this.save) throw new Error('当前白板为只读。');
          this.pending ??= { board, id: operationId() };
          this.update({ board: this.state.board, phase: 'saving' });
          this.base = await this.save(source, this.base, this.pending.id);
          this.ordinal++;
          this.pending = undefined;
          this.saved = board;
        }
        drafts.delete(this.key);
        this.update({ board: this.state.board, phase: 'saved' });
      } catch (cause) {
        if (cause instanceof Error && typeof cause.cause === 'number' && cause.cause >= 400 && cause.cause < 500) this.pending = undefined;
        this.update({ ...this.state, phase: 'error', message: describeError(cause) });
        throw cause;
      }
    };
    this.writing = write().finally(() => { this.writing = undefined; });
    return this.writing;
  };
}
