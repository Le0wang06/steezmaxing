// Node-side tiles for the terrain tools: the same disk cache as the mountain importer (.cache/tiles, or
// STEEZ_TILE_CACHE), fetched politely when missing, and the window the game loads built the way the game
// builds it now: every zoom-13 tile refined (src/terrain/refine.ts) as the terrain jobs refine it.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CACHE_DIR, decodePngTile } from '../mountain-importer/nodeTiles.ts';
import { tileKey, tileUrl } from '../../src/geospatial/tileMath.ts';
import { NEAR_ZOOM, buildTerrain, layoutFor, tilesForLayout, type Terrain } from '../../src/geospatial/terrainSpec.ts';
import { refineTile, tileSpacing } from '../../src/terrain/refine.ts';
import { TileField } from '../../src/terrain/tileField.ts';
import { benchTile, isBenchTile } from '../../src/terrain/benchCourse.ts';

const FETCH_TIMEOUT_MS = 20_000;
const MAX_ATTEMPTS = 4;

async function tileBytes(zoom: number, x: number, y: number): Promise<Buffer> {
  const path = join(CACHE_DIR, `${zoom}-${x}-${y}.png`);
  try {
    return await readFile(path);
  } catch {
    // Not cached yet.
  }
  let last: unknown = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const res = await fetch(tileUrl(zoom, x, y), { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${tileKey(zoom, x, y)}`);
      const buf = Buffer.from(await res.arrayBuffer());
      await mkdir(CACHE_DIR, { recursive: true });
      await writeFile(`${path}.part`, buf);
      await rename(`${path}.part`, path);
      return buf;
    } catch (err) {
      last = err;
      await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
    }
  }
  throw new Error(`Could not fetch tile ${tileKey(zoom, x, y)}: ${String(last)}`);
}

/** The decoded (raw) heights of one tile. */
export async function loadTile(zoom: number, x: number, y: number): Promise<Float32Array> {
  if (isBenchTile(zoom, x, y)) return benchTile(zoom, x, y);
  return decodePngTile(await tileBytes(zoom, x, y), tileKey(zoom, x, y));
}

/** The window the game loads around (lon, lat), every zoom-13 tile refined as in the game, plus a tile field of them. */
export async function loadGameTerrain(lon: number, lat: number): Promise<Terrain & { field: TileField }> {
  const layout = layoutFor(lon, lat);
  const tiles = new Map<string, Float32Array>();
  const field = new TileField();
  for (const t of tilesForLayout(layout)) {
    const raw = await loadTile(t.zoom, t.x, t.y);
    const h = t.zoom === NEAR_ZOOM && !isBenchTile(t.zoom, t.x, t.y) ? refineTile(raw, tileSpacing(t.zoom, t.y)) : raw;
    tiles.set(tileKey(t.zoom, t.x, t.y), h);
    field.setTile(t.zoom, t.x, t.y, h);
  }
  return { ...buildTerrain(layout, (z, x, y) => tiles.get(tileKey(z, x, y))), field };
}
