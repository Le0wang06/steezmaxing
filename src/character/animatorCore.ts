// Pieces both animators (the snowboarder's in animator.ts, the skier's in
// skiAnimator.ts) use: limb chains and their two-bone IK on the rig, the knee
// and arm springs, the turn meter that drives the bank, the head's look, the
// finger curl, and frame helpers.

import { Euler, Quaternion, Vector3 } from 'three';
import type { RiderState } from '../physics/physics.ts';
import type { DrawnTilt } from './airTilt.ts';
import { alignFrames, solveTwoBone } from './ik.ts';
import type { Rig } from './rig.ts';

export const X = new Vector3(1, 0, 0);
export const Y = new Vector3(0, 1, 0);
export const Z = new Vector3(0, 0, 1);

/** Secondary-motion and look constants shared by both disciplines. docs/MOVEMENT.md lists them. */
export const MOTION = {
  /**
   * Knee spring (1/s^2) and damping ratio; landing kick per m/s of impact
   * (m/s), its cap, and how long after touchdown a blended impact may still
   * top the kick up (s).
   */
  kneeStiffness: 140,
  kneeDamping: 0.75,
  landKick: 0.22,
  maxLandKick: 2.2,
  landWindow: 0.05,
  /** Knee response to the gear's vertical acceleration (s^2), the spring's range (m) and its bump stop's stiffness (x the spring's). */
  terrainAbsorb: 0.012,
  kneeMin: -0.26,
  kneeMax: 0.06,
  kneeStop: 12,
  /** Arm spring (1/s^2), damping ratio, response to the body's velocity change (s^2), the largest change felt in one frame (m/s), and reach (m). */
  armStiffness: 55,
  armDamping: 0.32,
  armInertia: 0.02,
  armKickMax: 2.5,
  armMax: 0.18,
  /** Time constant over which a kick goes into the hands (s). */
  armKickTime: 0.035,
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

/** Centre of a closed fist (where a pole or a board edge runs through it): along the fingers from the wrist joint, and out of the palm (m). */
export const GRIP = { along: 0.075, palm: 0.028 } as const;

/** A fist's grip in the bind pose: its centre, which way a held shaft runs through it, and the fingers' direction. */
export interface GripFrame {
  readonly grip: Vector3;
  readonly shaft: Vector3;
  readonly finger: Vector3;
}

/** The grip frame of one hand in the bind pose (palms down in the T-pose). */
export function gripFrame(rig: Rig, s: 'l' | 'r'): GripFrame {
  const hand = rig.bindP[rig.index(`hand_${s}`)] as Vector3;
  const index = rig.bindP[rig.index(`index_01_${s}`)] as Vector3;
  const middle = rig.bindP[rig.index(`middle_01_${s}`)] as Vector3;
  const pinky = rig.bindP[rig.index(`pinky_01_${s}`)] as Vector3;
  const finger = new Vector3().subVectors(middle, hand).normalize();
  // The shaft leaves the fist on the little-finger side.
  const shaft = new Vector3().subVectors(pinky, index);
  shaft.addScaledVector(finger, -shaft.dot(finger)).normalize();
  const grip = hand.clone().addScaledVector(finger, GRIP.along).addScaledVector(Y, -GRIP.palm);
  return { grip, shaft, finger };
}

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

/**
 * How close to its longest (m) a leg starts to give: the hips come down to
 * keep the knees from snapping straight (soft IK, ik.ts), so a rider rising
 * tall eases into a straight leg and folds out of it without a jolt.
 */
export const LEG_SOFT = 0.05;

const reachScratch = { a: new Vector3(), b: new Vector3(), axis: new Vector3(), q: new Quaternion() };

/**
 * Moves a hand target `from` the fraction `w` of the way to `to`, about the
 * shoulder: its direction from the shoulder turns (the shorter way) and its
 * distance changes evenly. A straight line between two reaches can pass
 * through the shoulder (a hand swung from out front round to the heel edge
 * behind), where an arm's IK folds flat and flips over in a frame; this path
 * keeps the hand at arm's length all the way. Distances count only up to
 * `reach` (the arm's length): a grab still out of reach would otherwise
 * straighten the arm in the first part of the blend and fling the hand. Written
 * into `from`.
 */
export function blendAboutShoulder(from: Vector3, to: Vector3, shoulder: Vector3, w: number, reach = Infinity): Vector3 {
  if (w <= 0) return from;
  if (w >= 1) return from.copy(to);
  const { a, b, axis, q } = reachScratch;
  a.subVectors(from, shoulder);
  b.subVectors(to, shoulder);
  const la = a.length();
  const lb = b.length();
  if (la < 1e-6 || lb < 1e-6) return from.lerp(to, w);
  a.divideScalar(la);
  b.divideScalar(lb);
  const from0 = Math.min(la, reach);
  const to0 = Math.min(lb, reach);
  const angle = Math.acos(Math.max(-1, Math.min(1, a.dot(b))));
  axis.crossVectors(a, b);
  // Straight through: turn about any axis across the reach (downwards first, as an arm drops to swing round).
  if (axis.lengthSq() < 1e-10) axis.set(0, 1, 0).cross(a).normalize();
  if (axis.lengthSq() < 1e-10) axis.set(1, 0, 0);
  axis.normalize();
  a.applyQuaternion(q.setFromAxisAngle(axis, angle * w));
  return from.copy(shoulder).addScaledVector(a, from0 + (to0 - from0) * w);
}

/** Distance from a leg's hip joint to the ankle that puts its sole on `sole` (m). */
export function legDistance(leg: LegChain, hipJoint: Vector3, sole: Vector3, footDelta: Quaternion): number {
  const ankle = legScratch.ankle.copy(leg.soleOffset).applyQuaternion(footDelta);
  ankle.subVectors(sole, ankle);
  return hipJoint.distanceTo(ankle);
}

/**
 * The hip-to-ankle distance a leg is given for an asked distance `d` (m): `d`
 * itself until within LEG_SOFT of the leg's longest, then eased towards the
 * longest without reaching it, so the knee never locks straight with a snap.
 */
export function softLegLength(leg: LegChain, d: number): number {
  const longest = (leg.lenA + leg.lenB) * 0.985;
  const knee = longest - LEG_SOFT;
  return d > knee ? knee + LEG_SOFT * (1 - Math.exp(-(d - knee) / LEG_SOFT)) : d;
}

/**
 * How far a leg's hip joint is beyond its allowed reach of its ankle target
 * (m, <= 0 when it reaches): `want` is that reach, the leg's longest unless
 * given (a soft length from softLegLength, fixed before the hips move).
 */
export function legExcess(leg: LegChain, hipJoint: Vector3, sole: Vector3, footDelta: Quaternion, want = (leg.lenA + leg.lenB) * 0.985): number {
  return legDistance(leg, hipJoint, sole, footDelta) - want;
}

const armScratch = { mid: new Vector3(), reached: new Vector3(), upper: new Vector3(), lower: new Vector3(), hinge: new Vector3(), q: new Quaternion() };

/** How close to full reach (m) an arm starts to ease out instead of following its target straight (soft IK, ik.ts). */
export const ARM_SOFT = 0.1;

/**
 * Solves one arm from its shoulder (needs a fresh FK pass) to `target`, the
 * elbow towards `pole`, softly within `soft` of full reach. Returns the wrist
 * reached.
 */
export function solveArm(rig: Rig, arm: ArmChain, target: Vector3, pole: Vector3, wrist: Vector3, soft = 0): Vector3 {
  const t = armScratch;
  const shoulder = rig.modelP[arm.upper] as Vector3;
  solveTwoBone(shoulder, target, arm.lenA, arm.lenB, pole, t.mid, wrist, soft);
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

/** The springs' fixed integration step (s): the same motion at 30, 60 or 144 frames a second. */
export const SPRING_STEP = 1 / 240;

/** How many fixed steps cover a frame of `dt` seconds. */
export function springSteps(dt: number): number {
  return Math.max(1, Math.ceil(dt / SPRING_STEP - 1e-9));
}

/**
 * Knees: a spring-damper on hip height. A landing kicks it down by the speed
 * the gear hit the snow with (`landImpact`), so a big drop folds the rider deep
 * and a hop barely dips. Between landings the gear's acceleration along the
 * snow's normal pushes it: crouch through a compression, extend over a crest.
 * Past its range a stiff bump stop catches it, so it never stops dead.
 *
 * The state may be a blend of two physics steps, so a touchdown can show up
 * over two frames with a part-blended impact. The kick is topped up to the
 * full impact for a short window after touchdown instead of given once.
 */
export class KneeSpring {
  value = 0;
  private vel = 0;
  private readonly lastVel = new Vector3();
  private wasAir = false;
  private lastSinceLand = 0;
  /** Seconds left in which the landing kick may still grow, and the kick given so far. */
  private landing = 0;
  private kicked = 0;

  /** `extraKick` (m/s) adds to a landing's kick: a landing after a flip folds deeper. */
  update(s: RiderState, normal: Vector3, dt: number, primed: boolean, extraKick = 0): number {
    if (!primed) {
      this.value = 0;
      this.vel = 0;
      this.landing = 0;
      this.lastVel.set(s.vel.x, s.vel.y, s.vel.z);
      this.wasAir = s.mode === 'air';
      this.lastSinceLand = s.sinceLand;
      return this.value;
    }
    const dvx = s.vel.x - this.lastVel.x;
    const dvy = s.vel.y - this.lastVel.y;
    const dvz = s.vel.z - this.lastVel.z;
    this.lastVel.set(s.vel.x, s.vel.y, s.vel.z);
    // A touchdown: the mode turned to ground, or a whole hop fell between two frames.
    const touchdown = s.mode === 'ground' && (this.wasAir || s.sinceLand < this.lastSinceLand - 1e-6);
    if (touchdown && this.landing <= 0) {
      this.landing = MOTION.landWindow;
      this.kicked = 0;
    }
    this.wasAir = s.mode === 'air';
    this.lastSinceLand = s.sinceLand;
    let an = 0;
    if (s.mode === 'ground' && this.landing > 0) {
      const kick = Math.max(0, Math.min(MOTION.maxLandKick, s.landImpact * MOTION.landKick) + extraKick - this.kicked);
      this.vel -= kick;
      this.kicked += kick;
      this.landing -= dt;
    } else if (s.mode === 'ground') {
      an = Math.max(-30, Math.min(30, (dvx * normal.x + dvy * normal.y + dvz * normal.z) / dt));
    } else {
      this.landing = 0;
    }

    const k = MOTION.kneeStiffness;
    const c = 2 * Math.sqrt(k) * MOTION.kneeDamping;
    const push = -an * MOTION.terrainAbsorb * k;
    const n = springSteps(dt);
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      const over = this.value < MOTION.kneeMin ? this.value - MOTION.kneeMin : this.value > MOTION.kneeMax ? this.value - MOTION.kneeMax : 0;
      const stop = over === 0 ? 0 : -MOTION.kneeStop * k * over - 2 * c * this.vel;
      this.vel += h * (-k * this.value - c * this.vel + push + stop);
      this.value += h * this.vel;
    }
    return this.value;
  }
}

/**
 * A spring per hand, swung by what the body does: a change in the body's
 * velocity (a landing, an edge change, gravity in the air) kicks each hand the
 * other way in the body frame, then it settles back. The kick is the velocity
 * change itself, capped per frame, so the swing is the same at any frame rate.
 */
export class ArmSprings {
  readonly x: readonly [Vector3, Vector3] = [new Vector3(), new Vector3()];
  private readonly v: readonly [Vector3, Vector3] = [new Vector3(), new Vector3()];
  private readonly lastVel = new Vector3();
  private readonly kick = new Vector3();
  private readonly inv = new Quaternion();
  /** Velocity change still to be fed into the hands, and this step's share of it. */
  private readonly pending = new Vector3();
  private readonly push = new Vector3();

  update(s: RiderState, bodyQ: Quaternion, dt: number, primed: boolean): void {
    if (!primed) {
      this.lastVel.set(s.vel.x, s.vel.y, s.vel.z);
      for (const x of this.x) x.set(0, 0, 0);
      for (const v of this.v) v.set(0, 0, 0);
    }
    this.kick.set(s.vel.x - this.lastVel.x, s.vel.y - this.lastVel.y, s.vel.z - this.lastVel.z).clampLength(0, MOTION.armKickMax);
    this.lastVel.set(s.vel.x, s.vel.y, s.vel.z);
    const local = this.kick.applyQuaternion(this.inv.copy(bodyQ).invert());
    // The kick goes in as a push over armKickTime rather than all in one frame: a landing jolts the
    // hands, but their speed then builds over a few hundredths of a second instead of jumping.
    if (!primed) this.pending.set(0, 0, 0);
    this.pending.add(local);
    const ka = MOTION.armStiffness;
    const ca = 2 * Math.sqrt(ka) * MOTION.armDamping;
    const n = springSteps(dt);
    const h = dt / n;
    const take = 1 - Math.exp(-h / MOTION.armKickTime);
    for (let i = 0; i < n; i++) {
      this.push.copy(this.pending).multiplyScalar(take);
      this.pending.sub(this.push);
      for (let k = 0; k < 2; k++) (this.v[k] as Vector3).addScaledVector(this.push, -MOTION.armInertia * ka);
      this.integrate(ka, ca, h);
    }
  }

  /** One fixed step of both hands' springs. */
  private integrate(ka: number, ca: number, h: number): void {
    for (let k = 0; k < 2; k++) {
      const x = this.x[k] as Vector3;
      const v = this.v[k] as Vector3;
      v.addScaledVector(x, -ka * h).addScaledVector(v, -ca * h);
      x.addScaledVector(v, h);
      const len = x.length();
      if (len > MOTION.armMax) {
        x.multiplyScalar(MOTION.armMax / len);
        // At full reach the hand stops moving further out, so it does not stick there.
        const out = v.dot(x) / (MOTION.armMax * MOTION.armMax);
        if (out > 0) v.addScaledVector(x, -out);
      }
    }
  }
}

const lookScratch = { look: new Vector3(), facing: new Vector3(), q: new Quaternion(), r: new Quaternion(), e: new Euler(0, 0, 0, 'YXZ') };

/**
 * Neck and head: look along the travel line (in a spin this spots the
 * landing), within the neck's range of the chest's facing, which is the
 * skeleton's +z turned by `chestQ`. `pitch` and `extraYaw` come from the pose.
 * `aim`, when given, blends the yaw (from the chest's facing) and the pitch
 * towards its own by its weight: a head leading a spin or spotting a landing.
 */
export function aimHead(
  rig: Rig,
  neck: number,
  head: number,
  s: RiderState,
  chestQ: Quaternion,
  pitch: number,
  extraYaw: number,
  aim?: { readonly yaw: number; readonly pitch: number; readonly weight: number },
): void {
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
  yaw = Math.max(-MOTION.lookMax, Math.min(MOTION.lookMax, yaw));
  if (aim && aim.weight > 0) {
    yaw += (aim.yaw - yaw) * aim.weight;
    pitch += (aim.pitch - pitch) * aim.weight;
  }
  yaw += extraYaw;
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
/**
 * A relaxed hand is never flat, and an insulated glove holds its fingers in a loose curl: each joint keeps
 * this bend (radians), so an open glove reads as a gloved hand, not a mannequin's splayed one.
 */
const FINGER_REST = [0.38, 0.5, 0.32] as const;

export interface FingerBone {
  readonly index: number;
  readonly axis: Vector3;
  /** Bend at a fist, radians. */
  readonly curl: number;
  /** Bend of the relaxed open hand, radians. */
  readonly rest: number;
  /** +1 left hand, -1 right. */
  readonly side: 1 | -1;
  /** How much faster than the fist value this bone closes (1 for fingers, THUMB_LEAD for the thumb). */
  readonly lead: number;
  /**
   * Thumb base only: its turns in the bone's bind frame when relaxed and at a
   * full fist; the bone slerps between them as the hand closes (`axis`, `curl`
   * and `rest` are unused).
   */
  readonly turn?: { readonly relaxed: Quaternion; readonly fist: Quaternion };
}

/**
 * The thumb. The base body's bind pose has it splayed out of the palm, and its
 * root sits 8 cm behind the knuckles, so a thumb that swings under the palm
 * ends up below the fingers instead of across them. Each end of its motion is
 * a direction for the whole thumb in the hand's frame (along the fingers,
 * towards the little finger, out of the palm): relaxed, it lies along the side
 * of the index finger at the palm; at a fist it runs forward just in front of
 * the curled fingers and its two outer joints wrap across their middle
 * phalanges, so a glove closes round a pole or a board edge with the thumb
 * over the fingers. It closes faster than the fingers curl (`THUMB_LEAD`), so
 * even a loose grip reads as a closed hand.
 */
const THUMB_RELAXED = { along: 1, across: -0.15, palm: -0.04 } as const;
const THUMB_FIST = { along: 1, across: 0.15, palm: 0.85 } as const;
const THUMB_CURL = [
  { rest: 0.45, fist: 0.5 },
  { rest: 0.6, fist: 0.75 },
] as const;
/** How much faster the thumb closes than the fingers: it is fully closed at a fist of 1 / THUMB_LEAD. */
const THUMB_LEAD = 1.3;
const PALM = new Vector3(0, -1, 0);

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
        out.push({ index: idx, axis: localAxis(rig, idx, axisModel), curl: FINGER_CURL[k - 1] ?? 1, rest: FINGER_REST[k - 1] ?? 0, side, lead: 1 });
      }
    }
    // The thumb's outer joints bend towards the little finger, across the knuckles; its base
    // turns the bind thumb (root to tip) onto THUMB_RELAXED or THUMB_FIST in the hand's frame.
    const towardPinky = bonePos(rig, `pinky_01_${s}`).sub(bonePos(rig, `index_01_${s}`)).normalize();
    const base = rig.index(`thumb_01_${s}`);
    const along = bonePos(rig, `middle_01_${s}`).sub(bonePos(rig, `hand_${s}`)).normalize();
    const across = towardPinky.clone().addScaledVector(along, -towardPinky.dot(along)).normalize();
    const outOfPalm = along.clone().cross(across).normalize();
    if (outOfPalm.dot(PALM) < 0) outOfPalm.negate();
    const toLocal = (rig.bindQ[base] as Quaternion).clone().invert();
    const bindDir = bonePos(rig, `thumb_04_leaf_${s}`)
      .sub(rig.bindP[base] as Vector3)
      .normalize()
      .applyQuaternion(toLocal);
    const turnTo = (d: { readonly along: number; readonly across: number; readonly palm: number }): Quaternion =>
      new Quaternion().setFromUnitVectors(
        bindDir,
        along.clone().multiplyScalar(d.along).addScaledVector(across, d.across).addScaledVector(outOfPalm, d.palm).normalize().applyQuaternion(toLocal),
      );
    const turn = { relaxed: turnTo(THUMB_RELAXED), fist: turnTo(THUMB_FIST) };
    out.push({ index: base, axis: new Vector3(1, 0, 0), curl: 0, rest: 0, side, lead: THUMB_LEAD, turn });
    for (let k = 2; k <= 3; k++) {
      const idx = rig.index(`thumb_0${k}_${s}`);
      const dir = bonePos(rig, k === 3 ? `thumb_04_leaf_${s}` : `thumb_0${k + 1}_${s}`).sub(rig.bindP[idx] as Vector3).normalize();
      const bend = THUMB_CURL[k - 2] ?? THUMB_CURL[0];
      out.push({ index: idx, axis: localAxis(rig, idx, dir.cross(towardPinky).normalize()), curl: bend.fist, rest: bend.rest, side, lead: THUMB_LEAD });
    }
  }
  return out;
}

/** A copy of a bone's bind position in model space. */
function bonePos(rig: Rig, name: string): Vector3 {
  return (rig.bindP[rig.index(name)] as Vector3).clone();
}

export function curlFingers(rig: Rig, bones: readonly FingerBone[], fistLeft: number, fistRight: number = fistLeft): void {
  for (const b of bones) {
    const f = Math.max(0, Math.min(1, (b.side === 1 ? fistLeft : fistRight) * b.lead));
    const q = rig.extraLocal[b.index];
    if (!q) continue;
    if (b.turn) q.slerpQuaternions(b.turn.relaxed, b.turn.fist, f);
    else q.setFromAxisAngle(b.axis, b.rest + (b.curl - b.rest) * f);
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
  /**
   * The drawn tilt in the air (airTilt.ts), set by the rider model before each
   * update: the animator poses in the heading frame and uses it only to keep
   * hands, hips and pole tips above the snow as drawn and to spot the landing.
   */
  readonly tilt: DrawnTilt;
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
