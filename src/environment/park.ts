// The terrain park: jump lines of tabletops down the park run and the groomed runs, and a box.
//
// Each table is placed where its design passes the trajectory check (jumpDesign.ts) on the ground it
// actually sits on. Walking down a run, the first lip is looked for within PARK.firstLipM of the start, and
// each next lip PARK.spacingM after the last one: about 7 to 12 s apart at the 18 to 20 m/s a rider carries
// between them, so one combo window chains two or three. Sizes go round a cycle (small, medium, large on the
// park run; small, medium on the others); where the cycle's size has no site in the window, any size that
// fits is taken, and only where none does is a stretch left without a jump. Sites are tried every
// PARK.siteStepM where the run is straight enough for the whole jump and clear of every feature laid so far
// (the runs all leave from the same start, so their first stretches are shared).
//
// The park keeps off the race course: the course's centre line (when given) is a line no feature may come
// within COURSE.clearHalfWidthM + PARK.raceClearM of, footprint edge to line. The forest clearing there does
// not clear the park (it stands inside its own run's corridor), so without this a table or box on a run
// that shares ground with the fall line stood right in a racer's way. A site that is too close is skipped like
// any other site that does not fit, and a size that finds no site anywhere is reported in Park.missing.
//
// Pure: works on any ground with heightAt (the shaped physics heightmap in the game, a synthetic slope in tests).

import { COURSE } from '../gameplay/course.ts';
import { BOX, type SnowFeature } from './snowFeatures.ts';
import { JUMP_SIZES, designTable, tableLength, type JumpDesign, type JumpSize } from './jumpDesign.ts';

export const PARK = {
  /** The first lip on a run is looked for from firstSiteM, wanted by firstLipM (m along the run). */
  firstSiteM: 30,
  firstLipM: 150,
  /** Lip to lip along a run (m): wanted in this band, looked for up to maxGapM before the stretch is skipped. */
  spacingM: [150, 250] as readonly [number, number],
  maxGapM: 450,
  /** Candidate sites this far apart along the run (m). */
  siteStepM: 6,
  /**
   * Largest heading change along a feature's footprint (degrees): a 45 m table on a run bending this much
   * ends about 5 m off its centre line, well inside a groomed run's 12 to 16 m half width.
   */
  maxBendDeg: 12,
  /** The shortest table (m): the bend is checked over this much before any design is tried. */
  minTableM: 40,
  /** Clear snow between two features' footprints, side to side or end to end (m). */
  clearM: 8,
  /** Ground slope under a site, averaged over its first screenM (degrees): tables pass on 12 to 24 degrees. */
  screenM: 40,
  screenDeg: [11, 25] as readonly [number, number],
  /** How far down a run a jump line goes (m): the rest of a long run is free riding. */
  lineM: 3000,
  /** Snow kept clear between a park feature's footprint and the cleared corridor of the race course (m). */
  raceClearM: 3,
  /** Box length (m), and where it may go: after the park run's first jump, before the second. */
  boxM: 9,
} as const;

/** Size cycles along a line: the park run builds up to the large, the other runs keep to the two smaller. */
const PARK_CYCLE: readonly JumpSize[] = ['small', 'medium', 'large'];
const RUN_CYCLE: readonly JumpSize[] = ['small', 'medium'];

export interface ParkGround {
  heightAt(x: number, z: number): number;
}

export interface ParkJump {
  readonly name: string;
  readonly size: JumpSize;
  readonly feature: SnowFeature;
  /** Its design, the three test flights and the window of approach speeds that land soft. */
  readonly check: JumpDesign;
  /** The run it is on (its name), where along it the feature starts and where its lip stands (m). */
  readonly run: string;
  readonly atM: number;
  readonly lipM: number;
}

export interface Park {
  readonly features: SnowFeature[];
  readonly jumps: ParkJump[];
  readonly boxes: SnowFeature[];
  /** Sizes that found no accepted site anywhere. */
  readonly missing: JumpSize[];
}

/** A run a jump line can go down. */
export interface ParkRun {
  readonly name?: string;
  readonly points: ReadonlyArray<{ x: number; z: number }>;
  readonly park: boolean;
  /** Glades and natural lines get no built features (default: groomed). */
  readonly groomed?: boolean;
  readonly glade?: boolean;
  /** False: no jump line on this run (a mapped mountain builds lines on its park and a few runs only). */
  readonly jumps?: boolean;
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
  for (let d = 0; d < len; d += 4 * step) {
    const a = frameAt(points, step, s);
    const b = frameAt(points, step, s + Math.min(len, d + 4 * step));
    if (!a || !b) return false;
    const turn = Math.acos(Math.max(-1, Math.min(1, a.dirX * b.dirX + a.dirZ * b.dirZ)));
    if ((turn * 180) / Math.PI > PARK.maxBendDeg) return false;
  }
  return true;
}

/** Cheap screen before the design search: the slope under the site's first PARK.screenM. */
function screenSlope(ground: (u: number) => number): boolean {
  const deg = (Math.atan((ground(0) - ground(PARK.screenM)) / PARK.screenM) * 180) / Math.PI;
  return deg >= PARK.screenDeg[0] && deg <= PARK.screenDeg[1];
}

/** Shortest distance between segments p0-p1 and q0-q1 in the plane. */
function segmentGap(p0x: number, p0z: number, p1x: number, p1z: number, q0x: number, q0z: number, q1x: number, q1z: number): number {
  const pointSeg = (px: number, pz: number, ax: number, az: number, bx: number, bz: number): number => {
    const dx = bx - ax;
    const dz = bz - az;
    const l2 = dx * dx + dz * dz;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
    return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
  };
  // Crossing segments touch.
  const cross = (ax: number, az: number, bx: number, bz: number, cx: number, cz: number): number => (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
  const d1 = cross(p0x, p0z, p1x, p1z, q0x, q0z);
  const d2 = cross(p0x, p0z, p1x, p1z, q1x, q1z);
  const d3 = cross(q0x, q0z, q1x, q1z, p0x, p0z);
  const d4 = cross(q0x, q0z, q1x, q1z, p1x, p1z);
  if (d1 * d2 < 0 && d3 * d4 < 0) return 0;
  return Math.min(pointSeg(p0x, p0z, q0x, q0z, q1x, q1z), pointSeg(p1x, p1z, q0x, q0z, q1x, q1z), pointSeg(q0x, q0z, p0x, p0z, p1x, p1z), pointSeg(q1x, q1z, p0x, p0z, p1x, p1z));
}

/** Whether feature a stands at least PARK.clearM of snow away from feature b (footprints as wide bars). */
export function clearOf(a: SnowFeature, b: SnowFeature): boolean {
  const ha = a.len / 2;
  const hb = b.len / 2;
  const gap = segmentGap(a.x - a.dirX * ha, a.z - a.dirZ * ha, a.x + a.dirX * ha, a.z + a.dirZ * ha, b.x - b.dirX * hb, b.z - b.dirZ * hb, b.x + b.dirX * hb, b.z + b.dirZ * hb);
  return gap >= a.halfWidth + b.halfWidth + PARK.clearM;
}

/**
 * Shortest distance (m) from a feature's footprint (a bar `len` long and 2 * halfWidth wide) to a polyline: 0
 * where the line runs through it. Measured to the footprint's edge, not its centre. With `cap`, a gap longer
 * than it comes back as `cap` (a caller that only asks "closer than cap?" skips the far stretches of the line).
 */
export function lineGap(f: SnowFeature, line: ReadonlyArray<{ x: number; z: number }>, cap = Infinity): number {
  const hl = f.len / 2;
  const hw = f.halfWidth;
  // Corners of the footprint: along u (dirX, dirZ) and across it (-dirZ, dirX).
  const corner = (u: number, v: number): [number, number] => [f.x + f.dirX * u - f.dirZ * v, f.z + f.dirZ * u + f.dirX * v];
  const rect = [corner(-hl, -hw), corner(hl, -hw), corner(hl, hw), corner(-hl, hw)];
  const inside = (px: number, pz: number): boolean => {
    const u = (px - f.x) * f.dirX + (pz - f.z) * f.dirZ;
    const v = -(px - f.x) * f.dirZ + (pz - f.z) * f.dirX;
    return Math.abs(u) <= hl && Math.abs(v) <= hw;
  };
  const reach = Math.hypot(hl, hw);
  let best = cap;
  for (let k = 0; k < line.length; k++) {
    const a = line[k];
    const b = line[k + 1] ?? a;
    if (!a || !b) continue;
    if (inside(a.x, a.z)) return 0;
    // The segment cannot be nearer than its distance to the centre less the footprint's reach.
    if (segmentGap(f.x, f.z, f.x, f.z, a.x, a.z, b.x, b.z) - reach >= best) continue;
    for (let e = 0; e < 4; e++) {
      const p = rect[e];
      const q = rect[(e + 1) % 4];
      if (!p || !q) continue;
      best = Math.min(best, segmentGap(a.x, a.z, b.x, b.z, p[0], p[1], q[0], q[1]));
    }
    if (best === 0) return 0;
  }
  return best;
}

type Line = ReadonlyArray<{ x: number; z: number }>;

/** How far (m) from the race course's centre line a feature's footprint must stay. */
export const RACE_KEEP_OFF_M = COURSE.clearHalfWidthM + PARK.raceClearM;

/** Whether a feature's footprint stays RACE_KEEP_OFF_M clear of the race line (always true with no line). */
export function clearOfRace(f: SnowFeature, race: Line): boolean {
  return race.length === 0 || lineGap(f, race, RACE_KEEP_OFF_M) >= RACE_KEEP_OFF_M;
}

/** The table of `size` for the site `at` metres down a run, or null where none fits or it is not clear. */
function tableAt(ground: ParkGround, points: Line, step: number, at: number, size: JumpSize, placed: readonly SnowFeature[], race: Line): { feature: SnowFeature; check: JumpDesign } | null {
  const f0 = frameAt(points, step, at);
  if (!f0) return null;
  // Every table is at least PARK.minTableM long from the site: if that stretch of its axis is already too close
  // to the race line, no design is worth trying (the check after the design is the exact one).
  if (race.length > 0) {
    const axis = { kind: 'table', x: f0.x + (f0.dirX * PARK.minTableM) / 2, z: f0.z + (f0.dirZ * PARK.minTableM) / 2, dirX: f0.dirX, dirZ: f0.dirZ, len: PARK.minTableM, halfWidth: 0, height: 0, seed: 0 } as const;
    if (!clearOfRace(axis, race)) return null;
  }
  // The jump runs straight from the site along the run's direction there.
  const along = (u: number): number => ground.heightAt(f0.x + f0.dirX * u, f0.z + f0.dirZ * u);
  if (!screenSlope(along) || !straightOver(points, step, at, PARK.minTableM)) return null;
  const check = designTable(along, size);
  if (!check) return null;
  const len = tableLength(check.design);
  if (!straightOver(points, step, at, len)) return null;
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
  if (!clearOfRace(feature, race) || !placed.every((p) => clearOf(feature, p))) return null;
  return { feature, check };
}

/**
 * Lays one jump line down a run's centre line (points `step` metres apart, in travel order), clear of the
 * features in `placed` (which it extends). Returns the jumps in order down the run.
 */
export function layJumpLine(ground: ParkGround, run: ParkRun, step: number, cycle: readonly JumpSize[], placed: SnowFeature[], race: Line = []): ParkJump[] {
  const jumps: ParkJump[] = [];
  const total = Math.min((run.points.length - 1) * step, PARK.lineM);
  const name = run.name ?? 'run';
  // Where the next lip is wanted (lo..hi) and how far it is looked for (giveUp) before that stretch is skipped.
  let lo: number = PARK.firstSiteM;
  let hi: number = PARK.firstLipM;
  let giveUp: number = PARK.firstLipM + PARK.maxGapM;
  let turn = 0;
  while (lo < total) {
    const want = cycle[turn % cycle.length] ?? 'small';
    const others = cycle.filter((s) => s !== want);
    // Feature start sites: a lip stands about a ramp past its site, so sites start a little before lo.
    const sites = (from: number, to: number): number[] => {
      const out: number[] = [];
      for (let at = Math.max(0, from - 8); at <= to && at < total; at += PARK.siteStepM) out.push(at);
      return out;
    };
    let got: { feature: SnowFeature; check: JumpDesign; at: number; size: JumpSize } | null = null;
    // In the band: the cycle's size first, then any size. Past it: any size, nearest first.
    const passes: ReadonlyArray<readonly [number[], readonly JumpSize[]]> = [
      [sites(lo, hi), [want]],
      [sites(lo, hi), others],
      [sites(hi, giveUp), [want, ...others]],
    ];
    for (const [ats, sizes] of passes) {
      for (const at of ats) {
        for (const size of sizes) {
          const t = tableAt(ground, run.points, step, at, size, placed, race);
          if (!t || at + tableLength(t.check.design) > total) continue;
          // Spacing is lip to lip: a long run-in can put the lip short of where it is wanted.
          if (at + t.check.design.rampM < lo) continue;
          got = { ...t, at, size };
          break;
        }
        if (got) break;
      }
      if (got) break;
    }
    if (!got) {
      // Nothing fits this stretch (too flat, too steep or too twisty): look again past it.
      lo = giveUp;
      hi = giveUp + PARK.spacingM[1] - PARK.spacingM[0];
      giveUp += PARK.maxGapM;
      continue;
    }
    const lipM = got.at + got.check.design.rampM;
    placed.push(got.feature);
    jumps.push({ name: `${got.size} table`, size: got.size, feature: got.feature, check: got.check, run: name, atM: got.at, lipM });
    lo = lipM + PARK.spacingM[0];
    hi = lipM + PARK.spacingM[1];
    giveUp = lipM + PARK.maxGapM;
    if (got.size === want) turn++;
  }
  return jumps;
}

/** A box on a straight, clear stretch of the run between `from` and `to` metres, or null. */
function boxBetween(run: ParkRun, step: number, from: number, to: number, placed: readonly SnowFeature[], race: Line): SnowFeature | null {
  const total = (run.points.length - 1) * step;
  for (let at = from; at + PARK.boxM < Math.min(to, total); at += PARK.siteStepM) {
    if (!straightOver(run.points, step, at, PARK.boxM)) continue;
    const f = frameAt(run.points, step, at + PARK.boxM / 2);
    if (!f) break;
    const box: SnowFeature = { kind: 'box', x: f.x, z: f.z, dirX: f.dirX, dirZ: f.dirZ, len: PARK.boxM, halfWidth: BOX.halfWidth, height: BOX.heightM, seed: 0 };
    if (clearOfRace(box, race) && placed.every((p) => clearOf(box, p))) return box;
  }
  return null;
}

/**
 * The whole park for a set of runs: a jump line down each park run first (the first with the box after its first
 * jump), then one down each other groomed run that takes jumps, clear of everything laid before it and of the
 * race course's centre line `race` (none: no race course to keep clear of).
 */
export function layParkOn(ground: ParkGround, runs: readonly ParkRun[], step: number, race: Line = []): Park {
  const features: SnowFeature[] = [];
  const jumps: ParkJump[] = [];
  const boxes: SnowFeature[] = [];
  // Park runs first (each builds up to the large), the box on the first; then the other runs.
  const main = runs.find((r) => r.park);
  const order = [...runs.filter((r) => r.park), ...runs.filter((r) => !r.park)];
  for (const run of order) {
    if (run.glade || run.groomed === false || run.jumps === false) continue;
    const line = layJumpLine(ground, run, step, run.park ? PARK_CYCLE : RUN_CYCLE, features, race);
    jumps.push(...line);
    const a = line[0];
    if (run === main && a) {
      const from = a.atM + tableLength(a.check.design) + 20;
      const b = line[1];
      const box = boxBetween(run, step, from, b ? b.atM - 20 : from + PARK.spacingM[1], features, race);
      if (box) {
        boxes.push(box);
        features.push(box);
      }
    }
  }
  const missing = PARK_CYCLE.filter((s) => !jumps.some((j) => j.size === s));
  return { features, jumps, boxes, missing };
}
