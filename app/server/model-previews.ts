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

// These are the decoded JPEG values of the old blue-gray catalog backdrop.
const legacyMatte = [50, 54, 65];

function clearLegacyMatte(data: Buffer, width: number, height: number) {
  const pixels = width * height;
  const matchesMatte = (pixel: number, tolerance: number) =>
    legacyMatte.every((value, channel) => Math.abs(data[pixel * 4 + channel] - value) <= tolerance);
  if (![0, width - 1, pixels - width, pixels - 1].every(pixel => matchesMatte(pixel, 5))) return;
  const queue = new Uint32Array(pixels);
  let end = 0;
  function visit(pixel: number) {
    const alpha = pixel * 4 + 3;
    if (!data[alpha] || !matchesMatte(pixel, 14)) return;
    data[alpha] = 0;
    queue[end++] = pixel;
  }
  for (let x = 0; x < width; x++) { visit(x); visit(pixels - width + x); }
  for (let y = 1; y < height - 1; y++) { visit(y * width); visit(y * width + width - 1); }
  for (let head = 0; head < end; head++) {
    const pixel = queue[head];
    const x = pixel % width;
    if (x > 0) visit(pixel - 1);
    if (x < width - 1) visit(pixel + 1);
    if (pixel >= width) visit(pixel - width);
    if (pixel < pixels - width) visit(pixel + width);
  }

  // Recover coverage from the color of a solid neighbor when an edge was blended with the matte.
  const directions = [-1, 1, -width, width];
  const transparent = (pixel: number) => data[pixel * 4 + 3] === 0;
  for (let y = 3; y < height - 3; y++) for (let x = 3; x < width - 3; x++) {
    const pixel = y * width + x;
    if (transparent(pixel)) continue;
    for (const direction of directions) {
      const inner = pixel + direction * 2;
      if (!transparent(pixel - direction) || transparent(inner) || directions.some(step => transparent(inner + step))) continue;
      const delta = legacyMatte.map((value, channel) => data[inner * 4 + channel] - value);
      const strength = delta.reduce((sum, value) => sum + value * value, 0);
      if (strength < 576) continue;
      const observed = legacyMatte.map((value, channel) => data[pixel * 4 + channel] - value);
      const alpha = delta.reduce((sum, value, channel) => sum + value * observed[channel], 0) / strength;
      if (alpha <= 0 || alpha >= .95 || observed.some((value, channel) => Math.abs(value - delta[channel] * alpha) > 14)) continue;
      data.copy(data, pixel * 4, inner * 4, inner * 4 + 3);
      data[pixel * 4 + 3] = Math.max(1, Math.round(alpha * 255));
      break;
    }
  }
}

export async function modelCover(bytes: Buffer) {
  const { data, info: { width, height } } = await sharp(bytes).toColourspace('srgb').ensureAlpha()
    .raw().toBuffer({ resolveWithObject: true });
  if (!isPngModelView(bytes)) clearLegacyMatte(data, width, height);

  let left = width, right = -1, top = height, bottom = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!data[(y * width + x) * 4 + 3]) continue;
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  const image = sharp(data, { raw: { width, height, channels: 4 } });
  if (right < left) return image.png().toBuffer();
  const subjectWidth = right - left + 1, subjectHeight = bottom - top + 1;
  const horizontal = Math.max(2, Math.ceil(subjectWidth * .085));
  const vertical = Math.max(2, Math.ceil(subjectHeight * .085));
  return image.extract({ left, top, width: subjectWidth, height: subjectHeight })
    .extend({ left: horizontal, right: horizontal, top: vertical, bottom: vertical, background: '#00000000' }).png().toBuffer();
}
