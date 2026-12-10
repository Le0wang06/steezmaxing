// Per-tile bake: everything the renderer needs for one zoom-13 tile, computed
// once (in the terrain worker) from the heights around it.
//
//  - detail texture, 257 x 257 half floats per channel, one texel per pixel:
//      R, G  surface normal x and z at full resolution (y follows from them),
//      B     ambient occlusion from the horizon in 8 directions,
//      A     sun visibility: the terrain's own cast shadow, marched towards
//            the sun over the surrounding heights.
//    Every level of detail samples the same texture, so lighting never pops
//    when the geometry changes level, and distant ridges keep the full detail.
//  - canopy, 129 x 129 bytes: expected forest cover, for tinting the ground
//    where tree meshes are not drawn (it is the same density the trees use).
//  - the forest itself (seeded per tile, so a place always grows the same trees).
//  - off-piste snow features (rollers, wind lips, cornices, mogul fields) found
//    from the shape of the ground, packed (snowFeatures.ts), and rocks on steep
//    ground ready to draw (rockPlacement.ts); both seeded per tile.
//  - vertex positions, normals and geomorph offsets of all 21 quadtree nodes,
//    each with a skirt deep enough to close any gap to a neighbour at any
//    level (see lodMorph.ts).
//
// World frame: x = (gx - originPx) * spacing, z = (gy - originPy) * spacing,
// y = metres, the same frame Heightmap and the physics use.

import { mulberry32 } from '../core/rng.ts';
import { clearTrees, corridorCells, keepTree, type Corridor } from '../environment/corridor.ts';
import { clearOfCorridors, packFeatures, placeFeatures, unpackFeatures, type FeatureSite } from '../environment/snowFeatures.ts';
import { ROCK_STRIDE, placeRocks, rockInstances, type RockInstances, type RockSite } from '../environment/rockPlacement.ts';
import { fromHalf, toHalf } from './halfFloat.ts';
import { NODE_CELLS, NODE_VERTS, NODES_PER_TILE, nodeFromIndex, nodeSpan, nodeStep } from './streamPlan.ts';
import type { TileField } from './tileField.ts';
import { TILE_SIZE } from '../geospatial/tileMath.ts';
import { TREE_STRIDE } from '../environment/forest.ts';
import { MORPH_STRIDE, edgeSpread, morphData, skirtFor } from './lodMorph.ts';
import { applyShape, type TerrainShape } from './shape.ts';

/** Pixels of neighbourhood read around a tile: long enough for low-sun shadows across a valley. */
export const BAKE_MARGIN = 320;
export const DETAIL_SIZE = TILE_SIZE + 1;
export const CANOPY_SIZE = TILE_SIZE / 2 + 1;
/** Grid vertices plus a skirt ring per node. */
export const NODE_VERTEX_COUNT = NODE_VERTS * NODE_VERTS + 4 * NODE_CELLS;
/**
 * Least skirt depth by level (metres). Each node's skirt is deepened past this
 * to its edges' level spread (skirtFor in lodMorph.ts), so no neighbour at any
 * level or morph state leaves a gap; the base also covers the drop to the
 * zoom-10 backdrop beside a tile that is not drawn yet.
 */
export const SKIRT_DEPTH = [14, 45, 140] as const;
/** Trees per tile at most (dense forest is thinned evenly beyond this). */
export const MAX_TREES_PER_TILE = 24_000;
const TREE_CELL_M = 11;

export interface BakeParams {
  readonly originPx: number;
  readonly originPy: number;
  /** Metres per zoom-13 pixel. */
  readonly spacing: number;
  /** Unit vector towards the sun (x east, y up, z south). */
  readonly sunDir: readonly [number, number, number];
  readonly treeLine: number;
  readonly seed: number;
  /** Cleared corridors (race courses): no tree is placed inside them. */
  readonly corridors?: readonly Corridor[];
}

export interface TileBake {
  readonly tx: number;
  readonly ty: number;
  /** Half-float RGBA, DETAIL_SIZE^2 texels. */
  readonly detail: Uint16Array;
  /** One byte per texel, CANOPY_SIZE^2. */
  readonly canopy: Uint8Array;
  /** TREE_STRIDE floats per tree: x, y, z, height, width, yaw. */
  readonly trees: Float32Array;
  readonly treeCount: number;
  /**
   * Trees are sorted by the tile pixel they stand in; the trees of pixel
   * (i, j) are indices treeCells[j * 256 + i] .. treeCells[j * 256 + i + 1] - 1.
   */
  readonly treeCells: Int32Array;
  /** The same trees ready to draw, grouped by tile quarter (see treeInstances). */
  readonly treeDraw: TreeInstances;
  /** Off-piste snow features, FEATURE_STRIDE floats each (packFeatures). */
  readonly features: Float32Array;
  /** Rocks placed (ROCK_STRIDE floats each), kept so corridors can clear them later. */
  readonly rocks: Float32Array;
  readonly rockCount: number;
  /** The same rocks ready to draw, grouped by tile quarter. */
  readonly rockDraw: RockInstances;
  /** NODES_PER_TILE * NODE_VERTEX_COUNT * 3 world positions. */
  readonly positions: Float32Array;
  /** Normalised int8 normals, same layout as positions. */
  readonly normals: Int8Array;
  /** Geomorph data per vertex (d1, e1, e2, code; see lodMorph.ts), NODES_PER_TILE * NODE_VERTEX_COUNT * 4. */
  readonly morph: Float32Array;
  /** Per node: min y, max y (skirts included). */
  readonly bounds: Float32Array;
  /** Per node: the skirt depth used (metres). */
  readonly skirts: Float32Array;
}

/** A square block of heights with exact triangle sampling (same split as Heightmap). */
export class HeightBlock {
  readonly size: number;
  readonly h: Float32Array;

  constructor(size: number, h: Float32Array) {
    if (h.length !== size * size) throw new Error(`HeightBlock expects ${size * size} heights, got ${h.length}`);
    this.size = size;
    this.h = h;
  }

  at(i: number, j: number): number {
    const n = this.size;
    const ci = i < 0 ? 0 : i >= n ? n - 1 : i;
    const cj = j < 0 ? 0 : j >= n ? n - 1 : j;
    return this.h[cj * n + ci] ?? 0;
  }

  /** Height on the drawn triangle at fractional block coordinates. */
  tri(u: number, v: number): number {
    const last = this.size - 1;
    const cu = u < 0 ? 0 : u > last ? last : u;
    const cv = v < 0 ? 0 : v > last ? last : v;
    let i = Math.floor(cu);
    let j = Math.floor(cv);
    if (i >= last) i = last - 1;
    if (j >= last) j = last - 1;
    const fx = cu - i;
    const fz = cv - j;
    const n = this.size;
    const h = this.h;
    const ha = h[j * n + i] ?? 0;
    const hb = h[j * n + i + 1] ?? 0;
    const hc = h[(j + 1) * n + i] ?? 0;
    const hd = h[(j + 1) * n + i + 1] ?? 0;
    if (fx + fz <= 1) return ha + (hb - ha) * fx + (hc - ha) * fz;
    return hd + (hc - hd) * (1 - fx) + (hb - hd) * (1 - fz);
  }
}

const AO_DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [Math.SQRT1_2, Math.SQRT1_2],
  [0, 1],
  [-Math.SQRT1_2, Math.SQRT1_2],
  [-1, 0],
  [-Math.SQRT1_2, -Math.SQRT1_2],
  [0, -1],
  [Math.SQRT1_2, -Math.SQRT1_2],
];
const AO_STEPS = [1, 2, 3, 5, 8, 13, 21, 34, 55] as const;

/**
 * Ambient occlusion at block vertex (i, j) with grid spacing `spacing` metres:
 * 1 minus the mean sine of the horizon angle over 8 directions, so open
 * ground is 1, a gully floor a lot less. `stepScale` scales the search radii.
 */
export function horizonOcclusion(b: HeightBlock, i: number, j: number, spacing: number, stepScale = 1): number {
  const h0 = b.at(i, j);
  let occ = 0;
  for (const [dx, dy] of AO_DIRS) {
    let maxTan = 0;
    for (const r of AO_STEPS) {
      const d = r * stepScale;
      const h = b.at(Math.round(i + dx * d), Math.round(j + dy * d));
      const t = (h - h0) / (d * spacing);
      if (t > maxTan) maxTan = t;
    }
    occ += maxTan / Math.sqrt(1 + maxTan * maxTan);
  }
  return 1 - occ / AO_DIRS.length;
}

/**
 * Sun visibility at block point (u, v): 1 in sunlight, 0 in the terrain's cast
 * shadow, with a soft edge about 2 degrees wide. Marches towards the sun with
 * steps growing 9% at a time out to `reach` block units.
 */
export function sunVisibility(
  b: HeightBlock,
  u: number,
  v: number,
  spacing: number,
  sunDir: readonly [number, number, number],
  reach: number,
): number {
  const horiz = Math.hypot(sunDir[0], sunDir[2]);
  if (horiz < 1e-6) return 1;
  const sx = sunDir[0] / horiz;
  const sz = sunDir[2] / horiz;
  const sunAngle = Math.atan2(sunDir[1], horiz);
  // Lift the start a little so the facets of the surface itself do not shadow it.
  const h0 = b.tri(u, v) + 0.6;
  let maxTan = -Infinity;
  for (let d = 0.8; d <= reach; d *= 1.09) {
    const t = (b.tri(u + sx * d, v + sz * d) - h0) / (d * spacing);
    if (t > maxTan) maxTan = t;
  }
  const diff = sunAngle - Math.atan(maxTan);
  return Math.min(1, Math.max(0, diff / 0.035 + 0.5));
}

/** Seeded value noise on a lattice of `cell` pixels in the global grid, smoothed: 0..1. */
export function clumpNoise(gx: number, gy: number, seed: number, cell = 14): number {
  const fx = gx / cell;
  const fy = gy / cell;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  const ax = fx - ix;
  const ay = fy - iy;
  const sx = ax * ax * (3 - 2 * ax);
  const sy = ay * ay * (3 - 2 * ay);
  const a = latticeHash(ix, iy, seed);
  const b = latticeHash(ix + 1, iy, seed);
  const c = latticeHash(ix, iy + 1, seed);
  const d = latticeHash(ix + 1, iy + 1, seed);
  return (a * (1 - sx) + b * sx) * (1 - sy) + (c * (1 - sx) + d * sx) * sy;
}

function latticeHash(x: number, y: number, seed: number): number {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 2246822519)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Seed for one tile's forest. */
export function tileSeed(tx: number, ty: number, seed: number): number {
  return (Math.imul(tx, 73856093) ^ Math.imul(ty, 19349663) ^ Math.imul(seed, 83492791)) >>> 0;
}

/** Expected forest cover 0..1 at a point, from altitude, slope (degrees) and clumping. */
export function forestCover(y: number, slopeDeg: number, clump: number, treeLine: number): number {
  const line = treeLine - 90; // mean of the per-tree jitter below
  const nearLine = Math.min(1, Math.max(0, (line - y) / 250));
  const gentle = Math.min(1, Math.max(0, (36 - slopeDeg) / 6));
  // Closed canopy with clearings: below the line most ground is forest, as on Cascade and Alpine slopes.
  const t = Math.min(1, Math.max(0, (clump - 0.1) / 0.25));
  return t * t * (3 - 2 * t) * nearLine * gentle;
}

function slopeDeg(b: HeightBlock, u: number, v: number, spacing: number): number {
  const dx = (b.tri(u + 1, v) - b.tri(u - 1, v)) / (2 * spacing);
  const dz = (b.tri(u, v + 1) - b.tri(u, v - 1)) / (2 * spacing);
  return (Math.atan(Math.hypot(dx, dz)) * 180) / Math.PI;
}

/**
 * Reads the tile and its margin into a HeightBlock (zoom-10 fallback outside loaded zoom-13 tiles), with the
 * trails of `shape` pressed in exactly as the physics windows press them (shape.ts), when a frame is given.
 */
export function tileBlock(field: TileField, tx: number, ty: number, margin = BAKE_MARGIN, shape: TerrainShape | null = null, frame: BakeParams | null = null): HeightBlock {
  const size = DETAIL_SIZE + 2 * margin;
  const h = new Float32Array(size * size);
  const gx0 = tx * TILE_SIZE - margin;
  const gy0 = ty * TILE_SIZE - margin;
  field.stitch(gx0, gy0, size, size, h, true);
  if (frame) applyShape(h, gx0, gy0, size, size, frame, shape);
  return new HeightBlock(size, h);
}

export function bakeTile(field: TileField, tx: number, ty: number, p: BakeParams, shape: TerrainShape | null = null): TileBake {
  const m = BAKE_MARGIN;
  const block = tileBlock(field, tx, ty, m, shape, p);
  const sp = p.spacing;

  // Detail texture.
  const detail = new Uint16Array(DETAIL_SIZE * DETAIL_SIZE * 4);
  for (let j = 0; j < DETAIL_SIZE; j++) {
    for (let i = 0; i < DETAIL_SIZE; i++) {
      const bi = i + m;
      const bj = j + m;
      const dhdx = (block.at(bi + 1, bj) - block.at(bi - 1, bj)) / (2 * sp);
      const dhdz = (block.at(bi, bj + 1) - block.at(bi, bj - 1)) / (2 * sp);
      const len = Math.hypot(dhdx, 1, dhdz);
      const o = (j * DETAIL_SIZE + i) * 4;
      detail[o] = toHalf(-dhdx / len);
      detail[o + 1] = toHalf(-dhdz / len);
      detail[o + 2] = toHalf(horizonOcclusion(block, bi, bj, sp));
      detail[o + 3] = toHalf(sunVisibility(block, bi, bj, sp, p.sunDir, m));
    }
  }

  // Canopy cover, one texel every 2 pixels.
  const canopy = new Uint8Array(CANOPY_SIZE * CANOPY_SIZE);
  for (let j = 0; j < CANOPY_SIZE; j++) {
    for (let i = 0; i < CANOPY_SIZE; i++) {
      const u = i * 2 + m;
      const v = j * 2 + m;
      const gx = tx * TILE_SIZE + i * 2;
      const gy = ty * TILE_SIZE + j * 2;
      // Two scales of clumping: stands of ~190 m broken up at ~70 m, so clearings are small and many.
      const clump = 0.6 * clumpNoise(gx, gy, p.seed) + 0.4 * clumpNoise(gx, gy, p.seed + 1, 5);
      const cover = forestCover(block.at(u, v), slopeDeg(block, u, v, sp), clump, p.treeLine);
      canopy[j * CANOPY_SIZE + i] = Math.round(cover * 255);
    }
  }

  const placed = clearTrees(...placedTrees(placeTileTrees(block, tx, ty, p)), p.corridors ?? []);
  const { trees, cells: treeCells } = sortTreesByPixel(placed.trees, placed.count, tx, ty, p);
  const count = placed.count;

  // Node meshes.
  const positions = new Float32Array(NODES_PER_TILE * NODE_VERTEX_COUNT * 3);
  const normals = new Int8Array(NODES_PER_TILE * NODE_VERTEX_COUNT * 3);
  const morph = new Float32Array(NODES_PER_TILE * NODE_VERTEX_COUNT * MORPH_STRIDE);
  const bounds = new Float32Array(NODES_PER_TILE * 2);
  const skirts = new Float32Array(NODES_PER_TILE);
  // Full-resolution height at a tile-local pixel (the margin holds the neighbours').
  const at = (px: number, py: number): number => block.at(px + m, py + m);
  for (let k = 0; k < NODES_PER_TILE; k++) {
    const node = nodeFromIndex(k);
    const step = nodeStep(node.level);
    const ox = node.ix * nodeSpan(node.level);
    const oy = node.iy * nodeSpan(node.level);
    const base = k * NODE_VERTEX_COUNT;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let j = 0; j < NODE_VERTS; j++) {
      for (let i = 0; i < NODE_VERTS; i++) {
        const li = ox + i * step;
        const lj = oy + j * step;
        const y = block.at(li + m, lj + m);
        const v = (base + j * NODE_VERTS + i) * 3;
        morphData(at, node.level, li, lj, morph, (base + j * NODE_VERTS + i) * MORPH_STRIDE);
        positions[v] = (tx * TILE_SIZE + li - p.originPx) * sp;
        positions[v + 1] = y;
        positions[v + 2] = (ty * TILE_SIZE + lj - p.originPy) * sp;
        const d = (lj * DETAIL_SIZE + li) * 4;
        const nx = fromHalf(detail[d] ?? 0);
        const nz = fromHalf(detail[d + 1] ?? 0);
        normals[v] = Math.round(nx * 127);
        normals[v + 1] = Math.round(Math.sqrt(Math.max(0, 1 - nx * nx - nz * nz)) * 127);
        normals[v + 2] = Math.round(nz * 127);
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    const skirt = skirtFor(SKIRT_DEPTH[node.level as 0 | 1 | 2], edgeSpread(at, ox, oy, nodeSpan(node.level)));
    skirts[k] = skirt;
    const ring = skirtRing();
    for (let r = 0; r < ring.length; r++) {
      const top = base + (ring[r] ?? 0);
      const v = (base + NODE_VERTS * NODE_VERTS + r) * 3;
      positions[v] = positions[top * 3] ?? 0;
      positions[v + 1] = (positions[top * 3 + 1] ?? 0) - skirt;
      positions[v + 2] = positions[top * 3 + 2] ?? 0;
      normals[v] = normals[top * 3] ?? 0;
      normals[v + 1] = normals[top * 3 + 1] ?? 127;
      normals[v + 2] = normals[top * 3 + 2] ?? 0;
      // A skirt vertex morphs with the edge vertex above it.
      morph.copyWithin((base + NODE_VERTS * NODE_VERTS + r) * MORPH_STRIDE, top * MORPH_STRIDE, (top + 1) * MORPH_STRIDE);
    }
    bounds[k * 2] = minY - skirt;
    bounds[k * 2 + 1] = maxY;
  }

  const treeDraw = treeInstances(trees, count, (tx * TILE_SIZE - p.originPx) * sp, (ty * TILE_SIZE - p.originPy) * sp, TILE_SIZE * sp);

  // Snow features and rocks, on the drawn triangles (the physics heightmap's), from the tile's own block.
  const x0 = (tx * TILE_SIZE - p.originPx) * sp;
  const z0 = (ty * TILE_SIZE - p.originPy) * sp;
  const ground = {
    heightAt: (x: number, z: number): number => block.tri((x - x0) / sp + m, (z - z0) / sp + m),
  };
  const cover = (x: number, z: number): number => {
    const u = (x - x0) / sp;
    const v = (z - z0) / sp;
    const gx = tx * TILE_SIZE + u;
    const gy = ty * TILE_SIZE + v;
    const clump = 0.6 * clumpNoise(gx, gy, p.seed) + 0.4 * clumpNoise(gx, gy, p.seed + 1, 5);
    return forestCover(block.tri(u + m, v + m), slopeDeg(block, u + m, v + m, sp), clump, p.treeLine);
  };
  const corridors = p.corridors ?? [];
  const featureSite: FeatureSite = { cover, corridors };
  const features = packFeatures(placeFeatures(ground, { x0, z0, size: TILE_SIZE * sp }, tileSeed(tx, ty, p.seed + 17), featureSite));
  const rockSite: RockSite = { cover, cleared: (x, z) => corridors.length > 0 && !keepTree(corridors, x, z) };
  const placedRocks = placeRocks(ground, x0, z0, TILE_SIZE * sp, tileSeed(tx, ty, p.seed + 29), rockSite);
  const rockDraw = rockInstances(placedRocks.rocks, placedRocks.count, x0, z0, TILE_SIZE * sp);

  return {
    tx,
    ty,
    detail,
    canopy,
    trees,
    treeCount: count,
    treeCells,
    treeDraw,
    features,
    rocks: placedRocks.rocks,
    rockCount: placedRocks.count,
    rockDraw,
    positions,
    normals,
    morph,
    bounds,
    skirts,
  };
}

function placedTrees(p: { trees: Float32Array; count: number }): [Float32Array, number] {
  return [p.trees, p.count];
}

/**
 * The same bake with the corridors' trees removed (and the collision index
 * and draw data rebuilt), for tiles that were baked before a course was laid.
 * Returns the bake itself when no tree is affected.
 */
export function withCorridors(bake: TileBake, p: BakeParams): TileBake {
  const corridors = p.corridors ?? [];
  let out = bake;
  const sp = p.spacing;
  const x0 = (bake.tx * TILE_SIZE - p.originPx) * sp;
  const z0 = (bake.ty * TILE_SIZE - p.originPy) * sp;
  const cleared = clearTrees(bake.trees, bake.treeCount, corridors);
  if (cleared.count !== bake.treeCount) {
    const { trees, cells: treeCells } = sortTreesByPixel(cleared.trees, cleared.count, bake.tx, bake.ty, p);
    const treeDraw = treeInstances(trees, cleared.count, x0, z0, TILE_SIZE * sp);
    out = { ...out, trees, treeCount: cleared.count, treeCells, treeDraw };
  }
  if (corridors.length === 0) return out;
  const features = unpackFeatures(bake.features);
  const kept = features.filter((f) => clearOfCorridors(f, corridors));
  if (kept.length !== features.length) out = { ...out, features: packFeatures(kept) };
  // Only rocks in cells a corridor reaches need the exact (slow) test: a tile holds up to 14 000.
  const nearCorridor = corridorCells(corridors);
  const rocks: number[] = [];
  for (let k = 0; k < bake.rockCount; k++) {
    const o = k * ROCK_STRIDE;
    const x = bake.rocks[o] ?? 0;
    const z = bake.rocks[o + 2] ?? 0;
    if (!nearCorridor(x, z) || keepTree(corridors, x, z)) {
      for (let c = 0; c < ROCK_STRIDE; c++) rocks.push(bake.rocks[o + c] ?? 0);
    }
  }
  const rockCount = rocks.length / ROCK_STRIDE;
  if (rockCount !== bake.rockCount) {
    const kept32 = new Float32Array(rocks);
    out = { ...out, rocks: kept32, rockCount, rockDraw: rockInstances(kept32, rockCount, x0, z0, TILE_SIZE * sp) };
  }
  return out;
}

/** Tile quarters per side that tree meshes are split into, for culling. */
export const TREE_SPLIT = 2;
/** Trees are sunk this far (m) so their bases do not float on slopes. */
export const TREE_SINK_M = 0.6;

/** Instance data for drawing a tile's trees, computed off the main thread. */
export interface TreeInstances {
  /** 16 floats (a column-major matrix) per tree, grouped by quarter. */
  readonly matrices: Float32Array;
  /** Linear RGB tint per tree, same order. */
  readonly tints: Float32Array;
  /** Quarter q holds instances offsets[q] .. offsets[q + 1] - 1 (q = row * TREE_SPLIT + column). */
  readonly offsets: Int32Array;
}

/**
 * Builds instance matrices (yaw about y, scale width/height/width, base sunk
 * TREE_SINK_M) and a small per-tree tint variation, grouped by tile quarter.
 */
export function treeInstances(trees: Float32Array, count: number, originX: number, originZ: number, tileMetres: number): TreeInstances {
  const quarters = TREE_SPLIT * TREE_SPLIT;
  const quarterOf = new Uint8Array(count);
  const offsets = new Int32Array(quarters + 1);
  for (let k = 0; k < count; k++) {
    const u = ((trees[k * TREE_STRIDE] ?? 0) - originX) / tileMetres;
    const v = ((trees[k * TREE_STRIDE + 2] ?? 0) - originZ) / tileMetres;
    const bi = Math.min(TREE_SPLIT - 1, Math.max(0, Math.floor(u * TREE_SPLIT)));
    const bj = Math.min(TREE_SPLIT - 1, Math.max(0, Math.floor(v * TREE_SPLIT)));
    const q = bj * TREE_SPLIT + bi;
    quarterOf[k] = q;
    offsets[q + 1] = (offsets[q + 1] ?? 0) + 1;
  }
  for (let q = 0; q < quarters; q++) offsets[q + 1] = (offsets[q + 1] ?? 0) + (offsets[q] ?? 0);
  const fill = offsets.slice(0, quarters);
  const matrices = new Float32Array(count * 16);
  const tints = new Float32Array(count * 3);
  for (let k = 0; k < count; k++) {
    const q = quarterOf[k] ?? 0;
    const slot = fill[q] ?? 0;
    fill[q] = slot + 1;
    const o = k * TREE_STRIDE;
    const yaw = trees[o + 5] ?? 0;
    const h = trees[o + 3] ?? 1;
    const w = trees[o + 4] ?? 1;
    const c = Math.cos(yaw);
    const sn = Math.sin(yaw);
    const m = slot * 16;
    matrices[m] = c * w;
    matrices[m + 2] = -sn * w;
    matrices[m + 5] = h;
    matrices[m + 8] = sn * w;
    matrices[m + 10] = c * w;
    matrices[m + 12] = trees[o] ?? 0;
    matrices[m + 13] = (trees[o + 1] ?? 0) - TREE_SINK_M;
    matrices[m + 14] = trees[o + 2] ?? 0;
    matrices[m + 15] = 1;
    // A little lighter, darker, bluer or yellower per tree.
    const l = 0.82 + 0.3 * ((Math.sin(yaw * 7.13) + 1) / 2);
    tints[slot * 3] = l * (0.96 + 0.06 * Math.sin(yaw * 3.1));
    tints[slot * 3 + 1] = l;
    tints[slot * 3 + 2] = l * (0.97 + 0.05 * Math.cos(yaw * 5.3));
  }
  return { matrices, tints, offsets };
}

/** Seeded tree placement inside one tile, in tile-anchored cells, exactly on the drawn triangles. */
export function placeTileTrees(block: HeightBlock, tx: number, ty: number, p: BakeParams): { trees: Float32Array; count: number } {
  const m = (block.size - DETAIL_SIZE) / 2;
  const sp = p.spacing;
  const rand = mulberry32(tileSeed(tx, ty, p.seed));
  const cellPx = TREE_CELL_M / sp;
  const cells = Math.floor(TILE_SIZE / cellPx);
  const out: number[] = [];
  for (let cj = 0; cj < cells; cj++) {
    for (let ci = 0; ci < cells; ci++) {
      // Every random number is drawn up front, so the sequence never depends on the terrain.
      const rx = rand();
      const rz = rand();
      const rKeep = rand();
      const rLine = rand();
      const rHeight = rand();
      const rWidth = rand();
      const rYaw = rand();
      const lu = (ci + rx) * cellPx;
      const lv = (cj + rz) * cellPx;
      const y = block.tri(lu + m, lv + m);
      const line = p.treeLine - 180 * rLine;
      if (y > line) continue;
      if (slopeDeg(block, lu + m, lv + m, sp) > 33) continue;
      const density = clumpNoise(tx * TILE_SIZE + lu, ty * TILE_SIZE + lv, p.seed);
      const nearLine = Math.min(1, (line - y) / 250);
      if (rKeep > (density * 1.4 - 0.3) * nearLine) continue;
      const height = 9 + rHeight * 11;
      out.push(
        (tx * TILE_SIZE + lu - p.originPx) * sp,
        y,
        (ty * TILE_SIZE + lv - p.originPy) * sp,
        height,
        height * (0.45 + rWidth * 0.2),
        rYaw * Math.PI * 2,
      );
    }
  }
  const total = out.length / TREE_STRIDE;
  if (total <= MAX_TREES_PER_TILE) return { trees: new Float32Array(out), count: total };
  const keep = new Float32Array(MAX_TREES_PER_TILE * TREE_STRIDE);
  const step = total / MAX_TREES_PER_TILE;
  for (let k = 0; k < MAX_TREES_PER_TILE; k++) {
    const src = Math.floor(k * step) * TREE_STRIDE;
    for (let c = 0; c < TREE_STRIDE; c++) keep[k * TREE_STRIDE + c] = out[src + c] ?? 0;
  }
  return { trees: keep, count: MAX_TREES_PER_TILE };
}

/** Counting sort of a tile's trees by the pixel they stand in, for constant-time collision lookups. */
export function sortTreesByPixel(
  trees: Float32Array,
  count: number,
  tx: number,
  ty: number,
  p: BakeParams,
): { trees: Float32Array; cells: Int32Array } {
  const cellOf = (k: number): number => {
    const li = Math.floor((trees[k * TREE_STRIDE] ?? 0) / p.spacing + p.originPx) - tx * TILE_SIZE;
    const lj = Math.floor((trees[k * TREE_STRIDE + 2] ?? 0) / p.spacing + p.originPy) - ty * TILE_SIZE;
    return Math.min(TILE_SIZE - 1, Math.max(0, lj)) * TILE_SIZE + Math.min(TILE_SIZE - 1, Math.max(0, li));
  };
  const cells = new Int32Array(TILE_SIZE * TILE_SIZE + 1);
  const cellIds = new Int32Array(count);
  for (let k = 0; k < count; k++) {
    const c = cellOf(k);
    cellIds[k] = c;
    cells[c + 1] = (cells[c + 1] ?? 0) + 1;
  }
  for (let c = 0; c < TILE_SIZE * TILE_SIZE; c++) cells[c + 1] = (cells[c + 1] ?? 0) + (cells[c] ?? 0);
  const next = cells.slice(0, TILE_SIZE * TILE_SIZE);
  const sorted = new Float32Array(count * TREE_STRIDE);
  for (let k = 0; k < count; k++) {
    const c = cellIds[k] ?? 0;
    const dst = next[c] ?? 0;
    next[c] = dst + 1;
    for (let f = 0; f < TREE_STRIDE; f++) sorted[dst * TREE_STRIDE + f] = trees[k * TREE_STRIDE + f] ?? 0;
  }
  return { trees: sorted, cells };
}

let ringCache: Int32Array | null = null;

/** Grid vertex index of each skirt vertex, walked clockwise on the map (north edge eastwards first). */
export function skirtRing(): Int32Array {
  if (ringCache) return ringCache;
  const n = NODE_VERTS;
  const ring: number[] = [];
  for (let i = 0; i < n - 1; i++) ring.push(i);
  for (let j = 0; j < n - 1; j++) ring.push(j * n + (n - 1));
  for (let i = n - 1; i > 0; i--) ring.push((n - 1) * n + i);
  for (let j = n - 1; j > 0; j--) ring.push(j * n);
  ringCache = Int32Array.from(ring);
  return ringCache;
}

/**
 * Index buffer shared by every node: cells split along the b-c diagonal into
 * (a, c, b) and (b, c, d), as Heightmap.heightAt samples, plus outward skirt quads.
 */
export function nodeIndices(): Uint16Array {
  const n = NODE_VERTS;
  const ring = skirtRing();
  const out = new Uint16Array(NODE_CELLS * NODE_CELLS * 6 + ring.length * 6);
  let p = 0;
  for (let j = 0; j < n - 1; j++) {
    for (let i = 0; i < n - 1; i++) {
      const a = j * n + i;
      const b = a + 1;
      const c = a + n;
      const d = c + 1;
      out[p++] = a;
      out[p++] = c;
      out[p++] = b;
      out[p++] = b;
      out[p++] = c;
      out[p++] = d;
    }
  }
  const base = n * n;
  for (let r = 0; r < ring.length; r++) {
    const t0 = ring[r] ?? 0;
    const t1 = ring[(r + 1) % ring.length] ?? 0;
    const b0 = base + r;
    const b1 = base + ((r + 1) % ring.length);
    out[p++] = t0;
    out[p++] = t1;
    out[p++] = b0;
    out[p++] = t1;
    out[p++] = b1;
    out[p++] = b0;
  }
  return out;
}

/** The zoom-10 backdrop: one coarse grid around the spot with its own baked light. */
export interface FarBake {
  readonly count: number;
  readonly positions: Float32Array;
  readonly normals: Int8Array;
  /** Per vertex, bytes: ambient occlusion, sun visibility, forest cover, unused. */
  readonly light: Uint8Array;
  readonly indices: Uint16Array | Uint32Array;
  readonly minY: number;
  readonly maxY: number;
}

export interface FarSpec {
  /** Zoom-10 pixel of the first column and row, and the stride between samples. */
  readonly x0: number;
  readonly y0: number;
  readonly count: number;
  readonly stride: number;
}

/** Zoom-10 heights of a strided window; missing tiles read as the nearest known neighbour's value (0 if none). */
export function farHeights(field: TileField, spec: FarSpec): Float32Array {
  const out = new Float32Array(spec.count * spec.count);
  const scale = 8; // zoom-13 pixels per zoom-10 pixel
  for (let j = 0; j < spec.count; j++) {
    for (let i = 0; i < spec.count; i++) {
      // The zoom-10 pixel centre expressed as the zoom-13 pixel that contains it.
      const gx = (spec.x0 + i * spec.stride) * scale + scale / 2;
      const gy = (spec.y0 + j * spec.stride) * scale + scale / 2;
      const v = field.sampleFar(gx - 0.5, gy - 0.5);
      out[j * spec.count + i] = Number.isNaN(v) ? (out[j * spec.count + i - 1] ?? 0) : v;
    }
  }
  return out;
}

export function bakeFar(field: TileField, spec: FarSpec, p: BakeParams): FarBake {
  const n = spec.count;
  const block = new HeightBlock(n, farHeights(field, spec));
  const farSpacing = spec.stride * 8 * p.spacing;
  const positions = new Float32Array(n * n * 3);
  const normals = new Int8Array(n * n * 3);
  const light = new Uint8Array(n * n * 4);
  let minY = Infinity;
  let maxY = -Infinity;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      const y = block.at(i, j);
      positions[k * 3] = ((spec.x0 + i * spec.stride + 0.5) * 8 - (p.originPx + 0.5)) * p.spacing;
      positions[k * 3 + 1] = y;
      positions[k * 3 + 2] = ((spec.y0 + j * spec.stride + 0.5) * 8 - (p.originPy + 0.5)) * p.spacing;
      const dhdx = (block.at(i + 1, j) - block.at(i - 1, j)) / (2 * farSpacing);
      const dhdz = (block.at(i, j + 1) - block.at(i, j - 1)) / (2 * farSpacing);
      const len = Math.hypot(dhdx, 1, dhdz);
      normals[k * 3] = Math.round((-dhdx / len) * 127);
      normals[k * 3 + 1] = Math.round((1 / len) * 127);
      normals[k * 3 + 2] = Math.round((-dhdz / len) * 127);
      const ao = horizonOcclusion(block, i, j, farSpacing, 0.35);
      const sun = sunVisibility(block, i, j, farSpacing, p.sunDir, 60);
      const slope = (Math.atan(Math.hypot(dhdx, dhdz)) * 180) / Math.PI;
      const gx = (spec.x0 + i * spec.stride) * 8;
      const gy = (spec.y0 + j * spec.stride) * 8;
      // Backdrop vertices are ~16 pixels apart: clump on a coarser lattice so it does not alias into blotches.
      const cover = forestCover(y, slope, 0.35 + 0.5 * clumpNoise(gx, gy, p.seed, 48), p.treeLine);
      light[k * 4] = Math.round(ao * 255);
      light[k * 4 + 1] = Math.round(sun * 255);
      light[k * 4 + 2] = Math.round(cover * 255);
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  const indices = n * n > 65535 ? new Uint32Array((n - 1) * (n - 1) * 6) : new Uint16Array((n - 1) * (n - 1) * 6);
  let q = 0;
  for (let j = 0; j < n - 1; j++) {
    for (let i = 0; i < n - 1; i++) {
      const a = j * n + i;
      const b = a + 1;
      const c = a + n;
      const d = c + 1;
      indices[q++] = a;
      indices[q++] = c;
      indices[q++] = b;
      indices[q++] = b;
      indices[q++] = c;
      indices[q++] = d;
    }
  }
  return { count: n, positions, normals, light, indices, minY, maxY };
}
