import type { ImageOutlineOptions, ImagePixels, ProcessedImage } from './image-processing.ts';

export const maxOutlineWidth = 128;

export function expandImageOutline(source: ImagePixels, {
  width: strokeWidth, color, solidColor = false, inwardOffset = 0, trimOutside = false,
}: ImageOutlineOptions): ProcessedImage {
  if (!Number.isSafeInteger(strokeWidth) || strokeWidth < 1 || strokeWidth > maxOutlineWidth ||
      !Number.isSafeInteger(inwardOffset) || inwardOffset < 0 || inwardOffset > maxOutlineWidth || !/^#[\da-f]{6}$/i.test(color)) {
    throw new RangeError('Invalid outline settings');
  }
  const padding = Math.max(0, strokeWidth - inwardOffset);
  const width = source.width + padding * 2, height = source.height + padding * 2;
  const pixels = source.data;
  const data = new Uint8ClampedArray(width * height * 4);
  let peakAlpha = 0;
  for (let row = 0; row < source.height; row++) {
    for (let x = 0; x < source.width; x++) {
      const original = (row * source.width + x) * 4;
      const alpha = pixels[original + 3];
      if (alpha === 0) continue;
      const offset = ((row + padding) * width + x + padding) * 4;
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
  const trim = trimOutside && inwardOffset > 0;
  if (trim) {
    for (let offset = 0; offset < data.length; offset += 4) {
      if (data[offset + 3] > 0 && data[offset + 3] < silhouetteAlpha) data.fill(0, offset, offset + 4);
    }
  }
  const rgb = [1, 3, 5].map(start => parseInt(color.slice(start, start + 2), 16));
  const covered = (x: number, y: number) => x >= 0 && x < source.width && y >= 0 && y < source.height &&
    pixels[(y * source.width + x) * 4 + 3] >= silhouetteAlpha;

  if (padding > 0) {
    visitStroke(width, height, 0, padding, (x, y) => covered(x - padding, y - padding), (x, y) => {
      const offset = (y * width + x) * 4;
      const alpha = solidColor ? 0 : data[offset + 3] / 255;
      data[offset] = rgb[0] + (data[offset] - rgb[0]) * alpha;
      data[offset + 1] = rgb[1] + (data[offset + 1] - rgb[1]) * alpha;
      data[offset + 2] = rgb[2] + (data[offset + 2] - rgb[2]) * alpha;
      data[offset + 3] = 255;
    });
  }
  if (inwardOffset > 0) {
    const innerStart = Math.max(0, inwardOffset - strokeWidth);
    const outsideSquared = innerStart ** 2;
    // A transparent border makes edge pixels reachable even if the source fills the canvas.
    visitStroke(source.width + 2, source.height + 2, trim ? 0 : innerStart, inwardOffset, (x, y) => !covered(x - 1, y - 1), (x, y, distanceSquared) => {
      const offset = ((y - 1 + padding) * width + x - 1 + padding) * 4;
      if (distanceSquared <= outsideSquared) {
        data.fill(0, offset, offset + 4);
        return;
      }
      data.set(rgb, offset);
      if (solidColor) data[offset + 3] = 255;
    });
  }
  return { width, height, data };
}

export function visitStroke(width: number, height: number, start: number, radius: number,
  isSeed: (x: number, y: number) => boolean, paint: (x: number, y: number, distanceSquared: number) => void) {
  // Store horizontal distances in pixels, capped one pixel beyond the supported radius.
  const nearest = new Uint8Array(width * height);
  const outside = radius + 1;
  for (let row = 0; row < height; row++) {
    const rowStart = row * width;
    let distance = outside;
    for (let x = 0; x < width; x++) {
      if (isSeed(x, row)) distance = 0;
      else if (distance < outside) distance++;
      nearest[rowStart + x] = distance;
    }
    distance = outside;
    for (let x = width - 1; x >= 0; x--) {
      if (nearest[rowStart + x] === 0) distance = 0;
      else if (distance < outside) distance++;
      if (distance < nearest[rowStart + x]) nearest[rowStart + x] = distance;
    }
  }

  // On each column, each row contributes a squared-distance parabola. Keep the rows on the lower envelope.
  const rows = new Int32Array(height);
  const boundaries = new Float64Array(height);
  const minSquared = start ** 2, maxSquared = radius ** 2;
  for (let x = 0; x < width; x++) {
    let count = 0;
    for (let row = 0; row < height; row++) {
      const horizontal = nearest[row * width + x];
      if (horizontal > radius) continue;
      let boundary = -Infinity;
      while (count > 0) {
        const previous = rows[count - 1];
        const previousHorizontal = nearest[previous * width + x];
        boundary = (row ** 2 + horizontal ** 2 - previous ** 2 - previousHorizontal ** 2) / (2 * (row - previous));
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
      while (closest + 1 < count && boundaries[closest + 1] <= y) closest++;
      const row = rows[closest];
      const distance = (y - row) ** 2 + nearest[row * width + x] ** 2;
      if (distance > minSquared && distance <= maxSquared) paint(x, y, distance);
    }
  }
}
