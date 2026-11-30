import { execFileSync } from 'node:child_process';
import { copyFile, lstat, mkdir, mkdtempDisposable, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const repository = resolve(import.meta.dirname, '../..');
const [target, option, ...unknown] = process.argv.slice(2);
if (!target || unknown.length || (option !== undefined && option !== '--plain')) {
  throw new Error('Usage: node app/deploy/modelscope-export.mjs <new directory outside the repository> [--plain]');
}

const root = await realpath(repository);
const insideRepository = (path) => {
  const location = relative(root, path);
  return !isAbsolute(location) && location !== '..' && !location.startsWith('..' + sep);
};
const output = resolve(await realpath(dirname(resolve(target))), basename(target));
if (insideRepository(output)) {
  throw new Error('Choose an output directory outside the repository.');
}

const sourceRoots = ['app/server', 'app/shared', 'app/web', 'app/public', 'app/desktop/project-templates'];
const buildFiles = [
  'app/package.json', 'app/package-lock.json', 'app/index.html', 'app/tsconfig.json', 'app/vite.config.ts',
  'app/deploy/modelscope-assets.mjs',
  'app/desktop/package.json', 'app/desktop/browser-display-overlay.css', 'app/desktop/browser-layout.cjs', 'app/desktop/browser-picker.cjs', 'app/desktop/project-templates.cjs', 'app/desktop/project-templates.d.cts',
  'app/desktop/startup.css', 'app/desktop/startup.js', 'app/desktop/gamesparker.ico',
  'app/desktop/local-save.cjs', 'app/desktop/project-ssh.cjs', 'app/desktop/project-ssh-worker.py',
  'app/desktop/project-terminals.cjs', 'app/desktop/vcs-command.cjs', 'app/desktop/version-folders.cjs',
  'app/server/competition.ts', 'app/server/studio-agent-routes.ts', 'app/server/studio-git.ts', 'app/server/studio-library-routes.ts', 'app/server/studio-media-routes.ts',
  'app/server/studio-game-control.js', 'app/server/studio-game-preview.ts', 'app/server/studio-network.ts', 'app/server/studio-phone-preview.ts',
  'app/server/studio-projects.ts', 'app/server/studio-session.ts', 'app/server/studio-settings.ts', 'app/server/studio-skills.ts', 'app/server/studio-ssh.ts', 'app/server/studio-terminal.ts',
  'app/web/browser-preferences.ts', 'app/web/studio-blender-result.tsx', 'app/web/studio-clipboard.ts', 'app/web/studio-local-folders.ts', 'app/web/studio-local-shortcuts.ts', 'app/web/studio-playtest.ts', 'app/web/studio-preview-tools.tsx', 'app/web/studio-terminal.ts',
];
const sources = execFileSync('git', ['ls-files', '-z', '--cached', '--', ...sourceRoots],
  { cwd: repository, encoding: 'utf8', windowsHide: true }).split('\0').filter(Boolean);
// Include the explicit Studio entry points before the draft is committed.
const files = [...new Set([...sources, ...buildFiles])].filter(file =>
  !file.split('/').some(part => part.startsWith('.')) && !/\.(?:key|pem|log)$/i.test(file)).sort();
for (const file of files) {
  const path = resolve(root, file);
  if (!(await lstat(path)).isFile() || !insideRepository(await realpath(path))) throw new Error(`Expected a regular file inside the repository: ${file}`);
}

await mkdir(output);
await copyFile(resolve(repository, 'Dockerfile'), resolve(output, 'Dockerfile'));
await copyFile(resolve(repository, 'app/deploy/modelscope.md'), resolve(output, 'README.md'));

async function materialize(destination) {
  for (const file of files) {
    const path = resolve(destination, file);
    await mkdir(dirname(path), { recursive: true });
    await copyFile(resolve(root, file), path);
  }
}

if (option === '--plain') {
  await copyFile(resolve(repository, '.dockerignore'), resolve(output, '.dockerignore'));
  await materialize(output);
} else {
  await using staging = await mkdtempDisposable(join(tmpdir(), 'gamesparker-studio-source-'));
  await materialize(staging.path);
  const archiveName = 'gamesparker-studio-source.tar.gz';
  const archive = resolve(staging.path, archiveName);
  const tarVersion = execFileSync('tar', ['--version'], { encoding: 'utf8', windowsHide: true });
  const owners = tarVersion.includes('bsdtar') ? ['--uid=0', '--gid=0', '--uname=root', '--gname=root']
    : ['--owner=0', '--group=0', '--numeric-owner'];
  execFileSync('tar', ['--format=pax', ...owners, '-czf', archive, '-C', staging.path, 'app'], { stdio: 'inherit', windowsHide: true });
  await copyFile(archive, resolve(output, archiveName));
}
console.log(`Prepared ${files.length} source files in ${output}`);
