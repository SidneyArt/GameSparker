import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { z } from 'zod';
import type pg from 'pg';
import { markBadge, markBadgeTextColor, markCaption, markColorPattern, markInk, markPath, markStroke, maxMarkComment, maxMarkText } from '../shared/visual-annotations.ts';
import type { CandidateKind, VisualMark, VisualNote } from '../shared/visual-annotations.ts';
import { AppError } from './config.ts';
import { transaction, type Executor } from './database.ts';
import { reservedStageBytes, versionObjectBytes } from './trial-budget.ts';

const unit = z.number().min(0).max(1);
const point = z.object({ x: unit, y: unit });
const color = z.string().regex(markColorPattern).optional();
const label = z.string().trim().min(1).max(maxMarkText).regex(/^[^\p{Cc}\uFFFE\uFFFF]+$/u);
const numbering = { number: z.number().int().min(1).max(100).optional(), comment: z.string().trim().max(maxMarkComment).optional() };
const mark = z.union([
  z.object({ type: z.literal('rect'), points: z.array(point).length(2), color, text: label.optional(), ...numbering }),
  z.object({ type: z.literal('arrow'), points: z.array(point).length(2), color, ...numbering }),
  z.object({ type: z.literal('pen'), points: z.array(point).min(2).max(4096), color, ...numbering }),
  z.object({ type: z.literal('text'), points: z.array(point).length(1), color, text: label }),
]);
export const noteInput = z.object({
  text: z.string().trim().max(4000), source: z.string().trim().max(1000),
  marks: z.array(mark).max(100).refine(items => items.reduce((n, item) => n + item.points.length, 0) <= 20000),
  width: z.number().int().positive().max(4096), height: z.number().int().positive().max(4096),
  image: z.string().max(Math.ceil(8 * 1024 ** 2 / 3) * 4 + 40).regex(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/),
}).refine(value => value.width * value.height <= 12_582_912 && Boolean(value.text || value.marks.length));
export const candidateKind = z.enum(['image','model','game','file']);
export const noteBodyLimit = 12 * 1024 ** 2;

// Metadata is safe to include in gallery responses and immutable turn snapshots.
export const noteJson = `jsonb_build_object('id',n.id,'text',n.text,'source',n.source,'marks',n.marks,
  'width',n.width,'height',n.height,'imageUrl','/api/projects/'||n.project_id||'/visual-notes/'||n.id||'/image')`;
const savedVersions = (kind: CandidateKind) => ({
  image: "candidate#>>'{saved,versionId}'",
  model: "blender_model#>>'{saved,glb,versionId}', blender_model#>>'{saved,fbx,versionId}'",
  game: "html_game#>>'{saved,versionId}'",
  file: 'NULL::text',
})[kind];
const outputVersions = (kind: CandidateKind) => kind === 'model'
  ? "data#>>'{model,saved,glb,versionId}', data#>>'{model,saved,fbx,versionId}'"
  : `data#>>'{${kind},saved,versionId}'`;

async function linkNote(db: Executor, versionId: string, noteId: string) {
  await db.query('SELECT id FROM asset_versions WHERE id=$1 FOR UPDATE', [versionId]);
  await db.query(`INSERT INTO comments(id,version_id,number,author,text,visual_note_id)
    SELECT $3,$1,(SELECT COALESCE(MAX(number),0)+1 FROM comments WHERE version_id=$1),author,text,id
    FROM visual_notes WHERE id=$2 ON CONFLICT(version_id,visual_note_id) DO NOTHING`, [versionId, noteId, randomUUID()]);
}

export async function copyCandidateNotes(db: Executor, runId: string, versionId: string, kind: CandidateKind = 'model', outputId?: string) {
  await db.query('SELECT id FROM agent_runs WHERE id=$1 FOR UPDATE', [runId]);
  const notes = await db.query<{ id: string }>(`SELECT id FROM visual_notes WHERE run_id=$1 AND kind=$2
    AND output_id IS NOT DISTINCT FROM $3::uuid ORDER BY created_at,id`, [runId,kind,outputId]);
  for (const note of notes.rows) await linkNote(db, versionId, note.id);
}

export async function candidateNotes(db: Executor, runId: string, kind: CandidateKind, outputId?: string) {
  return (await db.query<{ note: VisualNote }>(`SELECT ${noteJson} AS note FROM visual_notes n
    WHERE run_id=$1 AND kind=$2 AND output_id IS NOT DISTINCT FROM $3::uuid ORDER BY created_at,id`,
  [runId,kind,outputId])).rows.map(row => row.note);
}

export async function createVisualNote(pool: pg.Pool, projectId: string, login: string, raw: unknown,
  source: { versionId: string } | { runId: string; kind: CandidateKind; outputId?: string }) {
  const input = noteInput.parse(raw);
  const bytes = Buffer.from(input.image.slice(input.image.indexOf(',') + 1), 'base64');
  let png: Buffer;
  try {
    const decoder = sharp(bytes, { limitInputPixels: 12_582_912, failOn: 'warning' });
    const info = await decoder.metadata();
    if (!['png','jpeg','webp'].includes(info.format ?? '') || info.width !== input.width || info.height !== input.height || (info.pages ?? 1) !== 1) {
      throw new Error('Unexpected image dimensions or format');
    }
    png = await decoder.png().toBuffer();
  } catch { throw new AppError(422, '无法读取批注底图，请重新截取当前画面。'); }
  return transaction(pool, async db => {
    const id = randomUUID();
    await db.query('SELECT id FROM projects WHERE id=$1 FOR UPDATE', [projectId]);
    const quota = (await db.query<{ fits: boolean }>(`SELECT ${versionObjectBytes} + ${reservedStageBytes} + $2 <= quota_bytes AS fits
      FROM projects WHERE id=$1`, [projectId,png.length])).rows[0];
    if (!quota?.fits) throw new AppError(409, '工程剩余空间不足以保存批注截图。');
    let versionIds: string[];
    if ('runId' in source) {
      const legacy = (await db.query<{ saved: string[] }>(`SELECT array_remove(ARRAY[${savedVersions(source.kind)}],NULL) AS saved
        FROM agent_runs WHERE id=$1 FOR UPDATE`, [source.runId])).rows[0]?.saved ?? [];
      versionIds = source.outputId ? (await db.query<{ saved: string[] }>(`SELECT array_remove(ARRAY[${outputVersions(source.kind)}],NULL) AS saved
        FROM agent_outputs WHERE run_id=$1 AND id=$2`, [source.runId,source.outputId])).rows[0]?.saved ?? [] : legacy;
    } else versionIds = [source.versionId];
    const note = (await db.query<{ note: VisualNote }>(`INSERT INTO visual_notes AS n
      (id,project_id,author,run_id,kind,text,source,marks,width,height,image,output_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
      RETURNING ${noteJson} AS note`, [id,projectId,login,'runId' in source ? source.runId : null,'kind' in source ? source.kind : null,
      input.text,input.source,JSON.stringify(input.marks),input.width,input.height,png,'outputId' in source ? source.outputId : null])).rows[0].note;
    for (const versionId of versionIds) await linkNote(db, versionId, id);
    return note;
  });
}

export async function renderMarkedImage(image: Buffer, width: number, height: number, marks: VisualMark[]) {
  if (!marks.length) return image;
  const paths = marks.map(mark => {
    const ink = markInk(mark);
    const path = mark.type === 'text' ? '' : `<path stroke="${ink}" d="${markPath(mark,width,height)}"/>`;
    const caption = markCaption(mark,width,height);
    if (!caption?.text) return path;
    const text = caption.text.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    return path + `<text fill="${ink}" font-family="sans-serif" font-size="${caption.size}" x="${caption.x}" y="${caption.y + caption.size}">${text}</text>`;
  }).join('');
  const badges = marks.map(mark => {
    const badge = markBadge(mark, width, height);
    if (!badge) return '';
    const { x, y, radius, number } = badge;
    return '<circle cx="' + x + '" cy="' + y + '" r="' + radius + '" fill="' + markInk(mark) + '"/>'
      + '<text x="' + x + '" y="' + (y + radius * .41) + '" text-anchor="middle" font-family="sans-serif" font-weight="600"'
      + ' font-size="' + radius * 1.2 + '" fill="' + markBadgeTextColor(mark) + '">' + number + '</text>';
  }).join('');
  const overlay = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><g fill="none"
    stroke-width="${markStroke(width,height)}" stroke-linejoin="round" stroke-linecap="round">${paths}</g>${badges}</svg>`);
  return sharp(image).composite([{ input: overlay }]).png().toBuffer();
}

export async function visualImage(db: Executor, projectId: string, id: string, marked: boolean, login: string) {
  const row = (await db.query<{ image: Buffer; width: number; height: number; marks: VisualMark[] }>(`SELECT image,width,height,marks FROM visual_notes n
    WHERE id=$1 AND project_id=$2 AND (author=$3 OR EXISTS(SELECT 1 FROM comments WHERE visual_note_id=n.id))`, [id,projectId,login])).rows[0];
  if (!row) throw new AppError(404, '找不到此画面批注。');
  return marked ? renderMarkedImage(row.image,row.width,row.height,row.marks) : row.image;
}
