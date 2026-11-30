import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, openAsBlob } from 'node:fs';
import { mkdir, mkdtempDisposable, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

const tar = promisify(execFile);
const databaseFile = '.studio-checkpoint-database.tar';
const committed = /^(\d{13}-[a-f0-9-]{36})\.([a-f0-9]{64})\.ready$/;

function copy(source: string, destination: string) {
  return pipeline(createReadStream(source), createWriteStream(destination, { mode: 0o600 }));
}

async function digest(file: string) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest('hex');
}

export async function openStudioPersistence(root: string, dataDir: string, scratch: string) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const markers = async () => (await readdir(root)).filter(name => committed.test(name)).sort().reverse();
  const existing = await markers();
  let latest = existing[0];
  let database: Blob | undefined;
  if (latest) {
    const [, generation, expected] = committed.exec(latest)!;
    const restored = join(scratch, 'restored.tar.gz');
    await copy(join(root, generation + '.tar.gz'), restored);
    if (await digest(restored) !== expected) throw new Error('Studio checkpoint checksum mismatch.');
    await tar('tar', ['-xzf', restored], { cwd: dataDir });
    database = await openAsBlob(join(dataDir, databaseFile));
  }
  let pending = Promise.resolve();
  function checkpoint(dump: () => Promise<Blob>) {
    const result = pending.then(async () => {
      if ((await markers())[0] !== latest) throw new Error('The Studio checkpoint advanced in another instance.');
      await using staging = await mkdtempDisposable(join(scratch, 'checkpoint-'));
      const archive = join(staging.path, 'workspace.tar.gz');
      const db = await dump();
      const stagedDatabase = join(dataDir, databaseFile);
      try {
        await writeFile(stagedDatabase, Buffer.from(await db.arrayBuffer()), { mode: 0o600 });
        const files = (await readdir(dataDir)).filter(name => name !== 'database');
        await tar('tar', ['-czf', archive, '--', ...files], { cwd: dataDir });
      } finally { await rm(stagedDatabase, { force: true }); }
      const generation = String(Date.now()).padStart(13, '0') + '-' + randomUUID();
      const remote = join(root, generation + '.tar.gz');
      const marker = generation + '.' + await digest(archive) + '.ready';
      try {
        await copy(archive, remote);
        if ((await stat(archive)).size !== (await stat(remote)).size) throw new Error('Incomplete Studio checkpoint.');
        if ((await markers())[0] !== latest) throw new Error('The Studio checkpoint advanced in another instance.');
        await writeFile(join(root, marker), '1', { mode: 0o600 });
        latest = marker;
      } catch (error) {
        await rm(remote, { force: true }).catch(() => {});
        throw error;
      }
      // Keep the two previous checkpoints in case an operator needs to recover one.
      for (const old of (await markers().catch(() => [])).slice(3)) {
        if (old >= marker) continue;
        await rm(join(root, old), { force: true }).catch(() => {});
        const [, id] = committed.exec(old)!;
        await rm(join(root, id + '.tar.gz'), { force: true }).catch(() => {});
      }
    });
    pending = result.catch(() => {});
    return result;
  }
  return { database, checkpoint };
}
