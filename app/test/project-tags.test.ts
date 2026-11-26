import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ungroupedTagGroup } from '../shared/contracts.ts';
import { openDesktopDatabase } from '../server/database.ts';
import { FileObjects } from '../server/files.ts';
import { createProject, gallery, saveAsset, setAssetTag } from '../server/library.ts';
import { createTagGroup, deleteProjectTag, deleteTagGroup, renameTagGroup } from '../server/project-tags.ts';

test('existing tag groups migrate and deleting a group preserves its tags and asset assignments', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gamesparker-project-tags-'));
  let database: Awaited<ReturnType<typeof openDesktopDatabase>> | undefined;
  try {
    database = await openDesktopDatabase(directory);
    const login = 'fixture-owner';
    const { id: projectId } = await createProject(database.pool, login, 'Tag fixture');
    const tagId = randomUUID();
    await database.pool.query("INSERT INTO tags (id,project_id,name,group_name) VALUES ($1,$2,'Environment','Legacy')", [tagId, projectId]);
    const asset = await saveAsset(database.pool, new FileObjects(join(directory, 'objects')), {
      projectId, actor: login, operationId: randomUUID(), folder: '', filename: 'fixture.md', bytes: Buffer.from('Fixture asset'),
    });
    await setAssetTag(database.pool, projectId, asset.assetId, tagId, true);
    await database.close();
    database = undefined;

    database = await openDesktopDatabase(directory);
    const { pool } = database;
    assert.equal((await pool.query("SELECT name FROM tag_groups WHERE project_id=$1 AND name='Legacy'", [projectId])).rowCount, 1);
    await createTagGroup(pool, projectId, 'Empty group');
    await renameTagGroup(pool, projectId, 'Legacy', 'Art');
    const renamed = await gallery(pool, projectId);
    assert(renamed.tagGroups?.includes('Empty group'));
    assert(!renamed.tagGroups?.includes('Legacy'));
    assert.equal(renamed.assets[0].tags[0].group, 'Art');
    await deleteTagGroup(pool, projectId, 'Art');
    const after = await gallery(pool, projectId);
    assert(!after.tagGroups?.includes('Art'));
    assert.deepEqual(after.assets[0].tags, [{ id: tagId, name: 'Environment', group: ungroupedTagGroup }]);
    assert(after.tags.some(tag => tag.id === tagId));
    await deleteProjectTag(pool, projectId, tagId);
    assert.deepEqual((await gallery(pool, projectId)).assets[0].tags, []);
  } finally {
    await database?.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
