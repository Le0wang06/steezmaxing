// Fetch and decode one terrarium tile in a browser context (window or
// worker): the public bucket answers with Access-Control-Allow-Origin: *, and
// createImageBitmap + OffscreenCanvas work in both.

import { assertPlausibleHeights, decodeTerrariumPixels } from './terrarium.ts';
import { TILE_SIZE, tileKey, tileUrl } from './tileMath.ts';

const FETCH_TIMEOUT_MS = 15_000;
const MAX_ATTEMPTS = 3;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function decodeBlob(blob: Blob, label: string): Promise<Float32Array> {
  // colorSpaceConversion 'none' keeps the raw RGB bytes: any colour management
  // would corrupt the encoded heights.
  const bitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  try {
    if (bitmap.width !== TILE_SIZE || bitmap.height !== TILE_SIZE) {
      throw new Error(`Tile ${label} is ${bitmap.width}x${bitmap.height}, expected ${TILE_SIZE}x${TILE_SIZE}`);
    }
    const canvas = new OffscreenCanvas(TILE_SIZE, TILE_SIZE);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('This browser cannot read canvas pixels');
    ctx.drawImage(bitmap, 0, 0);
    const pixels = ctx.getImageData(0, 0, TILE_SIZE, TILE_SIZE).data;
    const heights = decodeTerrariumPixels(pixels, 4);
    assertPlausibleHeights(heights, label);
    return heights;
  } finally {
    bitmap.close();
  }
}

/** Fetches and decodes a tile with bounded retries and a per-attempt timeout. */
export async function fetchTerrariumTile(zoom: number, x: number, y: number, signal?: AbortSignal): Promise<Float32Array> {
  const key = tileKey(zoom, x, y);
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (signal?.aborted) throw new DOMException('Loading cancelled', 'AbortError');
    try {
      const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
      const res = await fetch(tileUrl(zoom, x, y), { mode: 'cors', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await decodeBlob(await res.blob(), key);
    } catch (err) {
      if (signal?.aborted) throw err;
      lastError = err;
      if (attempt < MAX_ATTEMPTS) await delay(400 * attempt);
    }
  }
  const reason = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(`Could not load elevation tile ${key} (${reason}).`);
}
