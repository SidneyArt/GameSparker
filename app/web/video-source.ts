export function waitForVideo(video: HTMLVideoElement, event: 'loadeddata' | 'seeked' | 'ended', signal: AbortSignal, timeout?: number) {
  const deadline = timeout ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : signal;
  return new Promise<void>((resolve, reject) => {
    const listeners = new AbortController();
    const options = { once: true, signal: listeners.signal };
    const fail = () => finish(new Error('无法读取或定位视频帧。'));
    const abort = () => signal.aborted ? finish(signal.reason) : fail();
    function finish(error?: unknown) {
      listeners.abort();
      if (error) reject(error);
      else resolve();
    }
    if (deadline.aborted) { abort(); return; }
    if (video.error) { fail(); return; }
    video.addEventListener(event, () => finish(), options);
    video.addEventListener('error', fail, options);
    deadline.addEventListener('abort', abort, options);
  });
}

export async function seekVideo(video: HTMLVideoElement, seconds: number, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!video.seeking && Math.abs(video.currentTime - seconds) < .0001 && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) return;
  const reached = waitForVideo(video, 'seeked', signal, 20_000);
  video.currentTime = seconds;
  await reached;
}

export async function finiteVideoDuration(video: HTMLVideoElement, signal: AbortSignal) {
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) await waitForVideo(video, 'loadeddata', signal, 20_000);
  let duration = video.duration;
  if (!Number.isFinite(duration)) {
    // Streaming WebM sometimes reports its duration only after seeking to the end.
    const previous = video.currentTime;
    await seekVideo(video, 1e10, signal);
    duration = Number.isFinite(video.duration) ? video.duration : video.currentTime;
    await seekVideo(video, previous, signal);
  }
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('无法确定视频长度。');
  return duration;
}
