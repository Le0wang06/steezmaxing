// The terrain park: a box, then consecutive small, medium and large tabletops down a park run.
//
// Each table is placed where its design passes the trajectory check (jumpDesign.ts) on the ground it
// actually sits on: walking down the park run from PARK_START_M, a size is tried at sites every SITE_STEP_M
// where the run is straight enough for the whole jump, and the first site with an accepted design gets it.
// The next feature starts a run-out after the last one's end. A size with no accepted site within its search
// reach is left out (and reported), never placed unchecked.
//
// Pure: works on any ground with heightAt (the shaped physics heightmap in the game, a synthetic slope in tests).

import { BOX, type SnowFeature } from './snowFeatures.ts';
import { JUMP_SIZES, designTable, tableLength, type JumpCheck, type JumpSize } from './jumpDesign.ts';

export const PARK = {
  /** Where along the park run the first feature may start (m). */
  startM: 120,
  /** Candidate sites this far apart along the run (m), and how far past the last feature a size is looked for. */
  siteStepM: 6,
  searchM: 260,
  /** A large table is looked for further down the run, on slope breaks only (see steepBelow). */
  largeSearchM: 700,
  /** Clear run between features (m). */
  runOutM: 22,
  /** Largest heading change along a feature's footprint (degrees). */
  maxBendDeg: 7,
  /** Box length (m). */
  boxM: 9,
} as const;

export interface ParkGround {
  heightAt(x: number, z: number): number;
}

export interface ParkJump {
  readonly name: string;
  readonly size: JumpSize;
  readonly feature: SnowFeature;
  readonly check: JumpCheck;
  /** Distance along the park run where it starts (m). */
  readonly atM: number;
}

export interface Park {
  readonly features: SnowFeature[];
  readonly jumps: ParkJump[];
  readonly boxes: SnowFeature[];
  /** Sizes that found no accepted site. */
  readonly missing: JumpSize[];
}

interface Frame {
  x: number;
  z: number;
  dirX: number;
  dirZ: number;
}

/** Point and direction at distance s along a polyline of points `step` metres apart. */
function frameAt(points: ReadonlyArray<{ x: number; z: number }>, step: number, s: number): Frame | null {
  const i = Math.floor(s / step);
  const a = points[i];
  const b = points[i + 1];
  if (!a || !b) return null;
  const t = s / step - i;
  const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
  return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, dirX: (b.x - a.x) / l, dirZ: (b.z - a.z) / l };
}

function straightOver(points: ReadonlyArray<{ x: number; z: number }>, step: number, s: number, len: number): boolean {
  const a = frameAt(points, step, s);
  const b = frameAt(points, step, s + len);
  if (!a || !b) return false;
  const turn = Math.acos(Math.max(-1, Math.min(1, a.dirX * b.dirX + a.dirZ * b.dirZ)));
  return (turn * 180) / Math.PI <= PARK.maxBendDeg;
}

/**
 * Cheap screen before the full design search: the ground where the size's flights come down must be steep
 * enough for a landing within 15 degrees of their paths (medium about 18 degrees, large about 26).
 */
function steepBelow(ground: (u: number) => number, size: JumpSize): boolean {
  const [a, b, minDeg] = size === 'small' ? [12, 24, 8] : size === 'medium' ? [20, 45, 16] : [40, 80, 24];
  const deg = (Math.atan((ground(a) - ground(b)) / (b - a)) * 180) / Math.PI;
  return deg >= minDeg;
}

/** Lays the park along a run's centre line (points `step` metres apart, in travel order). */
export function layPark(
  ground: ParkGround,
  points: ReadonlyArray<{ x: number; z: number }>,
  step: number,
  order: readonly JumpSize[] = ['small', 'medium', 'large'],
  withBox = true,
): Park {
  const features: SnowFeature[] = [];
  const jumps: ParkJump[] = [];
  const boxes: SnowFeature[] = [];
  const missing: JumpSize[] = [];
  const total = (points.length - 1) * step;
  let s = PARK.startM;
  // The box first: a straight stretch for it.
  for (let at = s; withBox && at < s + PARK.searchM && at + PARK.boxM < total; at += PARK.siteStepM) {
    if (!straightOver(points, step, at, PARK.boxM)) continue;
    const f = frameAt(points, step, at + PARK.boxM / 2);
    if (!f) break;
    const box: SnowFeature = { kind: 'box', x: f.x, z: f.z, dirX: f.dirX, dirZ: f.dirZ, len: PARK.boxM, halfWidth: BOX.halfWidth, height: BOX.heightM, seed: 0 };
    boxes.push(box);
    features.push(box);
    s = at + PARK.boxM + PARK.runOutM;
    break;
  }
  for (const size of order) {
    let placed = false;
    const reach = size === 'large' ? PARK.largeSearchM : PARK.searchM;
    for (let at = s; at < s + reach && at < total; at += PARK.siteStepM) {
      const f0 = frameAt(points, step, at);
      if (!f0) break;
      // The jump runs straight from the site along the run's direction there.
      const ground1 = (u: number): number => ground.heightAt(f0.x + f0.dirX * u, f0.z + f0.dirZ * u);
      if (!steepBelow(ground1, size)) continue;
      const check = designTable(ground1, size);
      if (!check) continue;
      const len = tableLength(check.design);
      if (at + len > total || !straightOver(points, step, at, len)) continue;
      const feature: SnowFeature = {
        kind: 'table',
        x: f0.x + (f0.dirX * len) / 2,
        z: f0.z + (f0.dirZ * len) / 2,
        dirX: f0.dirX,
        dirZ: f0.dirZ,
        len,
        halfWidth: JUMP_SIZES[size].halfWidth,
        height: check.design.heightM,
        seed: 0,
        table: check.design,
      };
      features.push(feature);
      jumps.push({ name: `${size} table`, size, feature, check, atM: at });
      s = at + len + PARK.runOutM;
      placed = true;
      break;
    }
    if (!placed) missing.push(size);
  }
  return { features, jumps, boxes, missing };
}

/**
 * The whole park for a set of runs: the box and tables on the park run, and any size it had no site for
 * looked for on the other runs in turn (a big table needs a slope break the park run may not have).
 */
export function layParkOn(ground: ParkGround, runs: ReadonlyArray<{ points: ReadonlyArray<{ x: number; z: number }>; park: boolean }>, step: number): Park {
  const main = runs.find((r) => r.park);
  if (!main) return { features: [], jumps: [], boxes: [], missing: ['small', 'medium', 'large'] };
  const park = layPark(ground, main.points, step);
  let missing = park.missing;
  for (const r of runs) {
    if (missing.length === 0) break;
    if (r === main) continue;
    const more = layPark(ground, r.points, step, missing, false);
    // Keep clear of what is already placed.
    const clear = more.jumps.filter((j) => park.features.every((f) => Math.hypot(f.x - j.feature.x, f.z - j.feature.z) > (f.len + j.feature.len) / 2 + PARK.runOutM));
    for (const j of clear) {
      park.jumps.push(j);
      park.features.push(j.feature);
    }
    missing = missing.filter((m) => !clear.some((j) => j.size === m));
  }
  return { ...park, missing };
}
