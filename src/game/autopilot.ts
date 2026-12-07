// A deterministic autopilot for demos and the recorded run. One run shows the
// whole move set: point down the fall line, carve both ways, line up, ollie
// into an indy grab, land, carve again, wind up and spin a 360 with a melon
// grab, land it, then keep carving.
// It reads only the rider state and the ground, so the same run replays
// identically wherever the simulation runs.
//
// With a race course (setCourse) it rides the race instead: gate to gate, aiming
// at the middle of each opening, then through the finish. Free ride keeps the
// demo above.

import type { Vec3Like } from '../terrain/heightmap.ts';
import type { Course, CourseLine } from './course.ts';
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
  /** Tuck while the heading error is under this (radians) and the target is further than tuckMinDistM. */
  tuckErrorRad: 0.1,
  tuckMinDistM: 45,
  /** Within this distance of an opening the aim point slides towards the next one, so the exit is already set up. */
  blendDistM: 28,
  /** Share of the way to the following target the aim point slides while blending. */
  blendShare: 0.35,
} as const;

export class Autopilot {
  readonly plan: AutopilotPlan;
  private course: Course | null = null;
  /** Index of the gate being aimed at; gates.length means the finish. */
  private target = 0;
  private phase: Phase = 'straight';
  private phaseStart = 0;
  private spinAim = 0;
  landedTrick = false;
  landedGrab = false;

  constructor(plan: AutopilotPlan = DEFAULT_PLAN) {
    this.plan = plan;
  }

  /** Rides this race course gate to gate from now on (null: the free-ride demo). */
  setCourse(course: Course | null): void {
    this.course = course;
    this.target = 0;
  }

  /** Index of the gate being aimed at, or the gate count once it is heading for the finish (0 without a course). */
  get targetGate(): number {
    return this.target;
  }

  reset(): void {
    this.target = 0;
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
  private readCourse(s: RiderState, course: Course): RiderInput {
    const input: RiderInput = { steer: 0, tuck: false, brake: false, jump: false, grab: false };
    if (s.mode === 'crashed' || s.mode === 'air') return input;
    const gates = course.gates;
    // A line is behind the rider once they are on its downhill side.
    const behind = (l: CourseLine): boolean => (s.pos.x - l.x) * l.dirX + (s.pos.z - l.z) * l.dirZ >= 0;
    while (this.target < gates.length && behind(gates[this.target] ?? course.finish)) this.target++;
    const here = this.target < gates.length ? (gates[this.target] ?? course.finish) : course.finish;
    const after = this.target + 1 < gates.length ? (gates[this.target + 1] ?? course.finish) : course.finish;
    let aimX = here.x;
    let aimZ = here.z;
    const dist = Math.hypot(here.x - s.pos.x, here.z - s.pos.z);
    if (this.target < gates.length && dist < COURSE_RIDE.blendDistM) {
      // Close to the opening: lean the aim towards the next one so the exit is set up.
      const k = (1 - dist / COURSE_RIDE.blendDistM) * COURSE_RIDE.blendShare;
      aimX += (after.x - here.x) * k;
      aimZ += (after.z - here.z) * k;
    }
    const want = Math.atan2(aimZ - s.pos.z, aimX - s.pos.x);
    const err = wrapAngle(want - s.heading);
    input.steer = Math.max(-1, Math.min(1, err * COURSE_RIDE.steerGain));
    input.tuck = Math.abs(err) < COURSE_RIDE.tuckErrorRad && dist > COURSE_RIDE.tuckMinDistM;
    return input;
  }

  read(s: RiderState, ground: Ground): RiderInput {
    if (this.course) return this.readCourse(s, this.course);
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
