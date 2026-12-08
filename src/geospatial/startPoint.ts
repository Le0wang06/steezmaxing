// Summit search, fall-line tracing and the choice of a ridable start spot.

import type { Heightmap } from '../terrain/heightmap.ts';

export interface Summit {
  readonly x: number;
  readonly z: number;
  readonly height: number;
}

export interface FallLine {
  readonly points: ReadonlyArray<{ x: number; z: number; y: number }>;
  readonly drop: number;
  readonly length: number;
}

export interface StartSpot {
  readonly x: number;
  readonly z: number;
  readonly y: number;
  /** Heading in radians, measured from +x towards +z (see physics.ts). */
  readonly heading: number;
  readonly slopeDeg: number;
  readonly fallLine: FallLine;
}

/** Maximum slope the start spot may have. */
export const MAX_START_SLOPE_DEG = 38;
/** Margin kept between the rider and the edge of the near terrain. */
export const EDGE_MARGIN_M = 60;

/** Highest grid vertex within `radius` metres of (x, z). */
export function findSummit(hm: Heightmap, x: number, z: number, radius = 300): Summit {
  const r = Math.ceil(radius / hm.spacing);
  const ci = Math.round((x - hm.originX) / hm.spacing);
  const cj = Math.round((z - hm.originZ) / hm.spacing);
  let best: Summit | null = null;
  for (let j = cj - r; j <= cj + r; j++) {
    if (j < 0 || j >= hm.size) continue;
    for (let i = ci - r; i <= ci + r; i++) {
      if (i < 0 || i >= hm.size) continue;
      const vx = hm.vertexX(i);
      const vz = hm.vertexZ(j);
      if (Math.hypot(vx - x, vz - z) > radius) continue;
      const h = hm.vertexHeight(i, j);
      if (!best || h > best.height) best = { x: vx, z: vz, height: h };
    }
  }
  if (!best) throw new Error('Summit search window is outside the terrain');
  return best;
}

/** Downhill direction (unit, horizontal) of the smoothed surface, or null on flat ground. */
export function downhillDir(hm: Heightmap, x: number, z: number): { dx: number; dz: number } | null {
  const n = hm.normalAt(x, z, { x: 0, y: 1, z: 0 });
  const len = Math.hypot(n.x, n.z);
  if (len < 1e-4) return null;
  // The normal tilts towards the downhill side.
  return { dx: n.x / len, dz: n.z / len };
}

/**
 * Follows the steepest descent in fixed steps until the ground flattens out
 * (under ~3 degrees), the path climbs, or it nears the terrain edge.
 */
export function traceFallLine(hm: Heightmap, x: number, z: number, step = 10, maxSteps = 700): FallLine {
  const points: { x: number; z: number; y: number }[] = [{ x, z, y: hm.heightAt(x, z) }];
  let px = x;
  let pz = z;
  let length = 0;
  let prevDir: { dx: number; dz: number } | null = null;
  for (let s = 0; s < maxSteps; s++) {
    const dir = downhillDir(hm, px, pz);
    if (!dir) break;
    if (hm.slopeDegAt(px, pz) < 3) break;
    // Damp zig-zag in gullies: blend with the previous direction.
    let dx = dir.dx;
    let dz = dir.dz;
    if (prevDir) {
      dx = dx * 0.7 + prevDir.dx * 0.3;
      dz = dz * 0.7 + prevDir.dz * 0.3;
      const l = Math.hypot(dx, dz) || 1;
      dx /= l;
      dz /= l;
    }
    const nx = px + dx * step;
    const nz = pz + dz * step;
    if (!hm.contains(nx, nz, EDGE_MARGIN_M)) break;
    const ny = hm.heightAt(nx, nz);
    const last = points[points.length - 1];
    if (last && ny > last.y + 0.5) break;
    points.push({ x: nx, z: nz, y: ny });
    length += step;
    px = nx;
    pz = nz;
    prevDir = { dx, dz };
  }
  const first = points[0];
  const end = points[points.length - 1];
  return { points, drop: first && end ? first.y - end.y : 0, length };
}

/**
 * A spot a little below the summit with a slope under MAX_START_SLOPE_DEG,
 * chosen for the longest vertical along its fall line, facing downhill.
 */
export function findStart(hm: Heightmap, summit: Summit): StartSpot {
  const minR = 40;
  const maxR = 700;
  const r = Math.ceil(maxR / hm.spacing);
  const ci = Math.round((summit.x - hm.originX) / hm.spacing);
  const cj = Math.round((summit.z - hm.originZ) / hm.spacing);
  let best: { score: number; spot: StartSpot } | null = null;
  for (let j = cj - r; j <= cj + r; j += 2) {
    for (let i = ci - r; i <= ci + r; i += 2) {
      if (i < 1 || j < 1 || i >= hm.size - 1 || j >= hm.size - 1) continue;
      const x = hm.vertexX(i);
      const z = hm.vertexZ(j);
      const dist = Math.hypot(x - summit.x, z - summit.z);
      if (dist < minR || dist > maxR) continue;
      if (!hm.contains(x, z, EDGE_MARGIN_M * 2)) continue;
      const y = hm.heightAt(x, z);
      const below = summit.height - y;
      if (below < 15 || below > 400) continue;
      const slope = hm.slopeDegAt(x, z);
      if (slope > MAX_START_SLOPE_DEG || slope < 8) continue;
      // The first 30 m below the start must be ridable too.
      const dir = downhillDir(hm, x, z);
      if (!dir) continue;
      if (hm.slopeDegAt(x + dir.dx * 15, z + dir.dz * 15) > MAX_START_SLOPE_DEG + 4) continue;
      if (hm.slopeDegAt(x + dir.dx * 30, z + dir.dz * 30) > MAX_START_SLOPE_DEG + 6) continue;
      const fall = traceFallLine(hm, x, z);
      // Prefer long vertical, starting high.
      const score = fall.drop - 1.2 * below;
      if (!best || score > best.score) {
        best = {
          score,
          spot: { x, z, y, heading: Math.atan2(dir.dz, dir.dx), slopeDeg: slope, fallLine: fall },
        };
      }
    }
  }
  if (best) return best.spot;
  // Nothing qualified (a flat spot or a sheer spire): start at the summit, facing its fall line.
  const dir = downhillDir(hm, summit.x, summit.z) ?? { dx: 1, dz: 0 };
  return {
    x: summit.x,
    z: summit.z,
    y: hm.heightAt(summit.x, summit.z),
    heading: Math.atan2(dir.dz, dir.dx),
    slopeDeg: hm.slopeDegAt(summit.x, summit.z),
    fallLine: traceFallLine(hm, summit.x, summit.z),
  };
}
