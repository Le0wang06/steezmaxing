// A deterministic autopilot for demos and the recorded run. One run shows the
// whole move set: point down the fall line, carve both ways, line up, ollie
// into an indy grab, land, carve again, wind up and spin a 360 with a melon
// grab, land it, then keep carving.
// It reads only the rider state and the ground, so the same run replays
// identically wherever the simulation runs.
//
// With a race course (setCourse) it rides the race instead: gate to gate, aiming
// at the middle of each opening, then through the finish. Free ride keeps the
// demo above. Given the course's kickers it lines up on each one, takes it straight,
// does the air its number calls for (a grab, or a spin and a grab) and lands it.
//
// It rides at a race pace and checks its speed the way a rider does, with short
// skidded turns: before a sharp turn, when faster than the pace, and when the
// ground ahead (a roll, or the next kicker) would throw it into an air that lands
// harder than its legs absorb. It reads the same Tuning as the physics for that.

import type { Vec3Like } from '../terrain/heightmap.ts';
import type { Course, CourseLine } from '../gameplay/course.ts';
import { NO_KICKERS, type Kicker, type KickerSet } from '../environment/kickers.ts';
import { ridePath } from './ridePath.ts';
import {
  DEFAULT_TUNING,
  PHYS,
  PHYS_BY_DISCIPLINE,
  airDensity,
  inertiaGain,
  snowFriction,
  speedOf,
  type Ground,
  type Phys,
  type RiderInput,
  type RiderState,
  type Tuning,
} from './physics.ts';

export interface AutopilotPlan {
  /** Seconds of straight riding before the turns. */
  readonly straight: number;
  readonly turns: number;
  readonly turnPeriod: number;
  /** Turn amplitude, radians either side of the fall line. */
  readonly turnAngle: number;
  /** Seconds to line up before charging an ollie. */
  readonly lineUp: number;
  /** Latest time after starting to charge to pop even without a roll. */
  readonly popBy: number;
  /** Turns between the first and the second jump. */
  readonly linkTurns: number;
  readonly spinDeg: number;
}

export const DEFAULT_PLAN: AutopilotPlan = {
  straight: 1.0,
  turns: 4,
  turnPeriod: 1.45,
  turnAngle: 0.6,
  lineUp: 0.7,
  popBy: 1.4,
  linkTurns: 2,
  spinDeg: 360,
};

type Phase = 'straight' | 'carve' | 'lineup' | 'charge' | 'air' | 'link' | 'lineup2' | 'charge2' | 'air2' | 'cruise';

const n0: Vec3Like = { x: 0, y: 1, z: 0 };
const n1: Vec3Like = { x: 0, y: 1, z: 0 };
const n2: Vec3Like = { x: 0, y: 1, z: 0 };

function wrapAngle(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

function fallLineHeading(ground: Ground, x: number, z: number, fallback: number): number {
  const n = ground.normalAt(x, z, n0);
  const len = Math.hypot(n.x, n.z);
  return len > 0.02 ? Math.atan2(n.z / len, n.x / len) : fallback;
}

/** How much steeper the slope gets `ahead` metres further along a horizontal direction, in radians. */
function rollAhead(ground: Ground, s: RiderState, dx: number, dz: number, ahead: number): number {
  const a = ground.normalAt(s.pos.x, s.pos.z, n0);
  const b = ground.normalAt(s.pos.x + dx * ahead, s.pos.z + dz * ahead, n1);
  const pitchA = Math.atan(-(a.x * dx + a.z * dz) / a.y);
  const pitchB = Math.atan(-(b.x * dx + b.z * dz) / b.y);
  return pitchA - pitchB;
}

/** Seconds until a ballistic rider meets the ground (capped at 3 s). */
export function timeToLand(s: RiderState, ground: Ground): number {
  const step = 0.02;
  for (let t = step; t <= 3; t += step) {
    const x = s.pos.x + s.vel.x * t;
    const z = s.pos.z + s.vel.z * t;
    const y = s.pos.y + s.vel.y * t - 0.5 * PHYS.gravity * t * t;
    if (y <= ground.heightAt(x, z)) return t;
  }
  return 3;
}

/**
 * Yaw (radians) a rightward spin still turns through before touchdown in `toLand` seconds: the take-off set its
 * momentum and nothing in the air but the steer's small torque changes it, so it carries on at the open rate (the
 * rate with the arms pulled in `armsIn` taken back out), plus what a grab held `grabLeft` more seconds adds.
 */
function spinCoast(spinRate: number, armsIn: number, toLand: number, grabLeft = 0): number {
  const open = Math.max(0, spinRate) / inertiaGain(armsIn, PHYS.spinInertiaRatio);
  const grabbed = Math.max(0, Math.min(grabLeft, toLand));
  return open * Math.max(0, toLand) + open * (inertiaGain(1, PHYS.spinInertiaRatio) - 1) * grabbed;
}

/** The spin's momentum cap at open inertia (rad/s): the most a take-off throws. */
const SPIN_CAP = PHYS.spinRate / PHYS.spinInertiaRatio;

/** Pitch of the surface with normal n along a horizontal direction (radians, negative = downhill). */
function pitchAlong(n: Vec3Like, dx: number, dz: number): number {
  return Math.atan(-(n.x * dx + n.z * dz) / Math.max(1e-6, n.y));
}

/**
 * Speed into the slope (m/s) at the end of a ballistic flight from (x, y, z) at `speed` along the horizontal
 * direction (dx, dz) and `pitch` (drag ignored, so a little harder than the real one), and its air time.
 * Returns impact 0 for a flight that never comes down within 4 s.
 */
export function flightLanding(ground: Ground, x: number, y: number, z: number, dx: number, dz: number, pitch: number, speed: number): { impact: number; air: number } {
  const vh = speed * Math.cos(pitch);
  const vy = speed * Math.sin(pitch);
  const g = PHYS.gravity;
  for (let k = 1; k <= 240; k++) {
    const t = k / 60;
    const px = x + dx * vh * t;
    const pz = z + dz * vh * t;
    if (y + vy * t - 0.5 * g * t * t > ground.heightAt(px, pz)) continue;
    const n = ground.normalAt(px, pz, n2);
    return { impact: Math.max(0, -(dx * vh * n.x + (vy - g * t) * n.y + dz * vh * n.z)), air: t };
  }
  return { impact: 0, air: 4 };
}

/** Speed (m/s) a rider at `speed` has after falling `drop` metres along the snow, less what friction and drag take on the way. */
function speedAfterDrop(speed: number, drop: number): number {
  return Math.sqrt(Math.max(0, speed * speed + 2 * PHYS.gravity * drop * (drop > 0 ? SPEED_RIDE.dropKept : 1)));
}

/**
 * The first natural air the ground ahead would throw a rider into, riding straight along (dx, dz)
 * from (x, z) at `speed`: the take-off rule of the physics (the surface curving away faster than
 * gravity holds the rider to it), then the flight. Returns its landing impact (m/s), or 0 for none.
 */
export function terrainAirAhead(ground: Ground, x: number, z: number, dx: number, dz: number, speed: number, lookM: number): number {
  const g = PHYS.gravity;
  const y0 = ground.heightAt(x, z);
  let pitchA = pitchAlong(ground.normalAt(x, z, n0), dx, dz);
  for (let d = 1; d <= lookM; d++) {
    const px = x + dx * d;
    const pz = z + dz * d;
    const pitchB = pitchAlong(ground.normalAt(px, pz, n1), dx, dz);
    const kappa = pitchA - pitchB;
    const pitch = pitchA;
    pitchA = pitchB;
    if (kappa <= 0) continue;
    const y = ground.heightAt(px - dx, pz - dz);
    const v = speedAfterDrop(speed, y0 - y);
    if (v * v * kappa <= g * Math.cos(pitch)) continue;
    const flight = flightLanding(ground, px - dx, y, pz - dz, dx, dz, pitch, v);
    // A dip the legs soak up is no air.
    if (flight.air < PHYS.minAir) continue;
    return flight.impact;
  }
  return 0;
}

/**
 * The speed (m/s) a rider moving at `speed` at (x, z) has on reaching (toX, toZ), riding straight there
 * standing up and without braking: gravity along the drawn ground, snow friction, air drag and the speed
 * governor, a metre at a time. Carving and skidding on the way cost a little more, so it reads a little high.
 * Returns 0 if the rider would stop on the way.
 */
export function coastSpeed(ground: Ground, p: Phys, t: Tuning, x: number, z: number, toX: number, toZ: number, speed: number): number {
  const dist = Math.hypot(toX - x, toZ - z);
  if (dist < 1e-3) return speed;
  const steps = Math.ceil(dist);
  const ds = dist / steps;
  const ux = ((toX - x) / dist) * ds;
  const uz = ((toZ - z) / dist) * ds;
  const g = PHYS.gravity;
  let v2 = speed * speed;
  let h = ground.heightAt(x, z);
  for (let i = 1; i <= steps; i++) {
    const px = x + ux * i;
    const pz = z + uz * i;
    const hn = ground.heightAt(px, pz);
    const len = Math.hypot(ds, hn - h);
    const v = Math.sqrt(v2);
    const surface = ground.getSurfaceType ? ground.getSurfaceType(px, pz) : 'packed';
    let decel = snowFriction(surface, v, p) * g * (ds / len) + (airDensity(hn) * p.cdaUpright * v2) / (2 * PHYS.mass);
    if (t.capDrag > 0 && v > t.capSpeed) decel += t.capDrag * (v - t.capSpeed);
    v2 += -2 * g * (hn - h) - 2 * decel * len;
    if (v2 <= 0) return 0;
    h = hn;
  }
  return Math.sqrt(v2);
}

/** Landing impact (m/s) and air time off a kicker's lip at `lipSpeed`. */
export function kickerLanding(ground: Ground, k: Kicker, lipSpeed: number): { impact: number; air: number } {
  const lx = k.x - k.dirX * 0.05;
  const lz = k.z - k.dirZ * 0.05;
  const pitch = pitchAlong(ground.normalAt(k.x - k.dirX * 0.3, k.z - k.dirZ * 0.3, n0), k.dirX, k.dirZ);
  return flightLanding(ground, lx, ground.heightAt(lx, lz), lz, k.dirX, k.dirZ, pitch, lipSpeed);
}

/**
 * Air time (s) off a kicker's lip at `lipSpeed` with the air's drag on an open rider (CdA `cda`, m^2), stepped at
 * 1/120 s: what the flip has to fit in. The drag-free flight (kickerLanding) runs long by up to a third of a second
 * on a 2 s big air, which is the difference between a double that comes round and one that lands on its back.
 */
export function kickerAirWithDrag(ground: Ground, k: Kicker, lipSpeed: number, cda: number): number {
  const lx = k.x - k.dirX * 0.05;
  const lz = k.z - k.dirZ * 0.05;
  const pitch = pitchAlong(ground.normalAt(k.x - k.dirX * 0.3, k.z - k.dirZ * 0.3, n0), k.dirX, k.dirZ);
  let x = lx;
  let z = lz;
  let y = ground.heightAt(lx, lz);
  let vh = lipSpeed * Math.cos(pitch);
  let vy = lipSpeed * Math.sin(pitch);
  const drag = (airDensity(y) * cda) / (2 * PHYS.mass);
  const dt = 1 / 120;
  for (let t = dt; t <= 4; t += dt) {
    const v = Math.hypot(vh, vy);
    vh -= drag * v * vh * dt;
    vy -= (PHYS.gravity + drag * v * vy) * dt;
    x += k.dirX * vh * dt;
    z += k.dirZ * vh * dt;
    y += vy * dt;
    if (y <= ground.heightAt(x, z)) return t;
  }
  return 4;
}

/**
 * The speed (m/s) to leave a kicker's lip at, from the flights off it at 6 to 40 m/s: the fastest that lands
 * within `softImpact`, but enough for `airNeeded` seconds of air; no faster than `paceMps` unless the air needs
 * it; and never faster than lands within `maxImpact`.
 */
export function kickerTargetSpeed(ground: Ground, k: Kicker, softImpact: number, maxImpact: number, airNeeded: number, paceMps: number): number {
  // Each limit is the top of the run of speeds from the slowest up that stays within it (a flight far past
  // the landing can come down soft again on the terrain beyond, or not come down at all in the lookup).
  let soft = 0;
  let safe = 0;
  let softRun = true;
  let safeRun = true;
  let enough = KICKER_SPEED_MAX;
  for (let v = KICKER_SPEED_MIN; v <= KICKER_SPEED_MAX; v += 0.5) {
    const f = kickerLanding(ground, k, v);
    softRun &&= f.impact <= softImpact;
    safeRun &&= f.impact <= maxImpact;
    if (softRun) soft = v;
    if (safeRun) safe = v;
    if (f.air >= airNeeded && v < enough) enough = v;
  }
  // The flight here leaves from the lip's own slope; the rider can leave a little steeper or further on, so the top
  // of each run is kept KICKER_SPEED_MARGIN short of the speed where it ends (a landing that ends in a knuckle or a
  // flat a few km/h further on is a crash a few km/h too fast).
  soft = Math.max(KICKER_SPEED_MIN, soft - KICKER_SPEED_MARGIN);
  safe = safe > 0 ? Math.max(KICKER_SPEED_MIN, safe - KICKER_SPEED_MARGIN) : 0;
  const wanted = Math.min(Math.max(soft, enough), Math.max(paceMps, enough));
  return safe > 0 ? Math.min(wanted, safe) : wanted;
}

/** The lip speeds kickerTargetSpeed tries (m/s). */
const KICKER_SPEED_MIN = 6;
const KICKER_SPEED_MAX = 40;
/** How far under the top of the soft and the safe runs the lip speed stays (m/s). */
const KICKER_SPEED_MARGIN = 1.5;

/** Tuning for speed: the race pace, and how hard the autopilot lets itself land. */
export const SPEED_RIDE = {
  /** Race pace: faster than this the autopilot checks its speed (m/s, about 94 km/h). */
  cruiseMps: 26,
  /** It checks its speed while the next air ahead would land harder than this share of Tuning.softImpact. */
  landShare: 0.85,
  /** How far ahead it looks for a natural air: at least lookM, or lookS seconds of travel (metres). */
  lookM: 30,
  lookS: 2.2,
  /** Kickers are planned from this far before the align zone (metres), and not braked for in the last noBrakeM before the ramp. */
  kickerPlanM: 90,
  noBrakeM: 25,
  /** What speed checks take off a rider's speed on top of coasting, on average over a run of them (m/s^2): the autopilot brakes for a kicker only once braking that hard all the way to the last brake point would be needed. */
  checkDecel: 2,
  /** A kicker's lip speed is chosen to give at least this much air (s), and to land within this share of Tuning.crashImpact at most. */
  kickerAirS: 1.1,
  kickerMaxShare: 0.8,
  /** The autopilot does not brake for an air ahead below this speed (m/s, about 32 km/h). */
  slowestMps: 9,
  /** Share of the speed a drop would add that friction and drag leave the rider. */
  dropKept: 0.8,
  /** A speed check: a hockey stop for checkOnS of every checkPeriodS seconds, or urgentOnS when far too fast. */
  checkOnS: 0.3,
  urgentOnS: 0.45,
  checkPeriodS: 0.55,
  /** Far too fast: the speed over the pace, or the impact over the limit, by this share of it. */
  urgentShare: 0.2,
  /** The steer that picks a check's side as the brake goes down. */
  checkSteer: 0.35,
  /** A check swings towards the line while the travel is further off it than this (radians); nearer, they alternate. */
  checkLineRad: 0.08,
  /** The predictions are refreshed this often (s). */
  refreshS: 0.05,
} as const;

/** How far before a kicker's ramp the autopilot starts lining up on its axis, at `speed` (metres). */
function alignReach(speed: number): number {
  return KICKER_RIDE.alignFromM + speed * KICKER_RIDE.alignS;
}

/** Tuning for gate-to-gate riding. */
export const COURSE_RIDE = {
  /** Steering gain on the heading error, per radian (the free-ride demo and the kicker line-up). */
  steerGain: 2.6,
  /** On a course, edge (radians) added per radian of heading error on top of the arc's own, times steerGain. */
  errEdge: 0.15,
  /** Tuck while the heading error is under this (radians) and the opening is further than tuckMinDistM. */
  tuckErrorRad: 0.1,
  tuckMinDistM: 45,
  /** Pure pursuit: the aim point sits this far ahead along the path through the openings (metres + seconds of travel). */
  lookAheadM: 10,
  lookAheadS: 0.45,
  /** Brake above brakingMps while the aim is this far (radians) off the travel line, and the opening is nearer than previewDistM. */
  sharpTurnRad: 0.45,
  brakingMps: 18,
  previewDistM: 90,
} as const;

export { ridePath };

/** What the autopilot does in the air off a kicker. */
export interface AirTrick {
  readonly name: string;
  /** Degrees of spin: 0, 360 or 720 (a half turn would land backwards, and the autopilot does not ride switch). */
  readonly spinDeg: number;
  /** Which grab: an indy (plain), a method (tuck held) or a melon (brake held). */
  readonly grab: 'indy' | 'method' | 'melon';
  /** Signed flip in degrees: 0, or whole turns (+ front, - back). Optional so plain grab and spin tricks read as before. */
  readonly flipDeg?: number;
  /** Least air (s, predicted at the lip) the trick is tried with. */
  readonly airNeeded?: number;
}

export const AIR_TRICKS: readonly AirTrick[] = [
  { name: 'indy', spinDeg: 0, grab: 'indy' },
  { name: 'melon 360', spinDeg: 360, grab: 'melon' },
  { name: 'method', spinDeg: 0, grab: 'method' },
  { name: 'indy 360', spinDeg: 360, grab: 'indy' },
  { name: 'melon', spinDeg: 0, grab: 'melon' },
  { name: 'method 360', spinDeg: 360, grab: 'method' },
];

/**
 * Flips, by the air they need. A tight back flip turns in about 0.85 s, plus the pull-in and the open-up for the
 * landing; a cork 720 adds two spins, which the take-off throws at most at the momentum cap (8 rad/s open): 720
 * degrees is 12.6 rad, so it needs about 1.45 s of air with a quarter second of it grabbed; a double needs about 2 s. Every flip here is the body's somersault (the board's
 * length axis on a board, the skis' width axis on skis), driven by the pitch.
 */
export const FLIP_TRICKS: Readonly<Record<'snowboard' | 'ski', readonly AirTrick[]>> = {
  snowboard: [
    { name: 'backflip', spinDeg: 0, grab: 'indy', flipDeg: -360, airNeeded: 1.0 },
    { name: 'front flip', spinDeg: 0, grab: 'method', flipDeg: 360, airNeeded: 1.0 },
    { name: 'cork 720', spinDeg: 720, grab: 'melon', flipDeg: -360, airNeeded: 1.45 },
  ],
  ski: [
    { name: 'backflip', spinDeg: 0, grab: 'indy', flipDeg: -360, airNeeded: 1.0 },
    { name: 'misty 720', spinDeg: 720, grab: 'indy', flipDeg: 360, airNeeded: 1.45 },
    { name: 'cork 720', spinDeg: 720, grab: 'melon', flipDeg: -360, airNeeded: 1.45 },
  ],
};

export const DOUBLE_FLIP: AirTrick = { name: 'double backflip', spinDeg: 0, grab: 'indy', flipDeg: -720, airNeeded: 1.9 };

/** The trick for a kicker: its place on the mountain picks one from the list, the same one every run. */
export function trickFor(k: Kicker): AirTrick {
  const pick = (k.index * 5 + Math.round(k.s / 10)) % AIR_TRICKS.length;
  return AIR_TRICKS[pick] ?? AIR_TRICKS[0]!;
}

/**
 * The flip for a kicker given the air predicted at its lip: a double from DOUBLE_FLIP.airNeeded up, else one of the
 * flips the air allows, picked by the kicker's place (the same one every run); null when no flip fits.
 */
export function flipTrickFor(k: Kicker, air: number, discipline: 'snowboard' | 'ski'): AirTrick | null {
  if (air >= (DOUBLE_FLIP.airNeeded ?? Infinity)) return DOUBLE_FLIP;
  const fits = FLIP_TRICKS[discipline].filter((t) => air >= (t.airNeeded ?? 0));
  if (fits.length === 0) return null;
  return fits[(k.index * 7 + Math.round(k.s / 10)) % fits.length] ?? fits[0]!;
}

/**
 * Flip (radians) the rider still turns through before touchdown in `toLand` seconds with open-inertia momentum `open`
 * (rad/s), starting `tight` and pulling in towards `target` until `releaseAt` seconds before touchdown, then opening
 * up. Mirrors the physics' tightness and inertia rules, stepped at 1/60 s.
 */
export function flipCoast(open: number, tight: number, target: number, toLand: number, releaseAt: number, ratio: number): number {
  const dt = 1 / 60;
  let t = tight;
  let sum = 0;
  for (let time = 0; time < toLand; time += dt) {
    const want = toLand - time > releaseAt ? target : 0;
    t += (want - t) * (1 - Math.exp(-PHYS.tightRate * dt));
    sum += open * inertiaGain(t, ratio) * Math.min(dt, toLand - time);
  }
  return sum;
}

/** Tuning for the approach to a kicker. */
export const KICKER_RIDE = {
  /** From this far before the ramp (m), or from when the flip is planned, to the lip the legs stay as they are (no tuck change). */
  steadyLegsM: 3,
  /** Lining up on the kicker's axis starts this far before its ramp: alignFromM, plus alignS seconds of travel (metres). */
  alignFromM: 45,
  alignS: 1.2,
  /** The aim point on the axis sits this far ahead of the rider's own position along it: at least aimAheadM, or aimAheadS seconds of travel (metres). */
  aimAheadM: 14,
  aimAheadS: 0.8,
  /** The back-up pop: hold the ollie from this far before the lip, let go this far past it (metres), and not later than popToM. */
  popFromM: 1.2,
  releaseAtM: 0.35,
  popToM: 6,
  /** Air time a spin needs before it is tried, by degrees, seconds (predicted from the approach). */
  airNeeded: { 360: 1.5 } as Record<number, number>,
  /** A spin is wound up (the steer held while the ollie charges) from this many seconds of travel before the lip. */
  spinWindupS: 0.35,
  /** For a flip, the ollie is held (winding the flip up) from this many seconds of travel before the lip. */
  windupS: 0.4,
  /** A flip opens up (lets go of the grab) this long before touchdown, so the landing is not held tight. */
  openUpS: 0.3,
  /** A flip that needs no grab holds one anyway (for the trick) only while at least this much air is left (s). */
  styleGrabLeftS: 0.9,
  /** Average speed-up from pulling in over a flip, used to size the wind-up. */
  windupGain: 1.6,
  /** Air a flip needs to carry a 360 as well (s): a cork 720 short of its air spins this much instead. */
  cork360AirS: 1.0,
} as const;

export class Autopilot {
  readonly plan: AutopilotPlan;
  private course: Course | null = null;
  /** The path to ride: the course's centre line shifted sideways to pass through every opening. */
  private path: Array<{ x: number; z: number }> = [];
  /** Index into path of the point nearest the rider (only moves forward). */
  private cursor = 0;
  /** Index of the gate being aimed at; gates.length means the finish. */
  private target = 0;
  private kickers: KickerSet = NO_KICKERS;
  /** Mode on the last call, to see the moment of take-off. */
  private lastMode: RiderState['mode'] = 'ground';
  /** The trick being done in the air off a kicker, or null (unplanned air: keep the board straight). */
  private airTrick: AirTrick | null = null;
  private airKicker: Kicker | null = null;
  private phase: Phase = 'straight';
  private phaseStart = 0;
  private spinAim = 0;
  /** When the speed predictions were last made (rider time), and what they said: the landing impact of the next air ahead. */
  private predictedAt = -Infinity;
  private airAheadImpact = 0;
  /** When the current speed check started (rider time), or -Infinity when not checking; its side; how far over the limit. */
  private checkStart = -Infinity;
  private checkSide = 1;
  private urgency = 0;
  /** The kicker being planned (its index) and the lip speed to aim for; how the predicted lip speed compares (share over). */
  private planned = -1;
  private plannedSpeed = 0;
  private lipOver = 0;
  /** The flip planned for the kicker being approached (by its index), or null for none. */
  private flipPlan: AirTrick | null = null;
  private flipPlanFor = -1;
  /** The air predicted at that kicker's lip (s), and the spin (degrees) wound up for it: the take-off throws the spin. */
  private planAir = 0;
  private spinPlan = 0;
  /** The tuck held up the ramp of kicker `rampTuckFor`: set as the rider reaches the ramp and kept to the lip. */
  private rampTuck = false;
  private rampTuckFor = -1;
  /** The flip the current air is aiming for (radians, signed). */
  private flipAim = 0;
  /** Whether this air's flip trick has been checked against the air it really has (once the rider is clear of the ramp). */
  private airChecked = false;
  landedTrick = false;
  landedGrab = false;
  /** The physics' realism setting: how hard a landing the legs absorb. Keep it the same as the sim's. */
  tuning: Tuning = DEFAULT_TUNING;

  constructor(plan: AutopilotPlan = DEFAULT_PLAN) {
    this.plan = plan;
  }

  /** Rides this race course gate to gate from now on (null: the free-ride demo). */
  setCourse(course: Course | null, kickers: KickerSet | null = null): void {
    this.course = course;
    this.kickers = course && kickers ? kickers : NO_KICKERS;
    this.airTrick = null;
    this.airKicker = null;
    this.lastMode = 'ground';
    this.target = 0;
    this.cursor = 0;
    this.path = course ? ridePath(course) : [];
    this.predictedAt = -Infinity;
    this.airAheadImpact = 0;
    this.checkStart = -Infinity;
    this.planned = -1;
    this.lipOver = 0;
    this.flipPlan = null;
    this.flipPlanFor = -1;
    this.spinPlan = 0;
    this.rampTuckFor = -1;
  }

  /** Index of the gate being aimed at, or the gate count once it is heading for the finish (0 without a course). */
  get targetGate(): number {
    return this.target;
  }

  reset(): void {
    this.airTrick = null;
    this.airKicker = null;
    this.lastMode = 'ground';
    this.target = 0;
    this.cursor = 0;
    this.phase = 'straight';
    this.phaseStart = 0;
    this.spinAim = 0;
    this.predictedAt = -Infinity;
    this.airAheadImpact = 0;
    this.checkStart = -Infinity;
    this.planned = -1;
    this.lipOver = 0;
    this.flipPlan = null;
    this.flipPlanFor = -1;
    this.spinPlan = 0;
    this.rampTuckFor = -1;
    this.flipAim = 0;
    this.landedTrick = false;
    this.landedGrab = false;
  }

  get currentPhase(): Phase {
    return this.phase;
  }

  private enter(phase: Phase, t: number): void {
    this.phase = phase;
    this.phaseStart = t;
  }

  /** Steering that turns the heading towards `target`. */
  private steerTo(s: RiderState, target: number, gain = 2.2): number {
    return Math.max(-1, Math.min(1, wrapAngle(target - s.heading) * gain));
  }

  /** Charge an ollie while riding the travel line; true once released. */
  private charge(s: RiderState, ground: Ground, input: RiderInput, local: number, windup: number): void {
    const horiz = Math.hypot(s.vel.x, s.vel.z) || 1;
    const dx = s.vel.x / horiz;
    const dz = s.vel.z / horiz;
    input.jump = true;
    // Line up first, then wind up for the spin in the last part of the charge.
    input.steer = s.charge < 0.5 ? this.steerTo(s, Math.atan2(dz, dx), 3) : windup;
    const roll = rollAhead(ground, s, dx, dz, Math.max(6, horiz * 0.6));
    if (s.charge >= 1 && (roll > 0.12 || local >= this.plan.popBy)) input.jump = false;
  }

  /** One step of racing: aim at the next opening, tuck when lined up, carve when not. */
  private readCourse(s: RiderState, course: Course, ground: Ground): RiderInput {
    const input: RiderInput = { steer: 0, tuck: false, brake: false, jump: false, grab: false };
    const was = this.lastMode;
    this.lastMode = s.mode;
    if (s.mode === 'air') {
      if (was !== 'air') this.beginKickerAir(s, ground);
      if (this.airTrick) this.readKickerAir(s, ground, input);
      else {
        input.steer = this.straightenInAir(s);
        input.pitch = this.flipControl(s, 0, timeToLand(s, ground), false).pitch;
      }
      return input;
    }
    if (s.mode === 'crashed') return input;
    const gates = course.gates;
    // A line is behind the rider once they are on its downhill side.
    const behind = (l: CourseLine): boolean => (s.pos.x - l.x) * l.dirX + (s.pos.z - l.z) * l.dirZ >= 0;
    while (this.target < gates.length && behind(gates[this.target] ?? course.finish)) this.target++;
    const here = this.target < gates.length ? (gates[this.target] ?? course.finish) : course.finish;
    const speed = Math.hypot(s.vel.x, s.vel.z);
    const dist = Math.hypot(here.x - s.pos.x, here.z - s.pos.z);
    // Pure pursuit along the ride path: aim a look-ahead past the nearest point of it, so the turn into the
    // next stretch starts before the opening instead of after it.
    const path = this.path;
    const nearest = (i: number): number => (path[i] ? (path[i]!.x - s.pos.x) ** 2 + (path[i]!.z - s.pos.z) ** 2 : Infinity);
    while (this.cursor + 1 < path.length && nearest(this.cursor + 1) <= nearest(this.cursor)) this.cursor++;
    const off = Math.sqrt(nearest(this.cursor));
    let left = COURSE_RIDE.lookAheadM + COURSE_RIDE.lookAheadS * speed + off;
    let aimX = here.x;
    let aimZ = here.z;
    for (let k = this.cursor; k + 1 < path.length; k++) {
      const a = path[k];
      const b = path[k + 1];
      if (!a || !b) break;
      const seg = Math.hypot(b.x - a.x, b.z - a.z);
      // The first segment counts from the rider's own nearest point, not its start.
      const from = k === this.cursor ? Math.min(seg, Math.hypot(s.pos.x - a.x, s.pos.z - a.z)) : 0;
      if (left <= seg - from) {
        const t = seg > 0 ? (from + left) / seg : 0;
        aimX = a.x + (b.x - a.x) * t;
        aimZ = a.z + (b.z - a.z) * t;
        left = 0;
        break;
      }
      left -= seg - from;
      aimX = b.x;
      aimZ = b.z;
    }
    const want = Math.atan2(aimZ - s.pos.z, aimX - s.pos.x);
    // The carve steers the board (its heading); the brakes turn the travel line, which a skid leaves behind the board.
    const err = wrapAngle(want - s.heading);
    const errTravel = wrapAngle(want - Math.atan2(s.vel.z, s.vel.x));
    input.tuck = Math.abs(err) < COURSE_RIDE.tuckErrorRad && dist > COURSE_RIDE.tuckMinDistM;
    input.steer = this.steerForArc(s, ground, err, Math.hypot(aimX - s.pos.x, aimZ - s.pos.z), speed, input.tuck);
    // Slow for a sharp turn: the board only grips so hard, and at full speed a bend in the course is a skid and a miss.
    // A skid turn: brake with the steer held towards the line.
    if (this.target < gates.length && dist < COURSE_RIDE.previewDistM && Math.abs(errTravel) > COURSE_RIDE.sharpTurnRad && speed > COURSE_RIDE.brakingMps) {
      input.brake = true;
      input.tuck = false;
      input.steer = Math.sign(errTravel);
    } else if (this.tooFast(s, ground, speed)) {
      this.checkSpeed(s, input, errTravel);
    } else {
      this.checkStart = -Infinity;
    }
    this.lineUpOnKicker(s, input, ground, speed);
    return input;
  }

  /**
   * The steer that carves the pure-pursuit arc to the aim point: an arc of curvature 2 sin(err) / distance
   * needs a sideways acceleration v^2 x curvature, so an edge of atan(a / g cos(slope)) once the lean sets
   * the arc, or the edge whose sidecut arc is that tight when slow (whichever is more), plus a share of
   * the heading error so the line converges.
   */
  private steerForArc(s: RiderState, ground: Ground, err: number, distance: number, speed: number, tuck: boolean): number {
    const p = PHYS_BY_DISCIPLINE[s.discipline];
    const kappa = (2 * Math.sin(err)) / Math.max(1, distance);
    const ny = ground.normalAt(s.pos.x, s.pos.z, n0).y;
    const lean = Math.atan((speed * speed * Math.abs(kappa)) / (p.gravity * Math.max(0.2, ny)));
    const sidecut = Math.abs(kappa) * p.sidecutRadius > 1 ? Math.acos(1 / (Math.abs(kappa) * p.sidecutRadius)) : 0;
    const edge = Math.max(lean, sidecut) * Math.sign(err) + err * COURSE_RIDE.steerGain * COURSE_RIDE.errEdge;
    return Math.max(-1, Math.min(1, edge / (p.maxEdge * (tuck ? 0.6 : 1))));
  }

  /**
   * True while the rider is faster than the race pace, or the next air ahead (off the terrain, or the
   * next kicker if it is close) would land harder than the legs absorb. Keeps its predictions for
   * SPEED_RIDE.refreshS, so the cost is a few hundred height lookups twenty times a second.
   */
  private tooFast(s: RiderState, ground: Ground, speed: number): boolean {
    // The race pace does not apply while lining up on a kicker: its own plan says how fast to hit it.
    const over = this.kickers.ahead(s.pos.x, s.pos.z, alignReach(speed)) ? 0 : speedOf(s) / SPEED_RIDE.cruiseMps - 1;
    if (s.time - this.predictedAt >= SPEED_RIDE.refreshS) {
      this.predictedAt = s.time;
      const horiz = Math.hypot(s.vel.x, s.vel.z) || 1;
      const dx = s.vel.x / horiz;
      const dz = s.vel.z / horiz;
      let lookM = Math.max(SPEED_RIDE.lookM, speed * SPEED_RIDE.lookS);
      this.airAheadImpact = 0;
      this.lipOver = 0;
      const next = this.kickers.ahead(s.pos.x, s.pos.z, KICKER_RIDE.alignFromM + SPEED_RIDE.kickerPlanM);
      if (next) {
        // Planning the kicker: the speed it will leave the lip at decides. Natural airs only count up to its ramp.
        const k = next.kicker;
        if (this.planned !== k.index) {
          this.planned = k.index;
          const soft = this.tuning.softImpact * SPEED_RIDE.landShare;
          const crash = this.tuning.crashImpact * SPEED_RIDE.kickerMaxShare;
          this.plannedSpeed = kickerTargetSpeed(ground, k, soft, crash, SPEED_RIDE.kickerAirS, SPEED_RIDE.cruiseMps);
        }
        this.lipOver = this.lipSpeed(s, ground, k, next.u) / this.plannedSpeed - 1;
        lookM = Math.min(lookM, -next.u - 3);
      }
      if (lookM > 5) this.airAheadImpact = terrainAirAhead(ground, s.pos.x, s.pos.z, dx, dz, speedOf(s), lookM);
    }
    // The air ahead only calls for a check while the rider is going faster than a crawl: below that,
    // braking more cannot make the landing softer, and the rider would stall on the slope.
    const kicker = this.kickers.ahead(s.pos.x, s.pos.z, KICKER_RIDE.alignFromM + SPEED_RIDE.kickerPlanM);
    const crawling = speedOf(s) < SPEED_RIDE.slowestMps;
    const lip = kicker !== null && kicker.u < -SPEED_RIDE.noBrakeM && !crawling ? this.lipOver : 0;
    const air = crawling ? 0 : this.airAheadImpact / (this.tuning.softImpact * SPEED_RIDE.landShare) - 1;
    this.urgency = Math.max(over, lip, air);
    return this.urgency > 0;
  }

  /**
   * The speed (m/s) the rider will leave kicker k's lip at if they brake as late as they can: speed checks
   * (SPEED_RIDE.checkDecel) all the way to the last brake point noBrakeM before the ramp, then straight in.
   * `u` is the rider's place along the kicker's axis (0 at the foot of the ramp).
   */
  private lipSpeed(s: RiderState, ground: Ground, k: Kicker, u: number): number {
    const p = PHYS_BY_DISCIPLINE[s.discipline];
    const lipX = k.x - k.dirX * 0.05;
    const lipZ = k.z - k.dirZ * 0.05;
    if (u >= -SPEED_RIDE.noBrakeM) return coastSpeed(ground, p, this.tuning, s.pos.x, s.pos.z, lipX, lipZ, speedOf(s));
    const back = k.rampLen + SPEED_RIDE.noBrakeM;
    const bx = k.x - k.dirX * back;
    const bz = k.z - k.dirZ * back;
    const atBrakePoint = coastSpeed(ground, p, this.tuning, s.pos.x, s.pos.z, bx, bz, speedOf(s));
    const braked = Math.sqrt(Math.max(0, atBrakePoint * atBrakePoint - 2 * SPEED_RIDE.checkDecel * Math.hypot(bx - s.pos.x, bz - s.pos.z)));
    return coastSpeed(ground, p, this.tuning, bx, bz, lipX, lipZ, braked);
  }

  /**
   * A speed check: a short hockey stop, then a moment of carving, again while still too fast. A hockey stop
   * turns the travel line its way, so each one swings to the side the line is on (`errTravel`, radians), or
   * the other side from the last one when on it, so they cancel out. The steer picks the side as the brake
   * goes down, then lets go so the board swings right across.
   */
  private checkSpeed(s: RiderState, input: RiderInput, errTravel: number): void {
    if (s.time - this.checkStart >= SPEED_RIDE.checkPeriodS) {
      this.checkStart = s.time;
      this.checkSide = Math.abs(errTravel) > SPEED_RIDE.checkLineRad ? Math.sign(errTravel) : -this.checkSide;
    }
    input.tuck = false;
    const on = this.urgency > SPEED_RIDE.urgentShare ? SPEED_RIDE.urgentOnS : SPEED_RIDE.checkOnS;
    if (s.time - this.checkStart < on) {
      input.brake = true;
      input.steer = s.brakeSide === 0 ? this.checkSide * SPEED_RIDE.checkSteer : 0;
    }
  }

  /** Near a kicker's ramp: steer along its axis (no braking), and tuck if there is not speed enough to jump. */
  private lineUpOnKicker(s: RiderState, input: RiderInput, ground: Ground, speed: number): void {
    const ahead = this.kickers.ahead(s.pos.x, s.pos.z, alignReach(speed));
    if (!ahead) return;
    const k = ahead.kicker;
    // Aim at the point on the axis a little further along than the rider's own place on it, and carve the arc there.
    const lipU = ahead.u - k.rampLen;
    const aim = Math.max(KICKER_RIDE.aimAheadM, speed * KICKER_RIDE.aimAheadS);
    const aimX = k.x + k.dirX * (lipU + aim);
    const aimZ = k.z + k.dirZ * (lipU + aim);
    const err = wrapAngle(Math.atan2(aimZ - s.pos.z, aimX - s.pos.x) - s.heading);
    // Speed checks run until noBrakeM before the ramp; from there in it rides straight along the axis and lets it run.
    if (ahead.u > -SPEED_RIDE.noBrakeM) input.brake = false;
    if (!input.brake) input.steer = this.steerForArc(s, ground, err, Math.hypot(aimX - s.pos.x, aimZ - s.pos.z), speed, false);
    // Tuck while lined up and the lip speed would fall short of the plan.
    input.tuck = !input.brake && this.planned === k.index && this.lipOver < -0.03 && Math.abs(err) < COURSE_RIDE.tuckErrorRad;
    // Back-up pop: a rider still on the snow just past the lip (the ramp's curve did not launch them) pops an ollie.
    // Hold Space for the last metre of the ramp and let go a moment past the lip; it does nothing in the air.
    // A flip holds it longer, with the pitch held, to wind the flip up: the lip throws it.
    const flip = this.planFlip(s, ground, k, lipU, speed);
    // From the flip's plan (or the ramp's foot) to the lip the legs stay as they are: folding or standing up there,
    // in the arc or the ramp's curl, would pump speed away from (or into) the lip speed the plan predicted
    // (docs/PHYSICS.md, "Pump").
    if (this.flipPlanFor === k.index || ahead.u > -KICKER_RIDE.steadyLegsM) {
      if (this.rampTuckFor !== k.index) {
        this.rampTuckFor = k.index;
        this.rampTuck = input.tuck;
      }
      input.tuck = this.rampTuck;
    }
    // A spin is set on the lip: the take-off throws the wind-up (docs/PHYSICS.md, "Spins"), so the ollie is held with
    // the steer sized to the spin for the last spinWindupS of the ramp.
    const spinDeg = flip ? flip.spinDeg : this.spinPlan;
    const windFrom = flip ? speed * KICKER_RIDE.windupS : spinDeg > 0 ? speed * KICKER_RIDE.spinWindupS : 0;
    const holdFrom = Math.max(KICKER_RIDE.popFromM, windFrom);
    if (lipU > -holdFrom && lipU < KICKER_RIDE.popToM && speed > 8) {
      input.jump = lipU < KICKER_RIDE.releaseAtM;
      if (flip && input.jump) input.pitch = this.windupFor(s, flip, ground, k);
      // On the ramp the line is set: the steer only winds up the spin (none for a plain flip or a grab).
      if (input.jump && (flip || spinDeg > 0)) input.steer = spinDeg > 0 ? this.spinWindupFor(spinDeg) : 0;
    }
  }

  /**
   * The flip for kicker k, chosen once as the rider comes within the wind-up reach of its lip, from the air its
   * predicted lip speed gives (null: no flip fits, so a grab or a spin instead).
   */
  private planFlip(s: RiderState, ground: Ground, k: Kicker, lipU: number, speed: number): AirTrick | null {
    if (lipU < -Math.max(KICKER_RIDE.popFromM, speed * KICKER_RIDE.windupS) - 2) return null;
    if (this.flipPlanFor !== k.index) {
      this.flipPlanFor = k.index;
      const p = PHYS_BY_DISCIPLINE[s.discipline];
      const lipX = k.x - k.dirX * 0.05;
      const lipZ = k.z - k.dirZ * 0.05;
      const lip = coastSpeed(ground, p, this.tuning, s.pos.x, s.pos.z, lipX, lipZ, speedOf(s));
      this.planAir = kickerAirWithDrag(ground, k, lip, p.cdaUpright);
      this.flipPlan = flipTrickFor(k, this.planAir, s.discipline);
      // Without a flip, the kicker's own trick: its spin is wound up only if the air has room for it.
      const trick = trickFor(k);
      this.spinPlan = !this.flipPlan && trick.spinDeg > 0 && this.planAir >= (KICKER_RIDE.airNeeded[trick.spinDeg] ?? Infinity) ? trick.spinDeg : 0;
    }
    return this.flipPlan;
  }

  /**
   * The steer to hold while charging for a rightward spin of `spinDeg` in the planned air: the wind-up and the steer
   * at the take-off together throw the open rate that turns it in that air with a short grab, up to the momentum cap.
   * A cork or a misty (720 with a flip) winds up all the way; the grab and the in-air torque trim the rest.
   */
  private spinWindupFor(spinDeg: number): number {
    if (spinDeg >= 720) return 1;
    const target = (spinDeg * Math.PI) / 180;
    const rate = target / Math.max(0.6, this.planAir - 0.1);
    return Math.max(0.2, Math.min(1, rate / (SPIN_CAP * (1 + PHYS.spinSteerShare))));
  }

  /** The pitch to hold while charging for `trick`: enough wind-up that the flip, pulled in part of the way, comes round in the air. */
  private windupFor(s: RiderState, trick: AirTrick, ground: Ground, k: Kicker): number {
    const p = PHYS_BY_DISCIPLINE[s.discipline];
    const flip = ((trick.flipDeg ?? 0) * Math.PI) / 180;
    const air = kickerAirWithDrag(ground, k, Math.max(8, speedOf(s)), p.cdaUpright);
    const cap = PHYS.flipRate / p.flipInertiaRatio;
    const share = Math.abs(flip) / (cap * Math.max(0.3, air - KICKER_RIDE.openUpS) * KICKER_RIDE.windupGain);
    return Math.sign(flip) * Math.min(1, Math.max(0.3, share));
  }

  /**
   * The pitch and grab that bring the flip to `aim` (radians) by touchdown in `toLand` seconds: it compares the flip
   * still to come pulled in (until KICKER_RIDE.openUpS before touchdown) with the flip still to come open, takes the
   * grab when pulling in lands nearer, and pushes the pitch against what is left over. With `mayGrab` false it
   * only pitches. If the aim is out of reach, it aims for the nearer whole turn instead (bails out of a flip).
   */
  private flipControl(s: RiderState, aim: number, toLand: number, mayGrab: boolean): { pitch: number; grab: boolean } {
    const p = PHYS_BY_DISCIPLINE[s.discipline];
    const ratio = p.flipInertiaRatio;
    const open = s.flipRate / inertiaGain(s.tight, ratio);
    const openUp = KICKER_RIDE.openUpS;
    const pulled = flipCoast(open, s.tight, 1, toLand, openUp, ratio);
    const loose = flipCoast(open, s.tight, 0, toLand, 0, ratio);
    // What the pitch can still add, pushing all the way: half of the torque times the time left squared, pulled in.
    const torque = PHYS.flipAirAccel * this.tuning.airControl;
    const extra = 0.5 * torque * ratio * toLand * toLand;
    let left = aim - s.flip;
    const reach = (Math.sign(left) === Math.sign(pulled) ? Math.abs(pulled) : 0) + extra;
    if (Math.abs(left) > reach + 0.3 && Math.abs(left) > Math.PI) {
      // Short of air for the whole flip: land the turns already done instead.
      this.flipAim = 2 * Math.PI * Math.round((s.flip + loose) / (2 * Math.PI));
      left = this.flipAim - s.flip;
    }
    const grab = mayGrab && toLand > openUp && Math.abs(left - pulled) < Math.abs(left - loose);
    const coast = grab ? pulled : loose;
    const err = left - coast;
    if (Math.abs(err) < 0.02) return { pitch: 0, grab };
    const gain = inertiaGain(grab ? 1 : s.tight, ratio);
    const t = Math.max(0.12, toLand);
    return { pitch: Math.max(-1, Math.min(1, err / (0.5 * torque * gain * t * t))), grab };
  }

  /** Unplanned air (off a roll, or a check that left the board across the line): turn the board onto the travel line for the landing. */
  private straightenInAir(s: RiderState): number {
    const travel = Math.atan2(s.vel.z, s.vel.x);
    // Land riding forwards or switch, whichever is nearer.
    const off = wrapAngle(travel - s.heading);
    const err = Math.abs(off) > Math.PI / 2 ? wrapAngle(off + Math.PI) : off;
    // Steer towards it, and check the spin with the air torque in time for the board to stop there: a spin at rate w
    // needs w^2 / 2a of yaw to stop.
    if (Math.abs(err) < 0.05) return 0;
    const accel = PHYS.spinAirAccel * this.tuning.airControl;
    const stopping = accel > 0 ? (s.spinRate * Math.abs(s.spinRate)) / (2 * accel) : 0;
    return Math.max(-1, Math.min(1, (err - stopping) * 3));
  }

  /** The moment the rider leaves the snow: off a kicker, pick its trick and aim the spin so the board ends on the travel line. */
  private beginKickerAir(s: RiderState, ground: Ground): void {
    this.airTrick = null;
    this.airKicker = this.kickers.takeoffAt(s.pos.x, s.pos.z);
    const k = this.airKicker;
    if (!k) return;
    let trick = trickFor(k);
    // The spin was set on the lip (wound up on the approach, or none). Land the whole turn nearest to where the
    // spin as thrown would carry the board in the air it really has: a short air comes down a 360 short to none.
    const air = timeToLand(s, ground);
    const wound = this.flipPlanFor === k.index ? this.spinPlan : 0;
    const carried = spinCoast(s.spinRate, s.armsIn, air);
    const spinDeg = wound > 0 ? Math.min(wound, 360 * Math.round(carried / (2 * Math.PI))) : 0;
    if (trick.spinDeg !== spinDeg) {
      trick = AIR_TRICKS.find((t) => t.spinDeg === spinDeg && t.grab === trick.grab) ?? AIR_TRICKS.find((t) => t.spinDeg === spinDeg) ?? AIR_TRICKS[0]!;
    }
    // A flip wound up on the approach goes ahead: its rotation is already thrown (the controller bails to the nearer
    // whole turn if the air is short).
    if (this.flipPlanFor === k.index && this.flipPlan) trick = this.flipPlan;
    this.airTrick = trick;
    this.airChecked = false;
    this.flipAim = ((trick.flipDeg ?? 0) * Math.PI) / 180;
    this.spinAim = wrapAngle(Math.atan2(s.vel.z, s.vel.x) - (s.heading - s.spin));
  }

  /** One step of the air off a kicker. */
  private readKickerAir(s: RiderState, ground: Ground, input: RiderInput): void {
    const trick = this.airTrick;
    if (!trick) return;
    const toLand = timeToLand(s, ground);
    const holdGrab = (on: boolean): void => {
      input.grab = on;
      if (on && trick.grab === 'method') input.tuck = true;
      if (on && trick.grab === 'melon') input.brake = true;
    };
    // Off the ramp a step before the lip, the predicted landing is the ramp itself for a moment: wait until the rider
    // is clear of it (the physics lets the feet ride those last centimetres) before judging the flip.
    if (s.airTime < PHYS.boardContactAfterS && toLand < KICKER_RIDE.openUpS) return;
    if (!this.airChecked) {
      this.airChecked = true;
      // The take-off came up shorter than planned (it was predicted from the approach): a flip with a spin keeps
      // the flip, already thrown, and spins only what the air has room for.
      const air = s.airTime + toLand;
      if (trick.flipDeg && trick.spinDeg > 0 && air < (trick.airNeeded ?? 0)) {
        const spinDeg = air >= KICKER_RIDE.cork360AirS ? 360 : 0;
        this.airTrick = { ...trick, name: `${trick.name} cut to ${spinDeg}`, spinDeg };
        this.readKickerAir(s, ground, input);
        return;
      }
    }
    const flipping = this.flipAim !== 0;
    const target = (trick.spinDeg * Math.PI) / 180;
    const remaining = target + this.spinAim - s.spin;
    const coast = spinCoast(s.spinRate, s.armsIn, toLand);
    if (flipping) {
      // A flip: the grab pulls in to speed it up and lets go to slow it; the pitch trims what is left. With a spin as
      // well (a cork or a misty), the first moments build the spin, and the grab only goes in once it is going.
      // Without a spin, a stray yaw rate is stopped first (a grab would lock it in).
      const spinning = target > 0 && remaining > 0.5;
      // While the spin is built, the grab that follows will lock it and pull the arms in: it coasts on at the
      // grabbed rate until the open-up, so the build stops at the rate that carries it round.
      const grabbedCoast = spinCoast(s.spinRate, s.armsIn, toLand, toLand - KICKER_RIDE.openUpS);
      // The build runs its first moments, and on until the grabbed coast carries the spin round (a grab before that
      // would lock in too slow a spin), unless the air is nearly over.
      const building = spinning
        ? s.airTime < 0.25 || (s.grab === null && grabbedCoast < remaining - 0.05 && toLand > KICKER_RIDE.openUpS + 0.2)
        : Math.abs(s.spinRate) > 0.4 && s.airTime < 0.3;
      const c = this.flipControl(s, this.flipAim, toLand, !building);
      input.pitch = c.pitch;
      // A flip with air to spare is still a grabbed trick: if the controller would not grab, the grab goes in early,
      // just long enough to count, while there is time to open up and trim what it adds.
      const styleGrab =
        !c.grab && target === 0 && !building && s.bestGrabTime < PHYS.minGrabTime + 0.03 && s.airTime > 0.1 && toLand > KICKER_RIDE.styleGrabLeftS;
      holdGrab(c.grab || styleGrab);
      // Push the spin on while even the grabbed coast falls short; check it only once the open coast alone would carry
      // it past (the grab is the flip's to give, so a spin is never spent on one that may not come).
      const ahead = building ? grabbedCoast : coast;
      if (!c.grab) input.steer = target > 0 ? (remaining > ahead + 0.03 ? 1 : remaining < coast - 0.12 ? -1 : 0) : this.straightenInAir(s);
      return;
    }
    // No flip: keep the board level. The lip can throw a little rotation, which a grab would speed up.
    input.pitch = this.flipControl(s, 0, toLand, false).pitch;
    if (trick.spinDeg === 0) {
      holdGrab(s.airTime > 0.2 && toLand > 0.3);
      return;
    }
    // The take-off threw the spin; the steer's torque trims it so the yaw still to come is what is left, the grab
    // (early, while there is plenty of spin left to do) counted in.
    const grabbing = s.airTime > 0.15 && s.airTime < 0.5 && toLand > 0.45 && remaining > 1.2;
    holdGrab(grabbing);
    const ahead = spinCoast(s.spinRate, s.armsIn, toLand, grabbing ? Math.min(0.5 - s.airTime, toLand - 0.45) : 0);
    if (!grabbing) input.steer = remaining > ahead + 0.05 ? 1 : remaining < ahead - 0.05 ? -1 : 0;
  }

  read(s: RiderState, ground: Ground): RiderInput {
    if (this.course) return this.readCourse(s, this.course, ground);
    const t = s.time;
    const p = this.plan;
    const input: RiderInput = { steer: 0, tuck: false, brake: false, jump: false, grab: false };
    const fall = fallLineHeading(ground, s.pos.x, s.pos.z, s.heading);
    const local = t - this.phaseStart;

    if (s.mode === 'crashed') return input;
    // In the air, keep the board level against any rotation the take-off threw.
    if (s.mode === 'air') {
      this.flipAim = 0;
      input.pitch = this.flipControl(s, 0, timeToLand(s, ground), false).pitch;
    }
    // Unplanned air (off a natural roll): keep the board straight.
    const plannedAir = this.phase === 'air' || this.phase === 'air2' || this.phase === 'charge' || this.phase === 'charge2';
    if (s.mode === 'air' && !plannedAir) return input;

    switch (this.phase) {
      case 'straight': {
        input.steer = this.steerTo(s, fall);
        input.tuck = local > 0.3;
        if (local >= p.straight) this.enter('carve', t);
        break;
      }
      case 'carve': {
        const k = Math.floor(local / p.turnPeriod);
        const side = k % 2 === 0 ? 1 : -1;
        input.steer = this.steerTo(s, fall + side * p.turnAngle, 2.4);
        if (k >= p.turns) this.enter('lineup', t);
        break;
      }
      case 'lineup': {
        input.steer = this.steerTo(s, fall);
        if (local >= p.lineUp) this.enter('charge', t);
        break;
      }
      case 'charge': {
        if (s.mode === 'air') {
          this.enter('air', t);
          break;
        }
        this.charge(s, ground, input, local, 0);
        break;
      }
      case 'air': {
        if (s.mode === 'ground') {
          this.landedGrab = true;
          this.enter('link', t);
          break;
        }
        // Indy: grab soon after the pop, let go before touchdown.
        input.grab = s.airTime > 0.12 && timeToLand(s, ground) > 0.22;
        break;
      }
      case 'link': {
        const k = Math.floor(local / p.turnPeriod);
        const side = k % 2 === 0 ? -1 : 1;
        input.steer = this.steerTo(s, fall + side * p.turnAngle, 2.4);
        if (k >= p.linkTurns) this.enter('lineup2', t);
        break;
      }
      case 'lineup2': {
        input.steer = this.steerTo(s, fall);
        if (local >= p.lineUp) this.enter('charge2', t);
        break;
      }
      case 'charge2': {
        if (s.mode === 'air') {
          // Aim the spin so the board ends up on the travel line, not just 360 from take-off.
          this.spinAim = wrapAngle(Math.atan2(s.vel.z, s.vel.x) - (s.heading - s.spin));
          this.enter('air2', t);
          break;
        }
        this.charge(s, ground, input, local, 1);
        break;
      }
      case 'air2': {
        if (s.mode === 'ground') {
          this.landedTrick = true;
          this.enter('cruise', t);
          break;
        }
        // Spin right until the remaining yaw is what the spin will coast through;
        // check it with the opposite steer if it is running long. Melon grab mid-spin.
        const target = (p.spinDeg * Math.PI) / 180;
        const remaining = target + this.spinAim - s.spin;
        const toLand = timeToLand(s, ground);
        input.grab = s.airTime > 0.15 && s.airTime < 0.5 && toLand > 0.45 && remaining > 1.2;
        input.brake = input.grab;
        const coast = spinCoast(s.spinRate, s.armsIn, toLand, input.grab ? Math.min(0.5 - s.airTime, toLand - 0.45) : 0);
        if (!input.grab) input.steer = remaining > coast + 0.05 ? 1 : remaining < coast - 0.05 ? -1 : 0;
        break;
      }
      case 'cruise': {
        const side = Math.floor(local / 1.6) % 2 === 0 ? 1 : -1;
        input.steer = this.steerTo(s, fall + side * 0.45, 2);
        break;
      }
    }
    return input;
  }
}
