import sharp from 'sharp';

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function isPngModelView(bytes: Buffer) {
  return bytes.subarray(0, pngSignature.length).equals(pngSignature);
}

export async function normalizeModelView(bytes: Buffer) {
  const image = sharp(bytes, { limitInputPixels: 1_048_576, failOn: 'warning' });
  const { format } = await image.metadata();
  image.resize(448, 448, { fit: 'inside', withoutEnlargement: true });
  if (format === 'png') return image.ensureAlpha().png().toBuffer();
  if (format === 'jpeg') return image.jpeg({ quality: 88 }).toBuffer();
  throw new Error('Invalid model preview format.');
}

export async function modelCover(bytes: Buffer) {
  if (isPngModelView(bytes)) return bytes;
  const { data, info: { width, height, channels } } = await sharp(bytes).ensureAlpha()
    .raw().toBuffer({ resolveWithObject: true });
  const pixels = width * height;
  const queue = new Uint32Array(pixels);
  // Older catalog views used a fixed blue-gray backdrop and JPEG compression.
  const matte = [50, 54, 65];
  const matchesMatte = (index: number, tolerance: number) => {
    const start = index * channels;
    return matte.every((value, channel) => Math.abs(data[start + channel] - value) <= tolerance);
  };
  let end = 0;
  function visit(index: number) {
    const alpha = index * channels + 3;
    if (!data[alpha] || !matchesMatte(index, 14)) return;
    data[alpha] = 0;
    queue[end++] = index;
  }
  if ([0, width - 1, pixels - width, pixels - 1].every(index => matchesMatte(index, 5))) {
    for (let x = 0; x < width; x++) { visit(x); visit(pixels - width + x); }
    for (let y = 1; y < height - 1; y++) { visit(y * width); visit(y * width + width - 1); }
    for (let head = 0; head < end; head++) {
      const index = queue[head];
      const x = index % width;
      if (x > 0) visit(index - 1);
      if (x < width - 1) visit(index + 1);
      if (index >= width) visit(index - width);
      if (index < pixels - width) visit(index + width);
    }
  }
  return sharp(data, { raw: { width, height, channels } }).png().toBuffer();
}
