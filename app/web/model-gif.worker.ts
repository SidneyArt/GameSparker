import { applyPalette, GIFEncoder, quantize } from 'gifenc';

export type GifMessage = { frame: ArrayBuffer; width: number; height: number; delay: number } | { finish: true };

const encoder = GIFEncoder();
self.addEventListener('message', (event: MessageEvent<GifMessage>) => {
  const message = event.data;
  if ('finish' in message) {
    encoder.finish();
    const result = encoder.bytes().buffer;
    self.postMessage(result, { transfer: [result] });
    return;
  }
  const rgba = new Uint8ClampedArray(message.frame);
  const palette = quantize(rgba, 256);
  encoder.writeFrame(applyPalette(rgba, palette), message.width, message.height, { palette, delay: message.delay });
  self.postMessage(null);
});
