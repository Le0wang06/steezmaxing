// Choosing a good start for a mountain from its heightmap, and rebuilding that
// start in the game from the few numbers a curated mountain stores.
//
// searchStart() runs offline (tools/mountain-importer/curate-mountains.ts): it scans the ground
// around a summit for a spot with a long, continuous, ridable fall line. The
// game never searches; it calls startAt() with the stored point, so the start
// the check script verified is the start the player gets.

import { COURSE, buildCourse } from '../gameplay/course.ts';
import type { Heightmap } from '../terrain/heightmap.ts';
import { downhillDir, EDGE_MARGIN_M, MAX_START_SLOPE_DEG, traceFallLine, type FallLine, type StartSpot, type Summit } from './startPoint.ts';

/** How ridable a traced fall line is, from its slopes. */
export interface LineQuality {
  /** Steepest slope along the line, degrees. */
  readonly maxSlopeDeg: number;
  /** Metres of line steeper than CLIFF_DEG (sheer rock the rider would not hold). */
  readonly cliffM: number;
  /** Metres of line steeper than STEEP_DEG. */
  readonly steepM: number;
  readonly meanSlopeDeg: number;
  /** Mean slope over the first 120 m (is the start really on a downhill?). */
  readonly openingSlopeDeg: number;
}

export const CLIFF_DEG = 48;
export const STEEP_DEG = 40;
/** A start whose fall line has more than this much cliff is not offered (sheer rock the rider would not hold). */
export const MAX_LINE_CLIFF_M = 40;
/** A start whose race line drops less than this is not offered. */
export const MIN_START_VERTICAL_M = 600;
/**
 * A strong start: the rider is on a real slope from the first second, not on a plateau that rolls over later.
 * The first 120 m of the line average at least this slope, and the line has dropped at least these metres
 * after 120 m and 250 m of it. The search insists on all three first and relaxes them only for a mountain
 * with no start that meets them.
 */
export const STRONG_START = { openingDeg: 16, dropAt120M: 40, dropAt250M: 80 } as const;
/** Gates and the finish must stand on ground gentler than this. */
export const MAX_GATE_SLOPE_DEG = 46;

export interface StartPick {
  readonly spot: StartSpot;
  /** Vertical metres of the race course along the line (at most COURSE.targetDropM). */
  readonly verticalM: number;
  /** Metres of vertical between the summit and the start. */
  readonly belowSummitM: number;
  readonly quality: LineQuality;
  readonly score: number;
  readonly gates: number;
}

export interface SearchOptions {
  /** Candidates lie within this many metres of the summit. */
  readonly radiusM?: number;
  /** Grid step, in heightmap samples. */
  readonly step?: number;
  /** Highest a start may sit below the summit (big mountains start on a ridge, not on the summit snow). */
  readonly maxBelowM?: number;
  /** Lowest start slope, degrees (a start must roll off by itself). */
  readonly minSlopeDeg?: number;
  /** Also require a strong start (STRONG_START). Default true. */
  readonly strong?: boolean;
}

/** Vertical metres the line has dropped after `lengthM` metres of it (the whole drop if it is shorter). */
export function dropAfter(line: FallLine, lengthM: number): number {
  const pts = line.points;
  const first = pts[0];
  if (!first) return 0;
  let run = 0;
  let prev = first;
  for (const p of pts) {
    run += Math.hypot(p.x - prev.x, p.z - prev.z);
    if (run >= lengthM) return first.y - p.y;
    prev = p;
  }
  return first.y - prev.y;
}

export function assessFallLine(hm: Heightmap, line: FallLine): LineQuality {
  let max = 0;
  let cliff = 0;
  let steep = 0;
  let sum = 0;
  let opening = 0;
  let openingN = 0;
  const pts = line.points;
  for (let k = 0; k < pts.length; k++) {
    const p = pts[k];
    if (!p) continue;
    const slope = hm.slopeDegAt(p.x, p.z);
    if (slope > max) max = slope;
    // Each point stands for one 10 m step (the tracer's default).
    if (slope > CLIFF_DEG) cliff += 10;
    if (slope > STEEP_DEG) steep += 10;
    sum += slope;
    if (k < 12) {
      opening += slope;
      openingN++;
    }
  }
  return {
    maxSlopeDeg: max,
    cliffM: cliff,
    steepM: steep,
    meanSlopeDeg: pts.length ? sum / pts.length : 0,
    openingSlopeDeg: openingN ? opening / openingN : 0,
  };
}

/** The point of a fall line where the race course ends: COURSE.targetDropM below the start, or the line's end. */
export function courseEnd(line: FallLine): { x: number; z: number; y: number } {
  const first = line.points[0];
  const last = line.points[line.points.length - 1];
  if (!first || !last) throw new Error('A fall line has at least one point');
  for (const p of line.points) if (first.y - p.y >= COURSE.targetDropM) return p;
  return last;
}

/** Vertical metres of the race course along a line (capped at the course's target drop). */
export function courseVertical(line: FallLine): number {
  const first = line.points[0];
  if (!first) return 0;
  return Math.min(COURSE.targetDropM, first.y - courseEnd(line).y);
}

/** Direction the rider should face at a start: along the first ~50 m of its fall line, else the local downhill. */
function headingOf(hm: Heightmap, x: number, z: number, line: FallLine): number {
  const ahead = line.points[Math.min(5, line.points.length - 1)];
  if (ahead && Math.hypot(ahead.x - x, ahead.z - z) > 15) return Math.atan2(ahead.z - z, ahead.x - x);
  const dir = downhillDir(hm, x, z) ?? { dx: 1, dz: 0 };
  return Math.atan2(dir.dz, dir.dx);
}

/** The start at a world point: ground height, slope, fall line and the heading along it. */
export function startAt(hm: Heightmap, x: number, z: number): StartSpot {
  const fallLine = traceFallLine(hm, x, z);
  return {
    x,
    z,
    y: hm.heightAt(x, z),
    heading: headingOf(hm, x, z, fallLine),
    slopeDeg: hm.slopeDegAt(x, z),
    fallLine,
  };
}

function evaluate(hm: Heightmap, summit: Summit, x: number, z: number, minGates: number, strong: boolean): StartPick | null {
  const y = hm.heightAt(x, z);
  if (y < 5) return null;
  const spot = startAt(hm, x, z);
  const line = spot.fallLine;
  const end = line.points[line.points.length - 1];
  if (!end || end.y < 1) return null;
  const quality = assessFallLine(hm, line);
  if (quality.openingSlopeDeg < 8 || quality.cliffM > MAX_LINE_CLIFF_M) return null;
  if (strong && (quality.openingSlopeDeg < STRONG_START.openingDeg || dropAfter(line, 120) < STRONG_START.dropAt120M || dropAfter(line, 250) < STRONG_START.dropAt250M)) return null;
  const course = buildCourse(line.points);
  if (!course || course.gates.length < minGates) return null;
  for (const g of [...course.gates, course.finish]) {
    if (hm.heightAt(g.x, g.z) < 5 || hm.slopeDegAt(g.x, g.z) > MAX_GATE_SLOPE_DEG) return null;
  }
  const verticalM = courseVertical(line);
  if (verticalM < MIN_START_VERTICAL_M) return null;
  const belowSummitM = summit.height - y;
  const score = verticalM - 0.35 * belowSummitM - 2 * quality.cliffM - 0.35 * quality.steepM - (quality.meanSlopeDeg > 32 ? 150 : 0);
  return { spot, verticalM, belowSummitM, quality, score, gates: course.gates.length };
}

/** Ridable start candidates need a slope the rider rolls off, with the next 30 m not a drop-off. */
function startable(hm: Heightmap, x: number, z: number, minSlope: number): boolean {
  const slope = hm.slopeDegAt(x, z);
  if (slope > MAX_START_SLOPE_DEG || slope < minSlope) return false;
  const dir = downhillDir(hm, x, z);
  if (!dir) return false;
  if (hm.slopeDegAt(x + dir.dx * 15, z + dir.dz * 15) > MAX_START_SLOPE_DEG + 6) return false;
  if (hm.slopeDegAt(x + dir.dx * 30, z + dir.dz * 30) > MAX_START_SLOPE_DEG + 8) return false;
  return true;
}

/**
 * The best start within `radiusM` of the summit: the longest continuous fall
 * line (up to the course's target vertical), preferring a start high on the
 * mountain, a line without cliffs, and room for gates. Null when nothing in
 * range qualifies.
 */
export function searchStart(hm: Heightmap, summit: Summit, options: SearchOptions = {}): StartPick | null {
  const radius = options.radiusM ?? 2500;
  const step = options.step ?? 3;
  const maxBelow = options.maxBelowM ?? 1500;
  const minSlope = options.minSlopeDeg ?? 10;
  const r = Math.ceil(radius / hm.spacing);
  const ci = Math.round((summit.x - hm.originX) / hm.spacing);
  const cj = Math.round((summit.z - hm.originZ) / hm.spacing);
  let best: StartPick | null = null;
  const consider = (i: number, j: number): void => {
    if (i < 1 || j < 1 || i >= hm.size - 1 || j >= hm.size - 1) return;
    const x = hm.vertexX(i);
    const z = hm.vertexZ(j);
    if (Math.hypot(x - summit.x, z - summit.z) > radius) return;
    if (!hm.contains(x, z, EDGE_MARGIN_M * 2)) return;
    const below = summit.height - hm.heightAt(x, z);
    if (below < -40 || below > maxBelow) return;
    if (!startable(hm, x, z, minSlope)) return;
    const pick = evaluate(hm, summit, x, z, 3, options.strong ?? true);
    if (pick && (!best || pick.score > best.score)) best = pick;
  };
  for (let j = cj - r; j <= cj + r; j += step) for (let i = ci - r; i <= ci + r; i += step) consider(i, j);
  const coarse = best as StartPick | null;
  if (!coarse) return null;
  // Refine on every sample around the winner.
  const wi = Math.round((coarse.spot.x - hm.originX) / hm.spacing);
  const wj = Math.round((coarse.spot.z - hm.originZ) / hm.spacing);
  for (let j = wj - step; j <= wj + step; j++) for (let i = wi - step; i <= wi + step; i++) consider(i, j);
  return best;
}

/** Offsets, in metres, at which a start must hold up for refineStart to trust it. */
const WOBBLE_M = 2.5;

/**
 * Settles a start on the nearby spot whose race line survives small nudges. A fall
 * line is sensitive: a metre sideways can send it down another gully or into a
 * bench, and the game rebuilds the start from a latitude and longitude rounded
 * to a metre. Each point within `reachM` of (x, z) is scored by the worst of
 * itself and four neighbours WOBBLE_M away; the best of those wins. Null when no
 * point nearby has a line that holds up.
 */
export function refineStart(hm: Heightmap, summit: Summit, x: number, z: number, strong = true): StartPick | null {
  return settle(hm, summit, x, z, 12, 3, strong) ?? settle(hm, summit, x, z, 45, 5, strong) ?? settle(hm, summit, x, z, 120, 8, strong);
}

function settle(hm: Heightmap, summit: Summit, x: number, z: number, reachM: number, stepM: number, strong: boolean): StartPick | null {
  let best: { robust: number; pick: StartPick } | null = null;
  const n = Math.floor(reachM / stepM);
  for (let j = -n; j <= n; j++) {
    for (let i = -n; i <= n; i++) {
      const cx = x + i * stepM;
      const cz = z + j * stepM;
      if (!startable(hm, cx, cz, 10)) continue;
      const here = evaluate(hm, summit, cx, cz, 3, strong);
      if (!here) continue;
      let robust = here.score;
      for (const [dx, dz] of [
        [WOBBLE_M, 0],
        [-WOBBLE_M, 0],
        [0, WOBBLE_M],
        [0, -WOBBLE_M],
      ] as const) {
        const near = evaluate(hm, summit, cx + dx, cz + dz, 3, strong);
        robust = Math.min(robust, near ? near.score : -Infinity);
      }
      if (Number.isFinite(robust) && (!best || robust > best.robust)) best = { robust, pick: here };
    }
  }
  return best ? best.pick : null;
}
