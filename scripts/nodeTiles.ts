// Node-side tile loading for scripts and offline checks: fetch, cache on disk
// under the OS temp folder, decode with pngjs.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pngjs from 'pngjs';
import { assertPlausibleHeights, decodeTerrariumPixels } from '../src/terrain/terrarium.ts';
import { TILE_SIZE, tileKey, tileUrl } from '../src/terrain/tileMath.ts';
import { buildTerrain, layoutFor, tilesForLayout, type Terrain } from '../src/terrain/terrainSpec.ts';

const CACHE_DIR = join(tmpdir(), 'steezmaxing-tile-cache');
const FETCH_TIMEOUT_MS = 20_000;
const MAX_ATTEMPTS = 3;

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
      const res = await fetch(tileUrl(zoom, x, y), { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${tileKey(zoom, x, y)}`);
      const buf = Buffer.from(await res.arrayBuffer());
      await mkdir(CACHE_DIR, { recursive: true });
      await writeFile(cachePath, buf);
      return buf;
    } catch (err) {
      lastError = err;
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
