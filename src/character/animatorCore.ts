// Pieces both animators (the snowboarder's in animator.ts, the skier's in
// skiAnimator.ts) use: limb chains and their two-bone IK on the rig, the knee
// and arm springs, the turn meter that drives the bank, the head's look, the
// finger curl, and frame helpers.

import { Euler, Quaternion, Vector3 } from 'three';
import type { RiderState } from '../physics/physics.ts';
import { alignFrames, solveTwoBone } from './ik.ts';
import type { Rig } from './rig.ts';

export const X = new Vector3(1, 0, 0);
export const Y = new Vector3(0, 1, 0);
export const Z = new Vector3(0, 0, 1);

/** Secondary-motion and look constants shared by both disciplines. docs/MOVEMENT.md lists them. */
export const MOTION = {
  /** Knee spring (1/s^2) and damping ratio; landing kick per m/s of impact (m/s), capped. */
  kneeStiffness: 140,
  kneeDamping: 0.75,
  landKick: 0.12,
  maxLandKick: 2.2,
  /** Knee response to the gear's vertical acceleration (s^2), and the spring's range (m). */
  terrainAbsorb: 0.012,
  kneeMin: -0.26,
  kneeMax: 0.06,
  /** Arm spring (1/s^2), damping ratio, response to body acceleration (s^2), and reach (m). */
  armStiffness: 55,
  armDamping: 0.32,
  armInertia: 0.02,
  armMax: 0.18,
  /** Smoothing of the turn meter (1/s). */
  turnRate: 6,
  /** Head look: largest yaw from the chest (rad) and share taken by the neck. */
  lookMax: 1.35,
  neckShare: 0.4,
  /**
   * Largest roll of the gear against the body's up axis, from the knees: a
   * straight leg lets the ankle tip the gear only a little, a deeply bent one
   * lets the knees and hips swing it much further. Roll cap = perBend x knee
   * bend + base (rad), within [min, max]; the bend is smoothed at bendRate (1/s).
   */
  tiltPerBend: 0.55,
  tiltBase: -0.2,
  tiltMin: 0.3,
  tiltMax: 1.2,
  bendRate: 10,
} as const;

/** Bend of a knee or elbow: 0 straight, pi folded flat (rad). */
export function jointBend(root: Vector3, mid: Vector3, end: Vector3): number {
  const ax = mid.x - root.x;
  const ay = mid.y - root.y;
  const az = mid.z - root.z;
  const bx = end.x - mid.x;
  const by = end.y - mid.y;
  const bz = end.z - mid.z;
  const la = Math.hypot(ax, ay, az);
  const lb = Math.hypot(bx, by, bz);
  if (la < 1e-9 || lb < 1e-9) return 0;
  return Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by + az * bz) / (la * lb))));
}

/** The roll cap for a knee bend (MOTION.tilt*). */
export function gearTiltMax(kneeBend: number): number {
  return Math.max(MOTION.tiltMin, Math.min(MOTION.tiltMax, MOTION.tiltPerBend * kneeBend + MOTION.tiltBase));
}

export interface LegChain {
  readonly thigh: number;
  readonly calf: number;
  readonly foot: number;
  readonly lenA: number;
  readonly lenB: number;
  readonly thighDir: Vector3;
  readonly calfDir: Vector3;
  /** Sole centre relative to the foot joint, bind pose. */
  readonly soleOffset: Vector3;
}

export interface ArmChain {
  readonly upper: number;
  readonly lower: number;
  readonly hand: number;
  readonly lenA: number;
  readonly lenB: number;
  readonly upperDir: Vector3;
  readonly lowerDir: Vector3;
  /** Elbow hinge in bind space: -Y for the left arm, +Y for the right. */
  readonly hinge: Vector3;
  /** +1 left, -1 right. */
  readonly side: 1 | -1;
}

function bindDir(rig: Rig, a: number, b: number): Vector3 {
  return new Vector3().subVectors(rig.bindP[b] as Vector3, rig.bindP[a] as Vector3);
}

export function legChain(rig: Rig, s: 'l' | 'r', soleBind: Vector3): LegChain {
  const thigh = rig.index(`thigh_${s}`);
  const calf = rig.index(`calf_${s}`);
  const foot = rig.index(`foot_${s}`);
  const a = bindDir(rig, thigh, calf);
  const b = bindDir(rig, calf, foot);
  return {
    thigh,
    calf,
    foot,
    lenA: a.length(),
    lenB: b.length(),
    thighDir: a.normalize(),
    calfDir: b.normalize(),
    soleOffset: soleBind.clone().sub(rig.bindP[foot] as Vector3),
  };
}

export function armChain(rig: Rig, s: 'l' | 'r'): ArmChain {
  const side = s === 'l' ? 1 : -1;
  const upper = rig.index(`upperarm_${s}`);
  const lower = rig.index(`lowerarm_${s}`);
  const hand = rig.index(`hand_${s}`);
  const a = bindDir(rig, upper, lower);
  const b = bindDir(rig, lower, hand);
  return { upper, lower, hand, lenA: a.length(), lenB: b.length(), upperDir: a.normalize(), lowerDir: b.normalize(), hinge: new Vector3(0, -side, 0), side };
}

const legScratch = { ankle: new Vector3(), thigh: new Vector3(), shin: new Vector3(), hinge: new Vector3(), q: new Quaternion(), q2: new Quaternion() };

/**
 * Solves one leg so the boot sole lands on `sole` with the foot turned by
 * `footDelta` (model space, from the bind pose), bending the knee towards
 * `pole`. Needs a fresh FK pass for the hip joint. Writes the knee and the
 * ankle actually reached; returns the knee bend (rad).
 */
export function solveLeg(rig: Rig, leg: LegChain, sole: Vector3, footDelta: Quaternion, pole: Vector3, knee: Vector3, reached: Vector3): number {
  const t = legScratch;
  const ankle = t.ankle.copy(leg.soleOffset).applyQuaternion(footDelta);
  ankle.subVectors(sole, ankle);
  const hipJoint = rig.modelP[leg.thigh] as Vector3;
  solveTwoBone(hipJoint, ankle, leg.lenA, leg.lenB, pole, knee, reached);
  const thighDir = t.thigh.subVectors(knee, hipJoint);
  const shinDir = t.shin.subVectors(reached, knee);
  t.hinge.crossVectors(thighDir, shinDir);
  if (t.hinge.lengthSq() < 1e-12) t.hinge.crossVectors(pole, thighDir);
  t.hinge.normalize();
  rig.setModelRotation(leg.thigh, alignFrames(leg.thighDir, X, thighDir, t.hinge, t.q).multiply(rig.bindQ[leg.thigh] as Quaternion));
  rig.setModelRotation(leg.calf, alignFrames(leg.calfDir, X, shinDir, t.hinge, t.q).multiply(rig.bindQ[leg.calf] as Quaternion));
  rig.setModelRotation(leg.foot, t.q2.copy(footDelta).multiply(rig.bindQ[leg.foot] as Quaternion));
  return jointBend(hipJoint, knee, reached);
}

/** How far a leg's hip joint is beyond reach of its ankle target (m, <= 0 when it reaches). */
export function legExcess(leg: LegChain, hipJoint: Vector3, sole: Vector3, footDelta: Quaternion): number {
  const ankle = legScratch.ankle.copy(leg.soleOffset).applyQuaternion(footDelta);
  ankle.subVectors(sole, ankle);
  return hipJoint.distanceTo(ankle) - (leg.lenA + leg.lenB) * 0.985;
}

const armScratch = { mid: new Vector3(), reached: new Vector3(), upper: new Vector3(), lower: new Vector3(), hinge: new Vector3(), q: new Quaternion() };

/** Solves one arm from its shoulder (needs a fresh FK pass) to `target`, the elbow towards `pole`. Returns the wrist reached. */
export function solveArm(rig: Rig, arm: ArmChain, target: Vector3, pole: Vector3, wrist: Vector3): Vector3 {
  const t = armScratch;
  const shoulder = rig.modelP[arm.upper] as Vector3;
  solveTwoBone(shoulder, target, arm.lenA, arm.lenB, pole, t.mid, wrist);
  const upperDir = t.upper.subVectors(t.mid, shoulder);
  const lowerDir = t.lower.subVectors(wrist, t.mid);
  t.hinge.crossVectors(upperDir, lowerDir);
  if (t.hinge.lengthSq() < 1e-12) t.hinge.crossVectors(upperDir, pole);
  t.hinge.normalize();
  rig.setModelRotation(arm.upper, alignFrames(arm.upperDir, arm.hinge, upperDir, t.hinge, t.q).multiply(rig.bindQ[arm.upper] as Quaternion));
  rig.setModelRotation(arm.lower, alignFrames(arm.lowerDir, arm.hinge, lowerDir, t.hinge, t.q).multiply(rig.bindQ[arm.lower] as Quaternion));
  return wrist;
}

/** Turning acceleration of the travel line (curvature x speed) in g, + to the right of the gear's forward, smoothed. */
export class TurnMeter {
  g = 0;
  private lastPsi = 0;
  private lastVh = 0;

  update(s: RiderState, dt: number, primed: boolean): number {
    const vh = Math.hypot(s.vel.x, s.vel.z);
    const psi = Math.atan2(s.vel.z, s.vel.x);
    let target = 0;
    if (primed && s.mode === 'ground' && vh > 1 && this.lastVh > 1) {
      let dpsi = psi - this.lastPsi;
      if (dpsi > Math.PI) dpsi -= 2 * Math.PI;
      if (dpsi < -Math.PI) dpsi += 2 * Math.PI;
      // Turning right of the travel line is towards the toe edge (or the skis' right) when riding forwards.
      target = Math.max(-2.5, Math.min(2.5, ((vh * dpsi) / dt / 9.81) * s.stance));
    }
    if (!primed) this.g = 0;
    this.g += (target - this.g) * (1 - Math.exp(-MOTION.turnRate * dt));
    this.lastPsi = psi;
    this.lastVh = vh;
    return this.g;
  }
}

/**
 * Knees: a spring-damper on hip height, kicked by landings and pushed by the
 * gear's vertical acceleration over bumps and rolls.
 */
export class KneeSpring {
  value = 0;
  private vel = 0;
  private lastY = 0;
  private lastVy = 0;
  private wasAir = false;

  update(s: RiderState, dt: number, primed: boolean): number {
    const vy = (s.pos.y - this.lastY) / dt;
    const ay = primed && s.mode === 'ground' && !this.wasAir ? (vy - this.lastVy) / dt : 0;
    if (!primed) {
      this.value = 0;
      this.vel = 0;
    }
    if (primed && this.wasAir && s.mode === 'ground') this.vel -= Math.min(MOTION.maxLandKick, s.landImpact * MOTION.landKick);
    const k = MOTION.kneeStiffness;
    const c = 2 * Math.sqrt(k) * MOTION.kneeDamping;
    const force = -k * this.value - c * this.vel - Math.max(-30, Math.min(30, ay)) * MOTION.terrainAbsorb * k;
    this.vel += force * dt;
    this.value = Math.max(MOTION.kneeMin, Math.min(MOTION.kneeMax, this.value + this.vel * dt));
    this.lastVy = vy;
    this.lastY = s.pos.y;
    this.wasAir = s.mode === 'air';
    return this.value;
  }
}

/** A spring per hand, swung by the body's acceleration seen in the body frame. */
export class ArmSprings {
  readonly x: readonly [Vector3, Vector3] = [new Vector3(), new Vector3()];
  private readonly v: readonly [Vector3, Vector3] = [new Vector3(), new Vector3()];
  private readonly lastVel = new Vector3();
  private readonly accel = new Vector3();
  private readonly inv = new Quaternion();

  update(s: RiderState, bodyQ: Quaternion, dt: number, primed: boolean): void {
    if (!primed) this.lastVel.set(s.vel.x, s.vel.y, s.vel.z);
    this.accel.set(s.vel.x - this.lastVel.x, s.vel.y - this.lastVel.y, s.vel.z - this.lastVel.z).divideScalar(dt);
    if (this.accel.length() > 60) this.accel.setLength(60);
    this.lastVel.set(s.vel.x, s.vel.y, s.vel.z);
    const local = this.accel.applyQuaternion(this.inv.copy(bodyQ).invert());
    const ka = MOTION.armStiffness;
    const ca = 2 * Math.sqrt(ka) * MOTION.armDamping;
    for (let k = 0; k < 2; k++) {
      const x = this.x[k] as Vector3;
      const v = this.v[k] as Vector3;
      v.addScaledVector(x, -ka * dt).addScaledVector(v, -ca * dt).addScaledVector(local, -MOTION.armInertia * ka * dt);
      x.addScaledVector(v, dt);
      if (x.length() > MOTION.armMax) x.setLength(MOTION.armMax);
    }
  }
}

const lookScratch = { look: new Vector3(), facing: new Vector3(), q: new Quaternion(), r: new Quaternion(), e: new Euler(0, 0, 0, 'YXZ') };

/**
 * Neck and head: look along the travel line (in a spin this spots the
 * landing), within the neck's range of the chest's facing, which is the
 * skeleton's +z turned by `chestQ`. `pitch` and `extraYaw` come from the pose.
 */
export function aimHead(rig: Rig, neck: number, head: number, s: RiderState, chestQ: Quaternion, pitch: number, extraYaw: number): void {
  const t = lookScratch;
  const look = t.look.set(s.vel.x, 0, s.vel.z);
  if (look.lengthSq() < 0.5 || s.mode === 'crashed') look.set(Math.cos(s.heading), 0, Math.sin(s.heading));
  look.normalize();
  const facing = t.facing.copy(Z).applyQuaternion(chestQ);
  facing.y = 0;
  let yaw = 0;
  if (facing.lengthSq() > 1e-4) {
    facing.normalize();
    // Signed angle about +y from the chest's facing to the look direction.
    yaw = Math.atan2(facing.z * look.x - facing.x * look.z, facing.x * look.x + facing.z * look.z);
  }
  yaw = Math.max(-MOTION.lookMax, Math.min(MOTION.lookMax, yaw)) + extraYaw;
  t.e.set(pitch * MOTION.neckShare, yaw * MOTION.neckShare, 0, 'YXZ');
  t.r.setFromEuler(t.e);
  rig.setDelta(neck, t.q.copy(chestQ).multiply(t.r));
  // setDelta copies, so the scratch quaternions can be reused for the head.
  t.e.set(pitch, yaw, 0, 'YXZ');
  t.r.setFromEuler(t.e);
  rig.setDelta(head, t.q.copy(chestQ).multiply(t.r));
}

const FINGERS = ['index', 'middle', 'ring', 'pinky'] as const;
const FINGER_CURL = [0.95, 1.2, 0.85] as const;

export interface FingerBone {
  readonly index: number;
  readonly axis: Vector3;
  readonly curl: number;
  /** +1 left hand, -1 right. */
  readonly side: 1 | -1;
}

/** Finger and thumb joints with their curl axes, both hands. */
export function fingerBones(rig: Rig): FingerBone[] {
  const out: FingerBone[] = [];
  for (const [s, sign, side] of [
    ['l', -1, 1],
    ['r', 1, -1],
  ] as const) {
    // Fingers point along +-x in the T-pose with the palms down; they curl about -+z.
    const axisModel = new Vector3(0, 0, sign);
    for (const f of FINGERS) {
      for (let k = 1; k <= 3; k++) {
        const idx = rig.index(`${f}_0${k}_${s}`);
        out.push({ index: idx, axis: localAxis(rig, idx, axisModel), curl: FINGER_CURL[k - 1] ?? 1, side });
      }
    }
    for (let k = 2; k <= 3; k++) {
      const idx = rig.index(`thumb_0${k}_${s}`);
      out.push({ index: idx, axis: localAxis(rig, idx, axisModel), curl: 0.45, side });
    }
  }
  return out;
}

export function curlFingers(rig: Rig, bones: readonly FingerBone[], fistLeft: number, fistRight: number = fistLeft): void {
  for (const b of bones) {
    const f = Math.max(0, Math.min(1, b.side === 1 ? fistLeft : fistRight));
    rig.extraLocal[b.index]?.setFromAxisAngle(b.axis, b.curl * f);
  }
}

/** A model-space axis expressed in bone i's bind local frame. */
export function localAxis(rig: Rig, i: number, axisModel: Vector3): Vector3 {
  return axisModel.clone().applyQuaternion((rig.bindQ[i] as Quaternion).clone().invert()).normalize();
}

const basisM = new Float64Array(9);
/** Quaternion of the rotation whose columns are the given orthonormal axes. */
export function basisQuat(x: Vector3, y: Vector3, z: Vector3, out: Quaternion): Quaternion {
  const m = basisM;
  m[0] = x.x;
  m[1] = y.x;
  m[2] = z.x;
  m[3] = x.y;
  m[4] = y.y;
  m[5] = z.y;
  m[6] = x.z;
  m[7] = y.z;
  m[8] = z.z;
  const trace = m[0] + m[4] + m[8];
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    out.set((m[7] - m[5]) * s, (m[2] - m[6]) * s, (m[3] - m[1]) * s, 0.25 / s);
  } else if (m[0] > m[4] && m[0] > m[8]) {
    const s = 2 * Math.sqrt(1 + m[0] - m[4] - m[8]);
    out.set(0.25 * s, (m[1] + m[3]) / s, (m[2] + m[6]) / s, (m[7] - m[5]) / s);
  } else if (m[4] > m[8]) {
    const s = 2 * Math.sqrt(1 + m[4] - m[0] - m[8]);
    out.set((m[1] + m[3]) / s, 0.25 * s, (m[5] + m[7]) / s, (m[2] - m[6]) / s);
  } else {
    const s = 2 * Math.sqrt(1 + m[8] - m[0] - m[4]);
    out.set((m[2] + m[6]) / s, (m[5] + m[7]) / s, 0.25 * s, (m[3] - m[1]) / s);
  }
  return out.normalize();
}

/**
 * Rolls `gearQ` back about `fwd` so it leans no more than `maxRoll` against
 * the body's up axis (both measured across `fwd`).
 */
export function capGearRoll(gearQ: Quaternion, bodyQ: Quaternion, fwd: Vector3, maxRoll: number): void {
  const gn = capScratch.a.set(0, 1, 0).applyQuaternion(gearQ);
  const bu = capScratch.b.set(0, 1, 0).applyQuaternion(bodyQ);
  gn.addScaledVector(fwd, -gn.dot(fwd)).normalize();
  bu.addScaledVector(fwd, -bu.dot(fwd)).normalize();
  const roll = Math.atan2(fwd.dot(capScratch.c.crossVectors(bu, gn)), bu.dot(gn));
  if (Math.abs(roll) > maxRoll) gearQ.premultiply(capScratch.q.setFromAxisAngle(fwd, -(roll - Math.sign(roll) * maxRoll)));
}

const capScratch = { a: new Vector3(), b: new Vector3(), c: new Vector3(), q: new Quaternion() };

/** Where a piece of gear (the board, or one ski) meets the snow, for spray and effects. */
export interface GearContact {
  /** Orientation in model space: x along the gear (nose or tip), y out of the top, z to its right edge. */
  readonly q: Quaternion;
  /** Centre of the base in model space (the rider's physics position is the origin). */
  readonly pos: Vector3;
  /** Half the width at the edge that cuts (m), and how far the edge runs ahead of and behind the centre (m). */
  readonly halfWidth: number;
  readonly front: number;
  readonly back: number;
}

/** What the renderer and effects need from either discipline's animator. */
export interface GearAnimator {
  readonly bodyQ: Quaternion;
  readonly contacts: readonly GearContact[];
  /** Latest sole targets (model space), for tests. */
  readonly soleTargets: readonly Vector3[];
  /** Smoothed knee bend (rad), which caps how far the gear may roll against the body. */
  readonly kneeBend: number;
  update(s: RiderState, smoothedNormal: Vector3, dt: number, ground: GroundSampler, timeToLand: number): void;
  reset(): void;
}

export interface GroundSampler {
  heightAt(x: number, z: number): number;
}
