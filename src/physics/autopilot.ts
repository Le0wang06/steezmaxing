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

import type { Vec3Like } from '../terrain/heightmap.ts';
import type { Course, CourseLine } from '../gameplay/course.ts';
import { NO_KICKERS, type Kicker, type KickerSet } from '../environment/kickers.ts';
import { ridePath } from './ridePath.ts';
import { PHYS, type Ground, type RiderInput, type RiderState } from './physics.ts';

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

/** Tuning for gate-to-gate riding. */
export const COURSE_RIDE = {
  /** Steering gain on the heading error, per radian. */
  steerGain: 2.6,
  /** Tuck while the heading error is under this (radians) and the opening is further than tuckMinDistM. */
  tuckErrorRad: 0.1,
  tuckMinDistM: 45,
  /** Pure pursuit: the aim point sits this far ahead along the path through the openings (metres + seconds of travel). */
  lookAheadM: 10,
  lookAheadS: 0.45,
  /** Brake above brakingMps while the aim is this far (radians) off the heading, and the opening is nearer than previewDistM. */
  sharpTurnRad: 0.45,
  brakingMps: 18,
  previewDistM: 90,
} as const;

export { ridePath };

/** What the autopilot does in the air off a kicker. */
export interface AirTrick {
  readonly name: string;
  /** Degrees of spin: 0, or 360 (a half turn would land backwards, and the autopilot does not ride switch). */
  readonly spinDeg: number;
  /** Which grab: an indy (plain), a method (tuck held) or a melon (brake held). */
  readonly grab: 'indy' | 'method' | 'melon';
}

export const AIR_TRICKS: readonly AirTrick[] = [
  { name: 'indy', spinDeg: 0, grab: 'indy' },
  { name: 'melon 360', spinDeg: 360, grab: 'melon' },
  { name: 'method', spinDeg: 0, grab: 'method' },
  { name: 'indy 360', spinDeg: 360, grab: 'indy' },
  { name: 'melon', spinDeg: 0, grab: 'melon' },
  { name: 'method 360', spinDeg: 360, grab: 'method' },
];

/** The trick for a kicker: its place on the mountain picks one from the list, the same one every run. */
export function trickFor(k: Kicker): AirTrick {
  const pick = (k.index * 5 + Math.round(k.s / 10)) % AIR_TRICKS.length;
  return AIR_TRICKS[pick] ?? AIR_TRICKS[0]!;
}

/** Tuning for the approach to a kicker. */
export const KICKER_RIDE = {
  /** Lining up on the kicker's axis starts this far before its ramp, metres. */
  alignFromM: 45,
  /** The aim point on the axis sits this far ahead of the rider's own position along it, metres. */
  aimAheadM: 14,
  /** Tuck below this speed on the way in (m/s); a jump needs speed. */
  tuckBelowMps: 17,
  /** The back-up pop: hold the ollie from this far before the lip, let go this far past it (metres), and not later than popToM. */
  popFromM: 1.2,
  releaseAtM: 0.35,
  popToM: 6,
  /** Air time a spin needs before it is tried, by degrees, seconds (estimated at take-off). */
  airNeeded: { 360: 1.5 } as Record<number, number>,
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
  landedTrick = false;
  landedGrab = false;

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
    const err = wrapAngle(want - s.heading);
    input.steer = Math.max(-1, Math.min(1, err * COURSE_RIDE.steerGain));
    input.tuck = Math.abs(err) < COURSE_RIDE.tuckErrorRad && dist > COURSE_RIDE.tuckMinDistM;
    // Slow for a sharp turn: the board only grips so hard, and at full speed a bend in the course is a skid and a miss.
    if (this.target < gates.length && dist < COURSE_RIDE.previewDistM && Math.abs(err) > COURSE_RIDE.sharpTurnRad && speed > COURSE_RIDE.brakingMps) {
      input.brake = true;
      input.tuck = false;
    }
    this.lineUpOnKicker(s, input, speed);
    return input;
  }

  /** Near a kicker's ramp: steer along its axis (no braking), and tuck if there is not speed enough to jump. */
  private lineUpOnKicker(s: RiderState, input: RiderInput, speed: number): void {
    const ahead = this.kickers.ahead(s.pos.x, s.pos.z, KICKER_RIDE.alignFromM);
    if (!ahead) return;
    const k = ahead.kicker;
    // Aim at the point on the axis a little further along than the rider's own place on it.
    const lipU = ahead.u - k.rampLen;
    const along = lipU + KICKER_RIDE.aimAheadM;
    const aimX = k.x + k.dirX * along;
    const aimZ = k.z + k.dirZ * along;
    const err = wrapAngle(Math.atan2(aimZ - s.pos.z, aimX - s.pos.x) - s.heading);
    input.steer = Math.max(-1, Math.min(1, err * COURSE_RIDE.steerGain));
    input.brake = false;
    input.tuck = speed < KICKER_RIDE.tuckBelowMps;
    // Back-up pop: a rider still on the snow just past the lip (the ramp's curve did not launch them) pops an ollie.
    // Hold Space for the last metre of the ramp and let go a moment past the lip; it does nothing in the air.
    if (lipU > -KICKER_RIDE.popFromM && lipU < KICKER_RIDE.popToM && speed > 8) input.jump = lipU < KICKER_RIDE.releaseAtM;
  }

  /** The moment the rider leaves the snow: off a kicker, pick its trick and aim the spin so the board ends on the travel line. */
  private beginKickerAir(s: RiderState, ground: Ground): void {
    this.airTrick = null;
    this.airKicker = this.kickers.takeoffAt(s.pos.x, s.pos.z);
    const k = this.airKicker;
    if (!k) return;
    let trick = trickFor(k);
    // A spin needs air for the spin and the grab; with less than that, the grab alone.
    const air = timeToLand(s, ground);
    const need = KICKER_RIDE.airNeeded[trick.spinDeg] ?? 0;
    if (trick.spinDeg > 0 && air < need) trick = AIR_TRICKS.find((t) => t.spinDeg === 0 && t.grab === trick.grab) ?? AIR_TRICKS[0]!;
    this.airTrick = trick;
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
    if (trick.spinDeg === 0) {
      holdGrab(s.airTime > 0.2 && toLand > 0.3);
      return;
    }
    // Spin to the right until the remaining yaw is what the spin will coast through; check it with the opposite
    // steer if it is running long. The grab goes in early, while there is plenty of spin left to do.
    const target = (trick.spinDeg * Math.PI) / 180;
    const remaining = target + this.spinAim - s.spin;
    const coast = Math.max(0, s.spinRate) / PHYS.spinDecay;
    const grabbing = s.airTime > 0.15 && s.airTime < 0.5 && toLand > 0.45 && remaining > 1.2;
    holdGrab(grabbing);
    if (!grabbing) input.steer = remaining > coast + 0.03 ? 1 : remaining < coast - 0.12 ? -1 : 0;
  }

  read(s: RiderState, ground: Ground): RiderInput {
    if (this.course) return this.readCourse(s, this.course, ground);
    const t = s.time;
    const p = this.plan;
    const input: RiderInput = { steer: 0, tuck: false, brake: false, jump: false, grab: false };
    const fall = fallLineHeading(ground, s.pos.x, s.pos.z, s.heading);
    const local = t - this.phaseStart;

    if (s.mode === 'crashed') return input;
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
        const coast = Math.max(0, s.spinRate) / PHYS.spinDecay;
        const toLand = timeToLand(s, ground);
        input.grab = s.airTime > 0.15 && s.airTime < 0.5 && toLand > 0.45 && remaining > 1.2;
        input.brake = input.grab;
        if (!input.grab) input.steer = remaining > coast + 0.03 ? 1 : remaining < coast - 0.12 ? -1 : 0;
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
