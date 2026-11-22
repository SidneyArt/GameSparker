import { z } from 'zod';
import { maxAgentAttachmentAnnotationChars, maxAgentAttachmentBytes, maxAgentReferences } from '../shared/contracts.ts';
import type { ReferenceSnapshot } from '../shared/contracts.ts';
import { formatForFilename, imageMimes } from '../shared/media.ts';
import { AppError } from './config.ts';
import { inspectImage, sha256 } from './files.ts';
import type { Executor } from './database.ts';

export const agentAttachmentsSchema = z.array(z.object({
  id: z.uuid(),
  filename: z.string().trim().min(1).max(230).refine(name => !/[\\/\u0000-\u001f\u007f]/.test(name) && name !== '.' && name !== '..'),
  data: z.base64().min(4).max(Math.ceil(maxAgentAttachmentBytes / 3) * 4),
  annotation: z.string().trim().min(1).max(maxAgentAttachmentAnnotationChars).optional(),
})).max(maxAgentReferences).refine(items => new Set(items.map(item => item.id.toLowerCase())).size === items.length, '请避免重复引用同一附件。');
export type AttachmentInput = z.infer<typeof agentAttachmentsSchema>;

export const storedAttachmentBytes = `COALESCE((SELECT SUM(octet_length(att.content)) FROM agent_run_attachments att
  JOIN agent_runs r ON r.id=att.run_id JOIN conversations c ON c.id=r.conversation_id WHERE c.project_id=$1),0)`;

export async function prepareAttachments(input: AttachmentInput, projectId: string, runId: string, author: string) {
  const files = input.map(item => ({
    id: item.id.toLowerCase(), filename: item.filename.normalize('NFC'), bytes: Buffer.from(item.data, 'base64'), annotation: item.annotation,
  }));
  if (files.reduce((total, file) => total + file.bytes.length, 0) > maxAgentAttachmentBytes) {
    throw new AppError(413, '外部附件合计上限为 8 MiB。');
  }
  const prepared: { bytes: Buffer; ref: ReferenceSnapshot }[] = [];
  for (const { id, filename, bytes, annotation } of files) {
    const mime = formatForFilename(filename)?.[1] ?? '';
    const signature = bytes.subarray(0, 12);
    const isImage = imageMimes.includes(mime) || signature.subarray(0, 4).equals(Buffer.from([137, 80, 78, 71]))
      || signature.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
      || (signature.toString('latin1', 0, 4) === 'RIFF' && signature.toString('latin1', 8, 12) === 'WEBP');
    const object = isImage ? await inspectImage(bytes)
      : { mime: 'application/octet-stream', bytes: bytes.length, sha256: sha256(bytes), width: 0, height: 0, alpha: false };
    prepared.push({ bytes, ref: {
      external: true, assetId: id, versionId: id, name: filename, comments: [], ...(annotation && { annotation }),
      version: { ...object, id, ordinal: 1, baseId: null, state: 'draft', filename, author, note: '',
        createdAt: new Date().toISOString(), fileUrl: `/api/projects/${projectId}/runs/${runId}/attachments/${id}` },
    } });
  }
  return prepared;
}

export async function readRunAttachment(db: Executor, runId: string, ref: ReferenceSnapshot) {
  if (!ref.external) throw new AppError(404, '找不到本轮附件。');
  const row = (await db.query<{ content: Buffer }>(
    'SELECT content FROM agent_run_attachments WHERE run_id=$1 AND id=$2', [ref.attachmentRunId ?? runId, ref.versionId])).rows[0];
  if (!row) throw new AppError(404, '找不到本轮附件。');
  return row.content;
}

export function attachmentExcerpt(bytes: Buffer, offset = 0, length = 4000) {
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return undefined; }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) return undefined;
  const end = offset + length;
  return { text: text.slice(offset, end), nextOffset: end < text.length ? end : undefined };
}
