import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { chmod, lstat, mkdir, rename, symlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';

// A Unix socket under the SSH user's private directory authenticates the account.
// The public HTTP listener still applies its normal identity checks.
export const sshRequests = new WeakSet<import('node:http').IncomingMessage>();

export async function listenForSsh(app: FastifyInstance) {
  const dir = join(homedir(), '.local', 'state', 'gamesparker', 'ssh');
  await mkdir(dir, { mode: 0o700, recursive: true });
  const info = await lstat(dir);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077)) {
    throw new Error('The workspace SSH socket directory must be private to its owner.');
  }
  const address = join(dir, `workspace-${process.pid}.sock`);
  const link = join(dir, 'workspace.sock');
  const password = process.env.GAMESPARKER_SSH_SERVICE_PASSWORD;
  const digest = (value: string) => createHash('sha256').update(value).digest();
  const expected = password ? digest('Bearer ' + Buffer.from(password).toString('base64')) : undefined;
  const server = createServer((request, response) => {
    if (expected && !timingSafeEqual(expected, digest(request.headers.authorization ?? ''))) {
      response.writeHead(401, { 'cache-control': 'no-store' }).end();
      return;
    }
    delete request.headers.authorization;
    sshRequests.add(request);
    app.server.emit('request', request, response);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(address, () => { server.off('error', reject); resolve(); });
  });
  try {
    await chmod(address, 0o600);
    const next = address + '.link';
    await symlink(address, next);
    await rename(next, link);
  } catch (error) {
    server.close();
    throw error;
  }
  return () => { server.close(); server.closeAllConnections(); };
}
