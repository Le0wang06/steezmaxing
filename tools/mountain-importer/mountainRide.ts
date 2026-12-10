// Shared by tools/mountain-importer/check-mountains.ts: lay the race course as the game does and ride it with the
// autopilot on the real physics step, headless.

import { Autopilot } from '../../src/physics/autopilot.ts';
import { COURSE, buildCourse, type Course } from '../../src/gameplay/course.ts';
import { NO_KICKERS, type KickerSet } from '../../src/environment/kickers.ts';
import type { Discipline } from '../../src/core/discipline.ts';
import { PHYS, speedOf } from '../../src/physics/physics.ts';
import { RaceRun } from '../../src/gameplay/run.ts';
import { GameSim, SIM_DT } from '../../src/physics/sim.ts';
import { TREE_STRIDE, TreeIndex, type Forest } from '../../src/environment/forest.ts';
import type { Heightmap } from '../../src/terrain/heightmap.ts';
import type { StartSpot } from '../../src/geospatial/startPoint.ts';

/** Trees are cleared this far either side of a race course's centre line, metres (main.ts uses the same). */
export const COURSE_CLEAR_HALF_WIDTH_M = COURSE.clearHalfWidthM;
export const RIDE_LIMIT_S = 420;
/** Standing still on the ground this long is a stuck rider, not a slow one. */
export const STUCK_S = 25;

export interface GateLog {
  readonly index: number;
  readonly passed: boolean;
  /** Signed distance from the opening's centre at the crossing, metres (NaN when the gate was skipped). */
  readonly lateral: number;
  readonly speedKmh: number;
  readonly time: number;
}

export interface RideResult {
  finished: boolean;
  time: number;
  gatesPassed: number;
  gateCount: number;
  crashes: number;
  /** Crashes by cause: misaligned landing, hard impact or a tree. */
  crashReasons: Record<string, number>;
  /** Where each crash happened (metres, world frame) and when. */
  crashAt: Array<{ x: number; z: number; time: number }>;
  topKmh: number;
  why: string;
  gates: GateLog[];
  /** Kickers on the course, and what the ride did off them. */
  kickers: number;
  /** Take-offs from a kicker. */
  airs: number;
  /** Of those, landed clean. */
  cleanAirs: number;
  /** Kicker landings that scored trick points. */
  tricks: number;
  /** Longest kicker air, seconds. */
  bestAir: number;
  /** Seconds taken off by clean kicker landings. */
  bonus: number;
}

/** The course exactly as main.ts lays it: the forest cleared along the centre line, then gates slid clear of trunks. */
export function layCourse(fall: readonly { x: number; z: number; y: number }[], forest: Forest): { course: Course | null; index: TreeIndex } {
  const first = buildCourse(fall);
  if (!first) return { course: null, index: new TreeIndex(forest) };
  const keep: number[] = [];
  const t = forest.trees;
  for (let k = 0; k < forest.count; k++) {
    const x = t[k * TREE_STRIDE] ?? 0;
    const z = t[k * TREE_STRIDE + 2] ?? 0;
    let near = false;
    for (const p of first.line) {
      if (Math.hypot(p.x - x, p.z - z) < COURSE_CLEAR_HALF_WIDTH_M) {
        near = true;
        break;
      }
    }
    if (!near) keep.push(k);
  }
  const trees = new Float32Array(keep.length * TREE_STRIDE);
  keep.forEach((src, dst) => trees.set(t.subarray(src * TREE_STRIDE, src * TREE_STRIDE + TREE_STRIDE), dst * TREE_STRIDE));
  const index = new TreeIndex({ trees, count: keep.length });
  return { course: buildCourse(fall, { blocked: (x, z, r) => index.hits(x, z, r) }), index };
}

/** Rides the course with the autopilot until the finish line, a long stand-still or the time limit. */
export function ride(discipline: Discipline, near: Heightmap, start: StartSpot, index: TreeIndex, course: Course, kickers: KickerSet = NO_KICKERS): RideResult {
  const sim = new GameSim(near, start, index);
  sim.setKickers(kickers);
  sim.discipline = discipline;
  sim.restart();
  const pilot = new Autopilot();
  pilot.setCourse(course, kickers);
  const run = new RaceRun('race', course);
  const gates: GateLog[] = [];
  let crashes = 0;
  const crashReasons: Record<string, number> = {};
  const crashAt: Array<{ x: number; z: number; time: number }> = [];
  let top = 0;
  let airs = 0;
  let cleanAirs = 0;
  let tricks = 0;
  let bestAir = 0;
  let kickerAir = false;
  let stillFor = 0;
  let why = '';
  const steps = Math.round(RIDE_LIMIT_S / SIM_DT);
  for (let k = 0; k < steps && !run.finished; k++) {
    const r = sim.rider;
    const px = r.pos.x;
    const pz = r.pos.z;
    const events = sim.step(pilot.read(r, sim.ground));
    for (const e of events) {
      if (e.type === 'takeoff') kickerAir = kickers.takeoffAt(r.pos.x, r.pos.z) !== null;
      // A hop of a few steps on the ramp is not an air: it counts from PHYS.minTrickAir (0.35 s).
      if (e.type === 'land' && kickerAir) {
        kickerAir = false;
        if (e.airTime >= PHYS.minTrickAir) {
          airs++;
          if (e.clean) cleanAirs++;
          bestAir = Math.max(bestAir, e.airTime);
          run.kickerLanding(e.clean, e.airTime);
          if (sim.callouts.some((c) => c.points > 0)) tricks++;
        }
      }
      if (e.type !== 'crash') continue;
      kickerAir = false;
      crashes++;
      crashAt.push({ x: r.pos.x, z: r.pos.z, time: r.time });
      crashReasons[e.reason] = (crashReasons[e.reason] ?? 0) + 1;
    }
    for (const e of run.step(SIM_DT, px, pz, r.pos.x, r.pos.z)) {
      if (e.type === 'gate') gates.push({ index: e.index, passed: e.passed, lateral: e.lateral, speedKmh: speedOf(r) * 3.6, time: r.time });
    }
    const speed = speedOf(r);
    if (speed > top) top = speed;
    stillFor = speed < 0.6 && r.mode !== 'crashed' ? stillFor + SIM_DT : 0;
    if (stillFor > STUCK_S) {
      why = `stuck at gate ${run.nextGate + 1} after ${r.time.toFixed(0)} s`;
      break;
    }
  }
  if (!run.finished && !why) why = `not finished after ${RIDE_LIMIT_S} s (gate ${run.nextGate + 1} of ${course.gates.length})`;
  return { finished: run.finished, time: run.time, gatesPassed: run.gatesPassed, gateCount: course.gates.length, crashes, crashReasons, crashAt, topKmh: top * 3.6, why, gates, kickers: kickers.count, airs, cleanAirs, tricks, bestAir, bonus: run.bonusTime };
}
