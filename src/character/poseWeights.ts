// Pose weights from the physics state. Pure, so the blend rules are tested
// without a renderer.
//
// Each frame the rider's state is read as a stack of layers, from the one that
// must win to the default: every layer takes its share of whatever weight the
// layers above it left, and the ride pose gets the rest. So the weights always
// sum to exactly 1 and none is negative. The animator then eases each weight
// towards its target; easing two distributions that each sum to 1 with the
// same factor keeps the sum at 1.

import { PHYS, type GrabName, type RiderState } from '../physics/physics.ts';
import { POSE_NAMES, zeroWeights, type PoseName, type PoseWeights } from './poses.ts';

/** The board's grabs are poses of their own; the ski grabs live in the ski library. */
function boardGrab(g: GrabName | null): PoseName | null {
  return g === 'indy' || g === 'melon' || g === 'method' ? g : null;
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export interface PoseSignals {
  readonly state: RiderState;
  /** Seconds until touchdown while airborne (3 when far off). */
  readonly timeToLand: number;
  /** 0..1 how far the stomp after a flip landing goes in now (TrickMotion.stomp); 0 when absent. */
  readonly stomp?: number;
}

/** 0..1 how much the rider is flipping or rolling: none below 1.2 rad/s, full from 3.5 rad/s. */
export function flipShare(s: RiderState): number {
  return smoothstep(1.2, 3.5, Math.max(Math.abs(s.flipRate), Math.abs(s.rollRate)));
}

/** Target weights for this instant (sum 1). */
export function targetWeights(sig: PoseSignals, out: PoseWeights = zeroWeights()): PoseWeights {
  const s = sig.state;
  for (const name of POSE_NAMES) out[name] = 0;
  let rest = 1;
  const take = (name: PoseName, w: number): void => {
    const share = rest * Math.max(0, Math.min(1, w));
    out[name] += share;
    rest -= share;
  };

  if (s.mode === 'crashed') {
    const up = smoothstep(PHYS.crashDuration - 1.0, PHYS.crashDuration - 0.12, s.crashTime);
    take('getup', up);
    take('wipeout', 1);
  } else if (s.mode === 'air') {
    // Spot the landing: legs reach for the snow in the last few tenths.
    take('landing', 1 - smoothstep(0.08, 0.32, sig.timeToLand));
    take('pop', 1 - smoothstep(0.05, 0.3, s.airTime));
    const grab = boardGrab(s.grab);
    if (grab) take(grab, smoothstep(0, 0.14, s.grabTime));
    // Flips: as tight as the physics says the body is; opened up into a layout while flipping loose.
    take('flipTuck', s.tight);
    take('layout', flipShare(s));
    take('air', 1);
  } else {
    take('stomp', sig.stomp ?? 0);
    take('landing', Math.min(1, s.landImpact / 5) * Math.exp(-s.sinceLand / 0.3));
    take('charge', smoothstep(0, 0.6, s.charge));
    take('brake', s.brake);
    // Tuck and edge share what is left: a tucked carve is part tuck, part carve.
    const e = s.edge / PHYS.maxEdge;
    const toe = smoothstep(0.04, 0.5, e);
    const heel = smoothstep(0.04, 0.5, -e);
    const tuck = s.tuck * (1 - 0.5 * Math.max(toe, heel));
    take('tuck', tuck);
    take('toeside', toe);
    take('heelside', heel);
  }
  out.ride += rest;
  return out;
}

/** Eases `current` towards `target` (both summing to 1) at `rate` per second. */
export function easeWeights(current: PoseWeights, target: PoseWeights, rate: number, dt: number): void {
  const k = 1 - Math.exp(-rate * dt);
  for (const name of POSE_NAMES) current[name] += (target[name] - current[name]) * k;
}

export function weightSum(w: PoseWeights): number {
  let sum = 0;
  for (const name of POSE_NAMES) sum += w[name];
  return sum;
}
