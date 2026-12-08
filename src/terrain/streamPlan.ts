// What to stream and draw around a focus point. Pure decisions, no I/O:
// which zoom-13 tiles to fetch and bake, which quadtree node of each tile to
// draw, and when to rebuild the physics heightmap around the rider.
//
// A tile (256 x 256 pixels, about 3.4 km at mid latitudes) is the root of a
// three-level quadtree. Every node has 64 x 64 cells (65 x 65 vertices):
//   level 2: the whole tile, a vertex every 4 pixels
//   level 1: a quarter tile, every 2 pixels
//   level 0: a sixteenth, every pixel (exactly the triangles heightAt samples)

import { TILE_SIZE } from '../geospatial/tileMath.ts';

export const NODE_CELLS = 64;
export const NODE_VERTS = NODE_CELLS + 1;
export const MAX_LEVEL = 2;
/** Nodes per tile: 1 + 4 + 16. */
export const NODES_PER_TILE = 21;

export interface NodeId {
  readonly level: number;
  /** Node column and row inside its tile at this level (0 .. 2^(2 - level) - 1). */
  readonly ix: number;
  readonly iy: number;
}

/** Pixels per vertex step at a level. */
export function nodeStep(level: number): number {
  return 2 ** level;
}

/** Edge length of a node in pixels. */
export function nodeSpan(level: number): number {
  return NODE_CELLS * nodeStep(level);
}

/** Stable index 0..20 of a node inside its tile (level 2 first, then level 1, then level 0). */
export function nodeIndex(n: NodeId): number {
  if (n.level === 2) return 0;
  if (n.level === 1) return 1 + n.iy * 2 + n.ix;
  return 5 + n.iy * 4 + n.ix;
}

export function nodeFromIndex(k: number): NodeId {
  if (k === 0) return { level: 2, ix: 0, iy: 0 };
  if (k < 5) return { level: 1, ix: (k - 1) % 2, iy: Math.floor((k - 1) / 2) };
  return { level: 0, ix: (k - 5) % 4, iy: Math.floor((k - 5) / 4) };
}

/** Distance in pixels from (px, py) to the axis-aligned box [x0, x1] x [y0, y1] (0 inside). */
export function distToBox(px: number, py: number, x0: number, y0: number, x1: number, y1: number): number {
  const dx = Math.max(x0 - px, 0, px - x1);
  const dy = Math.max(y0 - py, 0, py - y1);
  return Math.hypot(dx, dy);
}

export interface LodRanges {
  /** A tile splits into level-1 nodes when the focus is closer than this (pixels). */
  readonly l1: number;
  /** A level-1 node splits into level-0 nodes when the focus is closer than this (pixels). */
  readonly l0: number;
}

/**
 * The nodes to draw for tile (tx, ty) seen from focus (fx, fy), in global
 * zoom-13 pixels, as a bit mask over node indices (bit k = node k). Distances
 * run to node boxes, so the node under the focus is always level 0 (distance
 * 0 < any positive range). Allocation-free: the streamer calls it for every
 * drawn tile every frame.
 */
export function selectMask(tx: number, ty: number, fx: number, fy: number, ranges: LodRanges): number {
  const x0 = tx * TILE_SIZE;
  const y0 = ty * TILE_SIZE;
  if (distToBox(fx, fy, x0, y0, x0 + TILE_SIZE, y0 + TILE_SIZE) >= ranges.l1) return 1;
  let mask = 0;
  const half = TILE_SIZE / 2;
  for (let iy = 0; iy < 2; iy++) {
    for (let ix = 0; ix < 2; ix++) {
      const bx = x0 + ix * half;
      const by = y0 + iy * half;
      if (distToBox(fx, fy, bx, by, bx + half, by + half) >= ranges.l0) {
        mask |= 1 << (1 + iy * 2 + ix);
        continue;
      }
      for (let sy = 0; sy < 2; sy++) {
        for (let sx = 0; sx < 2; sx++) mask |= 1 << (5 + (iy * 2 + sy) * 4 + ix * 2 + sx);
      }
    }
  }
  return mask;
}

/** The node indices in a selection mask, ascending. */
export function maskNodes(mask: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < NODES_PER_TILE; k++) if (mask & (1 << k)) out.push(k);
  return out;
}

/** The node indices to draw for tile (tx, ty) seen from focus (fx, fy) (selectMask as a list). */
export function selectNodes(tx: number, ty: number, fx: number, fy: number, ranges: LodRanges): number[] {
  return maskNodes(selectMask(tx, ty, fx, fy, ranges));
}

/**
 * Chebyshev distance in pixels from the path (fx, fy) -> (ax, ay) to a tile's
 * box: the streamer orders work by it, so tiles on the way ahead of the rider
 * come before tiles behind. Sampled at five points along the path.
 */
export function pathDistToTile(tx: number, ty: number, fx: number, fy: number, ax: number, ay: number): number {
  const x0 = tx * TILE_SIZE;
  const y0 = ty * TILE_SIZE;
  let best = Infinity;
  for (let s = 0; s <= 4; s++) {
    const px = fx + ((ax - fx) * s) / 4;
    const py = fy + ((ay - fy) * s) / 4;
    const d = Math.max(x0 - px, 0, px - (x0 + TILE_SIZE), y0 - py, py - (y0 + TILE_SIZE));
    if (d < best) best = d;
  }
  return best;
}

export interface TileRef {
  readonly tx: number;
  readonly ty: number;
  /** Chebyshev distance in pixels from the focus to the tile box. */
  readonly dist: number;
}

/**
 * Tiles whose box meets the square of half-size `radius` pixels around the
 * focus, nearest first. A square (not a circle) so the physics window, also a
 * square, always fits inside the streamed area. Tiles outside the world are
 * left out (no wrap at the antimeridian: no ridable peak sits on it).
 */
export function tilesAround(fx: number, fy: number, radius: number, rows: number): TileRef[] {
  const tx0 = Math.max(0, Math.floor((fx - radius) / TILE_SIZE));
  const tx1 = Math.min(rows - 1, Math.floor((fx + radius) / TILE_SIZE));
  const ty0 = Math.max(0, Math.floor((fy - radius) / TILE_SIZE));
  const ty1 = Math.min(rows - 1, Math.floor((fy + radius) / TILE_SIZE));
  const out: TileRef[] = [];
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const x0 = tx * TILE_SIZE;
      const y0 = ty * TILE_SIZE;
      const dx = Math.max(x0 - fx, 0, fx - (x0 + TILE_SIZE));
      const dy = Math.max(y0 - fy, 0, fy - (y0 + TILE_SIZE));
      out.push({ tx, ty, dist: Math.max(dx, dy) });
    }
  }
  out.sort((a, b) => a.dist - b.dist || a.ty - b.ty || a.tx - b.tx);
  return out;
}

/** The eight neighbours and the tile itself: a bake reads heights across its edges. */
export function bakeNeighbourhood(tx: number, ty: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) out.push([tx + dx, ty + dy]);
  return out;
}

export interface PhysicsWindow {
  /** Global zoom-13 pixel of the first sample (column and row). */
  readonly gx0: number;
  readonly gy0: number;
  readonly size: number;
}

/** The window of `size` samples centred on the focus pixel. */
export function windowAround(fx: number, fy: number, size: number): PhysicsWindow {
  const half = (size - 1) / 2;
  return { gx0: Math.round(fx) - half, gy0: Math.round(fy) - half, size };
}

/**
 * Whether the physics heightmap should move: once the focus is more than
 * `recenter` pixels (Chebyshev) from the current window's centre.
 */
export function needsRecentre(current: PhysicsWindow, fx: number, fy: number, recenter: number): boolean {
  const half = (current.size - 1) / 2;
  const cx = current.gx0 + half;
  const cy = current.gy0 + half;
  return Math.max(Math.abs(fx - cx), Math.abs(fy - cy)) > recenter;
}
