import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import pg from 'pg';
import type { ProjectLocation } from '../shared/contracts.ts';
import { openDatabase, transaction } from '../server/database.ts';
import { refreshHostCatalog } from '../server/library.ts';
import type { HostCatalog } from '../server/host-directory.ts';

const database = process.env.GAMESPARKER_TEST_DATABASE_URL;

test('SSH catalog scans avoid holding project locks and retry when a save supersedes a changed snapshot', {
  skip: !database && 'Set GAMESPARKER_TEST_DATABASE_URL to a dedicated test database', timeout: 30_000,
}, async () => {
  const schema = 'host_catalog_test_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString: database });
  const url = new URL(database!);
  url.searchParams.set('options', '-csearch_path=' + schema);
  let pool: pg.Pool | undefined;
  const id = randomUUID(), versionId = randomUUID();
  const a = 'a'.repeat(64), b = 'b'.repeat(64);
  const location: ProjectLocation = { host: { kind: 'ssh', destination: 'fixture' }, directory: '/tmp/fixture', svnUrl: null };
  const image = (sha256: string) => ({ relative: 'readme.md', sha256, bytes: 1, width: 0, height: 0, alpha: false });
  const original: HostCatalog = { folders: [], files: [image(a)] };
  const updated: HostCatalog = { folders: ['new'], files: [image(b)] };
  try {
    await admin.query('CREATE SCHEMA ' + schema);
    const db = pool = await openDatabase(url.href);
    await db.query("INSERT INTO projects(id,name,created_by,quota_bytes,location) VALUES($1,'Catalog fixture','local-owner',1048576,$2)", [id, location]);
    await refreshHostCatalog(db, id, async () => original);
    const { rows: [asset] } = await db.query<{ id: string; latest_id: string }>('SELECT id,latest_id FROM assets WHERE project_id=$1', [id]);
    const started = Promise.withResolvers<void>();
    const finishScan = Promise.withResolvers<void>();
    let scans = 0;
    const refresh = refreshHostCatalog(db, id, async () => {
      if (++scans === 1) {
        started.resolve();
        await finishScan.promise;
        return original;
      }
      return updated;
    });
    try {
      await Promise.race([started.promise, refresh]);
      assert.equal(refreshHostCatalog(db, id, async () => assert.fail('The active scan should be reused')), refresh);
      await transaction(db, async tx => {
        await tx.query('SELECT id FROM projects WHERE id=$1 FOR UPDATE NOWAIT', [id]);
        await tx.query("INSERT INTO file_objects(sha256,bytes,mime,width,height,alpha,stored) VALUES($1,1,'text/markdown',0,0,false,false)", [b]);
        await tx.query("INSERT INTO asset_versions(id,asset_id,ordinal,base_id,sha256,filename,author) VALUES($1,$2,2,$3,$4,'readme.md','local-owner')",
          [versionId, asset.id, asset.latest_id, b]);
        await tx.query('UPDATE assets SET latest_id=$2 WHERE id=$1', [asset.id, versionId]);
        await tx.query("INSERT INTO folders(project_id,path) VALUES($1,'new')", [id]);
      });
    } finally {
      finishScan.resolve();
      await refresh;
    }
    assert.equal(scans, 2);
    assert.deepEqual((await db.query('SELECT latest_id FROM assets WHERE project_id=$1', [id])).rows, [{ latest_id: versionId }]);
    assert.deepEqual((await db.query('SELECT sha256 FROM asset_versions WHERE asset_id=$1 ORDER BY ordinal', [asset.id])).rows, [{ sha256: a }, { sha256: b }]);
    assert.deepEqual((await db.query('SELECT path FROM folders WHERE project_id=$1', [id])).rows, [{ path: 'new' }]);

    const timeout = new AbortController();
    let steady: Promise<void> | undefined;
    try {
      await transaction(db, async tx => {
        await tx.query('SELECT id FROM projects WHERE id=$1 FOR UPDATE', [id]);
        steady = refreshHostCatalog(db, id, async () => updated);
        const finished = await Promise.race([steady.then(() => true), delay(2000, false, { signal: timeout.signal })]);
        assert.equal(finished, true, 'An unchanged scan must finish while another writer holds the project lock');
      });
    } finally {
      timeout.abort();
      await steady;
    }
  } finally {
    await pool?.end();
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await admin.end();
  }
});
