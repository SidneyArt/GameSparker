import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Project, Version } from '../shared/contracts.ts';
import { asepriteMime, mediaKind } from '../shared/media.ts';
import { asepriteImage, asepriteInfo } from './aseprite.ts';
import { AppError } from './config.ts';
import type { Executor } from './database.ts';
import type { FileObjects } from './files.ts';
import { identifier, loadVersion } from './library.ts';
import { isPngModelView, modelCover, normalizeModelView } from './model-previews.ts';

const versionPath = '/api/projects/:projectId/assets/:assetId/versions/:versionId';
const reference = z.object({ assetId: identifier, versionId: identifier });
const modelViews = z.strictObject({ views: z.array(z.string().min(1).max(640 * 1024)).min(1).max(4) });
const spriteFrame = z.object({ frame: z.coerce.number().int().min(0).max(1999) });
type RequireAccess = (request: FastifyRequest) => Promise<{ project: Project; showcase?: unknown }>;

export async function readStudioModelThumbnail(db: Executor, versionId: string): Promise<Buffer | undefined> {
  const { rows: [row] } = await db.query<{ thumb: Buffer; ready: boolean }>(
    'SELECT COALESCE(cover, views[1]) AS thumb, cover IS NOT NULL AS ready FROM model_previews WHERE version_id=$1', [versionId]);
  if (row) return row.ready ? row.thumb : modelCover(row.thumb);
}

export async function studioRasterInput(files: FileObjects, version: Pick<Version, 'mime' | 'sha256' | 'id'>) {
  const bytes = await files.read(version.sha256, version.id);
  return version.mime === asepriteMime ? asepriteImage(bytes) : bytes;
}

export function studioMediaRoutes(app: FastifyInstance, db: Executor, files: FileObjects, requireAccess: RequireAccess) {
  async function versionFor(request: FastifyRequest, write = false) {
    const { project, showcase } = await requireAccess(request);
    if (write && (showcase || project.role !== 'owner')) throw new AppError(403, '当前角色没有此操作权限。');
    return (await loadVersion(db, project.id, reference.parse(request.params))).version;
  }

  async function spriteFor(request: FastifyRequest) {
    const version = await versionFor(request);
    if (version.mime !== asepriteMime) throw new AppError(415, '此素材不是 Aseprite 文件。');
    return files.read(version.sha256, version.id);
  }

  app.post(versionPath + '/model-previews', { bodyLimit: 3 * 1024 * 1024 }, async request => {
    const version = await versionFor(request, true);
    if (mediaKind(version.mime) !== 'model') throw new AppError(415, '此素材不是 3D 模型。');
    const { views } = modelViews.parse(request.body);
    const images: Buffer[] = [];
    let cover: Buffer | null = null;
    try {
      for (const view of views) images.push(await normalizeModelView(Buffer.from(view, 'base64')));
      if (isPngModelView(images[0])) cover = await modelCover(images[0]);
    } catch { throw new AppError(422, '无法读取 3D 预览图。'); }
    await db.query(`INSERT INTO model_previews (version_id,views,cover) VALUES ($1,$2,$3)
      ON CONFLICT (version_id) DO UPDATE SET cover=EXCLUDED.cover
      WHERE model_previews.cover IS NULL AND EXCLUDED.cover IS NOT NULL`, [version.id, images, cover]);
    return { saved: true };
  });

  app.get(versionPath + '/sprite-info', async request => {
    return asepriteInfo(await spriteFor(request)).frames.map(frame => frame.duration);
  });

  app.get(versionPath + '/sprite-frames/:frame', async (request, reply) => {
    const { frame } = spriteFrame.parse(request.params);
    const png = await asepriteImage(await spriteFor(request), frame);
    return reply.type('image/png').header('Cache-Control', 'private, no-store').send(png);
  });
}
