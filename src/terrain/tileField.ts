// Decoded elevation tiles addressed in one global pixel grid.
//
// Everything streamed is indexed by global zoom-13 pixel (gx, gy): column gx
// covers [gx, gx + 1) at zoom 13, so tile (tx, ty) holds gx in
// [256 tx, 256 tx + 256). Where a zoom-13 tile is not loaded, sampling falls
// back to the coarser zoom-10 tiles (bilinear), so bakes near the edge of the
// loaded area still see the big mountains beyond it. Pure: runs in a worker,
// on the main thread and in Node tests.

import { FAR_ZOOM, NEAR_ZOOM } from '../geospatial/terrainSpec.ts';
import { TILE_SIZE, worldPixelSize, wrapTileX } from '../geospatial/tileMath.ts';

const NEAR_ROWS = worldPixelSize(NEAR_ZOOM);
const FAR_ROWS = worldPixelSize(FAR_ZOOM);
const FAR_SCALE = 2 ** (NEAR_ZOOM - FAR_ZOOM);

function key(x: number, y: number): number {
  // Tile indices at zoom 13 stay below 2^13, so this packs both into one exact integer.
  return y * 16384 + x;
}

export class TileField {
  private readonly near = new Map<number, Float32Array>();
  private readonly far = new Map<number, Float32Array>();

  setTile(zoom: number, x: number, y: number, heights: Float32Array): void {
    if (heights.length !== TILE_SIZE * TILE_SIZE) {
      throw new Error(`Tile ${zoom}/${x}/${y} has ${heights.length} heights, expected ${TILE_SIZE * TILE_SIZE}`);
    }
    this.map(zoom).set(key(wrapTileX(x, zoom), y), heights);
  }

  getTile(zoom: number, x: number, y: number): Float32Array | undefined {
    return this.map(zoom).get(key(wrapTileX(x, zoom), y));
  }

  hasTile(zoom: number, x: number, y: number): boolean {
    return this.map(zoom).has(key(wrapTileX(x, zoom), y));
  }

  deleteTile(zoom: number, x: number, y: number): void {
    this.map(zoom).delete(key(wrapTileX(x, zoom), y));
  }

  /** Number of tiles held at a zoom. */
  count(zoom: number): number {
    return this.map(zoom).size;
  }

  /** Every tile held at a zoom, as [x, y]. */
  tiles(zoom: number): Array<[number, number]> {
    return [...this.map(zoom).keys()].map((k) => [k % 16384, Math.floor(k / 16384)]);
  }

  private map(zoom: number): Map<number, Float32Array> {
    if (zoom === NEAR_ZOOM) return this.near;
    if (zoom === FAR_ZOOM) return this.far;
    throw new Error(`TileField holds zoom ${NEAR_ZOOM} and ${FAR_ZOOM}, not ${zoom}`);
  }

  /** Height of global zoom-13 pixel (gx, gy) from a zoom-13 tile only; NaN when that tile is missing. */
  sampleNear(gx: number, gy: number): number {
    const y = Math.max(0, Math.min(NEAR_ROWS - 1, gy));
    const ty = Math.floor(y / TILE_SIZE);
    const tx = Math.floor(gx / TILE_SIZE);
    const tile = this.near.get(key(wrapTileX(tx, NEAR_ZOOM), ty));
    if (!tile) return Number.NaN;
    return tile[(y - ty * TILE_SIZE) * TILE_SIZE + (gx - tx * TILE_SIZE)] ?? Number.NaN;
  }

  /**
   * Height at global zoom-13 pixel (gx, gy), integer: the zoom-13 sample when
   * loaded, else the zoom-10 surface interpolated at that pixel centre, else NaN.
   */
  sample(gx: number, gy: number): number {
    const v = this.sampleNear(gx, gy);
    return Number.isNaN(v) ? this.sampleFar(gx, gy) : v;
  }

  /** The zoom-10 surface at the centre of zoom-13 pixel (gx, gy), bilinear; NaN if a needed tile is missing. */
  sampleFar(gx: number, gy: number): number {
    // Zoom-10 pixel k has its centre at (k + 0.5) * 8 in zoom-13 pixel units.
    const fx = (gx + 0.5) / FAR_SCALE - 0.5;
    const fy = (gy + 0.5) / FAR_SCALE - 0.5;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const ax = fx - x0;
    const ay = fy - y0;
    const a = this.farPixel(x0, y0);
    const b = this.farPixel(x0 + 1, y0);
    const c = this.farPixel(x0, y0 + 1);
    const d = this.farPixel(x0 + 1, y0 + 1);
    return (a * (1 - ax) + b * ax) * (1 - ay) + (c * (1 - ax) + d * ax) * ay;
  }

  private farPixel(px: number, py: number): number {
    const y = Math.max(0, Math.min(FAR_ROWS - 1, py));
    const ty = Math.floor(y / TILE_SIZE);
    const tx = Math.floor(px / TILE_SIZE);
    const tile = this.far.get(key(wrapTileX(tx, FAR_ZOOM), ty));
    if (!tile) return Number.NaN;
    return tile[(y - ty * TILE_SIZE) * TILE_SIZE + (px - tx * TILE_SIZE)] ?? Number.NaN;
  }

  /**
   * Copies a w x h block of zoom-13 pixels starting at (gx0, gy0) into `out`
   * (row-major). Rows are copied span by span from whole tiles, so a 641 x 641
   * block is a few thousand typed-array copies. Missing zoom-13 pixels use the
   * zoom-10 fallback when `fallback` is set; otherwise the call returns false
   * (and `out` is partly written).
   */
  stitch(gx0: number, gy0: number, w: number, h: number, out: Float32Array, fallback: boolean): boolean {
    if (out.length < w * h) throw new Error(`stitch needs ${w * h} slots, got ${out.length}`);
    let complete = true;
    for (let j = 0; j < h; j++) {
      const gy = Math.max(0, Math.min(NEAR_ROWS - 1, gy0 + j));
      const ty = Math.floor(gy / TILE_SIZE);
      const row = (gy - ty * TILE_SIZE) * TILE_SIZE;
      let i = 0;
      while (i < w) {
        const gx = gx0 + i;
        const tx = Math.floor(gx / TILE_SIZE);
        const lx = gx - tx * TILE_SIZE;
        const span = Math.min(w - i, TILE_SIZE - lx);
        const tile = this.near.get(key(wrapTileX(tx, NEAR_ZOOM), ty));
        if (tile) {
          out.set(tile.subarray(row + lx, row + lx + span), j * w + i);
        } else if (fallback) {
          for (let s = 0; s < span; s++) {
            const v = this.sampleFar(gx + s, gy);
            if (Number.isNaN(v)) complete = false;
            out[j * w + i + s] = Number.isNaN(v) ? 0 : v;
          }
        } else {
          return false;
        }
        i += span;
      }
    }
    return complete;
  }
}

/** Zoom-13 tiles a block of pixels touches. */
export function nearTilesForBlock(gx0: number, gy0: number, w: number, h: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const tx0 = Math.floor(gx0 / TILE_SIZE);
  const tx1 = Math.floor((gx0 + w - 1) / TILE_SIZE);
  const ty0 = Math.max(0, Math.floor(gy0 / TILE_SIZE));
  const ty1 = Math.min(NEAR_ROWS / TILE_SIZE - 1, Math.floor((gy0 + h - 1) / TILE_SIZE));
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) out.push([wrapTileX(tx, NEAR_ZOOM), ty]);
  return out;
}
