import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

let discovered: Promise<string | undefined> | undefined;

export function desktopCodexBin() {
  const override = process.env.GAMESPARKER_CODEX_BIN;
  if (override || process.platform !== 'win32') return Promise.resolve(override);
  return discovered ??= installedCodex();
}

async function installedCodex() {
  const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const command = `
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Get-AppxPackage -Name 'OpenAI.Codex' | Where-Object PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0' |
  Sort-Object Version -Descending | Select-Object -First 1 -ExpandProperty InstallLocation
`;
  try {
    const { stdout } = await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-Command', command],
      { encoding: 'utf8', windowsHide: true, timeout: 4000 });
    const location = stdout.trim();
    if (!isAbsolute(location)) return undefined;
    const executable = join(location, 'app', 'resources', 'codex.exe');
    if ((await stat(executable)).isFile()) return executable;
  } catch { /* Codex can also be installed on PATH. */ }
}
