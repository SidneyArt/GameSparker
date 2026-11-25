const { createHash, sign, verify } = require('node:crypto');
const { createReadStream } = require('node:fs');
const { readFile, stat, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { version } = require('./package.json');

async function main() {
  if (!/^\d+\.\d+\.\d+$/.test(version) || !process.env.UPDATE_SIGNING_KEY) {
    throw new Error('A stable package version and update signing key are required');
  }
  const release = path.join(__dirname, 'dist', version, 'release');
  const installer = path.join(release, 'GameSparker-Setup-' + version + '.exe');
  const { size } = await stat(installer);
  if (size < 1 || size >= 2 ** 31) throw new Error('Installer size is outside the update limit');
  const hash = createHash('sha256');
  for await (const data of createReadStream(installer)) hash.update(data);
  const payload = Buffer.from(JSON.stringify({ version, sha256: hash.digest('hex'), size }));
  const signature = sign(null, payload, process.env.UPDATE_SIGNING_KEY);
  if (!verify(null, payload, await readFile(path.join(__dirname, 'update-public-key.pem')), signature)) {
    throw new Error('The release signing key does not match the bundled public key');
  }
  await writeFile(path.join(release, 'windows-x64.json'), JSON.stringify({
    payload: payload.toString('base64'), signature: signature.toString('base64'),
  }) + '\n');
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
