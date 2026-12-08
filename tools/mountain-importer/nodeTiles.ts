// Node-side tile loading for scripts and offline checks: fetch, cache on disk
// under .cache/tiles in the repo (git-ignored; STEEZ_TILE_CACHE names another
// folder), decode with pngjs. Fetching is polite: at most MAX_IN_FLIGHT
// requests at once, with a growing pause before each retry.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pngjs from 'pngjs';
import { assertPlausibleHeights, decodeTerrariumPixels } from '../../src/geospatial/terrarium.ts';
import { TILE_SIZE, tileKey, tileUrl } from '../../src/geospatial/tileMath.ts';
import { buildTerrain, layoutFor, tilesForLayout, type Terrain } from '../../src/geospatial/terrainSpec.ts';

export const CACHE_DIR = process.env['STEEZ_TILE_CACHE'] ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.cache', 'tiles');
const FETCH_TIMEOUT_MS = 20_000;
const MAX_ATTEMPTS = 4;
const MAX_IN_FLIGHT = 4;

let inFlight = 0;
const waiting: Array<() => void> = [];

/** Runs `job` with at most MAX_IN_FLIGHT network fetches going at once. */
async function limited<T>(job: () => Promise<T>): Promise<T> {
  if (inFlight >= MAX_IN_FLIGHT) await new Promise<void>((resolve) => waiting.push(resolve));
  inFlight++;
  try {
    return await job();
  } finally {
    inFlight--;
    waiting.shift()?.();
  }
}

export function decodePngTile(buffer: Buffer, label: string): Float32Array {
  const png = pngjs.PNG.sync.read(buffer);
  if (png.width !== TILE_SIZE || png.height !== TILE_SIZE) {
    throw new Error(`Tile ${label} is ${png.width}x${png.height}, expected ${TILE_SIZE}x${TILE_SIZE}`);
  }
  const heights = decodeTerrariumPixels(png.data, 4);
  assertPlausibleHeights(heights, label);
  return heights;
}

async function fetchTileBytes(zoom: number, x: number, y: number): Promise<Buffer> {
  const cachePath = join(CACHE_DIR, `${zoom}-${x}-${y}.png`);
  try {
    return await readFile(cachePath);
  } catch {
    // Not cached yet.
  }
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const buf = await limited(async () => {
        const res = await fetch(tileUrl(zoom, x, y), { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
        if (!res.ok) throw new Error(`HTTP ${res.status} for ${tileKey(zoom, x, y)}`);
        return Buffer.from(await res.arrayBuffer());
      });
      await mkdir(CACHE_DIR, { recursive: true });
      // Write then rename, so a run stopped half way never leaves a torn tile in the cache.
      await writeFile(`${cachePath}.part`, buf);
      await rename(`${cachePath}.part`, cachePath);
      return buf;
    } catch (err) {
      lastError = err;
      await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
    }
  }
  throw new Error(`Could not fetch tile ${tileKey(zoom, x, y)} after ${MAX_ATTEMPTS} attempts: ${String(lastError)}`);
}

export async function loadTerrainNode(lon: number, lat: number): Promise<Terrain> {
  const layout = layoutFor(lon, lat);
  const tiles = new Map<string, Float32Array>();
  await Promise.all(
    tilesForLayout(layout).map(async (t) => {
      const key = tileKey(t.zoom, t.x, t.y);
      tiles.set(key, decodePngTile(await fetchTileBytes(t.zoom, t.x, t.y), key));
    }),
  );
  return buildTerrain(layout, (z, x, y) => tiles.get(tileKey(z, x, y)));
}
