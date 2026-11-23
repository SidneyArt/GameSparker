import type { AgentOutput, AgentRun } from '../shared/contracts.ts';

export type GameOutput = Extract<AgentOutput, { kind: 'game' }>;

export function groupAgentOutputs(outputs: readonly AgentOutput[] = []) {
  const cards: { output: AgentOutput; earlierGames?: GameOutput[] }[] = [];
  const earlierVersions = new Map<string, GameOutput[]>();

  for (const output of outputs.toReversed()) {
    if (output.kind !== 'game') {
      cards.push({ output });
      continue;
    }
    const name = output.game.filename.toLowerCase();
    const earlier = earlierVersions.get(name);
    if (earlier) {
      earlier.push(output);
    } else {
      const earlierGames: GameOutput[] = [];
      earlierVersions.set(name, earlierGames);
      cards.push({ output, earlierGames });
    }
  }

  return cards.reverse();
}

export function resultFilename(run: Pick<AgentRun, 'outputs'>, name: string, outputId?: string) {
  const outputs = run.outputs ?? [];
  const index = outputs.findIndex(item => item.id === outputId);
  if (!outputId || index < 0) return name;

  const targetIsGame = outputs[index].kind === 'game';
  const normalizedName = name.toLowerCase();
  const duplicate = outputs.some((item, position) => {
    const filename = item.kind === 'image' ? item.image.filename : item.kind === 'game' ? item.game.filename
      : item.kind === 'file' ? item.file.filename : item.model.filename;
    if (filename?.toLowerCase() !== normalizedName) return false;
    if (targetIsGame && item.kind === 'game') return position !== index && Boolean(item.game.saved);
    return position < index;
  });
  return duplicate ? name.replace(/(\.[^.]+)$/, '-' + outputId.slice(0, 8) + '$1') : name;
}
