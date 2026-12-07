// A deterministic autopilot for demos and the recorded run: points down the
// fall line, carves a few turns, lines up, charges an ollie, pops it off a roll
// (or on the open slope if no roll shows up), spins a 360 and lands it.
// It reads only the rider state and the ground, so the same run replays
// identically wherever the simulation runs.

import type { Vec3Like } from '../terrain/heightmap.ts';
import type { Ground, RiderInput, RiderState } from './physics.ts';
import { PHYS } from './physics.ts';

export interface AutopilotPlan {
  /** Seconds of straight riding before the turns. */
  readonly straight: number;
  readonly turns: number;
  readonly turnPeriod: number;
  /** Turn amplitude, radians either side of the fall line. */
  readonly turnAngle: number;
  /** Seconds to line up before charging the ollie. */
  readonly lineUp: number;
  /** Latest time to pop even without a roll. */
  readonly popBy: number;
  readonly spinDeg: number;
}

export const DEFAULT_PLAN: AutopilotPlan = {
  straight: 1.6,
  turns: 4,
  turnPeriod: 1.7,
  turnAngle: 0.55,
  lineUp: 1.0,
  popBy: 4.5,
  spinDeg: 360,
};

type Phase = 'straight' | 'carve' | 'lineup' | 'charge' | 'air' | 'cruise';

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

export class Autopilot {
  readonly plan: AutopilotPlan;
  private phase: Phase = 'straight';
  private phaseStart = 0;
  private takeoffSpin = 0;
  landedTrick = false;

  constructor(plan: AutopilotPlan = DEFAULT_PLAN) {
    this.plan = plan;
  }

  reset(): void {
    this.phase = 'straight';
    this.phaseStart = 0;
    this.landedTrick = false;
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
    // Board line is bidirectional; follow the nose direction we are travelling in.
    return Math.max(-1, Math.min(1, wrapAngle(target - s.heading) * gain));
  }

  read(s: RiderState, ground: Ground): RiderInput {
    const t = s.time;
    const p = this.plan;
    const input: RiderInput = { steer: 0, tuck: false, brake: false, jump: false };
    const fall = fallLineHeading(ground, s.pos.x, s.pos.z, s.heading);
    const local = t - this.phaseStart;

    if (s.mode === 'crashed') return input;
    // Unplanned air (off a natural roll): keep the board straight.
    if (s.mode === 'air' && this.phase !== 'air' && this.phase !== 'charge') return input;

    switch (this.phase) {
      case 'straight': {
        input.steer = this.steerTo(s, fall);
        if (local >= p.straight) this.enter('carve', t);
        break;
      }
      case 'carve': {
        const k = Math.floor(local / p.turnPeriod);
        const side = k % 2 === 0 ? 1 : -1;
        input.steer = this.steerTo(s, fall + side * p.turnAngle, 2.6);
        if (k >= p.turns) this.enter('lineup', t);
        break;
      }
      case 'lineup': {
        input.steer = this.steerTo(s, fall);
        if (local >= p.lineUp) this.enter('charge', t);
        break;
      }
      case 'charge': {
        // Ride straight with the ollie charging; release on a roll or when time runs out.
        const horiz = Math.hypot(s.vel.x, s.vel.z) || 1;
        const dx = s.vel.x / horiz;
        const dz = s.vel.z / horiz;
        // Keep the board on the travel line so the take-off is square.
        input.steer = this.steerTo(s, Math.atan2(dz, dx), 3);
        input.jump = true;
        const charged = s.charge >= 1;
        const roll = rollAhead(ground, s, dx, dz, Math.max(6, horiz * 0.6));
        if (s.mode === 'air') {
          this.takeoffSpin = 0;
          this.enter('air', t);
          break;
        }
        if (charged && (roll > 0.12 || local >= p.popBy)) {
          input.jump = false;
        }
        break;
      }
      case 'air': {
        if (s.mode === 'ground') {
          this.landedTrick = true;
          this.enter('cruise', t);
          break;
        }
        // Spin right until the remaining yaw equals what the spin will coast through once released.
        const target = (p.spinDeg * Math.PI) / 180;
        const coast = Math.abs(s.spinRate) / PHYS.spinResponse;
        const remaining = target - (s.spin - this.takeoffSpin);
        input.steer = remaining > coast + 0.02 ? 1 : 0;
        break;
      }
      case 'cruise': {
        const side = Math.floor(local / 2.2) % 2 === 0 ? 1 : -1;
        input.steer = this.steerTo(s, fall + side * 0.35, 1.8);
        break;
      }
    }
    return input;
  }
}
