// Scripted big-air tricks for the studio stills and the animation tests: the
// physics state a flip, cork or rodeo would give at each moment, written by
// hand against the tricks contract (docs/INTERFACES.md, "Tricks"), so the
// rider can be posed and checked before the physics that makes them exists.
// Dev and test only: nothing in the game imports it.
//
// A trick leaves a kicker lip at the origin travelling along +x down a plane
// sloping at `slope`, and lands on it `air` seconds later. Spin goes into the
// heading, flip and roll into airTilt (a somersault then a cartwheel, on the
// rider's body axes: airTilt.ts). Each rotation runs with the
// body's angular momentum kept: tighter turns faster, so the rate peaks while
// the body is tucked and slows as it opens up before the landing; the turn is
// whole a little before touchdown.

import { Quaternion } from 'three';
import { tiltFrom } from './airTilt.ts';
import { PHYS, type GrabName, type RiderState } from '../physics/physics.ts';

export interface TrickSpec {
  readonly label: string;
  /** Signed totals (rad): spin about world up (heading), flip (somersault, + front) and roll (cartwheel; board + nose down, skis + to the right) on the body axes. */
  readonly spin: number;
  readonly flip: number;
  readonly roll: number;
  /** Seconds in the air. */
  readonly air: number;
  /** How tight the body gets (0 = laid out, 1 = fully tucked). */
  readonly tight: number;
  /** A grab held through the tight part, if any. */
  readonly grab?: GrabName;
}

const TAU = Math.PI * 2;
const quat = new Quaternion();

/** The tricks the studio shows, the same specs for board and skis. */
export const TRICKS: Readonly<Record<string, TrickSpec>> = {
  backflip: { label: 'Backflip (tucked)', spin: 0, flip: -TAU, roll: 0, air: 1.4, tight: 1 },
  layout: { label: 'Backflip (laid out)', spin: 0, flip: -TAU, roll: 0, air: 1.4, tight: 0.1 },
  frontflip: { label: 'Front flip (tucked)', spin: 0, flip: TAU, roll: 0, air: 1.4, tight: 1 },
  cork720: { label: 'Cork 720', spin: 2 * TAU, flip: -TAU, roll: 0, air: 1.5, tight: 0.85 },
  doublecork: { label: 'Double cork 1080', spin: 3 * TAU, flip: -2 * TAU, roll: 0, air: 1.9, tight: 1 },
  rodeo: { label: 'Rodeo 540', spin: -1.5 * TAU, flip: -TAU, roll: 0, air: 1.45, tight: 0.85 },
  misty: { label: 'Misty 720', spin: 2 * TAU, flip: TAU, roll: 0, air: 1.5, tight: 0.9 },
};

export const DRIVER = {
  /** Take-off speed along the travel line (m/s). */
  speed: 11,
  /** The rotation starts this long after the pop and is whole this long before touchdown (s). */
  start: 0.04,
  finish: 0.14,
} as const;

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** How tight the body is at `t` seconds into the air: tucks in after the pop, opens up before the landing. */
export function trickTight(spec: TrickSpec, t: number): number {
  return spec.tight * smoothstep(0.05, 0.22, t) * (1 - 0.7 * smoothstep(spec.air - 0.45, spec.air - 0.18, t));
}

/** Relative rotation rate at `t`: angular momentum kept, so a tucked body turns about 2.2 times as fast; eased in and out. */
function rateShape(spec: TrickSpec, t: number): number {
  const t0 = DRIVER.start;
  const t1 = spec.air - DRIVER.finish;
  if (t <= t0 || t >= t1) return 0;
  return (1 + 1.2 * trickTight(spec, t)) * smoothstep(t0, t0 + 0.08, t) * (1 - smoothstep(t1 - 0.1, t1, t));
}

const SAMPLES = 1200;
const tables = new WeakMap<TrickSpec, Float64Array>();

/** Cumulative rate shape on a fine grid over the air, normalised to end at 1. */
function progressTable(spec: TrickSpec): Float64Array {
  let table = tables.get(spec);
  if (table) return table;
  table = new Float64Array(SAMPLES + 1);
  const h = spec.air / SAMPLES;
  for (let i = 1; i <= SAMPLES; i++) table[i] = (table[i - 1] ?? 0) + 0.5 * h * (rateShape(spec, (i - 1) * h) + rateShape(spec, i * h));
  const total = table[SAMPLES] ?? 1;
  for (let i = 0; i <= SAMPLES; i++) table[i] = (table[i] ?? 0) / total;
  tables.set(spec, table);
  return table;
}

/** Share of every rotation done at `t` (0..1) and its rate (1/s). */
export function trickProgress(spec: TrickSpec, t: number): { readonly done: number; readonly rate: number } {
  const table = progressTable(spec);
  if (t <= 0) return { done: 0, rate: 0 };
  if (t >= spec.air) return { done: 1, rate: 0 };
  const x = (t / spec.air) * SAMPLES;
  const i = Math.min(SAMPLES - 1, Math.floor(x));
  const f = x - i;
  const a = table[i] ?? 0;
  const b = table[i + 1] ?? 1;
  return { done: a + (b - a) * f, rate: ((b - a) * SAMPLES) / spec.air };
}

/** The time in the air at which `share` (0..1) of the rotation is done. */
export function timeAtShare(spec: TrickSpec, share: number): number {
  let lo = 0;
  let hi = spec.air;
  for (let k = 0; k < 50; k++) {
    const mid = (lo + hi) / 2;
    if (trickProgress(spec, mid).done < share) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Height of the landing plane at x (m). */
export function slopeHeight(slope: number, x: number): number {
  return -Math.tan(slope) * x;
}

/**
 * Writes the state `t` seconds after the pop into `s` (a rider from
 * createRider). Past `air` the rider is on the snow, `t - air` after the
 * landing. `slope` is the landing plane's pitch (rad, falling towards +x).
 */
export function trickState(spec: TrickSpec, t: number, slope: number, s: RiderState): RiderState {
  const vx = DRIVER.speed;
  const g = PHYS.gravity;
  const T = spec.air;
  const tan = Math.tan(slope);
  // Leaves the lip (on the plane at x = 0) climbing just enough to meet the plane T seconds later.
  const vy0 = (g * T) / 2 - tan * vx;
  // Touchdown at T itself counts as on the snow, whatever rounding the frame clock brought.
  const air = t < T - 1e-9;
  const ta = air ? t : T;
  const { done, rate } = trickProgress(spec, ta);
  s.vel.x = vx;
  s.vel.z = 0;
  s.spin = spec.spin * done;
  s.heading = s.spin;
  s.flip = spec.flip * done;
  s.roll = spec.roll * done;
  s.spinRate = spec.spin * rate;
  s.flipRate = spec.flip * rate;
  s.rollRate = spec.roll * rate;
  s.tight = trickTight(spec, ta);
  tiltFrom(s.flip, s.roll, s.discipline, quat);
  s.airTilt.x = quat.x;
  s.airTilt.y = quat.y;
  s.airTilt.z = quat.z;
  s.airTilt.w = quat.w;
  s.takeoffStance = 1;
  const facing = Math.cos(spec.spin) >= 0 ? 1 : -1;
  if (air) {
    s.mode = 'air';
    s.airTime = t;
    s.pos.x = vx * t;
    s.pos.y = vy0 * t - 0.5 * g * t * t;
    s.pos.z = 0;
    s.vel.y = vy0 - g * t;
    s.grab = spec.grab && s.tight > 0.5 * spec.tight ? spec.grab : null;
    s.grabTime = s.grab ? t - 0.15 : 0;
    s.stance = 1;
  } else {
    s.mode = 'ground';
    s.airTime = 0;
    const since = t - T;
    s.pos.x = vx * T + vx * since;
    s.pos.y = slopeHeight(slope, s.pos.x);
    s.pos.z = 0;
    s.vel.y = -tan * vx;
    // Speed into the slope at touchdown.
    const vyLand = vy0 - g * T;
    s.landImpact = Math.max(0, -(vx * Math.sin(slope) + vyLand * Math.cos(slope)));
    s.sinceLand = since;
    s.grab = null;
    s.grabTime = 0;
    s.flip = s.roll = s.flipRate = s.rollRate = s.spinRate = s.spin = s.tight = 0;
    s.airTilt.x = s.airTilt.y = s.airTilt.z = 0;
    s.airTilt.w = 1;
    s.stance = facing;
  }
  return s;
}

/** Seconds until touchdown at `t` (3 once far off, as the game's timeToLand caps it). */
export function trickTimeToLand(spec: TrickSpec, t: number): number {
  return t < spec.air ? Math.min(3, spec.air - t) : 3;
}
