import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

export async function installedDeepSeek() {
  if (process.platform !== 'win32') return;
  const installParents = [process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs'), process.env.ProgramFiles]
    .filter((path): path is string => Boolean(path && isAbsolute(path)));
  for (const parent of installParents) {
    const root = join(parent, 'DeepSeek Harness');
    const command = join(root, 'DeepSeek Harness.exe');
    const wrapper = join(root, 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd');
    if (!await Promise.all([command, wrapper].map(path => stat(path).then(value => value.isFile(), () => false))).then(results => results.every(Boolean))) continue;
    const dshHome = process.env.DSH_HOME && isAbsolute(process.env.DSH_HOME) ? process.env.DSH_HOME : join(homedir(), '.dsh');
    const patch = join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml');
    const cli = join(root, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js');
    const args = ['--expose-internals', cli, '--profile', 'acp'];
    let model: string | undefined;
    const contents = await readFile(patch, 'utf8').catch(() => undefined);
    if (contents !== undefined) {
      args.push('--patch', patch);
      try {
        const { parse } = await import('yaml');
        const layers: unknown = parse(contents, { logLevel: 'silent' });
        if (Array.isArray(layers)) {
          const settings = layers.findLast(entry => entry?.id === 'agent-default-model')?.config;
          if (typeof settings?.provider === 'string' && typeof settings.model === 'string') {
            model = JSON.stringify([settings.provider, settings.model]);
          }
        }
      } catch { /* The native CLI validates the patch while starting. */ }
    }
    return { command, args, model };
  }
}
