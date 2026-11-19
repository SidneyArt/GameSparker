const { writeFile } = require('node:fs/promises');
const path = require('node:path');
const { parseWorkspaceUrl } = require('./local-save.cjs');

async function build() {
  const { packager } = await import('@electron/packager');
  const workspace = parseWorkspaceUrl(process.env.GAMESPARKER_DESKTOP_URL || 'http://127.0.0.1:8770');
  const outputs = await packager({ dir: __dirname, out: path.join(__dirname, 'dist'), name: 'GameSparker',
    platform: 'win32', arch: 'x64', asar: true, overwrite: true, ignore: /^\/(?:test|build\.cjs)(?:\/|$)/ });
  for (const output of outputs) {
    await writeFile(path.join(output, 'workspace-url.txt'), workspace.href + '\n');
    console.log(path.join(output, 'GameSparker.exe'));
  }
}

build().catch(error => { console.error(error.message); process.exitCode = 1; });
