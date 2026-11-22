import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WhiteboardDocument } from '../shared/whiteboard.ts';
import { whiteboardSession } from '../web/whiteboard-session.ts';

const initial = { id: 'v1', ordinal: 1, fileUrl: 'data:application/json,%7B%7D' };
function note(text: string): WhiteboardDocument {
  return { nodes: [{ id: 'n', type: 'text', text, x: 0, y: 0, width: 200, height: 100 }], edges: [] };
}

test('a lost save response replays the committed operation before saving subsequent edits', async () => {
  const session = whiteboardSession('project/board');
  await session.load(initial);
  const calls: { source: string; base: string; id: string }[] = [];
  session.save = async (source, base, id) => {
    calls.push({ source, base, id });
    if (calls.length === 1) throw new TypeError('connection interrupted');
    return calls.length === 2 ? 'v2' : 'v3';
  };
  session.change(note('First edit'));
  await assert.rejects(session.flush(), /connection interrupted/);
  assert.equal(whiteboardSession('project/board'), session);
  const second = note('Subsequent edit');
  session.change(second);
  await session.flush();
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(calls[2].base, 'v2');
  assert.notEqual(calls[2].id, calls[0].id);
  assert.deepEqual(JSON.parse(calls[2].source), second);
  await session.load(initial);
  assert.equal(session.getSnapshot().board, second);
  assert.equal(session.dirty, false);
});

test('a stale revision preserves the draft until a newer revision is explicitly loaded', async () => {
  const session = whiteboardSession('project/conflicted');
  await session.load(initial);
  session.save = async () => { throw new Error('stale revision', { cause: 409 }); };
  const draft = note('Local edit');
  session.change(draft);
  await assert.rejects(session.flush(), /stale revision/);
  const external = note('Other editor');
  const latest = { id: 'v2', ordinal: 2, fileUrl: 'data:application/json,' + encodeURIComponent(JSON.stringify(external)) };
  await session.load(latest);
  assert.equal(session.getSnapshot().board, draft);
  await session.load(latest, true);
  assert.deepEqual(session.getSnapshot().board, external);
  assert.equal(session.dirty, false);
});

test('undo groups typing and returns an unsaved edit to the persisted state', async () => {
  const session = whiteboardSession('project/history');
  await session.load(initial);
  const blank = session.getSnapshot().board;
  session.change(note('A'), 'text:n');
  const typed = note('AB');
  session.change(typed, 'text:n');
  session.undo();
  assert.equal(session.getSnapshot().board, blank);
  assert.equal(session.dirty, false);
  session.redo();
  assert.equal(session.getSnapshot().board, typed);
  session.undo();
  session.change(note('Different edit'));
  assert.equal(session.canRedo, false);
  session.undo();
});
