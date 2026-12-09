// Shaping the ground for play: groomed trails pressed into the real terrain's heights.
//
// A trail (src/environment/trails.ts) is a centre line with, at every point, the height the groomer
// leaves there (the natural profile smoothed along the run, never cut or filled by more than a few
// metres) and the cross slope it leaves (part of the natural side hill, plus a bank into each turn).
// Inside the trail's half width the ground takes that surface; over `blendM` beyond it, it eases back
// to the natural ground. Each point also carries a strength, so a trail fades in below its start and
// out at its end (the rider's start spot is never moved).
//
// The shape changes the height samples themselves (the 13 m grid), not a layer drawn on top: every
// reader of the terrain gets the same shaped heights from the same function, in global pixel
// coordinates, so they agree to the bit:
//   - the main thread's start heightmap (shaped in place once, by the terrain streamer, before the
//     game reads it);
//   - every tile bake (bake.ts shapes its block of heights before meshing, lighting, trees and rocks);
//   - every physics window the worker stitches as the rider moves (terrainJobs.ts).
// Where trails overlap (they share their first metres below the start) their surfaces are averaged by
// weight, so a fork splits smoothly.
//
// Pure, no three.js; structured-clonable data (it travels to the worker with each bake).

/** Floats per shape point: x, z, groomed centre height y, cross slope (rise per metre to the right of travel), strength 0..1. */
export const SHAPE_STRIDE = 5;

export interface ShapeLine {
  /** SHAPE_STRIDE floats per point, points in travel order a few metres apart. */
  readonly pts: Float32Array;
  /** Full-strength half width, metres. */
  readonly halfWidth: number;
  /** Width of the blend back to the natural ground beyond the half width, metres. */
  readonly blendM: number;
}

export interface TerrainShape {
  readonly lines: readonly ShapeLine[];
}

/** Where global zoom-13 pixel (gx, gy) is in the world: x = (gx - originPx) * spacing, z likewise. */
export interface ShapeFrame {
  readonly originPx: number;
  readonly originPy: number;
  readonly spacing: number;
}

const smooth01 = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** The nearest point of a line to (x, z): distance, segment, fraction along it and side (+1 right of travel). */
interface Hit {
  d: number;
  seg: number;
  t: number;
  v: number;
}

/** Segments of one line bucketed on a square grid, for nearest-segment queries over a block of pixels. */
class SegmentGrid {
  private readonly cells = new Map<number, number[]>();
  private readonly pts: Float32Array;
  readonly cell: number;

  constructor(pts: Float32Array, cell: number, reach: number) {
    this.pts = pts;
    this.cell = cell;
    const n = pts.length / SHAPE_STRIDE;
    for (let k = 0; k + 1 < n; k++) {
      const ax = pts[k * SHAPE_STRIDE] ?? 0;
      const az = pts[k * SHAPE_STRIDE + 1] ?? 0;
      const bx = pts[(k + 1) * SHAPE_STRIDE] ?? 0;
      const bz = pts[(k + 1) * SHAPE_STRIDE + 1] ?? 0;
      const i0 = Math.floor((Math.min(ax, bx) - reach) / cell);
      const i1 = Math.floor((Math.max(ax, bx) + reach) / cell);
      const j0 = Math.floor((Math.min(az, bz) - reach) / cell);
      const j1 = Math.floor((Math.max(az, bz) + reach) / cell);
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const key = (i + 32768) * 65536 + (j + 32768);
          const list = this.cells.get(key);
          if (list) list.push(k);
          else this.cells.set(key, [k]);
        }
      }
    }
  }

  /** Nearest segment to (x, z) among those bucketed within reach, written into `out`; false when none is. */
  nearest(x: number, z: number, out: Hit): boolean {
    const list = this.cells.get((Math.floor(x / this.cell) + 32768) * 65536 + (Math.floor(z / this.cell) + 32768));
    if (!list) return false;
    const p = this.pts;
    let best = Infinity;
    for (const k of list) {
      const o = k * SHAPE_STRIDE;
      const ax = p[o] ?? 0;
      const az = p[o + 1] ?? 0;
      const dx = (p[o + SHAPE_STRIDE] ?? 0) - ax;
      const dz = (p[o + SHAPE_STRIDE + 1] ?? 0) - az;
      const l2 = dx * dx + dz * dz;
      const t = l2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
      const ex = x - (ax + dx * t);
      const ez = z - (az + dz * t);
      const d = Math.hypot(ex, ez);
      if (d < best) {
        best = d;
        out.d = d;
        out.seg = k;
        out.t = t;
        // Right of travel is (-dz, dx); the signed offset is the projection onto it.
        const l = Math.sqrt(l2) || 1;
        out.v = (-dz * ex + dx * ez) / l;
      }
    }
    return best < Infinity;
  }
}

/** Bounding box of a line's points, metres. */
function bounds(pts: Float32Array): [number, number, number, number] {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (let o = 0; o + 1 < pts.length; o += SHAPE_STRIDE) {
    const x = pts[o] ?? 0;
    const z = pts[o + 1] ?? 0;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return [minX, minZ, maxX, maxZ];
}

/** Checks a shape's numbers before it is applied (a bad one would corrupt the ground everywhere it reaches). */
export function validateShape(shape: TerrainShape): void {
  for (const line of shape.lines) {
    if (!(line.halfWidth > 0) || !(line.blendM >= 0) || !Number.isFinite(line.halfWidth + line.blendM)) {
      throw new Error(`Shape line widths must be positive and finite, got ${line.halfWidth} + ${line.blendM}`);
    }
    if (line.pts.length % SHAPE_STRIDE !== 0 || line.pts.length < 2 * SHAPE_STRIDE) {
      throw new Error(`Shape line needs at least two points of ${SHAPE_STRIDE} floats, got ${line.pts.length} floats`);
    }
    for (let k = 0; k < line.pts.length; k++) {
      if (!Number.isFinite(line.pts[k] ?? Number.NaN)) throw new Error(`Shape line value ${k} is not finite`);
    }
  }
}

/**
 * Shapes a block of heights in place: `heights` is `cols` x `rows`, row-major, its first sample at global
 * zoom-13 pixel (gx0, gy0). Every pixel within a line's reach takes the weighted surface of the lines over it.
 * A null or empty shape leaves the block as it is.
 */
export function applyShape(heights: Float32Array, gx0: number, gy0: number, cols: number, rows: number, frame: ShapeFrame, shape: TerrainShape | null | undefined): void {
  if (!shape || shape.lines.length === 0) return;
  if (heights.length < cols * rows) throw new Error(`applyShape: ${cols} x ${rows} block needs ${cols * rows} heights, got ${heights.length}`);
  const sp = frame.spacing;
  // World edges of the block (pixel centres).
  const bx0 = (gx0 - frame.originPx) * sp;
  const bz0 = (gy0 - frame.originPy) * sp;
  const bx1 = bx0 + (cols - 1) * sp;
  const bz1 = bz0 + (rows - 1) * sp;
  let num: Float32Array | null = null;
  let den: Float32Array | null = null;
  const hit: Hit = { d: 0, seg: 0, t: 0, v: 0 };
  let touched = false;
  for (const line of shape.lines) {
    const reach = line.halfWidth + line.blendM;
    const [minX, minZ, maxX, maxZ] = bounds(line.pts);
    if (maxX + reach < bx0 || minX - reach > bx1 || maxZ + reach < bz0 || minZ - reach > bz1) continue;
    const i0 = Math.max(0, Math.floor((minX - reach - bx0) / sp));
    const i1 = Math.min(cols - 1, Math.ceil((maxX + reach - bx0) / sp));
    const j0 = Math.max(0, Math.floor((minZ - reach - bz0) / sp));
    const j1 = Math.min(rows - 1, Math.ceil((maxZ + reach - bz0) / sp));
    if (i1 < i0 || j1 < j0) continue;
    const grid = new SegmentGrid(line.pts, Math.max(32, reach), reach);
    const p = line.pts;
    num ??= new Float32Array(cols * rows);
    den ??= new Float32Array(cols * rows);
    for (let j = j0; j <= j1; j++) {
      // Integer pixel arithmetic first, so a pixel has the same world position in every block it is part of.
      const z = (gy0 + j - frame.originPy) * sp;
      for (let i = i0; i <= i1; i++) {
        const x = (gx0 + i - frame.originPx) * sp;
        if (!grid.nearest(x, z, hit) || hit.d >= reach) continue;
        const o = hit.seg * SHAPE_STRIDE;
        const t = hit.t;
        const y = (p[o + 2] ?? 0) + ((p[o + SHAPE_STRIDE + 2] ?? 0) - (p[o + 2] ?? 0)) * t;
        const cross = (p[o + 3] ?? 0) + ((p[o + SHAPE_STRIDE + 3] ?? 0) - (p[o + 3] ?? 0)) * t;
        const strength = (p[o + 4] ?? 0) + ((p[o + SHAPE_STRIDE + 4] ?? 0) - (p[o + 4] ?? 0)) * t;
        const across = hit.d <= line.halfWidth ? 1 : 1 - smooth01((hit.d - line.halfWidth) / Math.max(1e-6, line.blendM));
        const w = across * strength;
        if (w <= 0) continue;
        const k = j * cols + i;
        num[k] = (num[k] ?? 0) + w * (y + cross * hit.v);
        den[k] = (den[k] ?? 0) + w;
        touched = true;
      }
    }
  }
  if (!touched || !num || !den) return;
  for (let k = 0; k < cols * rows; k++) {
    const w = den[k] ?? 0;
    if (w <= 0) continue;
    const h = heights[k] ?? 0;
    heights[k] = h + Math.min(1, w) * ((num[k] ?? 0) / w - h);
  }
}
