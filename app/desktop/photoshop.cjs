const { execFile, spawn } = require('node:child_process');
const { readdir, stat } = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');

const exec = promisify(execFile);

async function registeredPhotoshopPaths() {
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const command = String.raw`
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$subkey = 'SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\Photoshop.exe'
foreach ($hive in @([Microsoft.Win32.Registry]::CurrentUser, [Microsoft.Win32.Registry]::LocalMachine)) {
  $key = $hive.OpenSubKey($subkey)
  if ($null -ne $key) {
    try { [Console]::WriteLine([string]$key.GetValue('')) } finally { $key.Dispose() }
  }
}
`;
  try {
    const { stdout } = await exec(powershell, ['-NoProfile', '-NonInteractive', '-Command', command],
      { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    return stdout.split(/\r?\n/).map(line => line.trim().replace(/^"|"$/g, '')).filter(Boolean);
  } catch { return []; }
}

async function findPhotoshop() {
  const paths = await registeredPhotoshopPaths();
  const programFolders = new Set([process.env.ProgramW6432, process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean));
  for (const folder of programFolders) {
    const adobeFolder = path.join(folder, 'Adobe');
    const entries = await readdir(adobeFolder, { withFileTypes: true }).catch(() => []);
    const editions = entries.filter(entry => entry.isDirectory() && /^Adobe Photoshop(?: \d{4})?$/i.test(entry.name));
    editions.sort((left, right) => right.name.localeCompare(left.name, 'en', { numeric: true }));
    paths.push(...editions.map(entry => path.join(adobeFolder, entry.name, 'Photoshop.exe')));
  }
  for (const executable of new Set(paths)) {
    if (!/^[a-z]:[\\/]/i.test(executable) || path.basename(executable).toLowerCase() !== 'photoshop.exe') continue;
    if ((await stat(executable).catch(() => null))?.isFile()) return executable;
  }
  return null;
}

async function openPhotoshop(executable, asset) {
  const child = spawn(executable, [asset], { cwd: path.dirname(executable), detached: true, stdio: 'ignore', shell: false });
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', resolve);
  });
  child.unref();
}

module.exports = { findPhotoshop, openPhotoshop };
