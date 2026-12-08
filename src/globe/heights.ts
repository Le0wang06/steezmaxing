// Browser cache of decoded terrarium elevation tiles for the globe: relief on
// the tiled sphere, pin sampling, picking, and keeping the camera above ground.
// Same bucket and decoding as the game (src/terrain), separate small LRU cache.

import { assertPlausibleHeights, decodeTerrariumPixels } from '../geospatial/terrarium.ts';
import { TILE_SIZE, tileUrl } from '../geospatial/tileMath.ts';
import { heightAt, type HeightTileGetter } from './relief.ts';
import { tileAt } from './tiles.ts';

const FETCH_TIMEOUT_MS = 15_000;
const MAX_PARALLEL = 6;

interface Pending {
  readonly key: string;
  readonly z: number;
  readonly x: number;
  readonly y: number;
  priority: number;
  readonly waiters: { resolve: (h: Float32Array) => void; reject: (e: unknown) => void }[];
}

async function decode(blob: Blob, key: string): Promise<Float32Array> {
  const bitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  try {
    if (bitmap.width !== TILE_SIZE || bitmap.height !== TILE_SIZE) throw new Error(`Elevation tile ${key} has the wrong size`);
    const canvas = new OffscreenCanvas(TILE_SIZE, TILE_SIZE);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('This browser cannot read canvas pixels');
    ctx.drawImage(bitmap, 0, 0);
    const heights = decodeTerrariumPixels(ctx.getImageData(0, 0, TILE_SIZE, TILE_SIZE).data, 4);
    assertPlausibleHeights(heights, key);
    return heights;
  } finally {
    bitmap.close();
  }
}

export class HeightCache {
  private readonly tiles = new Map<string, Float32Array>();
  private readonly failed = new Map<string, number>();
  private readonly queue: Pending[] = [];
  private readonly pending = new Map<string, Pending>();
  private active = 0;
  private readonly capacity: number;

  constructor(capacity: number) {
    this.capacity = capacity;
  }

  readonly get: HeightTileGetter = (z, x, y) => {
    const key = `${z}/${x}/${y}`;
    const t = this.tiles.get(key);
    if (t) {
      // Refresh recency.
      this.tiles.delete(key);
      this.tiles.set(key, t);
    }
    return t;
  };

  has(z: number, x: number, y: number): boolean {
    return this.tiles.has(`${z}/${x}/${y}`);
  }

  /** Requests a tile; lower priority numbers load first. Failed tiles are retried after 20 s. */
  request(z: number, x: number, y: number, priority = 0): Promise<Float32Array> {
    const key = `${z}/${x}/${y}`;
    const have = this.tiles.get(key);
    if (have) return Promise.resolve(have);
    const failedAt = this.failed.get(key);
    if (failedAt !== undefined && performance.now() - failedAt < 20_000) {
      return Promise.reject(new Error(`Elevation tile ${key} failed recently`));
    }
    return new Promise((resolve, reject) => {
      let p = this.pending.get(key);
      if (!p) {
        p = { key, z, x, y, priority, waiters: [] };
        this.pending.set(key, p);
        this.queue.push(p);
      } else {
        p.priority = Math.min(p.priority, priority);
      }
      p.waiters.push({ resolve, reject });
      this.pump();
    });
  }

  /** Fire-and-forget request (the tile layer polls `get`). */
  want(z: number, x: number, y: number, priority: number): void {
    if (this.tiles.has(`${z}/${x}/${y}`) || this.pending.has(`${z}/${x}/${y}`)) return;
    this.request(z, x, y, priority).catch(() => undefined);
  }

  private pump(): void {
    while (this.active < MAX_PARALLEL && this.queue.length) {
      this.queue.sort((a, b) => a.priority - b.priority);
      const next = this.queue.shift();
      if (!next) return;
      this.active++;
      void this.load(next).finally(() => {
        this.active--;
        this.pump();
      });
    }
  }

  private async load(p: Pending): Promise<void> {
    try {
      const res = await fetch(tileUrl(p.z, p.x, p.y), { mode: 'cors', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const heights = await decode(await res.blob(), p.key);
      this.tiles.set(p.key, heights);
      while (this.tiles.size > this.capacity) {
        const oldest = this.tiles.keys().next().value;
        if (oldest === undefined) break;
        this.tiles.delete(oldest);
      }
      this.pending.delete(p.key);
      for (const w of p.waiters) w.resolve(heights);
    } catch (err) {
      this.pending.delete(p.key);
      this.failed.set(p.key, performance.now());
      for (const w of p.waiters) w.reject(err);
    }
  }

  /** Ground height in metres from the sharpest cached tile at or below `maxZoom`, or null. */
  sample(lat: number, lon: number, maxZoom = 12): number | null {
    if (Math.abs(lat) > 85) return null;
    for (let z = maxZoom; z >= 0; z--) {
      const t = tileAt(lat, lon, z);
      if (!this.tiles.has(`${z}/${t.x}/${t.y}`)) continue;
      try {
        return heightAt(this.get, z, lat, lon);
      } catch {
        // A bilinear neighbour sits in a tile that is not cached; try coarser.
      }
    }
    return null;
  }
}
