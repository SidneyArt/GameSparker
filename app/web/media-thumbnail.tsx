import type { Version } from '../shared/contracts.ts';
import { mediaKind } from '../shared/media.ts';
import { Icon } from './workspace-chrome.tsx';

const icons = { model: 'box', audio: 'music', video: 'play', markdown: 'document' } as const;

export function MediaThumbnail({ version, alt = '' }: { version: Version; alt?: string }) {
  const kind = mediaKind(version.mime);
  if (kind === 'image' || version.thumbnailUrl) return <img src={version.thumbnailUrl ?? version.fileUrl} alt={alt} loading="lazy" draggable={false} />;
  return <span className="media-placeholder"><Icon name={kind ? icons[kind] : 'document'} /></span>;
}
