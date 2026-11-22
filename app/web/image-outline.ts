import type { ImageOutlineOptions, ImagePixels, ProcessedImage } from './image-processing.ts';

export const maxOutlineWidth = 128;

export function expandImageOutline(source: ImagePixels, { width: radius, color, solidColor = false }: ImageOutlineOptions): ProcessedImage {
  if (!Number.isSafeInteger(radius) || radius < 1 || radius > maxOutlineWidth || !/^#[\da-f]{6}$/i.test(color)) {
    throw new RangeError('Invalid outline settings');
  }
  const width = source.width + radius * 2, height = source.height + radius * 2;
  const pixels = source.data;
  const data = new Uint8ClampedArray(width * height * 4);
  let peakAlpha = 0;
  for (let row = 0; row < source.height; row++) {
    for (let x = 0; x < source.width; x++) {
      const original = (row * source.width + x) * 4;
      const alpha = pixels[original + 3];
      if (alpha === 0) continue;
      const offset = ((row + radius) * width + x + radius) * 4;
      data[offset] = pixels[original];
      data[offset + 1] = pixels[original + 1];
      data[offset + 2] = pixels[original + 2];
      data[offset + 3] = alpha;
      peakAlpha = Math.max(peakAlpha, alpha);
    }
  }
  if (peakAlpha === 0) return { width, height, data };
  // Ignore near-transparent background noise while allowing translucent artwork to define a contour.
  const silhouetteAlpha = Math.max(8, Math.ceil(peakAlpha / 2));
  const rgb = [1, 3, 5].map(start => parseInt(color.slice(start, start + 2), 16));
  const nearest = new Int32Array(width * source.height);

  // Find the closest covered pixel in each source row. Ignore candidates outside the stroke radius.
  for (let row = 0; row < source.height; row++) {
    const rowStart = row * width;
    let column = -Infinity;
    for (let x = 0; x < width; x++) {
      const sourceX = x - radius;
      if (sourceX >= 0 && sourceX < source.width && pixels[(row * source.width + sourceX) * 4 + 3] >= silhouetteAlpha) column = x;
      nearest[rowStart + x] = x - column <= radius ? column : -1;
    }
    column = Infinity;
    for (let x = width - 1; x >= 0; x--) {
      if (nearest[rowStart + x] === x) column = x;
      const left = nearest[rowStart + x];
      if (column - x <= radius && (left < 0 || column - x < x - left)) nearest[rowStart + x] = column;
    }
  }

  // On each column, each row contributes a squared-distance parabola. Keep the rows on the lower envelope.
  const rows = new Int32Array(source.height);
  const boundaries = new Float64Array(source.height);
  for (let x = 0; x < width; x++) {
    let count = 0;
    for (let row = 0; row < source.height; row++) {
      const column = nearest[row * width + x];
      if (column < 0) continue;
      let boundary = -Infinity;
      while (count > 0) {
        const previous = rows[count - 1];
        const previousColumn = nearest[previous * width + x];
        boundary = (row ** 2 + (x - column) ** 2 - previous ** 2 - (x - previousColumn) ** 2) / (2 * (row - previous));
        if (boundary > boundaries[count - 1]) break;
        count--;
      }
      rows[count] = row;
      boundaries[count] = count === 0 ? -Infinity : boundary;
      count++;
    }
    if (!count) continue;
    let closest = 0;
    for (let y = 0; y < height; y++) {
      const sourceY = y - radius;
      while (closest + 1 < count && boundaries[closest + 1] <= sourceY) closest++;
      const row = rows[closest];
      const column = nearest[row * width + x];
      const distance = (sourceY - row) ** 2 + (x - column) ** 2;
      if (distance === 0 || distance > radius ** 2) continue;
      const offset = (y * width + x) * 4;
      // In solid color mode, ignore source alpha within the stroke so each pixel uses the exact selected color.
      const alpha = solidColor ? 0 : data[offset + 3] / 255;
      data[offset] = rgb[0] + (data[offset] - rgb[0]) * alpha;
      data[offset + 1] = rgb[1] + (data[offset + 1] - rgb[1]) * alpha;
      data[offset + 2] = rgb[2] + (data[offset + 2] - rgb[2]) * alpha;
      data[offset + 3] = 255;
    }
  }
  return { width, height, data };
}
