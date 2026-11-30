const { execFileSync } = require('node:child_process');
const { cp, mkdtemp, readdir, rm, unlink, writeFile } = require('node:fs/promises');
const { createRequire } = require('node:module');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { createPackageWithOptions } = require('@electron/asar');
const { productName, version } = require('./package.json');
const { accountSettings } = require('./account-settings.cjs');

async function build() {
  const { packager } = await import('@electron/packager');
  const source = path.join(__dirname, '..');
  const npm = process.env.npm_execpath ?? path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const runNpm = (cwd, ...args) => execFileSync(process.execPath, [npm, ...args], { cwd, stdio: 'inherit', windowsHide: true });
  const account = accountSettings(process.env, path.join(__dirname, 'account-public-config.json'));
  runNpm(source, 'run', 'build');
  const temporary = await mkdtemp(path.join(tmpdir(), 'gamesparker-desktop-build-'));
  const runtime = path.join(temporary, 'agent-runtime');
  try {
    const files = ['package.json', 'package-lock.json', 'server', 'shared', 'dist',
      'desktop/vcs-command.cjs', 'desktop/project-ssh.cjs', 'desktop/project-ssh-worker.py', 'desktop/local-save.cjs', 'desktop/version-folders.cjs',
      'desktop/project-templates.cjs', 'desktop/project-templates'];
    for (const file of files) await cp(path.join(source, file), path.join(runtime, file), { recursive: true });
    runNpm(runtime, 'ci', '--omit=dev', '--no-audit', '--no-fund');
    // The shipped service runs JavaScript dependencies directly. Declarations and
    // source maps are useful in development but cost thousands of NTFS file writes.
    const modules = path.join(runtime, 'node_modules');
    const metadata = (await readdir(modules, { recursive: true, withFileTypes: true }))
      .filter(entry => entry.isFile() && /(?:\.d\.(?:ts|mts|cts)|\.(?:js|mjs|cjs|ts|mts|cts)\.map)$/.test(entry.name));
    for (let i = 0; i < metadata.length; i += 64) {
      await Promise.all(metadata.slice(i, i + 64).map(entry => unlink(path.join(entry.parentPath, entry.name))));
    }
    const { PGlite } = createRequire(path.join(runtime, 'package.json'))('@electric-sql/pglite');
    const databaseTemplate = await PGlite.create(path.join(runtime, 'database-template'));
    await databaseTemplate.close();
    // The installer writes the runtime in one pass. Native code still needs a real filesystem path.
    const archive = path.join(temporary, 'agent-runtime.asar');
    await createPackageWithOptions(runtime, archive, { unpack: '*.{node,dll,exe,so,dylib}' });
    const license = path.join(temporary, 'GameSparker-LICENSE.txt');
    await cp(path.join(source, '..', 'LICENSE'), license);
    const extraResource = [archive, archive + '.unpacked', license];
    if (account) {
      const filename = path.join(temporary, 'account-config.json');
      await writeFile(filename, JSON.stringify(account));
      extraResource.push(filename);
    }
    const outputs = await packager({ dir: __dirname, out: path.join(__dirname, 'dist', version), name: 'GameSparker',
      win32metadata: { ProductName: productName, FileDescription: productName },
      platform: 'win32', arch: 'x64', icon: path.join(__dirname, 'gamesparker.ico'), extraResource,
      download: { checksums: require('electron/checksums.json') },
      asar: { unpackDir: 'node_modules/node-pty' }, overwrite: true, ignore: /^\/(?:dist|test|build\.cjs|installer\.cjs|sign-update\.cjs)(?:\/|$)/ });
    for (const output of outputs) {
      await writeFile(path.join(output, 'workspace-url.txt'), 'local\n');
      console.log(path.relative(process.cwd(), path.join(output, 'GameSparker.exe')));
    }
  } finally {
    await rm(temporary, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

build().catch(error => { console.error(error.message); process.exitCode = 1; });
