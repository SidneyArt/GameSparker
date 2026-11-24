import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { Asset, Version } from '../shared/contracts.ts';
import { mediaKind } from '../shared/media.ts';
import { automaticFrameCount, defaultSequenceFps } from './sprite-sheet.ts';
import { Icon } from './workspace-chrome.tsx';

const icons = { image: 'image', model: 'box', audio: 'music', video: 'play', markdown: 'document', html: 'code', whiteboard: 'whiteboard' } as const;

export function mediaIcon(mime: string) {
  const kind = mediaKind(mime);
  return kind ? icons[kind] : 'document';
}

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

function VideoThumbnail({ src, alt }: { src?: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  return src && !failed
    ? <img className="video-poster" src={src} alt={alt} loading="lazy" draggable={false} onError={() => setFailed(true)} />
    : <span className="media-placeholder"><Icon name="play" /></span>;
}

export function MediaThumbnail({ version, alt = '', asset }: { version: Version; alt?: string; asset?: Pick<Asset, 'name' | 'folder'> }) {
  const kind = mediaKind(version.mime);
  if (kind === 'video') return <VideoThumbnail key={version.thumbnailUrl} src={version.thumbnailUrl} alt={alt} />;
  const frames = asset ? automaticFrameCount(version, asset) : 1;
  if (frames > 1) return <SequenceThumbnail version={version} alt={alt} frames={frames} />;
  if (kind === 'image' || version.thumbnailUrl) return <img className={kind === 'model' ? 'model-thumbnail' : undefined}
    src={version.rasterThumbnailUrl ?? version.thumbnailUrl ?? version.fileUrl} alt={alt} loading="lazy" decoding="async" draggable={false}
    onError={version.rasterThumbnailUrl ? event => {
      const img = event.currentTarget;
      if (img.getAttribute('src') === version.rasterThumbnailUrl) img.src = version.fileUrl;
    } : undefined} />;
  return <span className="media-placeholder"><Icon name={mediaIcon(version.mime)} /></span>;
}
