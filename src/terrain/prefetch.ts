// Warms the elevation tiles of a mountain the player is looking at (hovering a
// card in the menu, or selecting it on the globe), so that choosing it finds
// them already fetched and decoded in the terrain worker.
//
// The worker keeps every tile it fetches, so a prefetch is simply an ordinary
// tile fetch whose result is thrown away on this side. To keep memory bounded
// only the last KEEP_SPOTS prefetched spots stay warm; older ones are evicted
// unless a ride has claimed their tiles (loadTerrain does, see claimTiles).

import { terrainService } from './loadTiles.ts';
import { layoutFor, tilesForLayout, type TileRequest } from './terrainSpec.ts';
import { tileKey } from './tileMath.ts';

const MAX_PARALLEL = 6;
const KEEP_SPOTS = 3;

interface Spot {
  readonly key: string;
  readonly tiles: readonly TileRequest[];
  queue: TileRequest[];
  cancelled: boolean;
  done: number;
}

const spots: Spot[] = [];
const claimed = new Set<string>();
let active: Spot | null = null;
let inFlight = 0;

const keyOf = (t: TileRequest): string => tileKey(t.zoom, t.x, t.y);

/** Tiles a ride has loaded or is loading: never evicted by the prefetcher. */
export function claimTiles(requests: readonly TileRequest[]): void {
  for (const r of requests) claimed.add(keyOf(r));
}

function pump(): void {
  const spot = active;
  if (!spot) return;
  while (inFlight < MAX_PARALLEL && !spot.cancelled) {
    const next = spot.queue.shift();
    if (!next) break;
    inFlight++;
    terrainService()
      .fetchTile(next.zoom, next.x, next.y)
      .then(() => {
        spot.done++;
      })
      .catch(() => {
        // A failed warm-up costs nothing: the ride fetches (and retries) the tile itself.
      })
      .finally(() => {
        inFlight--;
        pump();
      });
  }
}

function trim(): void {
  while (spots.length > KEEP_SPOTS) {
    const old = spots.shift();
    if (!old) break;
    const kept = new Set(spots.flatMap((s) => s.tiles.map(keyOf)));
    for (const t of old.tiles) {
      const k = keyOf(t);
      if (!kept.has(k) && !claimed.has(k)) terrainService().evict(t.zoom, t.x, t.y);
    }
  }
}

function saveData(): boolean {
  const c = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  return c?.saveData === true;
}

/** Starts fetching the tiles for a ride centred on (lon, lat). Calling again for another spot drops the waiting tiles of the last. */
export function prefetchSpot(lon: number, lat: number): void {
  if (saveData()) return;
  const layout = layoutFor(lon, lat);
  const key = `${layout.centerPx},${layout.centerPy}`;
  const existing = spots.find((s) => s.key === key);
  if (active && active !== existing) active.cancelled = true;
  if (existing) {
    // Hovered again: carry on with what is left, and mark it the most recent.
    spots.splice(spots.indexOf(existing), 1);
    spots.push(existing);
    existing.cancelled = false;
    active = existing;
    pump();
    return;
  }
  const tiles = tilesForLayout(layout);
  const spot: Spot = { key, tiles, queue: [...tiles], cancelled: false, done: 0 };
  spots.push(spot);
  active = spot;
  trim();
  pump();
}

/** For tests: how many tiles prefetching has fetched so far, and how many spots are tracked. */
export function prefetchStats(): { spots: number; fetched: number } {
  return { spots: spots.length, fetched: spots.reduce((a, s) => a + s.done, 0) };
}
