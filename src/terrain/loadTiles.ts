// Browser tile loading: fetch terrarium PNGs straight from the public bucket
// (it answers with Access-Control-Allow-Origin: *), decode the pixels through
// a canvas, and build the terrain. Tiles are cached for the session.

import { assertPlausibleHeights, decodeTerrariumPixels } from './terrarium.ts';
import { TILE_SIZE, tileKey, tileUrl } from './tileMath.ts';
import { buildTerrain, layoutFor, tilesForLayout, type Terrain, type TileRequest } from './terrainSpec.ts';

export interface LoadProgress {
  readonly loaded: number;
  readonly total: number;
}

const FETCH_TIMEOUT_MS = 15_000;
const MAX_ATTEMPTS = 3;
const MAX_PARALLEL = 8;

const cache = new Map<string, Float32Array>();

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

async function fetchTile(t: TileRequest, signal: AbortSignal): Promise<Float32Array> {
  const key = tileKey(t.zoom, t.x, t.y);
  const cached = cache.get(key);
  if (cached) return cached;
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (signal.aborted) throw new DOMException('Loading cancelled', 'AbortError');
    try {
      const res = await fetch(tileUrl(t.zoom, t.x, t.y), {
        mode: 'cors',
        signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const heights = await decodeBlob(await res.blob(), key);
      cache.set(key, heights);
      return heights;
    } catch (err) {
      if (signal.aborted) throw err;
      lastError = err;
      if (attempt < MAX_ATTEMPTS) await delay(400 * attempt);
    }
  }
  const reason = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(`Could not load elevation tile ${key} (${reason}).`);
}

/** Fetches every tile a spot needs (bounded parallelism), reporting progress, then builds the terrain. */
export async function loadTerrain(
  lon: number,
  lat: number,
  onProgress: (p: LoadProgress) => void,
  signal: AbortSignal,
): Promise<Terrain> {
  const layout = layoutFor(lon, lat);
  const requests = tilesForLayout(layout);
  const total = requests.length;
  let loaded = 0;
  onProgress({ loaded, total });
  const queue = [...requests];
  const tiles = new Map<string, Float32Array>();
  const worker = async (): Promise<void> => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const heights = await fetchTile(next, signal);
      tiles.set(tileKey(next.zoom, next.x, next.y), heights);
      loaded++;
      onProgress({ loaded, total });
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_PARALLEL, total) }, worker));
  return buildTerrain(layout, (z, x, y) => tiles.get(tileKey(z, x, y)));
}
