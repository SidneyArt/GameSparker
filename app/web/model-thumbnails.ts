import { useEffect, useEffectEvent, useMemo, useRef } from 'react';
import type { Asset, Version } from '../shared/contracts.ts';
import { mediaFormats, mediaKind } from '../shared/media.ts';
import { api, json } from './api.ts';

const retryDelay = [10_000, 30_000];

export function saveModelPictures(fileUrl: string, views: string[], signal?: AbortSignal) {
  return api(fileUrl.slice(4).replace(/\/file$/, '/model-previews'), { ...json('POST', { views }), signal });
}

export function useModelThumbnails(assets: Asset[], active: boolean, refresh: () => Promise<void>) {
  const missing = useMemo(() => assets.flatMap(({ latest }) => !latest.thumbnailUrl && mediaKind(latest.mime) === 'model'
    && latest.mime !== mediaFormats.blend[1] ? [latest] : []), [assets]);
  const attempts = useRef(new Map<string, { failures: number; retryAt: number }>());
  const task = useRef(Promise.resolve());
  const wake = useRef<() => void>(undefined);
  const readVersions = useEffectEvent(() => missing);
  const refreshGallery = useEffectEvent(refresh);

  useEffect(() => {
    if (!active) return;
    const request = new AbortController();
    let busy = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    function schedule(delay = 0) {
      clearTimeout(timer);
      if (!busy && !request.signal.aborted) timer = setTimeout(start, delay);
    }

    function start() {
      busy = true;
      task.current = task.current.then(processNext).then(delay => {
        busy = false;
        if (delay !== undefined) schedule(delay);
      });
    }

    async function processNext() {
      if (request.signal.aborted) return;
      const now = Date.now();
      let retryAt = Infinity;
      let next: Version | undefined;
      for (const version of readVersions()) {
        const due = attempts.current.get(version.id)?.retryAt ?? 0;
        if (due <= now) { next = version; break; }
        retryAt = Math.min(retryAt, due);
      }
      if (!next) {
        return Number.isFinite(retryAt) ? Math.max(0, retryAt - Date.now()) : undefined;
      }
      try {
        const { renderModelPictures } = await import('./model-scene.ts');
        const views = await renderModelPictures(next, request.signal);
        if (readVersions().some(version => version.id === next.id)) {
          const signal = AbortSignal.any([request.signal, AbortSignal.timeout(30_000)]);
          await saveModelPictures(next.fileUrl, views, signal);
          attempts.current.set(next.id, { failures: 0, retryAt: Infinity });
          await refreshGallery().catch(() => {});
        }
      } catch {
        if (!request.signal.aborted) {
          const failures = (attempts.current.get(next.id)?.failures ?? 0) + 1;
          attempts.current.set(next.id, { failures, retryAt: Date.now() + (retryDelay[failures - 1] ?? Infinity) });
        }
      }
      return 0;
    }

    wake.current = schedule;
    schedule();
    return () => { request.abort(); clearTimeout(timer); wake.current = undefined; };
  }, [active]);

  useEffect(() => {
    if (!active) return;
    const ids = new Set(missing.map(version => version.id));
    for (const id of attempts.current.keys()) if (!ids.has(id)) attempts.current.delete(id);
    wake.current?.();
  }, [active, missing]);
}
