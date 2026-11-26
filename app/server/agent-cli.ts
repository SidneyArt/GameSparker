import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { acpRunners } from '../shared/contracts.ts';
import type { AcpRunner } from '../shared/contracts.ts';
import { installedDeepSeek } from './deepseek-desktop.ts';

export const acpPrograms = {
  claude: { bin: 'claude-agent-acp', variable: 'GAMESPARKER_CLAUDE_ACP_BIN', pkg: ['@agentclientprotocol', 'claude-agent-acp', 'dist', 'index.js'] },
  opencode: { bin: 'opencode', variable: 'GAMESPARKER_OPENCODE_BIN', pkg: ['opencode-ai', 'bin', 'opencode'] },
  'deepseek-harness': { bin: 'dsh', variable: 'GAMESPARKER_DSH_BIN', pkg: ['@deepseek-ai', 'dsh', 'lib', 'bin.js'] },
  antigravity: { bin: 'agy', variable: 'GAMESPARKER_AGY_BIN', pkg: null },
  codebuddy: { bin: 'codebuddy', variable: 'GAMESPARKER_CODEBUDDY_BIN', pkg: ['@tencent-ai', 'codebuddy-code', 'bin', 'codebuddy'] },
} as const;

const windows = process.platform === 'win32';

function pathFolders() {
  return (process.env.PATH ?? '').split(delimiter).map(folder => folder.replace(/^"(.*)"$/, '$1')).filter(isAbsolute);
}

async function usableFile(filename: string) {
  if (!isAbsolute(filename)) return false;
  try {
    await access(filename, /\.[cm]?js$/i.test(filename) ? constants.R_OK : constants.X_OK);
    return (await stat(filename)).isFile();
  } catch { return false; }
}

export async function findAcpProgram(runner: AcpRunner, desktop: boolean): Promise<{ filename: string; node?: boolean } | Awaited<ReturnType<typeof installedDeepSeek>>> {
  const { bin, variable, pkg } = acpPrograms[runner];
  const override = process.env[variable];
  if (runner === 'deepseek-harness' && desktop && !override && !process.env.GAMESPARKER_DSH_PROFILE) {
    const installed = await installedDeepSeek();
    if (installed) return installed;
  }
  const toolHome = join(homedir(), '.local', 'share', 'gamesparker', 'agent-clis');
  const npmRoots = [join(toolHome, 'node_modules')];
  if (process.env.APPDATA) npmRoots.push(join(process.env.APPDATA, 'npm', 'node_modules'));
  const folders = [...pathFolders(), join(homedir(), '.local', 'bin'), join(toolHome, 'node_modules', '.bin')];
  if ((runner === 'antigravity' || runner === 'codebuddy') && windows && process.env.LOCALAPPDATA) {
    folders.push(join(process.env.LOCALAPPDATA, bin, 'bin'));
  }
  const direct = folders.map(folder => join(folder, bin + (windows ? '.exe' : '')));
  const packagePaths = pkg ? npmRoots.map(root => join(root, ...pkg) + (windows && runner === 'opencode' ? '.exe' : '')) : [];
  const candidates = override ? [override] : [...direct, ...packagePaths];
  const verified = await Promise.all(candidates.map(usableFile));
  const filename = candidates.find((_value, index) => verified[index]);
  if (filename) return { filename, node: runner === 'codebuddy' && packagePaths.includes(filename) };
}

export async function detectAgentPrograms(codex: string, desktop: boolean) {
  const candidates = isAbsolute(codex) ? [codex] : pathFolders().map(folder =>
    join(folder, windows && !/\.exe$/i.test(codex) ? codex + '.exe' : codex));
  const [codexFiles, ...external] = await Promise.all([Promise.all(candidates.map(usableFile)),
    ...acpRunners.map(runner => findAcpProgram(runner, desktop))]);
  const detected: ('codex' | AcpRunner)[] = codexFiles.some(Boolean) ? ['codex'] : [];
  return detected.concat(acpRunners.filter((_runner, index) => external[index]));
}
