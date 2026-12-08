// Where the conifers grow: seeded placement below the tree line on gentler
// ground, plus a spatial index for rider-vs-trunk checks. Pure (no rendering)
// so the same forest exists in the browser, in tests and in scripts.

import type { Heightmap } from '../terrain/heightmap.ts';
import { mulberry32 } from '../core/rng.ts';

export interface Forest {
  /** Per tree: x, y (ground), z, height, width, yaw. */
  readonly trees: Float32Array;
  readonly count: number;
}

export const TREE_STRIDE = 6;
/** Rider-vs-trunk collision radius in metres. */
export const TRUNK_RADIUS = 1.1;

/** Approximate tree line by latitude (Alps ~2050 m, Coast Mountains ~1900 m, Fuji ~2500 m). */
export function treeLineFor(lat: number): number {
  return Math.max(300, Math.min(3900, 4000 - 42 * Math.abs(lat)));
}

const CELL = 11;
/** Upper bound on trees, to keep the instanced draw within a frame budget. */
export const MAX_TREES = 32_000;

export function placeTrees(hm: Heightmap, lat: number, seed: number): Forest {
  const rand = mulberry32(seed);
  const treeLine = treeLineFor(lat);
  const out: number[] = [];
  const margin = 40;
  const span = hm.extent - margin * 2;
  const cells = Math.floor(span / CELL);
  // Coarse clumping noise: a seeded value grid, bilinearly sampled.
  const clumpRes = 48;
  const clump = new Float32Array((clumpRes + 1) * (clumpRes + 1)).map(() => rand());
  const clumpAt = (u: number, v: number): number => {
    const x = u * clumpRes;
    const y = v * clumpRes;
    const i = Math.min(clumpRes - 1, Math.floor(x));
    const j = Math.min(clumpRes - 1, Math.floor(y));
    const fx = x - i;
    const fy = y - j;
    const a = clump[j * (clumpRes + 1) + i] ?? 0;
    const b = clump[j * (clumpRes + 1) + i + 1] ?? 0;
    const c = clump[(j + 1) * (clumpRes + 1) + i] ?? 0;
    const d = clump[(j + 1) * (clumpRes + 1) + i + 1] ?? 0;
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  };

  for (let cj = 0; cj < cells; cj++) {
    for (let ci = 0; ci < cells; ci++) {
      // Draw every random number up front so the sequence never depends on terrain.
      const rx = rand();
      const rz = rand();
      const rKeep = rand();
      const rLine = rand();
      const rHeight = rand();
      const rWidth = rand();
      const rYaw = rand();
      const x = hm.originX + margin + (ci + rx) * CELL;
      const z = hm.originZ + margin + (cj + rz) * CELL;
      const y = hm.heightAt(x, z);
      const line = treeLine - 180 * rLine;
      if (y > line) continue;
      if (hm.slopeDegAt(x, z) > 33) continue;
      const density = clumpAt((x - hm.originX) / hm.extent, (z - hm.originZ) / hm.extent);
      // Thinner forest approaching the tree line.
      const nearLine = Math.min(1, (line - y) / 250);
      if (rKeep > (density * 1.4 - 0.3) * nearLine) continue;
      const height = 9 + rHeight * 11;
      out.push(x, y, z, height, height * (0.45 + rWidth * 0.2), rYaw * Math.PI * 2);
    }
  }
  const total = out.length / TREE_STRIDE;
  if (total <= MAX_TREES) return { trees: new Float32Array(out), count: total };
  // Over budget: thin evenly (the clumps keep their shape, just sparser).
  const keep = new Float32Array(MAX_TREES * TREE_STRIDE);
  const step = total / MAX_TREES;
  for (let k = 0; k < MAX_TREES; k++) {
    const src = Math.floor(k * step) * TREE_STRIDE;
    keep.set(out.slice(src, src + TREE_STRIDE), k * TREE_STRIDE);
  }
  return { trees: keep, count: MAX_TREES };
}

/** Spatial hash over trunk positions for cheap rider-vs-tree checks. */
export class TreeIndex {
  private readonly cells = new Map<number, number[]>();
  private readonly forest: Forest;
  private readonly cell = 12;
  private lookup: ((x: number, z: number, radius: number) => boolean) | null = null;

  constructor(forest: Forest) {
    this.forest = forest;
    for (let k = 0; k < forest.count; k++) {
      const key = this.key(forest.trees[k * TREE_STRIDE] ?? 0, forest.trees[k * TREE_STRIDE + 2] ?? 0);
      const list = this.cells.get(key);
      if (list) list.push(k);
      else this.cells.set(key, [k]);
    }
  }

  private key(x: number, z: number): number {
    return Math.floor(x / this.cell) * 100003 + Math.floor(z / this.cell);
  }

  /**
   * Answer hits() from another source from now on (the streamed tiles'
   * per-pixel tree lists), instead of the forest given to the constructor.
   */
  useLookup(lookup: (x: number, z: number, radius: number) => boolean): void {
    this.lookup = lookup;
  }

  /** True when (x, z) is within `radius` of a trunk. */
  hits(x: number, z: number, radius: number): boolean {
    if (this.lookup) return this.lookup(x, z, radius);
    const cx = Math.floor(x / this.cell);
    const cz = Math.floor(z / this.cell);
    const t = this.forest.trees;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const list = this.cells.get((cx + dx) * 100003 + (cz + dz));
        if (!list) continue;
        for (const k of list) {
          const tx = t[k * TREE_STRIDE] ?? 0;
          const tz = t[k * TREE_STRIDE + 2] ?? 0;
          if ((tx - x) ** 2 + (tz - z) ** 2 < radius * radius) return true;
        }
      }
    }
    return false;
  }
}
