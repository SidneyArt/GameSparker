import { z } from 'zod';
import type { Executor } from './database.ts';
import { folderPath } from './library.ts';

export const localDirectoryListing = z.strictObject({
  files: z.array(folderPath.min(1)).max(5000),
  folders: z.array(folderPath.min(1)).max(10_000),
  supportsWhiteboards: z.boolean().optional(),
});

export async function indexLocalPaths(db: Executor, projectId: string, listing: z.infer<typeof localDirectoryListing>) {
  await db.query('SELECT id FROM projects WHERE id=$1 FOR UPDATE', [projectId]);
  await db.query(`WITH paths AS (
    SELECT a.id, concat_ws('/',nullif(a.folder,''),v.filename) AS relative,
      row_number() OVER (PARTITION BY a.folder,v.filename ORDER BY a.host_missing,a.updated_at DESC,a.id) AS rank
    FROM assets a JOIN asset_versions v ON v.id=a.latest_id WHERE a.project_id=$1 AND a.deleted_at IS NULL
  ), visibility AS (
    SELECT id,(rank>1 OR NOT(relative=ANY($2::text[]))) AS missing FROM paths
    WHERE $3::boolean OR lower(relative) NOT LIKE '%.canvas'
  ) UPDATE assets a SET host_missing=v.missing FROM visibility v WHERE a.id=v.id AND a.host_missing<>v.missing`,
  [projectId, listing.files, listing.supportsWhiteboards === true]);
  await db.query('DELETE FROM folders WHERE project_id=$1 AND NOT(path=ANY($2::text[]))', [projectId,listing.folders]);
  await db.query('INSERT INTO folders(project_id,path) SELECT $1,unnest($2::text[]) ON CONFLICT DO NOTHING', [projectId,listing.folders]);
}
