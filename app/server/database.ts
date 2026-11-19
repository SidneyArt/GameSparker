import { readFile } from 'node:fs/promises';
import pg from 'pg';
import type { PoolClient } from 'pg';

export type Executor = Pick<PoolClient, 'query'>;

export async function openDatabase(connectionString: string) {
  const pool = new pg.Pool({ connectionString, max: 12, statement_timeout: 15_000 });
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
