import { useEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import type { Asset, Version } from '../shared/contracts.ts';
import { mediaKind } from '../shared/media.ts';
import { automaticFrameCount, defaultSequenceFps } from './sprite-sheet.ts';
import { Icon } from './workspace-chrome.tsx';

const icons = { model: 'box', audio: 'music', video: 'play', markdown: 'document' } as const;

let visibleSequences: IntersectionObserver | undefined;

function SequenceThumbnail({ version, alt, frames }: { version: Version; alt: string; frames: number }) {
  const wrapper = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const element = wrapper.current;
    if (!element) return;
    visibleSequences ??= new IntersectionObserver(entries => {
      for (const entry of entries) entry.target.toggleAttribute('data-visible', entry.isIntersecting);
    });
    visibleSequences.observe(element);
    return () => visibleSequences?.unobserve(element);
  }, []);
  return <span className="thumbnail-sequence" ref={wrapper} style={{
    '--frame-aspect': version.width / (version.height * frames),
    '--frame-count': frames,
    '--frame-duration': frames / defaultSequenceFps + 's',
  } as CSSProperties}>
    <span className="sequence-clip"><img className="sequence-strip" src={version.fileUrl} alt={alt} loading="lazy" draggable={false} /></span>
  </span>;
}

export function MediaThumbnail({ version, alt = '', asset }: { version: Version; alt?: string; asset?: Pick<Asset, 'name' | 'folder'> }) {
  const kind = mediaKind(version.mime);
  const frames = asset ? automaticFrameCount(version, asset) : 1;
  if (frames > 1) return <SequenceThumbnail version={version} alt={alt} frames={frames} />;
  if (kind === 'image' || version.thumbnailUrl) return <img src={version.thumbnailUrl ?? version.fileUrl} alt={alt} loading="lazy" draggable={false} />;
  return <span className="media-placeholder"><Icon name={kind ? icons[kind] : 'document'} /></span>;
}
