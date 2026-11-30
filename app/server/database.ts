import { access, cp, lstat, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';
import type { PoolClient } from 'pg';

export type Executor = Pick<PoolClient, 'query'>;

// Include the server start time so a pool reconnect cannot reuse a snapshot from an older server.
export const databaseSnapshot = "concat_ws('|',pg_postmaster_start_time(),pg_current_snapshot())";

export async function openDatabase(connectionString: string) {
  return initialize(new pg.Pool({ connectionString, max: 12, statement_timeout: 15_000 }));
}

export async function openDesktopDatabase(dataDir: string, loadDataDir?: Blob) {
  const { PGlite } = await import('@electric-sql/pglite');
  const { createPgConfig } = await import('@electric-sql/pglite/node-postgres');
  const database = await PGlite.create(await desktopDatabaseDirectory(dataDir), { loadDataDir });
  // PGlite has one database session. Give each replacement pg client a fresh adapter.
  class DesktopClient extends pg.Client {
    constructor() { super(createPgConfig(database)); }
  }
  try {
    await database.exec('SET statement_timeout = 15000');
    const pool = await initialize(new pg.Pool({ Client: DesktopClient, max: 1, idleTimeoutMillis: 0 }));
    return {
      pool,
      async dump() {
        const client = await pool.connect();
        try {
          await client.query('CHECKPOINT');
          return await database.dumpDataDir('none');
        } finally { client.release(); }
      },
      async close() { try { await pool.end(); } finally { await database.close(); } },
    };
  } catch (error) {
    await database.close();
    throw error;
  }
}

async function desktopDatabaseDirectory(dataDir: string) {
  const directory = join(dataDir, 'database');
  try {
    await lstat(directory);
    return directory;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  const template = new URL('../database-template/', import.meta.url);
  try {
    await access(new URL('PG_VERSION', template));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return directory;
  }

  // Publish only a complete copy so interruption cannot leave a partial database.
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(join(dataDir, '.database-initializing-'));
  try {
    await cp(template, staging, { recursive: true });
    await rename(staging, directory);
  } finally {
    await rm(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
  return directory;
}

async function initialize(pool: pg.Pool) {
  try {
    await pool.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
    return pool;
  } catch (error) {
    await pool.end();
    throw error;
  }
}

export async function transaction<T>(pool: pg.Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
