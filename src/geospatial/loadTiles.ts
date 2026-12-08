// Browser tile loading for the first ride: the terrain worker fetches and
// decodes the tiles of the start window (the public bucket answers with
// Access-Control-Allow-Origin: *), the main thread stitches the physics
// heightmap. The same tiles stay in the worker for baking and streaming.

import { buildTerrain, layoutFor, tilesForLayout, type Terrain } from './terrainSpec.ts';
import { TileField } from '../terrain/tileField.ts';
import { tileKey } from './tileMath.ts';
import { TerrainService } from '../terrain/terrainService.ts';
import { claimTiles } from './prefetch.ts';

export interface LoadProgress {
  readonly loaded: number;
  readonly total: number;
}

const MAX_PARALLEL = 8;

let service: TerrainService | null = null;

/** The one terrain worker for the page. */
export function terrainService(): TerrainService {
  service ??= new TerrainService();
  return service;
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
  // Tiles a prefetch already warmed are this ride's now: the prefetcher must not evict them.
  claimTiles(requests);
  let loaded = 0;
  onProgress({ loaded, total });
  const queue = [...requests];
  const tiles = new Map<string, Float32Array>();
  const svc = terrainService();
  const worker = async (): Promise<void> => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      if (signal.aborted) throw new DOMException('Loading cancelled', 'AbortError');
      const heights = await svc.fetchTile(next.zoom, next.x, next.y);
      tiles.set(tileKey(next.zoom, next.x, next.y), heights);
      loaded++;
      onProgress({ loaded, total });
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_PARALLEL, total) }, worker));
  if (signal.aborted) throw new DOMException('Loading cancelled', 'AbortError');
  const terrain = buildTerrain(layout, (z, x, y) => tiles.get(tileKey(z, x, y)));
  // The streamer starts from these: zoom-13 tiles for the physics, zoom-10 ones it knows the worker holds.
  const field = new TileField();
  for (const r of requests) {
    const h = tiles.get(tileKey(r.zoom, r.x, r.y));
    if (h) field.setTile(r.zoom, r.x, r.y, h);
  }
  return { ...terrain, field };
}
