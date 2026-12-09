// Where rocks lie: outcrops and slabs on cliffs and steep faces, boulders along the edge of the rock, and
// a few stones poking out of the snow on open slopes. Pure (no three.js): the terrain worker runs it
// for every baked tile, seeded per tile, so a place always has the same rocks.
//
// The terrain shader paints rock past about 45 degrees (ROCK_NORMAL_Y), but the 13 m heightmap rounds
// every cliff into a smooth ramp. Slabs laid along those faces, sunk into them and tilted with them,
// give the faces edges, ledges and shadows the heightmap cannot.
//
// Only stones under ROCK.stoneVisibleM above the snow lie where the ground is rideable (under
// ROCK.boulderFromDeg); the bigger boulders and slabs stay on steep ground, so the rider does not
// ride through a rock nothing collides with.

import { mulberry32 } from '../core/rng.ts';

export const ROCK = {
  /** Candidate spacing, metres. */
  cellM: 8,
  /** Boulders and slabs start at this slope (degrees); gentler ground only gets small stones. */
  boulderFromDeg: 34,
  /** Slabs (flat outcrops along the face) from this slope. */
  slabFromDeg: 40,
  /** Chance per cell: on cliffs, along the rock's edge, on open slopes. */
  slabChance: 0.16,
  boulderChance: 0.07,
  stoneChance: 0.006,
  /** A stone on rideable ground shows at most this much above the snow, metres. */
  stoneVisibleM: 0.32,
  /** Rocks at least this big (m) are also drawn far away; smaller ones only near the camera. */
  farMinSizeM: 2.5,
  /** Rocks per tile at most (cliffs are thinned evenly beyond this). */
  maxPerTile: 14_000,
} as const;

/** Floats per placed rock: x, y (ground), z, size, height share, yaw, normal x, normal z, kind (0 stone, 1 boulder, 2 slab). */
export const ROCK_STRIDE = 9;

export interface RockGround {
  /** Height on the drawn triangles at world (x, z). */
  heightAt(x: number, z: number): number;
}

export interface RockSite {
  /** Expected forest cover 0..1 (fewer rocks show in forest). */
  cover(x: number, z: number): number;
  /** True where a cleared corridor (a race course) runs: no rock there. */
  cleared(x: number, z: number): boolean;
}

/**
 * Rocks in a square of ground (`x0, z0` its north-west corner, `size` its edge, metres), seeded.
 * Every random number for a cell is drawn before the ground is read, so the sequence never depends on it.
 */
export function placeRocks(ground: RockGround, x0: number, z0: number, size: number, seed: number, site: RockSite): { rocks: Float32Array; count: number } {
  const rand = mulberry32(seed ^ 0x9e3779b9);
  const cell = ROCK.cellM;
  const cells = Math.floor(size / cell);
  const out: number[] = [];
  const DEG = 180 / Math.PI;
  for (let cj = 0; cj < cells; cj++) {
    for (let ci = 0; ci < cells; ci++) {
      const rx = rand();
      const rz = rand();
      const rPick = rand();
      const rSize = rand();
      const rShape = rand();
      const rYaw = rand();
      const x = x0 + (ci + rx) * cell;
      const z = z0 + (cj + rz) * cell;
      // Cheap reject first: most cells get nothing whatever the slope.
      if (rPick > ROCK.slabChance) continue;
      const s = 6;
      const dhdx = (ground.heightAt(x + s, z) - ground.heightAt(x - s, z)) / (2 * s);
      const dhdz = (ground.heightAt(x, z + s) - ground.heightAt(x, z - s)) / (2 * s);
      const len = Math.hypot(dhdx, 1, dhdz);
      const nx = -dhdx / len;
      const nz = -dhdz / len;
      const slope = Math.acos(1 / len) * DEG;
      let kind: number;
      let sz: number;
      let hs: number;
      if (slope >= ROCK.slabFromDeg) {
        kind = 2;
        sz = 3 + 7 * rSize * rSize;
        hs = 0.28 + 0.22 * rShape;
      } else if (slope >= ROCK.boulderFromDeg) {
        if (rPick > ROCK.boulderChance) continue;
        kind = 1;
        sz = 1 + 2.6 * rSize * rSize;
        hs = 0.55 + 0.3 * rShape;
      } else {
        if (rPick > ROCK.stoneChance) continue;
        kind = 0;
        sz = 0.5 + 0.7 * rSize;
        hs = 0.5 + 0.3 * rShape;
      }
      // Fewer show in forest (they are under the trees' snow), and none on a cleared course.
      if (site.cover(x, z) > 0.6 && rShape < 0.6) continue;
      if (site.cleared(x, z)) continue;
      out.push(x, ground.heightAt(x, z), z, sz, hs, rYaw * Math.PI * 2, nx, nz, kind);
    }
  }
  let count = out.length / ROCK_STRIDE;
  let rocks = new Float32Array(out);
  if (count > ROCK.maxPerTile) {
    // Thin evenly (every k-th), keeping the spread.
    const keep = new Float32Array(ROCK.maxPerTile * ROCK_STRIDE);
    for (let k = 0; k < ROCK.maxPerTile; k++) {
      const from = Math.floor((k * count) / ROCK.maxPerTile);
      keep.set(rocks.subarray(from * ROCK_STRIDE, (from + 1) * ROCK_STRIDE), k * ROCK_STRIDE);
    }
    rocks = keep;
    count = ROCK.maxPerTile;
  }
  return { rocks, count };
}

/** How far (m) a rock is sunk into the ground: most of a stone, about a third of a boulder or slab. */
export function rockSink(kind: number, size: number, heightShare: number): number {
  const h = size * heightShare;
  if (kind === 0) return Math.max(h * 0.35, h - ROCK.stoneVisibleM);
  return h * (kind === 2 ? 0.45 : 0.32);
}

/** Rock tiles are split into this many quarters per side for culling (as trees are). */
export const ROCK_SPLIT = 2;

/** Instance data for one tile's rocks: a column-major matrix and a tone per rock, grouped by quarter. */
export interface RockInstances {
  readonly matrices: Float32Array;
  /** Per rock: tone 0..1, snow cover 0..1 and a spare 0 (drawn as the instance colour, which the material reads). */
  readonly looks: Float32Array;
  /** Quarter q holds instances offsets[q] .. offsets[q + 1] - 1, biggest first. */
  readonly offsets: Int32Array;
  /** Of those, the first farCounts[q] are at least ROCK.farMinSizeM (the ones drawn far away). */
  readonly farCounts: Int32Array;
}

/**
 * Matrices for the unit rock (radius 1, about y up): scaled by size and height share, turned by yaw about
 * the ground's normal, tilted onto the ground (slabs fully, boulders halfway), and sunk by rockSink.
 */
export function rockInstances(rocks: Float32Array, count: number, originX: number, originZ: number, tileMetres: number): RockInstances {
  const quarters = ROCK_SPLIT * ROCK_SPLIT;
  const quarterOf = new Uint8Array(count);
  const offsets = new Int32Array(quarters + 1);
  for (let k = 0; k < count; k++) {
    const u = ((rocks[k * ROCK_STRIDE] ?? 0) - originX) / tileMetres;
    const v = ((rocks[k * ROCK_STRIDE + 2] ?? 0) - originZ) / tileMetres;
    const q = Math.min(ROCK_SPLIT - 1, Math.max(0, Math.floor(v * ROCK_SPLIT))) * ROCK_SPLIT + Math.min(ROCK_SPLIT - 1, Math.max(0, Math.floor(u * ROCK_SPLIT)));
    quarterOf[k] = q;
    offsets[q + 1] = (offsets[q + 1] ?? 0) + 1;
  }
  for (let q = 0; q < quarters; q++) offsets[q + 1] = (offsets[q + 1] ?? 0) + (offsets[q] ?? 0);
  // By quarter, then biggest first, so a far mesh draws a quarter's big rocks by drawing its first instances.
  const order = Array.from({ length: count }, (_, k) => k).sort(
    (a, b) => (quarterOf[a] ?? 0) - (quarterOf[b] ?? 0) || (rocks[b * ROCK_STRIDE + 3] ?? 0) - (rocks[a * ROCK_STRIDE + 3] ?? 0) || a - b,
  );
  const farCounts = new Int32Array(quarters);
  const matrices = new Float32Array(count * 16);
  const looks = new Float32Array(count * 3);
  for (let slot = 0; slot < count; slot++) {
    const k = order[slot] ?? 0;
    const o = k * ROCK_STRIDE;
    const q = quarterOf[k] ?? 0;
    if ((rocks[o + 3] ?? 0) >= ROCK.farMinSizeM) farCounts[q] = (farCounts[q] ?? 0) + 1;
    const size = rocks[o + 3] ?? 1;
    const hs = rocks[o + 4] ?? 0.5;
    const yaw = rocks[o + 5] ?? 0;
    const kind = rocks[o + 8] ?? 0;
    // Up axis: the ground's normal for slabs, halfway to it for boulders, world up for stones.
    const tilt = kind === 2 ? 1 : kind === 1 ? 0.5 : 0.2;
    let ux = (rocks[o + 6] ?? 0) * tilt;
    let uz = (rocks[o + 7] ?? 0) * tilt;
    let uy = Math.sqrt(Math.max(0.05, 1 - ux * ux - uz * uz));
    const ul = Math.hypot(ux, uy, uz);
    ux /= ul;
    uy /= ul;
    uz /= ul;
    // A horizontal direction from the yaw, made perpendicular to up: the rock's x axis.
    let ax = Math.cos(yaw);
    let az = Math.sin(yaw);
    let ay = 0;
    const d = ax * ux + ay * uy + az * uz;
    ax -= d * ux;
    ay -= d * uy;
    az -= d * uz;
    const al = Math.hypot(ax, ay, az) || 1;
    ax /= al;
    ay /= al;
    az /= al;
    // z = x × y
    const bx = ay * uz - az * uy;
    const by = az * ux - ax * uz;
    const bz = ax * uy - ay * ux;
    // Stretch: slabs are long along the face, boulders a little uneven.
    const sx = size * (kind === 2 ? 1.25 : 1);
    const sy = size * hs;
    const sz = size * (kind === 2 ? 0.8 : 0.85 + 0.3 * ((Math.abs(yaw) * 7.13) % 1));
    const sink = rockSink(kind, size, hs);
    const m = slot * 16;
    matrices[m] = ax * sx;
    matrices[m + 1] = ay * sx;
    matrices[m + 2] = az * sx;
    matrices[m + 4] = ux * sy;
    matrices[m + 5] = uy * sy;
    matrices[m + 6] = uz * sy;
    matrices[m + 8] = bx * sz;
    matrices[m + 9] = by * sz;
    matrices[m + 10] = bz * sz;
    // The unit rock's centre sits at y = 0 with its bottom at -1: lift by the visible part.
    matrices[m + 12] = (rocks[o] ?? 0) + ux * (sy - sink);
    matrices[m + 13] = (rocks[o + 1] ?? 0) + uy * (sy - sink);
    matrices[m + 14] = (rocks[o + 2] ?? 0) + uz * (sy - sink);
    matrices[m + 15] = 1;
    looks[slot * 3] = (Math.sin(yaw * 13.7) + 1) / 2;
    // Stones on open snow are mostly snow-covered on top; cliff slabs hold less.
    looks[slot * 3 + 1] = kind === 0 ? 0.55 : kind === 1 ? 0.45 : 0.3;
  }
  return { matrices, looks, offsets, farCounts };
}
