import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import sharp from 'sharp';
import { z } from 'zod';
import { ungroupedTagGroup, type ProjectLocation } from '../shared/contracts.ts';
import { hasMinimumClipDuration, imageMimes } from '../shared/media.ts';
import { whiteboardMime } from '../shared/whiteboard.ts';
import { requireProject } from './access.ts';
import { AppError } from './config.ts';
import { transaction } from './database.ts';
import { FileObjects, maxImageBytes } from './files.ts';
import { hostDirectoryOperation } from './host-directory.ts';
import { addComment, copyAsset, folderPath, identifier, loadVersion, publishDraft, recordFolders,
  regionSchema, replaceTags, saveAsset, setAssetTag, updateAsset, updateProjectSettings } from './library.ts';
import { changeLibraryEntry } from './library-entries.ts';
import { trimMedia } from './media-trim.ts';
import { deleteProject, issueProjectDeleteChallenge } from './project-deletion.ts';
import { projectSettingsUpdate } from './project-location.ts';
import { createProjectTag, createTagGroup, deleteProjectTag, deleteTagGroup, renameTagGroup, updateProjectTag } from './project-tags.ts';
import { retryTags } from './tag-jobs.ts';
import { createVisualNote, noteBodyLimit, visualImage } from './visual-annotations.ts';

const text = (max: number) => z.string().trim().min(1).max(max);
const reference = z.object({ assetId: identifier, versionId: identifier });
const upload = z.object({ operationId: identifier, filename: text(230), folder: folderPath.default(''), note: text(800).optional(),
  preservePath: z.literal('1').transform(() => true).optional() });

function param(request: FastifyRequest, key: string) {
  return identifier.parse((request.params as Record<string, string>)[key]);
}

export function studioLibraryRoutes(app: FastifyInstance, db: Pool, files: FileObjects, identity: (request: FastifyRequest) => string,
  activeRun: (id: string) => boolean = () => false, canAutoTag: (login: string, location?: ProjectLocation | null) => Promise<boolean> = async () => false) {
  const project = '/api/projects/:projectId';
  const asset = project + '/assets/:assetId';
  const version = asset + '/versions/:versionId';
  const tags = project + '/tags';
  const groups = project + '/tag-groups';
  const groupName = text(30);
  const tagInput = z.object({ name: text(36), group: groupName.default(ungroupedTagGroup) });
  const uploadBody = { bodyLimit: maxImageBytes };
  const owner = (request: FastifyRequest) => requireProject(db, param(request, 'projectId'), identity(request), 'owner');

  app.addContentTypeParser(['image/png', 'image/jpeg', 'image/webp', 'application/octet-stream', whiteboardMime],
    { parseAs: 'buffer', bodyLimit: maxImageBytes }, (_request, body, done) => done(null, body));

  app.post(project + '/delete-challenge', async request => issueProjectDeleteChallenge(db, param(request, 'projectId'), identity(request)));
  app.delete(project, async (request, reply) => {
    const confirmation = z.object({ id: identifier, code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{6}$/) }).parse(request.body);
    await deleteProject(db, param(request, 'projectId'), identity(request), confirmation, activeRun);
    return reply.code(204).send();
  });
  app.patch(project + '/settings', async request => {
    const { id, location } = await owner(request);
    const update = projectSettingsUpdate.parse(request.body);
    if (update.plugins && location?.host.kind === 'local') throw new AppError(400, '请在插件的执行主机上管理插件配置。');
    if (update.svnUrl !== undefined) {
      if (location?.host.kind !== 'ssh') throw new AppError(409, '请在 SSH 工程中连接 SVN 工作副本。');
      if (location.svnUrl !== update.expectedSvnUrl && location.svnUrl !== update.svnUrl) throw new AppError(409, '工程设置已变化，请重新打开设置。');
      const prepared = await hostDirectoryOperation<{ svnUrl: string | null }>(location, 'prepare', { svnUrl: update.svnUrl });
      update.svnUrl = prepared.svnUrl;
    }
    return updateProjectSettings(db, id, identity(request), update);
  });
  app.put(project + '/preview', { bodyLimit: 4 * 1024 * 1024 }, async request => {
    const { id } = await owner(request);
    if (!Buffer.isBuffer(request.body) || !request.body.length) throw new AppError(400, '请选择一张图标图片。');
    let icon: Buffer;
    try {
      const image = sharp(request.body, { limitInputPixels: 16_000_000 });
      if (!imageMimes.includes('image/' + (await image.metadata()).format)) throw new Error('Invalid icon');
      icon = await image.rotate().resize(128, 128, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 90 }).toBuffer();
    } catch { throw new AppError(415, '请选择可读取的 PNG、JPEG 或 WebP 图片。'); }
    await db.query('UPDATE projects SET icon=$2 WHERE id=$1', [id, icon]);
    return owner(request);
  });
  app.delete(project + '/preview', async request => {
    const { id } = await owner(request);
    await db.query('UPDATE projects SET icon=NULL WHERE id=$1', [id]);
    return owner(request);
  });
  app.post(project + '/folders', async request => {
    const { id, location } = await owner(request);
    const { folder } = z.object({ folder: folderPath.min(1) }).parse(request.body);
    if (location) await hostDirectoryOperation(location, 'mkdir', { relative: folder });
    await transaction(db, tx => recordFolders(tx, id, folder));
    return { folder };
  });
  app.post(project + '/library/change-entry', async request => {
    const { id } = await owner(request);
    const change = z.strictObject({ operationId: identifier, source: folderPath.min(1), target: folderPath.min(1).optional(),
      file: reference.extend({ sha256: z.string().regex(/^[a-f0-9]{64}$/) }).optional() }).parse(request.body);
    return changeLibraryEntry(db, id, identity(request), change);
  });

  app.post(project + '/assets', uploadBody, async (request, reply) => {
    const { id, location } = await owner(request);
    const { createOnly, ...input } = upload.extend({ createOnly: z.enum(['1', 'numbered']).optional() }).parse(request.query);
    if (!Buffer.isBuffer(request.body)) throw new AppError(400, '缺少素材内容。');
    const result = await saveAsset(db, files, { ...input, createOnly: Boolean(createOnly), numberOnConflict: createOnly === 'numbered',
      projectId: id, actor: identity(request), bytes: request.body, autoTag: await canAutoTag(identity(request), location) });
    return reply.code(201).send(result);
  });
  app.post(asset + '/versions', uploadBody, async (request, reply) => {
    const { id, location } = await owner(request);
    const { baseVersionId, ...input } = upload.extend({ baseVersionId: identifier }).parse(request.query);
    if (!Buffer.isBuffer(request.body)) throw new AppError(400, '缺少素材内容。');
    const base = { assetId: param(request, 'assetId'), versionId: baseVersionId };
    return reply.code(201).send(await saveAsset(db, files, { ...input, projectId: id, actor: identity(request), bytes: request.body, base, autoTag: await canAutoTag(identity(request), location) }));
  });
  app.post(asset + '/copy', async (request, reply) => {
    const { id } = await owner(request);
    const { versionId, ...input } = z.object({ operationId: identifier, versionId: identifier, filename: text(230), folder: folderPath.default('') }).parse(request.body);
    const source = { assetId: param(request, 'assetId'), versionId };
    return reply.code(201).send(await copyAsset(db, files, { ...input, projectId: id, actor: identity(request) }, source));
  });
  app.patch(asset, async request => {
    const { id } = await owner(request);
    const update = z.object({ name: text(100).optional(), description: z.string().max(4000).optional(), folder: folderPath.optional() }).parse(request.body);
    await updateAsset(db, id, param(request, 'assetId'), update);
    return { saved: true };
  });
  app.post(version + '/publish', async request => {
    const { id } = await owner(request);
    const ref = reference.parse(request.params);
    return transaction(db, async tx => {
      await publishDraft(tx, id, identity(request), ref);
      return loadVersion(tx, id, ref);
    });
  });
  app.post(version + '/restore', async request => {
    const { id } = await owner(request);
    const selected = reference.parse(request.params);
    const { operationId, baseVersionId } = z.object({ operationId: identifier, baseVersionId: identifier }).parse(request.body);
    const { version: source } = await loadVersion(db, id, selected);
    return saveAsset(db, files, { projectId: id, actor: identity(request), operationId, filename: source.filename, folder: '',
      bytes: await files.read(source.sha256, source.id), base: { assetId: selected.assetId, versionId: baseVersionId },
      note: `由 V${source.ordinal} 恢复的草稿`, provenance: { restoredVersion: source.id } });
  });
  app.post(version + '/trim', async (request, reply) => {
    const { id } = await owner(request);
    const base = reference.parse(request.params);
    const { operationId, start, end } = z.object({ operationId: identifier, start: z.number().min(0), end: z.number().positive() })
      .refine(range => hasMinimumClipDuration(range.start, range.end), '剪辑片段至少需要 0.05 秒。').parse(request.body);
    const { version: source } = await loadVersion(db, id, base);
    const bytes = await files.withVersionPath(source.sha256, source.id, path => trimMedia(path, source.mime, start, end, maxImageBytes));
    const note = '快速剪辑 ' + start.toFixed(3) + '–' + end.toFixed(3) + ' 秒';
    return reply.code(201).send(await saveAsset(db, files, { projectId: id, actor: identity(request), operationId, filename: source.filename,
      folder: '', bytes, base, note }));
  });

  app.post(tags, async request => createProjectTag(db, (await owner(request)).id, tagInput.parse(request.body)));
  app.patch(tags + '/:tagId', async request => updateProjectTag(db, (await owner(request)).id, param(request, 'tagId'), tagInput.parse(request.body)));
  app.delete(tags + '/:tagId', async (request, reply) => {
    await deleteProjectTag(db, (await owner(request)).id, param(request, 'tagId'));
    return reply.code(204).send();
  });
  app.post(groups, async (request, reply) => {
    await createTagGroup(db, (await owner(request)).id, z.object({ name: groupName }).parse(request.body).name);
    return reply.code(204).send();
  });
  app.patch(groups, async (request, reply) => {
    const { id } = await owner(request);
    const { previous, name } = z.object({ previous: groupName, name: groupName }).parse(request.body);
    await renameTagGroup(db, id, previous, name);
    return reply.code(204).send();
  });
  app.delete(groups, async (request, reply) => {
    await deleteTagGroup(db, (await owner(request)).id, z.object({ name: groupName }).parse(request.body).name);
    return reply.code(204).send();
  });
  app.put(asset + '/tags', async request => {
    const { id } = await owner(request);
    const { tags: list } = z.object({ tags: z.array(identifier).max(100) }).parse(request.body);
    await replaceTags(db, id, param(request, 'assetId'), list);
    return { saved: true };
  });
  app.patch(asset + '/tags', async request => {
    const { id } = await owner(request);
    const { tagId, selected } = z.object({ tagId: identifier, selected: z.boolean() }).parse(request.body);
    await setAssetTag(db, id, param(request, 'assetId'), tagId, selected);
    return { saved: true };
  });
  app.post(asset + '/match-tags', async request => {
    const { id, location } = await owner(request);
    if (!await canAutoTag(identity(request), location)) throw new AppError(503, '网页工作区尚未配置图像识别服务。');
    await retryTags(db, id, param(request, 'assetId'));
    return { queued: true };
  });
  app.post(version + '/comments', async request => {
    const { id } = await owner(request);
    const ref = reference.parse(request.params);
    await loadVersion(db, id, ref);
    const { text: message, region } = z.object({ text: text(4000), region: regionSchema.nullish() }).parse(request.body);
    return addComment(db, ref, identity(request), message, region ?? null);
  });
  app.patch(version + '/comments/:commentId', async request => {
    const { id } = await owner(request);
    const ref = reference.parse(request.params);
    await loadVersion(db, id, ref);
    const { resolved } = z.object({ resolved: z.boolean() }).parse(request.body);
    const saved = await db.query('UPDATE comments SET resolved=$3 WHERE version_id=$1 AND id=$2', [ref.versionId, param(request, 'commentId'), resolved]);
    if (!saved.rowCount) throw new AppError(404, '找不到可编辑的批注。');
    return { saved: true };
  });
  app.post(version + '/visual-notes', { bodyLimit: noteBodyLimit }, async request => {
    const { id } = await owner(request);
    const ref = reference.parse(request.params);
    await loadVersion(db, id, ref);
    return createVisualNote(db, id, identity(request), request.body, { versionId: ref.versionId });
  });
  app.get(project + '/visual-notes/:noteId/image', async (request, reply) => {
    const { id } = await owner(request);
    const { marked } = z.object({ marked: z.literal('1').optional() }).parse(request.query);
    return reply.type('image/png').send(await visualImage(db, id, param(request, 'noteId'), Boolean(marked), identity(request)));
  });
}
