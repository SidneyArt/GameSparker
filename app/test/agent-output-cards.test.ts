import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentOutput } from '../shared/contracts.ts';
import { groupAgentOutputs, resultFilename } from '../web/agent-output-cards.ts';
import type { GameOutput } from '../web/agent-output-cards.ts';

function game(id: string, filename: string): GameOutput {
  return { id, kind: 'game', game: { filename, sha256: id, bytes: 100 } };
}

function file(id: string, filename: string): AgentOutput {
  return { id, kind: 'file', file: { filename, sha256: id, bytes: 20, mime: 'text/markdown', width: 0, height: 0, alpha: false, fileUrl: '/' + id } };
}

test('one HTML card shows the newest same-name revision and keeps earlier versions in order', () => {
  const early = game('1', '潮汐守望.html');
  const middle = game('2', '潮汐守望.HTML');
  const latest = game('3', '潮汐守望.html');
  const alternative = game('4', '萤火渡口.html');
  const notes = file('5', '说明.md');
  const secondNotes = file('6', '说明.md');

  const cards = groupAgentOutputs([early, alternative, middle, notes, latest, secondNotes]);
  assert.deepEqual(cards.map(card => card.output), [alternative, notes, latest, secondNotes]);
  assert.deepEqual(cards[2].earlierGames, [middle, early]);
  assert.deepEqual(groupAgentOutputs([early]), [{ output: early, earlierGames: [] }]);
});

test('unsaved test revisions do not change the HTML filename when saving', () => {
  const first = game('aaaaaaaa', '潮汐守望.html');
  const latest = game('bbbbbbbb', '潮汐守望.HTML');
  const run = { outputs: [first, latest] };

  assert.equal(resultFilename(run, latest.game.filename, latest.id), latest.game.filename);
  first.game.saved = { assetId: 'asset', versionId: 'version' };
  assert.equal(resultFilename(run, latest.game.filename, latest.id), '潮汐守望-bbbbbbbb.HTML');
  first.game.saved = undefined;
  latest.game.saved = { assetId: 'asset', versionId: 'latest' };
  assert.equal(resultFilename(run, first.game.filename, first.id), '潮汐守望-aaaaaaaa.html');
  assert.equal(resultFilename({ outputs: [file('cccccccc', 'notes.md'), file('dddddddd', 'notes.md')] }, 'notes.md', 'dddddddd'),
    'notes-dddddddd.md');
});
