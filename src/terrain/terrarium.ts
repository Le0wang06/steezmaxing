import { TILE_SIZE } from './tileMath.ts';

/** Mapzen terrarium encoding: metres = R * 256 + G + B / 256 - 32768. */
export function decodeTerrarium(r: number, g: number, b: number): number {
  return r * 256 + g + b / 256 - 32768;
}

/**
 * Decodes a 256x256 terrarium tile from raw pixel bytes into metres.
 * `channels` is 4 for RGBA (canvas ImageData) or 3 for RGB.
 */
export function decodeTerrariumPixels(
  data: ArrayLike<number>,
  channels: 3 | 4,
  width = TILE_SIZE,
  height = TILE_SIZE,
): Float32Array {
  const expected = width * height * channels;
  if (data.length < expected) {
    throw new Error(`Terrarium tile has ${data.length} bytes, expected at least ${expected}`);
  }
  const out = new Float32Array(width * height);
  for (let i = 0, p = 0; i < out.length; i++, p += channels) {
    out[i] = decodeTerrarium(data[p] ?? 0, data[p + 1] ?? 0, data[p + 2] ?? 0);
  }
  return out;
}

/** Heights outside this band mean the tile is not terrarium data (or is corrupt). */
export const PLAUSIBLE_MIN_M = -11_500;
export const PLAUSIBLE_MAX_M = 9_000;

export function assertPlausibleHeights(heights: Float32Array, label: string): void {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < heights.length; i++) {
    const h = heights[i] ?? 0;
    if (h < min) min = h;
    if (h > max) max = h;
  }
  if (!(min >= PLAUSIBLE_MIN_M && max <= PLAUSIBLE_MAX_M)) {
    throw new Error(`Tile ${label} decoded to implausible heights (${min.toFixed(0)}..${max.toFixed(0)} m)`);
  }
}
