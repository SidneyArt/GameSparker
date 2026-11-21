import { frozen, viewCanvas } from './visual-annotation.tsx';

interface CroppableTrack extends MediaStreamTrack { cropTo?(target: unknown): Promise<void> }
interface CaptureEnvironment {
  CropTarget?: { fromElement(element: HTMLElement): Promise<unknown> };
  ImageCapture?: new(track: MediaStreamTrack) => { grabFrame(): Promise<ImageBitmap> };
}

export async function captureHtmlFrame(frame: HTMLElement, source: string) {
  const { CropTarget: api, ImageCapture: frames } = window as unknown as CaptureEnvironment;
  if (!api?.fromElement || !navigator.mediaDevices?.getDisplayMedia) throw new Error('当前浏览器不支持区域捕获，请选择「导入截图批注」。');
  const stream = await navigator.mediaDevices.getDisplayMedia({ audio: false, video: { displaySurface: 'browser' },
    preferCurrentTab: true } as DisplayMediaStreamOptions);
  try {
    const track = stream.getVideoTracks()[0] as CroppableTrack | undefined;
    if (!track?.cropTo || track.getSettings().displaySurface !== 'browser') throw new Error('请选择当前 GameSparker 标签页。');
    try { await track.cropTo(await api.fromElement(frame)); }
    catch { throw new Error('请选择当前 GameSparker 标签页，以截取试玩画面。'); }
    if (!frames) throw new Error('当前浏览器无法读取已选择的画面，请导入截图。');
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bitmap = await Promise.race([new frames(track).grabFrame(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('未能读取当前帧，可以重试或导入截图。')), 5000);
    })]).finally(() => clearTimeout(timer));
    try {
      const canvas = viewCanvas(bitmap.width, bitmap.height);
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return frozen(canvas, source);
    } finally { bitmap.close(); }
  } finally {
    stream.getTracks().forEach(track => track.stop());
  }
}
