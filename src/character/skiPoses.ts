// The skier's pose library and its blend rules, the counterpart of poses.ts
// and poseWeights.ts for the board. One record per pose, blended linearly by
// weight. The feet are not in it on the snow: they stay locked to the skis
// through leg IK. In the air a pose says where the skis go under the body.
//
// Frames (metres and radians):
// - body frame: origin at the middle of the two skis on the snow (the physics
//   position), x to the skier's left, y up (tilted by the bank), z along the
//   skis towards the tips, which the skier faces.
// - chest frame: the body frame turned with the chest.
// - Rotations [pitch, yaw, roll]: pitch + folds forward, yaw + turns to the
//   left, roll + tips the top to the right.
// - Per-side values are written [out, up, forward] and mirrored, so the same
//   numbers mean the same thing for either hand, pole or ski.
// - Ski rotations [pitch, yaw, roll]: pitch + lifts the tip, yaw + turns the tip
//   outwards, roll + lifts the outer edge.
// - A grab point is [which ski, along, across]: +1 the hand's own side's ski,
//   -1 the other one; metres from the ski's centre towards its tip, and from
//   its centre line towards its outer edge.
//
// docs/MOVEMENT.md describes every pose and when it is used.

import { PHYS, SKI_PHYS, type RiderState } from '../physics/physics.ts';
import { flipShare } from './poseWeights.ts';

export type V3 = readonly [number, number, number];

export interface SkiPose {
  /** Pelvis joint position in the body frame. */
  readonly hip: V3;
  readonly hipRot: V3;
  /** Spine over the pelvis, spread over three vertebrae. */
  readonly chest: V3;
  /** Neck and head [pitch, yaw] on top of the look-at. */
  readonly head: readonly [number, number];
  /** Grip targets from each shoulder in the chest frame [out, up, forward]. */
  readonly handL: V3;
  readonly handR: V3;
  /** Elbow pole in the chest frame [out, up, forward]. */
  readonly elbow: V3;
  /** Each pole's shaft direction, grip to tip, in the body frame [out, up, forward]. */
  readonly poleL: V3;
  readonly poleR: V3;
  /** 0 = open hand, 1 = fist (round the pole grip). */
  readonly fist: number;
  /** Knee pole: forward over the ski tips, and in towards the other knee. */
  readonly knees: number;
  readonly kneesIn: number;
  /** Half the distance between the ski centres on the snow (m). */
  readonly spread: number;
  /** In the air: each ski's base centre in the body frame [out, up, forward], and its rotation. */
  readonly skiL: V3;
  readonly skiR: V3;
  readonly skiRotL: V3;
  readonly skiRotR: V3;
  /** 0..1, how far each hand goes to its grab point on a ski. */
  readonly grabL: number;
  readonly grabR: number;
  readonly grabAtL: V3;
  readonly grabAtR: V3;
}

export const SKI_POSE_NAMES = [
  'neutral',
  'carveLeft',
  'carveRight',
  'tuck',
  'plough',
  'hockeyLeft',
  'hockeyRight',
  'charge',
  'pop',
  'air',
  'safety',
  'mute',
  'tail',
  'flipTuck',
  'layout',
  'landing',
  'stomp',
  'wipeout',
  'getup',
] as const;

export type SkiPoseName = (typeof SKI_POSE_NAMES)[number];
export type SkiPoseWeights = Record<SkiPoseName, number>;

const ELBOW: V3 = [0.6, -0.35, -0.7];
const CARRY: V3 = [0.18, -0.7, -0.68];
const NONE: V3 = [0, 0, 0];
const AIR_SKI: V3 = [0.1, 0, 0];

const base = {
  head: [0, 0] as const,
  elbow: ELBOW,
  poleL: CARRY,
  poleR: CARRY,
  fist: 1,
  knees: 1,
  kneesIn: 0,
  spread: 0.11,
  skiL: AIR_SKI,
  skiR: AIR_SKI,
  skiRotL: NONE,
  skiRotR: NONE,
  grabL: 0,
  grabR: 0,
  grabAtL: NONE,
  grabAtR: NONE,
};

// The right-hand versions; the left ones are mirrored from these below.
const carveRight: SkiPose = {
  ...base,
  // Hips driven in towards the turn, chest tipped back over the outside ski: angulation.
  hip: [-0.11, 0.84, -0.05],
  hipRot: [0.3, 0.08, 0.05],
  chest: [0.08, 0.06, -0.32],
  head: [-0.05, 0],
  // Outside hand low and wide, inside hand forward, ready to plant.
  handL: [0.2, -0.4, 0.26],
  handR: [0.12, -0.3, 0.34],
  poleL: [0.2, -0.5, -0.84],
  poleR: [0.1, -0.6, -0.78],
  knees: 1.15,
  kneesIn: 0.25,
  spread: 0.12,
};

const hockeyRight: SkiPose = {
  ...base,
  // Skis swung across the travel line, edges set: hips low and back over the biting edges.
  hip: [-0.14, 0.76, -0.1],
  hipRot: [0.36, 0.1, 0.12],
  chest: [0.16, 0.12, -0.28],
  head: [-0.1, 0],
  handL: [0.26, -0.3, 0.32],
  handR: [0.22, -0.38, 0.18],
  poleL: [0.35, -0.55, -0.6],
  poleR: [0.3, -0.6, -0.6],
  knees: 1.2,
  spread: 0.13,
};

/** Mirrors a pose left for right. */
export function mirrorSkiPose(p: SkiPose): SkiPose {
  return {
    ...p,
    hip: [-p.hip[0], p.hip[1], p.hip[2]],
    hipRot: [p.hipRot[0], -p.hipRot[1], -p.hipRot[2]],
    chest: [p.chest[0], -p.chest[1], -p.chest[2]],
    head: [p.head[0], -p.head[1]],
    handL: p.handR,
    handR: p.handL,
    poleL: p.poleR,
    poleR: p.poleL,
    skiL: p.skiR,
    skiR: p.skiL,
    skiRotL: p.skiRotR,
    skiRotR: p.skiRotL,
    grabL: p.grabR,
    grabR: p.grabL,
    grabAtL: p.grabAtR,
    grabAtR: p.grabAtL,
  };
}

export const SKI_POSES: Readonly<Record<SkiPoseName, SkiPose>> = {
  // Athletic stance: ankles and knees flexed, shins against the boot tongues, hands
  // forward and wide in the skier's sight, pole tips trailing.
  neutral: {
    ...base,
    hip: [0, 0.88, -0.05],
    hipRot: [0.26, 0, 0],
    chest: [0.1, 0, 0],
    head: [-0.12, 0],
    handL: [0.15, -0.36, 0.3],
    handR: [0.15, -0.36, 0.3],
  },
  carveLeft: mirrorSkiPose(carveRight),
  carveRight,
  // Egg tuck: chest on the thighs, hands together in front of the chin, poles under the arms.
  // The chest is folded almost flat, so in its frame "up" points down the skis and "forward"
  // points at the snow: the hands go up the chest frame to sit ahead of the face, the elbows
  // drop in front of the knees, and the shafts run back along the ribs, tips trailing level.
  tuck: {
    ...base,
    hip: [0, 0.6, -0.16],
    hipRot: [1.0, 0, 0],
    chest: [0.32, 0, 0],
    head: [-0.85, 0],
    handL: [-0.1, 0.34, 0.16],
    handR: [-0.1, 0.34, 0.16],
    elbow: [0.2, 0.25, 0.9],
    poleL: [0.16, 0, -1],
    poleR: [0.16, 0, -1],
    knees: 1.3,
    spread: 0.1,
  },
  // Snowplough: tips together, tails pushed out, knees in over the inside edges, hands wide.
  plough: {
    ...base,
    hip: [0, 0.84, -0.06],
    hipRot: [0.24, 0, 0],
    chest: [0.12, 0, 0],
    head: [-0.1, 0],
    handL: [0.26, -0.34, 0.24],
    handR: [0.26, -0.34, 0.24],
    poleL: [0.34, -0.55, -0.7],
    poleR: [0.34, -0.55, -0.7],
    knees: 0.9,
    kneesIn: 0.8,
    spread: 0.2,
  },
  hockeyLeft: mirrorSkiPose(hockeyRight),
  hockeyRight,
  // Loading for a pop: low, arms swung back.
  charge: {
    ...base,
    hip: [0, 0.7, -0.1],
    hipRot: [0.5, 0, 0],
    chest: [0.22, 0, 0],
    head: [-0.3, 0],
    handL: [0.2, -0.34, -0.06],
    handR: [0.2, -0.34, -0.06],
    poleL: [0.1, -0.3, -0.95],
    poleR: [0.1, -0.3, -0.95],
    knees: 1.3,
  },
  // Pop: tall, arms driven forward and up.
  pop: {
    ...base,
    hip: [0, 0.96, 0],
    hipRot: [0.12, 0, 0],
    chest: [-0.04, 0, 0],
    head: [-0.1, 0],
    handL: [0.22, -0.12, 0.4],
    handR: [0.22, -0.12, 0.4],
    poleL: [0.2, -0.7, -0.68],
    poleR: [0.2, -0.7, -0.68],
    knees: 0.8,
    spread: 0.1,
  },
  // Air: skis together and level, knees soft, hands wide for balance.
  air: {
    ...base,
    hip: [0, 0.84, -0.02],
    hipRot: [0.32, 0, 0],
    chest: [0.12, 0, 0],
    head: [-0.1, 0],
    handL: [0.3, -0.24, 0.28],
    handR: [0.3, -0.24, 0.28],
    poleL: [0.3, -0.6, -0.72],
    poleR: [0.3, -0.6, -0.72],
    skiL: [0.09, 0.08, 0],
    skiR: [0.09, 0.08, 0],
    spread: 0.09,
  },
  // Safety: knees pulled up, right hand on the outside of the right ski under the boot.
  safety: {
    ...base,
    hip: [0.02, 0.72, -0.08],
    hipRot: [0.9, -0.2, -0.05],
    chest: [0.45, -0.25, 0.15],
    head: [0.1, -0.2],
    handL: [0.42, 0.02, 0.12],
    handR: [0.1, -0.5, 0.2],
    elbow: [0.6, -0.2, -0.5],
    poleL: [0.6, -0.35, -0.72],
    poleR: [0.5, -0.2, -0.84],
    skiL: [0.09, 0.5, 0.1],
    skiR: [0.09, 0.5, 0.1],
    skiRotL: [0.12, 0, 0],
    skiRotR: [0.12, 0, 0],
    grabR: 1,
    grabAtR: [1, 0.0, 0.065],
    knees: 1.2,
  },
  // Mute: right hand reaches across to the outside of the left ski in front of the boot, tips crossed.
  mute: {
    ...base,
    hip: [-0.02, 0.72, -0.08],
    hipRot: [0.9, 0.3, 0.05],
    chest: [0.45, 0.35, -0.1],
    head: [0.15, 0.25],
    handL: [0.45, 0.05, 0.05],
    handR: [-0.06, -0.48, 0.3],
    elbow: [0.5, -0.3, -0.4],
    poleL: [0.7, -0.3, -0.65],
    poleR: [-0.2, -0.3, -0.93],
    skiL: [0.1, 0.5, 0.12],
    skiR: [0.1, 0.5, 0.12],
    skiRotL: [0.18, -0.22, 0.1],
    skiRotR: [0.18, -0.22, 0.1],
    grabR: 1,
    grabAtR: [-1, 0.24, 0.06],
    knees: 1.2,
  },
  // Tail: skis kicked back and up behind, right hand on the right ski's tail.
  tail: {
    ...base,
    hip: [0.02, 0.72, 0.02],
    hipRot: [0.55, -0.5, -0.2],
    chest: [0.3, -0.5, 0.4],
    head: [0.1, -0.35],
    handL: [0.45, 0.02, 0.2],
    handR: [0.2, -0.55, -0.22],
    elbow: [0.7, -0.1, -0.3],
    poleL: [0.6, -0.4, -0.7],
    poleR: [0.4, 0.2, -0.9],
    skiL: [0.09, 0.6, -0.22],
    skiR: [0.09, 0.6, -0.22],
    skiRotL: [-0.8, 0, 0],
    skiRotR: [-0.8, 0, 0],
    grabR: 1,
    grabAtR: [1, -0.28, 0.03],
    knees: 1.0,
  },
  // Flip tuck: knees pulled to the chest with the skis together and parallel right under the hips,
  // chest folded over the knees, head up; the fists hold in front of the shins with the poles
  // tucked back along the body, tips trailing, so nothing flails.
  flipTuck: {
    ...base,
    hip: [0, 0.66, -0.06],
    hipRot: [0.95, 0, 0],
    chest: [0.5, 0, 0],
    head: [-0.55, 0],
    handL: [0.1, -0.3, 0.3],
    handR: [0.1, -0.3, 0.3],
    elbow: [0.5, -0.4, -0.4],
    poleL: [0.12, -0.2, -0.97],
    poleR: [0.12, -0.2, -0.97],
    skiL: [0.08, 0.46, 0.06],
    skiR: [0.08, 0.46, 0.06],
    knees: 1.4,
    spread: 0.08,
  },
  // Layout: opened right out through a flip, legs long and together, skis parallel, chest proud,
  // arms spread wide with the poles held out and back.
  layout: {
    ...base,
    hip: [0, 0.92, 0],
    hipRot: [0.08, 0, 0],
    chest: [-0.2, 0, 0],
    head: [0.05, 0],
    handL: [0.44, 0.08, 0.06],
    handR: [0.44, 0.08, 0.06],
    elbow: [0.4, -0.5, -0.6],
    poleL: [0.45, -0.35, -0.82],
    poleR: [0.45, -0.35, -0.82],
    skiL: [0.08, 0, 0],
    skiR: [0.08, 0, 0],
    knees: 0.5,
    spread: 0.08,
  },
  // Landing: absorbing, low, hands forward.
  landing: {
    ...base,
    hip: [0, 0.68, -0.1],
    hipRot: [0.5, 0, 0],
    chest: [0.2, 0, 0],
    head: [-0.3, 0],
    handL: [0.22, -0.3, 0.36],
    handR: [0.22, -0.3, 0.36],
    knees: 1.3,
  },
  // Stomp: the landing after a flip, folded deep to soak it up, head up, hands forward and low.
  stomp: {
    ...base,
    hip: [0, 0.58, -0.12],
    hipRot: [0.7, 0, 0],
    chest: [0.3, 0, 0],
    head: [-0.45, 0],
    handL: [0.22, -0.28, 0.4],
    handR: [0.22, -0.28, 0.4],
    knees: 1.45,
  },
  // Wipeout: slammed down on the left hip and side beside the skis, as a fall on skis goes.
  // The pelvis is down at the snow and off to the side, the body lies over on its side, the
  // lower arm is flung out along the snow, the upper one up with its pole in the air, and the
  // skis have twisted apart (skiRot is used on the snow while crashed: yaw splays, roll edges).
  wipeout: {
    ...base,
    hip: [0.4, 0.22, -0.22],
    hipRot: [0.15, 0.45, -1.05],
    chest: [-0.1, 0.25, -0.35],
    head: [0.35, 0.35],
    handL: [0.5, 0.35, 0.05],
    handR: [0.15, 0.3, 0.45],
    elbow: [0.6, 0.3, 0.5],
    poleL: [0.85, -0.05, 0.5],
    poleR: [0.35, 0.55, -0.75],
    fist: 0.35,
    knees: 1.35,
    kneesIn: -0.2,
    spread: 0.22,
    skiRotL: [0, 0.4, -0.3],
    skiRotR: [0, 0.3, 0.9],
  },
  // Get-up: weight forward over the skis, pushing up on the poles.
  getup: {
    ...base,
    hip: [0, 0.62, -0.2],
    hipRot: [0.75, 0, 0],
    chest: [0.3, 0, 0],
    head: [-0.2, 0],
    handL: [0.2, -0.5, 0.12],
    handR: [0.2, -0.5, 0.12],
    poleL: [0.2, -0.9, -0.3],
    poleR: [0.2, -0.9, -0.3],
    knees: 1.4,
  },
};

export type MutableSkiPose = { -readonly [K in keyof SkiPose]: SkiPose[K] extends number ? number : number[] };

export function zeroSkiWeights(): SkiPoseWeights {
  const w = {} as SkiPoseWeights;
  for (const n of SKI_POSE_NAMES) w[n] = 0;
  return w;
}

export function emptySkiPose(): MutableSkiPose {
  const out = {} as Record<string, number | number[]>;
  for (const [k, v] of Object.entries(SKI_POSES.neutral)) out[k] = typeof v === 'number' ? 0 : v.map(() => 0);
  return out as MutableSkiPose;
}

const VECTOR_KEYS = Object.keys(SKI_POSES.neutral).filter((k) => Array.isArray(SKI_POSES.neutral[k as keyof SkiPose])) as (keyof SkiPose)[];
const SCALAR_KEYS = Object.keys(SKI_POSES.neutral).filter((k) => typeof SKI_POSES.neutral[k as keyof SkiPose] === 'number') as (keyof SkiPose)[];

/**
 * Weighted blend of the library. Grab points blend with each pose's grab
 * weight, so a pose that does not grab cannot drag a hand towards the origin.
 */
export function blendSkiPoses(weights: SkiPoseWeights, out: MutableSkiPose = emptySkiPose()): MutableSkiPose {
  const o = out as unknown as Record<string, number | number[]>;
  for (const k of VECTOR_KEYS) (o[k] as number[]).fill(0);
  for (const k of SCALAR_KEYS) o[k] = 0;
  let gl = 0;
  let gr = 0;
  for (const name of SKI_POSE_NAMES) {
    const w = weights[name];
    if (w <= 0) continue;
    const p = SKI_POSES[name] as unknown as Record<string, number | readonly number[]>;
    for (const k of VECTOR_KEYS) {
      const dst = o[k] as number[];
      const src = p[k] as readonly number[];
      const scale = k === 'grabAtL' ? w * (p['grabL'] as number) : k === 'grabAtR' ? w * (p['grabR'] as number) : w;
      for (let i = 0; i < dst.length; i++) dst[i] = (dst[i] ?? 0) + (src[i] ?? 0) * scale;
    }
    for (const k of SCALAR_KEYS) o[k] = (o[k] as number) + (p[k] as number) * w;
    gl += w * (p['grabL'] as number);
    gr += w * (p['grabR'] as number);
  }
  if (gl > 0) for (let i = 0; i < 3; i++) out.grabAtL[i] = (out.grabAtL[i] ?? 0) / gl;
  if (gr > 0) for (let i = 0; i < 3; i++) out.grabAtR[i] = (out.grabAtR[i] ?? 0) / gr;
  return out;
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/**
 * Target weights for this instant (sum 1), by the same layering as the
 * board's (poseWeights.ts): each layer takes its share of what the layers
 * above it left, and the neutral stance gets the rest.
 */
export function targetSkiWeights(s: RiderState, timeToLand: number, out: SkiPoseWeights = zeroSkiWeights(), stomp = 0): SkiPoseWeights {
  for (const n of SKI_POSE_NAMES) out[n] = 0;
  let rest = 1;
  const take = (name: SkiPoseName, w: number): void => {
    const share = rest * Math.max(0, Math.min(1, w));
    out[name] += share;
    rest -= share;
  };
  if (s.mode === 'crashed') {
    take('getup', smoothstep(PHYS.crashDuration - 1.0, PHYS.crashDuration - 0.12, s.crashTime));
    take('wipeout', 1);
  } else if (s.mode === 'air') {
    take('landing', 1 - smoothstep(0.08, 0.32, timeToLand));
    take('pop', 1 - smoothstep(0.05, 0.3, s.airTime));
    if (s.grab === 'safety' || s.grab === 'mute' || s.grab === 'tail') take(s.grab, smoothstep(0, 0.16, s.grabTime));
    // Flips, as on the board (poseWeights.ts): tucked as tight as the physics says, else laid out.
    take('flipTuck', s.tight);
    take('layout', flipShare(s));
    take('air', 1);
  } else {
    take('stomp', stomp);
    take('landing', Math.min(1, s.landImpact / 5) * Math.exp(-s.sinceLand / 0.3));
    take('charge', smoothstep(0, 0.6, s.charge));
    if (s.brake > 0) take(s.brakeSide >= 0 ? 'hockeyRight' : 'hockeyLeft', s.brake);
    take('plough', s.plough);
    // Tuck and edge share what is left: a tucked carve is part tuck, part carve.
    // The edge is the skis' own (+ right edges down), and the skier faces the tips either way.
    const e = s.edge / SKI_PHYS.maxEdge;
    const right = smoothstep(0.04, 0.5, e);
    const left = smoothstep(0.04, 0.5, -e);
    take('tuck', s.tuck * (1 - 0.5 * Math.max(left, right)));
    take('carveRight', right);
    take('carveLeft', left);
  }
  out.neutral += rest;
  return out;
}

export function easeSkiWeights(current: SkiPoseWeights, target: SkiPoseWeights, rate: number, dt: number): void {
  const k = 1 - Math.exp(-rate * dt);
  for (const n of SKI_POSE_NAMES) current[n] += (target[n] - current[n]) * k;
}
