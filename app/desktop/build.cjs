const { execFile } = require('node:child_process');
const { cp, mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { parseWorkspaceUrl } = require('./local-save.cjs');
const { version } = require('./package.json');

async function build() {
  const { packager } = await import('@electron/packager');
  const workspace = parseWorkspaceUrl(process.env.GAMESPARKER_DESKTOP_URL || 'http://127.0.0.1:8770');
  const temporary = await mkdtemp(path.join(tmpdir(), 'gamesparker-desktop-build-'));
  const runtime = path.join(temporary, 'agent-runtime');
  const source = path.join(__dirname, '..');
  try {
    const files = ['package.json', 'package-lock.json', 'server', 'shared'];
    for (const file of files) await cp(path.join(source, file), path.join(runtime, file), { recursive: true });
    const npm = process.env.npm_execpath ?? path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    await promisify(execFile)(process.execPath, [npm, 'ci', '--omit=dev', '--no-audit', '--no-fund'], { cwd: runtime, windowsHide: true });
    const outputs = await packager({ dir: __dirname, out: path.join(__dirname, 'dist', version), name: 'GameSparker',
      platform: 'win32', arch: 'x64', icon: path.join(__dirname, 'gamesparker.ico'), extraResource: [runtime],
      asar: { unpackDir: 'node_modules/node-pty' }, overwrite: true, ignore: /^\/(?:dist|test|build\.cjs)(?:\/|$)/ });
    for (const output of outputs) {
      await writeFile(path.join(output, 'workspace-url.txt'), workspace.href + '\n');
      console.log(path.join(output, 'GameSparker.exe'));
    }
  } finally {
    await rm(temporary, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

build().catch(error => { console.error(error.message); process.exitCode = 1; });
