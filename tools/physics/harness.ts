// The physics measurement harness: rides the rider physics headless on synthetic ground and
// measures what a player feels (top speed by slope, time to 50 km/h, turn radius against edge
// and speed, edge-to-edge time, stopping distance, flight against the projectile prediction,
// landing outcomes by angle, take-off hops before a kicker lip, jitter on rough ground).
//
// The physics is loaded from a source tree (`loadApi(root)`), so the same scenarios measure the
// current code and a checked-out baseline (see measure.ts --baseline). Everything here is a pure
// function of its arguments: two runs on the same tree print the same numbers.

import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Heightmap } from '../../src/terrain/heightmap.ts';
import { KICKER, KickerSet, kickerFrame, type Kicker } from '../../src/environment/kickers.ts';
import type { StartSpot } from '../../src/geospatial/startPoint.ts';
import type { Discipline } from '../../src/core/discipline.ts';
import type { Ground, RiderEvent, RiderInput, RiderState } from '../../src/physics/physics.ts';

type PhysicsModule = typeof import('../../src/physics/physics.ts');
type SimModule = typeof import('../../src/physics/sim.ts');
type AutopilotModule = typeof import('../../src/physics/autopilot.ts');

/**
 * The physics as one source tree has it, at one realism setting. A tree without the setting
 * (older than PHYSICS_VERSION 2) ignores `realism` and rides its only tuning.
 */
export interface PhysicsApi {
  readonly label: string;
  readonly physics: PhysicsModule;
  readonly sim: SimModule;
  readonly autopilot: AutopilotModule;
  /** 0 arcade .. 1 realistic, or null for the tree's default. */
  readonly realism: number | null;
}

export async function loadApi(root: string, label: string, realism: number | null = null): Promise<PhysicsApi> {
  const load = async <T>(rel: string): Promise<T> => (await import(pathToFileURL(join(root, rel)).href)) as T;
  return {
    label,
    physics: await load<PhysicsModule>('src/physics/physics.ts'),
    sim: await load<SimModule>('src/physics/sim.ts'),
    autopilot: await load<AutopilotModule>('src/physics/autopilot.ts'),
    realism,
  };
}

/** The same physics at another realism setting. */
export function atRealism(api: PhysicsApi, realism: number | null): PhysicsApi {
  return { ...api, realism, label: realism === null ? api.label : `${api.label} @ realism ${realism}` };
}

/** A GameSim on `hm` at the api's realism (when the tree has the setting). */
export function gameSim(api: PhysicsApi, hm: Heightmap, start: StartSpot): InstanceType<SimModule['GameSim']> {
  const sim = new api.sim.GameSim(hm, start, null);
  if (api.realism !== null && 'realism' in sim) sim.realism = api.realism;
  return sim;
}

export const DT = 1 / 120;
const G = 9.81;
const DEG = Math.PI / 180;
export const KMH = 3.6;
const NONE: RiderInput = { steer: 0, tuck: false, brake: false, jump: false, grab: false };

// ---------------------------------------------------------------------------------------------
// Ground.

/** An endless plane falling towards +x at `deg` degrees, `h0` metres high at x = 0. */
export function plane(deg: number, h0 = 2000): Ground {
  const t = Math.tan(deg * DEG);
  const len = Math.hypot(t, 1);
  return {
    heightAt: (x) => h0 - x * t,
    normalAt: (_x, _z, out) => {
      out.x = t / len;
      out.y = 1 / len;
      out.z = 0;
      return out;
    },
    inBounds: () => true,
  };
}

/** A heightmap sampled from `f` on a regular grid (the triangles a real tile gives), centred on the origin. */
export function gridFrom(f: (x: number, z: number) => number, size = 241, spacing = 13): Heightmap {
  const h = new Float32Array(size * size);
  const o = (-(size - 1) / 2) * spacing;
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) h[j * size + i] = f(o + i * spacing, o + j * spacing);
  return new Heightmap(size, spacing, h);
}

/** Deterministic hash noise in -1..1 for a grid vertex. */
function hashNoise(i: number, j: number): number {
  let n = (Math.imul(i, 374761393) + Math.imul(j, 668265263)) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return (((n ^ (n >>> 16)) >>> 0) / 4294967295) * 2 - 1;
}

/** A 20 degree slope with rolling bumps (2 m, 40 to 70 m long) and half a metre of grid noise, like real tiles. */
export function bumpyHeight(deg = 20, h0 = 2400, spacing = 13): (x: number, z: number) => number {
  const t = Math.tan(deg * DEG);
  return (x, z) =>
    h0 - x * t + 2 * Math.sin(x / 11 + 0.7 * Math.sin(z / 37)) + 1.2 * Math.sin((x + 0.6 * z) / 7.5) + 0.5 * hashNoise(Math.round(x / spacing), Math.round(z / spacing));
}

/** A minimal start spot at (x, z) on `hm`, heading down +x. */
export function startOn(hm: Heightmap, x: number, z: number): StartSpot {
  return { x, z, y: hm.heightAt(x, z), heading: 0, slopeDeg: hm.slopeDegAt(x, z), fallLine: { points: [], drop: 0, length: 0 } };
}

/** A kicker of the game's own shape with its lip at (x, z) on `hm`, facing +x. */
export function kickerAt(hm: Heightmap, x: number, z: number, height: number): Kicker {
  return {
    index: 0,
    x,
    z,
    y: hm.heightAt(x, z),
    dirX: 1,
    dirZ: 0,
    s: 0,
    rampLen: KICKER.rampLenM,
    height,
    tailLen: KICKER.tailLenM,
    halfWidth: KICKER.halfWidthM,
    approachDeg: 0,
    landingDeg: 0,
    tier: 0,
  };
}

// ---------------------------------------------------------------------------------------------
// Riding helpers.

function rider(api: PhysicsApi, discipline: Discipline, x: number, y: number, z: number, heading: number, speed: number): RiderState {
  const s = api.physics.createRider(x, y, z, heading, discipline);
  s.vel.x = Math.cos(heading) * speed;
  s.vel.z = Math.sin(heading) * speed;
  return s;
}

const tunings = new Map<string, unknown>();

function step(api: PhysicsApi, s: RiderState, input: RiderInput, ground: Ground, events: RiderEvent[]): void {
  const tuningFor = (api.physics as { tuningFor?: (r: number) => unknown }).tuningFor;
  if (api.realism === null || !tuningFor) {
    api.physics.stepRider(s, input, ground, DT, events);
    return;
  }
  const key = `${api.label}:${api.realism}`;
  let tuning = tunings.get(key);
  if (tuning === undefined) {
    tuning = tuningFor(api.realism);
    tunings.set(key, tuning);
  }
  (api.physics.stepRider as (...a: unknown[]) => void)(s, input, ground, DT, events, tuning);
}

const horiz = (s: RiderState): number => Math.hypot(s.vel.x, s.vel.z);
const speed = (s: RiderState): number => Math.hypot(s.vel.x, s.vel.y, s.vel.z);
const travel = (s: RiderState): number => Math.atan2(s.vel.z, s.vel.x);
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

// ---------------------------------------------------------------------------------------------
// 1. Straight down the fall line: top speed and time to 50 km/h.

export interface StraightResult {
  readonly deg: number;
  readonly tuck: boolean;
  /** Seconds and metres from 2 m/s to 50 km/h (NaN if never). */
  readonly t50: number;
  readonly d50: number;
  /** Speed after `seconds`, km/h, and whether it had settled (changing less than 0.2 km/h per second). */
  readonly topKmh: number;
  readonly settled: boolean;
  /** Altitude band the top speed was measured in, metres. */
  readonly altitude: number;
}

/**
 * Rides straight down an endless `deg` plane for `seconds` from 2 m/s. The plane wraps: every 400 m
 * the rider is moved back up the same plane, so the air density (if the physics reads altitude)
 * stays within 400 x tan(deg) of `altitude`.
 */
export function straight(api: PhysicsApi, discipline: Discipline, deg: number, tuck: boolean, seconds = 150, altitude = 2000): StraightResult {
  const top = altitude + 0.5 * 400 * Math.tan(deg * DEG);
  const ground = plane(deg, top);
  const s = rider(api, discipline, 0, ground.heightAt(0, 0), 0, 0, 2);
  const input: RiderInput = { ...NONE, tuck };
  const events: RiderEvent[] = [];
  let t50 = Number.NaN;
  let d50 = Number.NaN;
  let dist = 0;
  let v1 = 0;
  const steps = Math.round(seconds / DT);
  for (let k = 0; k < steps; k++) {
    const x0 = s.pos.x;
    step(api, s, input, ground, events);
    dist += s.pos.x - x0;
    if (Number.isNaN(t50) && speed(s) * KMH >= 50) {
      t50 = (k + 1) * DT;
      d50 = dist / Math.cos(deg * DEG);
    }
    if (s.pos.x > 400) {
      s.pos.x -= 400;
      s.pos.y = ground.heightAt(s.pos.x, s.pos.z);
    }
    if (k === steps - 121) v1 = speed(s);
  }
  const v = speed(s);
  return { deg, tuck, t50, d50, topKmh: v * KMH, settled: Math.abs(v - v1) * KMH < 0.2, altitude };
}

/** Coasting on the flat from `fromKmh`: metres and seconds until below 1 km/h. */
export function coast(api: PhysicsApi, discipline: Discipline, fromKmh: number): { dist: number; time: number } {
  const ground = plane(0);
  const s = rider(api, discipline, 0, ground.heightAt(0, 0), 0, 0, fromKmh / KMH);
  const events: RiderEvent[] = [];
  let k = 0;
  while (speed(s) * KMH > 1 && k < 120 * 600) {
    step(api, s, NONE, ground, events);
    k++;
  }
  return { dist: s.pos.x, time: k * DT };
}

// ---------------------------------------------------------------------------------------------
// 2. Turns: radius against edge and speed, edge-to-edge time, an S-turn on a step input.

export interface TurnResult {
  readonly kmh: number;
  readonly steer: number;
  readonly edgeDeg: number;
  /** Radius of the travel line, metres; lateral acceleration in g; mean skid 0..1; speed lost per second, km/h. */
  readonly radius: number;
  readonly latG: number;
  readonly skid: number;
  readonly lossKmhPerS: number;
  /** Seconds from the key press until the travel line turns at 63% of its rate over the window. */
  readonly response: number;
}

/** Holds `steer` on flat snow from `kmh` and measures the turn 0.6 to 0.9 s after the press. */
export function turn(api: PhysicsApi, discipline: Discipline, kmh: number, steerAmount: number): TurnResult {
  const ground = plane(0);
  const s = rider(api, discipline, 0, ground.heightAt(0, 0), 0, 0, kmh / KMH);
  const input: RiderInput = { ...NONE, steer: steerAmount };
  const events: RiderEvent[] = [];
  const rates: number[] = [];
  let prev = travel(s);
  let skidSum = 0;
  let edgeSum = 0;
  let n = 0;
  let h0 = 0;
  let v0 = 0;
  for (let k = 1; k <= 108; k++) {
    step(api, s, input, ground, events);
    const tr = travel(s);
    rates.push(wrap(tr - prev) / DT);
    prev = tr;
    if (k === 72) {
      h0 = tr;
      v0 = horiz(s);
    }
    if (k > 72) {
      skidSum += s.skid;
      edgeSum += s.edge;
      n++;
    }
  }
  const omega = wrap(travel(s) - h0) / (36 * DT);
  const v = 0.5 * (v0 + horiz(s));
  const target = 0.63 * Math.abs(omega);
  const firstAt = rates.findIndex((r) => Math.abs(r) >= target);
  return {
    kmh,
    steer: steerAmount,
    edgeDeg: Math.abs(edgeSum / n) / DEG,
    radius: Math.abs(omega) > 1e-4 ? v / Math.abs(omega) : Number.POSITIVE_INFINITY,
    latG: (v * Math.abs(omega)) / G,
    skid: skidSum / n,
    lossKmhPerS: ((v0 - horiz(s)) * KMH) / (36 * DT),
    response: firstAt < 0 ? Number.NaN : (firstAt + 1) * DT,
  };
}

/** Full edge one way, then the other: seconds until the edge crosses flat and until it reaches 90% of the other side. */
export function edgeToEdge(api: PhysicsApi, discipline: Discipline, kmh = 40): { toFlat: number; toEdge: number; maxEdgeDeg: number } {
  const ground = plane(15);
  const s = rider(api, discipline, 0, ground.heightAt(0, 0), 0, 0, kmh / KMH);
  const events: RiderEvent[] = [];
  for (let k = 0; k < 120; k++) step(api, s, { ...NONE, steer: 1 }, ground, events);
  const from = s.edge;
  const full = Math.abs(from);
  let toFlat = Number.NaN;
  let toEdge = Number.NaN;
  for (let k = 1; k <= 240; k++) {
    step(api, s, { ...NONE, steer: -1 }, ground, events);
    const otherSide = Math.sign(s.edge) === -Math.sign(from);
    if (Number.isNaN(toFlat) && otherSide) toFlat = k * DT;
    if (Number.isNaN(toEdge) && otherSide && Math.abs(s.edge) >= 0.9 * full) toEdge = k * DT;
  }
  return { toFlat, toEdge, maxEdgeDeg: full / DEG };
}

export interface STurnResult {
  readonly steer: number;
  readonly period: number;
  /** Mean speed and speed at the end, km/h; the same ride straight (no steer) for comparison. */
  readonly meanKmh: number;
  readonly endKmh: number;
  readonly straightEndKmh: number;
  /** Share of the ground time with skid under 0.2; mean skid; peak carve load in g. */
  readonly carveShare: number;
  readonly meanSkid: number;
  readonly peakG: number;
  /** Swing of the travel line either side of the fall line, degrees (mean of the turn peaks). */
  readonly swingDeg: number;
}

/** Alternating steer (a step input either way every `period` seconds) on a 20 degree slope from 40 km/h, 10 s. */
export function sTurn(api: PhysicsApi, discipline: Discipline, steerAmount: number, period = 1.2, deg = 20): STurnResult {
  const ride = (steered: boolean): { s: RiderState; mean: number; carve: number; skid: number; peak: number; swing: number } => {
    const ground = plane(deg);
    const s = rider(api, discipline, 0, ground.heightAt(0, 0), 0, 0, 40 / KMH);
    const events: RiderEvent[] = [];
    let sum = 0;
    let carve = 0;
    let skid = 0;
    let peak = 0;
    let peakTr = 0;
    const peaks: number[] = [];
    const steps = 1200;
    for (let k = 0; k < steps; k++) {
      const phase = Math.floor((k * DT) / period);
      const side = phase % 2 === 0 ? 1 : -1;
      // The first half-period only, so the turns swing either side of the fall line.
      const st = !steered ? 0 : k * DT < period / 2 ? steerAmount : side * -steerAmount;
      step(api, s, { ...NONE, steer: st }, ground, events);
      sum += speed(s);
      if (s.skid < 0.2) carve++;
      skid += s.skid;
      peak = Math.max(peak, Math.abs(s.carveG));
      const tr = travel(s);
      if (Math.abs(tr) > Math.abs(peakTr)) peakTr = tr;
      const nextPhase = Math.floor(((k + 1) * DT) / period);
      if (nextPhase !== phase && k * DT > period) {
        peaks.push(Math.abs(peakTr));
        peakTr = 0;
      }
    }
    const swing = peaks.length ? peaks.reduce((a, b) => a + b, 0) / peaks.length / DEG : 0;
    return { s, mean: sum / steps, carve: carve / steps, skid: skid / steps, peak, swing };
  };
  const a = ride(true);
  const b = ride(false);
  return {
    steer: steerAmount,
    period,
    meanKmh: a.mean * KMH,
    endKmh: speed(a.s) * KMH,
    straightEndKmh: speed(b.s) * KMH,
    carveShare: a.carve,
    meanSkid: a.skid,
    peakG: a.peak,
    swingDeg: a.swing,
  };
}

// ---------------------------------------------------------------------------------------------
// 3. Braking.

/** Brake held from `kmh`: metres and seconds until below 2 km/h (or 20 s), and the mean deceleration in g. */
export function stop(api: PhysicsApi, discipline: Discipline, kmh: number, deg: number): { dist: number; time: number; g: number } {
  const ground = plane(deg);
  const s = rider(api, discipline, 0, ground.heightAt(0, 0), 0, 0, kmh / KMH);
  const events: RiderEvent[] = [];
  let k = 0;
  let dist = 0;
  while (speed(s) * KMH > 2 && k < 120 * 20) {
    const x0 = s.pos.x;
    const z0 = s.pos.z;
    const y0 = s.pos.y;
    step(api, s, { ...NONE, brake: true }, ground, events);
    dist += Math.hypot(s.pos.x - x0, s.pos.y - y0, s.pos.z - z0);
    k++;
  }
  const time = k * DT;
  return { dist, time, g: (kmh / KMH - speed(s)) / Math.max(time, DT) / G };
}

// ---------------------------------------------------------------------------------------------
// 4. Air: the ollie, flight off a kicker against the projectile prediction, landings by angle.

/** A full-charge ollie (and a tap) on flat snow at 30 km/h: pop height above the snow and air time. */
export function ollie(api: PhysicsApi, discipline: Discipline, chargeS: number): { height: number; air: number } {
  const ground = plane(0);
  const s = rider(api, discipline, 0, ground.heightAt(0, 0), 0, 0, 30 / KMH);
  const events: RiderEvent[] = [];
  const holdSteps = Math.max(1, Math.round(chargeS / DT));
  for (let k = 0; k < holdSteps; k++) step(api, s, { ...NONE, jump: true }, ground, events);
  let top = 0;
  let air = 0;
  for (let k = 0; k < 600; k++) {
    step(api, s, NONE, ground, events);
    if (s.mode === 'air') {
      air += DT;
      top = Math.max(top, s.pos.y - ground.heightAt(s.pos.x, s.pos.z));
    } else if (air > 0) break;
  }
  return { height: top, air };
}

export interface KickerRide {
  readonly approachKmh: number;
  readonly underlay: 'smooth' | 'rough';
  /** Take-offs in the run, and how far before the lip the first one was (metres, + = before). */
  readonly takeoffs: number;
  readonly firstBeforeLip: number;
  /** The main air: seconds, metres flown, impact into the slope (m/s), landed clean. */
  readonly air: number;
  readonly flown: number;
  readonly impact: number;
  readonly clean: boolean;
  /** Against a drag-free projectile from the take-off state: largest height error in flight (m), landing distance error (m). */
  readonly pathErr: number;
  readonly landErr: number;
}

/**
 * Straight over a 1.0 m kicker on a 20 degree slope, released from 60 m above the ramp at a speed that
 * reaches about `kmh` at the lip. `rough` lays the kicker on gridded ground with half a metre of noise.
 */
export function kickerRun(api: PhysicsApi, discipline: Discipline, kmh: number, rough: boolean, deg = 20): KickerRide {
  const t = Math.tan(deg * DEG);
  const hm = gridFrom((x, z) => 2000 - x * t + (rough ? 0.5 * hashNoise(Math.round(x / 13), Math.round(z / 13)) : 0), 161, 13);
  const lipX = 100;
  const sim = gameSim(api, hm, startOn(hm, lipX - 60, 0));
  const k = kickerAt(hm, lipX, 0, 1.0);
  const set = new KickerSet([k]);
  sim.setKickers(set);
  const g = sim.ground;
  const startX = lipX - KICKER.rampLenM - 50;
  const r = rider(api, discipline, startX, g.heightAt(startX, 0), 0, 0, 0);
  // Solve for the start speed that arrives at about `kmh` (frictionless estimate, then corrected by one trial).
  let v0 = kmh / KMH;
  for (let trial = 0; trial < 3; trial++) {
    const probe = rider(api, discipline, startX, g.heightAt(startX, 0), 0, 0, v0);
    const ev: RiderEvent[] = [];
    for (let n = 0; n < 1200 && kickerFrame(k, probe.pos.x, probe.pos.z).u < 0; n++) step(api, probe, NONE, g, ev);
    v0 = Math.max(1, v0 + (kmh / KMH - speed(probe)));
  }
  r.vel.x = v0;
  const events: RiderEvent[] = [];
  let takeoffs = 0;
  let firstBefore = Number.NaN;
  let air = 0;
  let flown = 0;
  let impact = 0;
  let clean = false;
  let pathErr = 0;
  let landErr = Number.NaN;
  // The flight in progress: where it left the snow and its largest height error so far.
  let launch: { x: number; y: number; vx: number; vy: number } | null = null;
  let flightErr = 0;
  for (let n = 0; n < 120 * 12; n++) {
    events.length = 0;
    step(api, r, NONE, g, events);
    if (r.mode === 'air' && launch) {
      const tt = (r.pos.x - launch.x) / Math.max(1e-6, launch.vx);
      flightErr = Math.max(flightErr, Math.abs(r.pos.y - (launch.y + launch.vy * tt - 0.5 * G * tt * tt)));
    }
    for (const e of events) {
      if (e.type === 'takeoff') {
        takeoffs++;
        if (Number.isNaN(firstBefore)) firstBefore = k.rampLen - kickerFrame(k, r.pos.x, r.pos.z).u;
        launch = { x: r.pos.x, y: r.pos.y, vx: r.vel.x, vy: r.vel.y };
        flightErr = 0;
      }
      if ((e.type === 'land' || e.type === 'crash') && e.airTime > air && launch) {
        air = e.airTime;
        impact = r.landImpact;
        clean = e.type === 'land' && e.clean;
        flown = r.pos.x - launch.x;
        pathErr = flightErr;
        // Where a drag-free projectile from the take-off meets the ground (searched on the real surface).
        for (let tt = 0.01; tt < 6; tt += 0.002) {
          const px = launch.x + launch.vx * tt;
          if (launch.y + launch.vy * tt - 0.5 * G * tt * tt <= g.heightAt(px, 0)) {
            landErr = r.pos.x - px;
            break;
          }
        }
      }
    }
    if (r.pos.x > lipX + 80 && r.mode === 'ground') break;
  }
  return { approachKmh: kmh, underlay: rough ? 'rough' : 'smooth', takeoffs, firstBeforeLip: firstBefore, air, flown, impact, clean, pathErr, landErr };
}

export interface LandingResult {
  readonly kmh: number;
  /** Angle the flight path descends at touchdown, and the slope landed on, degrees. */
  readonly descentDeg: number;
  readonly landingDeg: number;
  /** Speed into the slope at touchdown (m/s), the equivalent fall height v^2 / 2g (m), the outcome, speed kept. */
  readonly impact: number;
  readonly efh: number;
  readonly outcome: 'clean' | 'hard' | 'sketchy' | 'crash';
  readonly kept: number;
}

/**
 * One touchdown with the board lined up: the rider comes down at `kmh` on a path descending at
 * `descentDeg`, 5 cm above an endless plane falling at `landingDeg` the same way. Only the slope under
 * the rider changes between rows, so the table isolates the landing angle: matching the path is soft,
 * a flat landing takes the whole vertical speed.
 */
export function landing(api: PhysicsApi, discipline: Discipline, kmh: number, descentDeg: number, landingDeg: number): LandingResult {
  const ground = plane(landingDeg, 1000);
  const s = rider(api, discipline, 0, 1000.05, 0, 0, 0);
  const v = kmh / KMH;
  s.vel.x = v * Math.cos(descentDeg * DEG);
  s.vel.y = -v * Math.sin(descentDeg * DEG);
  s.mode = 'air';
  const events: RiderEvent[] = [];
  const v0 = speed(s);
  for (let k = 0; k < 600; k++) {
    events.length = 0;
    step(api, s, NONE, ground, events);
    for (const e of events) {
      if (e.type === 'land' || e.type === 'crash') {
        // The speed kept through the touchdown itself.
        const impact = s.landImpact;
        const outcome = e.type === 'crash' ? 'crash' : !e.clean ? 'sketchy' : 'hard' in e && e.hard ? 'hard' : 'clean';
        return { kmh, descentDeg, landingDeg, impact, efh: (impact * impact) / (2 * G), outcome, kept: speed(s) / v0 };
      }
    }
  }
  return { kmh, descentDeg, landingDeg, impact: Number.NaN, efh: Number.NaN, outcome: 'crash', kept: 0 };
}

// ---------------------------------------------------------------------------------------------
// 5. Rough ground: hops and jitter.

export interface RoughResult {
  readonly label: string;
  readonly seconds: number;
  readonly meanKmh: number;
  /** Take-offs, airs shorter than 0.25 s, and landings harder than 1.5 m/s, per kilometre ridden. */
  readonly takeoffsPerKm: number;
  readonly microAirsPerKm: number;
  readonly hardLandingsPerKm: number;
  /** The rider's vertical acceleration seen from the position (second difference of height), in g: RMS and 99th percentile. */
  readonly vertRmsG: number;
  readonly vertP99G: number;
  /** Change of the published normal per step, degrees: RMS and 99th percentile. */
  readonly normalRmsDeg: number;
  readonly normalP99Deg: number;
  /** Largest gap between the rider and the drawn ground while on it, metres. */
  readonly offGround: number;
}

function p99(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length * 0.99)] ?? 0;
}

function rms(values: number[]): number {
  return Math.sqrt(values.reduce((a, b) => a + b * b, 0) / Math.max(1, values.length));
}

/** Rides `seconds` on the bumpy gridded slope, either tucked straight down or in S-turns. */
export function rough(api: PhysicsApi, discipline: Discipline, mode: 'straight' | 'turns', seconds = 40): RoughResult {
  const hm = gridFrom(bumpyHeight(), 321, 13);
  const sim = gameSim(api, hm, startOn(hm, -1800, 0));
  const g = sim.ground;
  const s = rider(api, discipline, -1800, g.heightAt(-1800, 0), 0, 0, 8);
  const events: RiderEvent[] = [];
  const vert: number[] = [];
  const dn: number[] = [];
  let y1 = s.pos.y;
  let y2 = s.pos.y;
  let nPrev = { ...s.normal };
  let dist = 0;
  let sum = 0;
  let takeoffs = 0;
  let micro = 0;
  let hard = 0;
  let offGround = 0;
  const steps = Math.round(seconds / DT);
  let k = 0;
  for (; k < steps; k++) {
    const t = k * DT;
    const heading = travel(s);
    const st = mode === 'straight' ? Math.max(-1, Math.min(1, -heading * 2)) : Math.max(-1, Math.min(1, (Math.sin((t * Math.PI) / 1.3) * 0.45 - heading) * 2.5));
    const x0 = s.pos.x;
    const z0 = s.pos.z;
    events.length = 0;
    step(api, s, { ...NONE, steer: st, tuck: mode === 'straight' }, g, events);
    dist += Math.hypot(s.pos.x - x0, s.pos.z - z0);
    sum += speed(s);
    for (const e of events) {
      if (e.type === 'takeoff') takeoffs++;
      if (e.type === 'land') {
        if (e.airTime < 0.25) micro++;
        if (e.impact > 1.5) hard++;
      }
    }
    if (k >= 2) vert.push(Math.abs(s.pos.y - 2 * y1 + y2) / (DT * DT) / G);
    y2 = y1;
    y1 = s.pos.y;
    const c = nPrev.x * s.normal.x + nPrev.y * s.normal.y + nPrev.z * s.normal.z;
    dn.push(Math.acos(Math.min(1, c)) / DEG);
    nPrev = { ...s.normal };
    if (s.mode === 'ground') offGround = Math.max(offGround, Math.abs(s.pos.y - hm.heightAt(s.pos.x, s.pos.z)));
    if (!hm.contains(s.pos.x, s.pos.z, 200)) break;
  }
  const km = Math.max(dist, 1) / 1000;
  return {
    label: `${discipline} ${mode}`,
    seconds: k * DT,
    meanKmh: (sum / Math.max(1, k)) * KMH,
    takeoffsPerKm: takeoffs / km,
    microAirsPerKm: micro / km,
    hardLandingsPerKm: hard / km,
    vertRmsG: rms(vert),
    vertP99G: p99(vert),
    normalRmsDeg: rms(dn),
    normalP99Deg: p99(dn),
    offGround,
  };
}

// ---------------------------------------------------------------------------------------------
// 7. Flips (trees with the phase 2 tricks model).

export interface FlipResult {
  /** Whole flips aimed for (1 or 2), and where the rotation came from. */
  readonly turns: number;
  readonly source: 'wind-up' | 'air';
  /** Mean air time of the clean landings (s; NaN if none), and the flip rate open and pulled right in (degrees a second). */
  readonly air: number;
  readonly openDegS: number;
  readonly tightDegS: number;
  /** Of the grab release points tried (every 5 degrees of flip), how many landed the flips clean, and their span. */
  readonly clean: number;
  readonly tried: number;
  readonly releaseFromDeg: number;
  readonly releaseToDeg: number;
}

/**
 * A back flip (or two) off a launch: a `slopeDeg` plane at 10 m/s, thrown `pop` m/s off it. 'wind-up' throws the
 * full wind-up's momentum at take-off (what a fully charged ollie with the pitch held gives); 'air' throws nothing
 * and holds the pitch in the air until the release. The grab is held until the flip has turned the release angle,
 * then let go; every release from 30 degrees to the aim plus 60 is tried. Null for a tree without flips.
 */
export function flipSweep(api: PhysicsApi, discipline: Discipline, turns: 1 | 2, source: 'wind-up' | 'air', slopeDeg: number, pop: number): FlipResult | null {
  const probe = api.physics.createRider(0, 0, 0, 0, discipline) as RiderState & { flipRate?: number };
  if (typeof probe.flipRate !== 'number' || typeof api.physics.inertiaGain !== 'function') return null;
  const ratio = api.physics.PHYS_BY_DISCIPLINE[discipline].flipInertiaRatio;
  const cap = api.physics.PHYS.flipRate / ratio;
  const ground = plane(slopeDeg, 3000);
  const aim = -360 * turns;
  let clean = 0;
  let tried = 0;
  let from = Number.NaN;
  let to = Number.NaN;
  let airSum = 0;
  for (let rel = 30; rel <= 360 * turns + 60; rel += 5) {
    tried++;
    const s = api.physics.createRider(0, ground.heightAt(0, 0) + 0.01, 0, 0, discipline);
    const a = slopeDeg * DEG;
    s.vel.x = 10 * Math.cos(a) + Math.sin(a) * pop;
    s.vel.y = -10 * Math.sin(a) + Math.cos(a) * pop;
    s.mode = 'air';
    s.flipRate = source === 'wind-up' ? -cap : 0;
    const events: RiderEvent[] = [];
    for (let k = 0; k < 900 && s.mode === 'air'; k++) {
      const pulling = Math.abs(s.flip) < rel * DEG;
      step(api, s, { ...NONE, grab: pulling, pitch: source === 'air' && pulling ? -1 : 0 }, ground, events);
    }
    const e = events.find((x) => x.type === 'land' || x.type === 'crash');
    if (e?.type === 'land' && e.clean && e.flipDeg === aim) {
      clean++;
      airSum += e.airTime;
      if (Number.isNaN(from)) from = rel;
      to = rel;
    }
  }
  return { turns, source, air: clean > 0 ? airSum / clean : Number.NaN, openDegS: cap / DEG, tightDegS: (cap * ratio) / DEG, clean, tried, releaseFromDeg: from, releaseToDeg: to };
}
