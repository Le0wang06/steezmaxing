// Cleared corridors through the forest (race courses, pistes).
//
// Every tree within `halfWidth` of the course line is removed. Beyond that
// the edge is feathered: the cut line wanders outward by up to
// FEATHER_WANDER_M along the course (each side on its own), and in a band
// FEATHER_BAND_M wide past the cut, trees are thinned (kept with a chance
// rising from 30% to 100%), so the forest edge reads as natural rather than
// as a wall. Decisions hash the tree's own position and use the distance
// along the whole course, so a tree is cut or kept the same way in every
// tile bake, on every thread.

import { TREE_STRIDE } from './forest.ts';

export interface CoursePoint {
  readonly x: number;
  readonly z: number;
}

export interface Corridor {
  readonly points: readonly CoursePoint[];
  readonly halfWidth: number;
}

export const FEATHER_WANDER_M = 6;
export const FEATHER_BAND_M = 12;

/** Nearest point of a polyline: distance, distance along the line, and which side (+1 / -1). */
export interface Nearest {
  readonly d: number;
  readonly along: number;
  readonly side: number;
}

/** Nearest point on segments `segs` (indices k: points[k] to points[k + 1]) of a polyline. */
export function nearestOnPolyline(points: readonly CoursePoint[], cum: Float64Array, segs: readonly number[], x: number, z: number): Nearest {
  let best = Infinity;
  let along = 0;
  let side = 1;
  if (points.length === 1) {
    const p = points[0];
    return { d: p ? Math.hypot(x - p.x, z - p.z) : Infinity, along: 0, side: 1 };
  }
  for (const k of segs) {
    const a = points[k];
    const b = points[k + 1];
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len2 = dx * dx + dz * dz;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - a.x) * dx + (z - a.z) * dz) / len2)) : 0;
    const d = Math.hypot(x - (a.x + dx * t), z - (a.z + dz * t));
    if (d < best) {
      best = d;
      along = (cum[k] ?? 0) + t * Math.sqrt(len2);
      side = dx * (z - a.z) - dz * (x - a.x) >= 0 ? 1 : -1;
    }
  }
  return { d: best, along, side };
}

function hash2(x: number, z: number): number {
  let h = (Math.imul(Math.round(x * 16) | 0, 374761393) + Math.imul(Math.round(z * 16) | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** How far (m) beyond halfWidth the cut line sits at distance `along` the course, on one side: 0 .. FEATHER_WANDER_M. */
export function edgeWander(along: number, side: number): number {
  const s = along / 37 + (side > 0 ? 0 : 11.3);
  return FEATHER_WANDER_M * (0.5 + 0.3 * Math.sin(s) + 0.2 * Math.sin(s * 2.7 + 1.3));
}

/** True when a tree whose nearest course point is `n` survives a corridor of this half width. */
export function keepAt(n: Nearest, halfWidth: number, x: number, z: number): boolean {
  if (n.d <= halfWidth) return false;
  const beyond = n.d - halfWidth;
  if (beyond >= FEATHER_WANDER_M + FEATHER_BAND_M) return true;
  const cut = edgeWander(n.along, n.side);
  if (beyond <= cut) return false;
  const t = Math.min(1, (beyond - cut) / FEATHER_BAND_M);
  return hash2(x, z) < 0.3 + 0.7 * t;
}

function cumulative(points: readonly CoursePoint[]): Float64Array {
  const cum = new Float64Array(Math.max(1, points.length));
  for (let k = 1; k < points.length; k++) {
    const a = points[k - 1];
    const b = points[k];
    cum[k] = (cum[k - 1] ?? 0) + (a && b ? Math.hypot(b.x - a.x, b.z - a.z) : 0);
  }
  return cum;
}

/** Segments of a corridor whose reach overlaps a box (world metres). */
function segmentsNear(c: Corridor, minX: number, minZ: number, maxX: number, maxZ: number): number[] {
  const reach = c.halfWidth + FEATHER_WANDER_M + FEATHER_BAND_M;
  const out: number[] = [];
  if (c.points.length === 1) {
    const p = c.points[0];
    if (p && p.x + reach >= minX && p.x - reach <= maxX && p.z + reach >= minZ && p.z - reach <= maxZ) out.push(0);
    return out;
  }
  for (let k = 0; k + 1 < c.points.length; k++) {
    const a = c.points[k];
    const b = c.points[k + 1];
    if (!a || !b) continue;
    if (Math.max(a.x, b.x) + reach < minX || Math.min(a.x, b.x) - reach > maxX) continue;
    if (Math.max(a.z, b.z) + reach < minZ || Math.min(a.z, b.z) - reach > maxZ) continue;
    out.push(k);
  }
  return out;
}

/** Side of the cells a prepared corridor files its segments under (m). */
const KEEP_CELL_M = 64;

/** A corridor ready for many point tests: its running length and, per cell, the segments that reach into it. */
interface PreparedCorridor {
  readonly c: Corridor;
  readonly cum: Float64Array;
  readonly reach: number;
  readonly cells: Map<number, number[]>;
}

const prepared = new WeakMap<readonly Corridor[], PreparedCorridor[]>();

function cellKey(i: number, j: number): number {
  return (i + 1_048_576) * 2_097_152 + (j + 1_048_576);
}

/**
 * The corridors prepared once per corridor list (memoised on the list, which callers replace rather than
 * change): every segment is filed under each cell its reach overlaps, so a point test reads one cell
 * instead of scanning the whole course. Built lazily; the list is never mutated after it is handed out.
 */
function prepare(corridors: readonly Corridor[]): PreparedCorridor[] {
  const have = prepared.get(corridors);
  if (have) return have;
  const out: PreparedCorridor[] = [];
  for (const c of corridors) {
    if (c.points.length === 0 || !(c.halfWidth > 0)) continue;
    const reach = c.halfWidth + FEATHER_WANDER_M + FEATHER_BAND_M;
    const cells = new Map<number, number[]>();
    const file = (k: number, minX: number, minZ: number, maxX: number, maxZ: number): void => {
      for (let j = Math.floor((minZ - reach) / KEEP_CELL_M); j <= Math.floor((maxZ + reach) / KEEP_CELL_M); j++) {
        for (let i = Math.floor((minX - reach) / KEEP_CELL_M); i <= Math.floor((maxX + reach) / KEEP_CELL_M); i++) {
          const key = cellKey(i, j);
          const list = cells.get(key);
          if (list) list.push(k);
          else cells.set(key, [k]);
        }
      }
    };
    if (c.points.length === 1) {
      const p = c.points[0];
      if (p) file(0, p.x, p.z, p.x, p.z);
    } else {
      for (let k = 0; k + 1 < c.points.length; k++) {
        const a = c.points[k];
        const b = c.points[k + 1];
        if (a && b) file(k, Math.min(a.x, b.x), Math.min(a.z, b.z), Math.max(a.x, b.x), Math.max(a.z, b.z));
      }
    }
    out.push({ c, cum: cumulative(c.points), reach, cells });
  }
  prepared.set(corridors, out);
  return out;
}

/**
 * True when a tree at (x, z) survives every corridor: the same decision clearTrees makes for it. A cell's
 * segments include every segment within reach of any point in it, so the nearest point found is the true
 * nearest whenever it is within reach, and out of reach the tree is kept either way.
 */
export function keepTree(corridors: readonly Corridor[], x: number, z: number): boolean {
  if (corridors.length === 0) return true;
  const key = cellKey(Math.floor(x / KEEP_CELL_M), Math.floor(z / KEEP_CELL_M));
  for (const p of prepare(corridors)) {
    const segs = p.cells.get(key);
    if (!segs) continue;
    const near = nearestOnPolyline(p.c.points, p.cum, segs, x, z);
    if (near.d >= p.reach) continue;
    if (!keepAt(near, p.c.halfWidth, x, z)) return false;
  }
  return true;
}

/**
 * Removes the trees the corridors clear from a TREE_STRIDE array, returning
 * a new compact array and count (the input is left as it was).
 */
export function clearTrees(
  trees: Float32Array,
  count: number,
  corridors: readonly Corridor[],
): { trees: Float32Array; count: number } {
  if (corridors.length === 0 || count === 0) return { trees, count };
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (let k = 0; k < count; k++) {
    const x = trees[k * TREE_STRIDE] ?? 0;
    const z = trees[k * TREE_STRIDE + 2] ?? 0;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  const active = corridors
    .filter((c) => c.points.length > 0 && c.halfWidth > 0)
    .map((c) => ({ c, cum: cumulative(c.points), segs: segmentsNear(c, minX, minZ, maxX, maxZ) }))
    .filter((a) => a.segs.length > 0);
  if (active.length === 0) return { trees, count };
  const reachOf = (c: Corridor): number => c.halfWidth + FEATHER_WANDER_M + FEATHER_BAND_M;
  const out = new Float32Array(count * TREE_STRIDE);
  let n = 0;
  for (let k = 0; k < count; k++) {
    const x = trees[k * TREE_STRIDE] ?? 0;
    const z = trees[k * TREE_STRIDE + 2] ?? 0;
    let keep = true;
    for (const a of active) {
      const near = nearestOnPolyline(a.c.points, a.cum, a.segs, x, z);
      if (near.d >= reachOf(a.c)) continue;
      if (!keepAt(near, a.c.halfWidth, x, z)) {
        keep = false;
        break;
      }
    }
    if (!keep) continue;
    out.set(trees.subarray(k * TREE_STRIDE, (k + 1) * TREE_STRIDE), n * TREE_STRIDE);
    n++;
  }
  return { trees: out.slice(0, n * TREE_STRIDE), count: n };
}

/**
 * A quick test for "could a corridor clear this point?": true on a coarse grid of cells (`cellM` metres)
 * around every corridor, out to its half width plus its feathered edge. False means keepTree is surely true,
 * so a caller testing thousands of points runs keepTree only where this says true.
 */
export function corridorCells(corridors: readonly Corridor[], cellM = 32): (x: number, z: number) => boolean {
  const cells = new Set<number>();
  const key = (i: number, j: number): number => (i + 32768) * 65536 + (j + 32768);
  for (const c of corridors) {
    const reach = c.halfWidth + FEATHER_WANDER_M + FEATHER_BAND_M + cellM;
    const r = Math.ceil(reach / cellM);
    for (let k = 0; k < c.points.length; k++) {
      const a = c.points[k];
      const b = c.points[k + 1] ?? a;
      if (!a || !b) continue;
      const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / (cellM / 2)));
      for (let s = 0; s <= steps; s++) {
        const ci = Math.floor((a.x + ((b.x - a.x) * s) / steps) / cellM);
        const cj = Math.floor((a.z + ((b.z - a.z) * s) / steps) / cellM);
        for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) cells.add(key(ci + di, cj + dj));
      }
    }
  }
  return (x, z) => cells.has(key(Math.floor(x / cellM), Math.floor(z / cellM)));
}
