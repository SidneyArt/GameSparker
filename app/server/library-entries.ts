import { extname } from 'node:path';
import type pg from 'pg';
import type { LibraryEntryChange } from '../shared/contracts.ts';
import { projectRunsOnDesktop } from '../shared/contracts.ts';
import { maxProjectPath } from '../shared/project-paths.ts';
import { requireProject } from './access.ts';
import { AppError } from './config.ts';
import { transaction } from './database.ts';
import { sha256 } from './files.ts';
import { hostDirectoryOperation } from './host-directory.ts';

const parentPath = (value: string) => value.slice(0, Math.max(0, value.lastIndexOf('/')));

export async function changeLibraryEntry(pool: pg.Pool, projectId: string, actor: string,
  change: LibraryEntryChange, { checkOnly = false, localWritten = false, changeDesktop, repeatRename = false }: {
    checkOnly?: boolean; localWritten?: boolean; changeDesktop?(change: LibraryEntryChange): Promise<void>; repeatRename?: boolean;
  } = {}) {
  const { operationId, source, target, file } = change;
  const moving = target !== undefined && parentPath(source) !== parentPath(target);
  if (moving && (!file || source.split('/').at(-1) !== target.split('/').at(-1))) {
    throw new AppError(400, '移动素材时必须保留原文件名。');
  }
  if (target && (target === source
    || (file && extname(source).toLowerCase() !== extname(target).toLowerCase()))) {
    throw new AppError(400, '请在当前目录中重命名，并保留原文件格式。');
  }
  const name = target?.split('/').at(-1);
  if (name && name.length > 230) throw new AppError(400, '名称过长。');
  const fingerprint = sha256(JSON.stringify([source, target, file]));
  return transaction(pool, async db => {
    const project = await requireProject(db, projectId, actor, 'owner');
    if (!checkOnly && projectRunsOnDesktop(project) !== (localWritten || Boolean(changeDesktop))) throw new AppError(409, '本机工程需要使用桌面客户端修改。');
    await db.query('SELECT id FROM projects WHERE id=$1 FOR UPDATE', [projectId]);
    const { rows: [previous] } = await db.query<{ actor: string; fingerprint: string; kind: string }>(
      'SELECT actor,fingerprint,kind FROM operations WHERE project_id=$1 AND id=$2', [projectId, operationId]);
    if (previous) {
      if (previous.kind !== 'library_entry' || previous.actor !== actor || previous.fingerprint !== fingerprint) {
        throw new AppError(409, '此操作编号已被使用。');
      }
      if (!repeatRename || !target || !file) return { applied: true };
    }
    if (file) {
      const { rows: [current] } = await db.query<{ version_id: string; sha256: string; relative: string }>(`
        SELECT v.id AS version_id,v.sha256,concat_ws('/',nullif(a.folder,''),v.filename) AS relative
        FROM assets a JOIN asset_versions v ON v.id=a.latest_id
        WHERE a.project_id=$1 AND a.id=$2 AND NOT a.host_missing FOR UPDATE OF a`, [projectId, file.assetId]);
      if (!current) throw new AppError(404, '找不到此素材。');
      if (previous && current.version_id === file.versionId && current.sha256 === file.sha256 && current.relative === target) return { applied: true };
      if (current.version_id !== file.versionId || current.sha256 !== file.sha256 || current.relative !== source) {
        throw new AppError(409, '素材已有变化，请刷新后重试。');
      }
    } else if (!(await db.query('SELECT 1 FROM folders WHERE project_id=$1 AND path=$2', [projectId, source])).rowCount) {
      throw new AppError(404, '找不到此文件夹。');
    }
    if (target) {
      const destination = parentPath(target);
      if (moving && destination && !(await db.query('SELECT 1 FROM folders WHERE project_id=$1 AND path=$2', [projectId, destination])).rowCount) {
        throw new AppError(404, '找不到目标文件夹。');
      }
      const collision = await db.query(`
        SELECT 1 FROM folders WHERE project_id=$1 AND lower(path)=lower($2) AND path IS DISTINCT FROM $3::text
        UNION ALL
        SELECT 1 FROM assets a JOIN asset_versions v ON v.id=a.latest_id
        WHERE a.project_id=$1 AND NOT a.host_missing AND a.id IS DISTINCT FROM $4::uuid
          AND lower(concat_ws('/',nullif(a.folder,''),v.filename))=lower($2) LIMIT 1`,
      [projectId, target, file ? null : source, file?.assetId]);
      if (collision.rowCount) throw new AppError(409, '此目录下已有同名文件或文件夹。');
      if (!file && (await db.query(`
        SELECT 1 FROM folders WHERE project_id=$1 AND starts_with(path,$2 || '/')
          AND char_length($3 || substring(path FROM char_length($2)+1))>$4
        UNION ALL
        SELECT 1 FROM assets a JOIN asset_versions v ON v.id=a.latest_id
          WHERE a.project_id=$1 AND NOT a.host_missing AND (a.folder=$2 OR starts_with(a.folder,$2 || '/'))
            AND char_length($3 || substring(a.folder FROM char_length($2)+1) || '/' || v.filename)>$4 LIMIT 1`,
      [projectId, source, target, maxProjectPath])).rowCount) throw new AppError(400, '重命名后有子路径超过长度限制。');
    }
    if (checkOnly) return { applied: false };
    if (file) {
      if (target && name) {
        await db.query('UPDATE assets SET host_path=NULL WHERE project_id=$1 AND host_missing AND host_path=$2', [projectId, target]);
        await db.query('UPDATE asset_versions SET filename=$2 WHERE id=$1', [file.versionId, name]);
        const extension = extname(name);
        await db.query(`UPDATE assets SET name=$2,host_path=CASE WHEN host_path IS NULL THEN NULL ELSE $3 END,folder=$4,updated_at=now()
          WHERE id=$1`, [file.assetId, extension ? name.slice(0, -extension.length) : name, target, parentPath(target)]);
      } else {
        await db.query('UPDATE assets SET deleted_at=now(),host_missing=true,host_path=NULL WHERE id=$1', [file.assetId]);
      }
    } else if (target) {
      await db.query(`UPDATE assets SET host_path=NULL WHERE project_id=$1 AND host_missing AND starts_with(host_path,$2 || '/')`,
        [projectId, target]);
      await db.query(`UPDATE folders SET path=$3 || substring(path FROM char_length($2)+1)
        WHERE project_id=$1 AND (path=$2 OR starts_with(path,$2 || '/'))`, [projectId, source, target]);
      await db.query(`UPDATE assets SET folder=$3 || substring(folder FROM char_length($2)+1),
          host_path=CASE WHEN host_path IS NULL THEN NULL ELSE $3 || substring(host_path FROM char_length($2)+1) END,updated_at=now()
        WHERE project_id=$1 AND NOT host_missing AND (folder=$2 OR starts_with(folder,$2 || '/'))`, [projectId, source, target]);
    } else {
      await db.query(`UPDATE assets SET deleted_at=now(),host_missing=true,host_path=NULL
        WHERE project_id=$1 AND deleted_at IS NULL AND (folder=$2 OR starts_with(folder,$2 || '/'))`, [projectId, source]);
      await db.query(`DELETE FROM folders WHERE project_id=$1 AND (path=$2 OR starts_with(path,$2 || '/'))`, [projectId, source]);
    }
    if (changeDesktop) await changeDesktop(change);
    else if (project.location?.host.kind === 'ssh') {
      await hostDirectoryOperation(project.location, 'changeEntry', { operationId, source, target, sha256: file?.sha256 });
    }
    if (!previous) await db.query(`INSERT INTO operations(project_id,id,actor,kind,fingerprint,result)
      VALUES($1,$2,$3,'library_entry',$4,'{"applied":true}')`, [projectId, operationId, actor, fingerprint]);
    return { applied: true };
  });
}
