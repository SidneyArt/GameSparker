import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentOutput, Asset } from '../shared/contracts.ts';
import { requestedLibrarySaves, resolveLibrarySave } from '../server/agent-library-save.ts';
import { agentLibraryResults, indexAgentLibrary } from '../web/agent-library-results.ts';
import { saveCandidateReference } from '../web/agent-save-request.ts';

test('only a user instruction to write to the library authorizes an automatic save', () => {
  for (const prompt of [
    '把敌人属性整理成 Markdown，给我看看。',
    '不用自动把它保存到资源库，先发我。',
    '我想知道能不能保存到资源库。',
    '我已经保存到资源库的 docs/游戏/。',
    '把说明写入 ../outside/。',
  ]) assert.deepEqual(requestedLibrarySaves(prompt), [], prompt);

  const delegated = requestedLibrarySaves('把敌人的数值写成 Markdown 保存到资源库合理目录下。');
  assert.deepEqual(resolveLibrarySave(delegated, '敌人数值.md'), { folder: 'docs', filename: '敌人数值.md' });
  assert.deepEqual(resolveLibrarySave(delegated, '敌人数值.md', false, { folder: 'docs/潮汐守望' }),
    { folder: 'docs/潮汐守望', filename: '敌人数值.md' });
  const explicit = requestedLibrarySaves('请保存到资源库的 `docs/潮汐守望/敌人数值.md`。');
  assert.deepEqual(resolveLibrarySave(explicit, '说明.md', false, undefined, true),
    { folder: 'docs/潮汐守望', filename: '敌人数值.md' });
  assert.equal(resolveLibrarySave(explicit, '说明.md', false, { folder: 'downloads' }), undefined);
  assert.equal(resolveLibrarySave(explicit, '游戏.html', false, undefined, true), undefined);
  assert.deepEqual(resolveLibrarySave(requestedLibrarySaves('请放在资源库根目录'), '敌人数值.md'),
    { folder: '', filename: '敌人数值.md' });
});

function asset(id: string, folder: string, filename: string, sha256: string): Asset {
  const date = '2026-11-24T00:00:00Z';
  return { id, folder, name: filename, projectId: 'project', description: '', tags: [], publishedId: null,
    tagStatus: null, tagError: null, createdAt: date, updatedAt: date, commentCount: 0,
    latest: { id: id + '-version', filename, sha256, ordinal: 1, baseId: null, state: 'draft',
      mime: 'text/markdown', bytes: 20, width: 0, height: 0, alpha: false, author: 'agent', note: '', createdAt: date, fileUrl: '/file' } };
}

test('already indexed outputs omit the save action only when the file and its bytes can be identified', () => {
  const archived = asset('archive', 'docs/潮汐守望', '敌人数值.md', 'a'.repeat(64));
  const sameName = asset('other', 'drafts', archived.name, 'b'.repeat(64));
  const candidate: AgentOutput = { id: 'candidate', kind: 'file', file: { filename: archived.name,
    mime: archived.latest.mime, sha256: archived.latest.sha256, bytes: 20, width: 0, height: 0, alpha: false, fileUrl: '/candidate' } };
  const run = { id: 'run', status: 'succeeded' as const, candidate: null, imageGeneration: null, outputs: [candidate] };
  const assets = [archived, sameName];
  const index = indexAgentLibrary(assets);
  assert.equal(indexAgentLibrary(assets), index);
  const matches = agentLibraryResults(run, index);
  assert.equal(matches.candidates.length, 0);
  assert.deepEqual(matches.saved.map(file => file.ref), [{ assetId: archived.id, versionId: archived.latest.id }]);
  const renamed = asset(archived.id, archived.folder, '敌人数值新版.md', archived.latest.sha256);
  assert.equal(agentLibraryResults(run, indexAgentLibrary([renamed, sameName])).candidates.length, 1);

  const duplicate = asset('duplicate', 'drafts', archived.name, archived.latest.sha256);
  assert.equal(agentLibraryResults(run, indexAgentLibrary([archived, duplicate])).candidates.length, 1);
  candidate.librarySave = { folder: archived.folder };
  assert.equal(agentLibraryResults(run, indexAgentLibrary([archived, duplicate])).saved[0].ref.assetId, archived.id);
  candidate.file.saved = { assetId: archived.id, versionId: archived.latest.id };
  assert.equal(agentLibraryResults(run, indexAgentLibrary([])).saved[0].ref.versionId, archived.latest.id);
});

test('batch save includes current revisions and generated files still missing from the library', () => {
  const game = { filename: 'game.html', bytes: 64, sha256: 'old' };
  const model = { filename: 'tree.glb', bytes: 64, sha256: 'glb', blendBytes: 128, blendSha256: 'blend',
    saved: { glb: { assetId: 'tree', versionId: 'v1' } } };
  const outputs: AgentOutput[] = [
    { kind: 'game', id: 'old-game', game },
    { kind: 'game', id: 'current-game', game: { ...game, sha256: 'new' } },
    { kind: 'model', id: 'tree-model', model },
    { kind: 'model', id: 'completed-model', model: { ...model, filename: 'other.glb' }, librarySave: { folder: 'models' } },
  ];
  const candidate = { filename: 'sword.png', fileUrl: '/sword', bytes: 80, sha256: 'image', width: 3, height: 3,
    alpha: true, transparentPixels: true, checks: [] };
  const results = agentLibraryResults({ id: 'run', status: 'failed', outputs, candidate, imageGeneration: null }, indexAgentLibrary([]));
  assert.equal(results.finalized, false);
  assert.deepEqual(results.pending.map(({ key, filename }) => [key, filename]), [
    ['current-game', 'game.html'], ['tree-model:blend', 'tree.blend'], ['image', 'sword.png'],
  ]);
  assert.equal(results.candidates[0].earlierGames?.[0].id, 'old-game');
});

test('a completed turn summarizes the final saved version of each asset and leaves other folders distinct', () => {
  const savedGame = (id: string, assetId: string, versionId: string, filename = 'game.html'): AgentOutput => ({
    kind: 'game', id, game: { filename, bytes: 64, sha256: id, saved: { assetId, versionId } },
  });
  const outputs: AgentOutput[] = [
    savedGame('first', 'game', 'v1'),
    savedGame('second', 'game', 'v2'),
    savedGame('copy', 'separate', 'copy-version'),
    savedGame('final', 'game', 'v3', 'final.html'),
    { kind: 'game', id: 'preview', game: { bytes: 64, sha256: 'preview', filename: 'preview.html' } },
  ];
  const run = { id: 'run', status: 'succeeded' as const, candidate: null, imageGeneration: null, outputs };
  const elsewhere = asset('separate', 'examples', 'game.html', 'copy');
  elsewhere.latest.id = 'copy-version';
  const index = indexAgentLibrary([elsewhere]);
  const results = agentLibraryResults(run, index);
  assert.equal(results.finalized, true);
  assert.deepEqual(results.saved.map(file => file.ref), [
    { assetId: 'game', versionId: 'v3' }, { assetId: 'separate', versionId: 'copy-version' },
  ]);
  assert.equal(results.saved[1].folder, 'examples');
  assert.equal(agentLibraryResults({ ...run, status: 'running' }, index).finalized, false);
  assert.equal(agentLibraryResults({ ...run, outputs: outputs.slice(-1) }, index).finalized, false);

  const latest = asset('game', '', 'final.html', 'second');
  latest.latest.id = 'v2';
  assert.equal(agentLibraryResults(run, indexAgentLibrary([latest])).saved[0].ref.versionId, 'v2');
});

test('a lost generated-file receipt replays the same write once and a rejected destination is not retried', async () => {
  const ref = { assetId: 'a', versionId: 'v' };
  let writes = 0;
  assert.deepEqual(await saveCandidateReference(async () => {
    if (++writes === 1) throw new TypeError('connection reset');
    return ref;
  }), ref);
  assert.equal(writes, 2);
  writes = 0;
  await assert.rejects(saveCandidateReference(async () => {
    writes++;
    throw new Error('conflict', { cause: 409 });
  }), /conflict/);
  assert.equal(writes, 1);
});
