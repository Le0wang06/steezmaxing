// Procedural snowboard animation on the real skeleton, driven by the physics.
//
// Every frame:
// 1. Pose weights from the physics state (poseWeights.ts), eased over time,
//    blend the pose library (poses.ts) into one pose.
// 2. Layers go on top: lean into the turn, wind-up and spin lead in the chest,
//    a spring-damper in the knees for landings and terrain, springy arms, and a
//    head that looks along the travel line and spots the landing in spins.
// 3. The board frame comes from the heading, the snow under it and the edge
//    angle; the body frame from the heading, gravity and the lean.
// 4. Hips, spine, neck and head are set from the pose; both legs are solved
//    with two-bone IK so the boot soles sit on the bindings; arms reach their
//    targets (or grab points on the board) with two-bone IK; fingers curl.
//
// Model space is the armature's: world axes, origin at the board centre on the
// snow (the physics position). docs/MOVEMENT.md has the numbers.

import { Euler, Quaternion, Vector3 } from 'three';
import type { RiderState } from '../game/physics.ts';
import { alignFrames, solveTwoBone } from './ik.ts';
import { blendPoses, emptyPose, POSE_NAMES, zeroWeights, type BlendedPose, type PoseWeights } from './poses.ts';
import { easeWeights, targetWeights } from './poseWeights.ts';
import type { Rig } from './rig.ts';

/** Where the boots sit on the board. Regular stance: left (lead) foot towards the nose. */
export const STANCE = {
  /** Binding centres at x = +-halfWidth along the board (m). */
  halfWidth: 0.26,
  /** Binding angles from straight across the board, + towards the nose (rad). */
  leadAngle: (15 * Math.PI) / 180,
  rearAngle: (-6 * Math.PI) / 180,
  /** Height of the binding baseplate top (boot sole) above the board's base (m): 13 mm board + 12 mm baseplate. */
  soleHeight: 0.025,
  /** Half the board's waist: on edge, the board pivots about its edge, not its centre. */
  waistHalf: 0.125,
} as const;

export const ANIM = {
  /** Weight easing rate (1/s). */
  blendRate: 11,
  /** Board and body orientation smoothing (1/s). */
  boardRateGround: 18,
  boardRateAir: 10,
  bodyRate: 9,
  /**
   * Bank: from the turn the rider is actually making (the travel line's
   * curvature times speed), not from the edge's grip, which on a traverse only
   * fights gravity. Share of the physical bank shown, its cap (rad), smoothing (1/s).
   */
  leanShare: 0.75,
  leanMax: 0.62,
  turnRate: 6,
  /** Share of the bank given up in a full skid: a sliding board is not carved against. */
  skidUnbank: 0.6,
  /** Largest roll of the board against the body's up axis (rad): ankles and knees allow no more. */
  boardTiltMax: 0.95,
  /** Extra hip shift into the turn per g of turn (m): angulation. */
  angulation: 0.03,
  /** Knee spring (1/s^2) and damping ratio; landing kick per m/s of impact (m/s). */
  kneeStiffness: 140,
  kneeDamping: 0.75,
  landKick: 0.12,
  /** Knee response to the board's vertical acceleration (s^2). */
  terrainAbsorb: 0.012,
  /** Arm spring (1/s^2), damping ratio and response to body acceleration (s^2). */
  armStiffness: 55,
  armDamping: 0.32,
  armInertia: 0.02,
  /** Chest wind-up against the coming spin, and its lead while spinning. */
  windupChest: 0.6,
  windupHips: 0.25,
  spinLead: 0.05,
  /** Head look: largest yaw from the chest (rad) and share taken by the neck. */
  lookMax: 1.35,
  neckShare: 0.4,
  /** Lowest a hand and the pelvis may go relative to the snow (m). */
  handClearance: 0.035,
  pelvisClearance: 0.12,
} as const;

export interface BindingSpec {
  /** Boot sole centre in bind space (bottom of the sole). */
  readonly soleBind: Vector3;
}

export interface GroundSampler {
  heightAt(x: number, z: number): number;
}

interface LegChain {
  readonly thigh: number;
  readonly calf: number;
  readonly foot: number;
  readonly lenA: number;
  readonly lenB: number;
  readonly thighDir: Vector3;
  readonly calfDir: Vector3;
  readonly soleOffset: Vector3;
  readonly bindingX: number;
  readonly angle: number;
}

interface ArmChain {
  readonly upper: number;
  readonly lower: number;
  readonly hand: number;
  readonly lenA: number;
  readonly lenB: number;
  readonly upperDir: Vector3;
  readonly lowerDir: Vector3;
  /** Elbow hinge in bind space: -Y for the left arm, +Y for the right. */
  readonly hinge: Vector3;
  readonly side: 1 | -1;
}

interface Spring3 {
  readonly x: Vector3;
  readonly v: Vector3;
}

const X = new Vector3(1, 0, 0);
const Y = new Vector3(0, 1, 0);
const Z = new Vector3(0, 0, 1);

const FINGERS = ['index', 'middle', 'ring', 'pinky'] as const;
const FINGER_CURL = [0.95, 1.2, 0.85] as const;

export class RiderAnimator {
  readonly weights: PoseWeights = zeroWeights();
  readonly pose: BlendedPose = emptyPose();
  /** Board orientation in model space (x nose, y topsheet normal, z toe edge). */
  readonly boardQ = new Quaternion();
  /** Board centre (base) in model space: lifted so the low edge, not the centre, meets the snow. */
  readonly boardPos = new Vector3();
  /** Body frame orientation in model space. */
  readonly bodyQ = new Quaternion();
  /** Latest solved targets, for tests and debugging (model space). */
  readonly soleTargets = [new Vector3(), new Vector3()];
  readonly anklesReached = [new Vector3(), new Vector3()];

  private readonly rig: Rig;
  private readonly legs: [LegChain, LegChain];
  private readonly arms: [ArmChain, ArmChain];
  private readonly pelvis: number;
  private readonly spine: [number, number, number];
  private readonly neck: number;
  private readonly head: number;
  private readonly fingerBones: Array<{ index: number; axis: Vector3; curl: number }> = [];
  private readonly target = zeroWeights();
  private primed = false;
  private wasAir = false;
  private knee = 0;
  /** Turning acceleration towards the toe side, in g (smoothed). */
  private turnG = 0;
  private lastPsi = 0;
  private lastVh = 0;
  private kneeVel = 0;
  private lastY = 0;
  private lastVy = 0;
  private readonly lastVel = new Vector3();
  private readonly armSpring: [Spring3, Spring3] = [
    { x: new Vector3(), v: new Vector3() },
    { x: new Vector3(), v: new Vector3() },
  ];

  // Scratch.
  private readonly q1 = new Quaternion();
  private readonly q2 = new Quaternion();
  private readonly q3 = new Quaternion();
  private readonly qPelvis = new Quaternion();
  private readonly qChest = new Quaternion();
  private readonly e = new Euler(0, 0, 0, 'YXZ');
  private readonly v1 = new Vector3();
  private readonly v2 = new Vector3();
  private readonly v3 = new Vector3();
  private readonly fwd = new Vector3();
  private readonly up = new Vector3();
  private readonly side = new Vector3();
  private readonly hipP = new Vector3();
  private readonly knees = new Vector3();
  private readonly reached = new Vector3();
  private readonly mid = new Vector3();
  private readonly pole = new Vector3();
  private readonly hinge = new Vector3();
  private readonly boardTarget = new Quaternion();
  private readonly bodyTarget = new Quaternion();
  private readonly accel = new Vector3();

  constructor(rig: Rig, soles: { lead: BindingSpec; rear: BindingSpec }) {
    this.rig = rig;
    const i = (n: string): number => rig.index(n);
    const dir = (a: number, b: number): Vector3 => new Vector3().subVectors(rig.bindP[b] as Vector3, rig.bindP[a] as Vector3);
    const leg = (s: 'l' | 'r', sole: BindingSpec, bindingX: number, angle: number): LegChain => {
      const thigh = i(`thigh_${s}`);
      const calf = i(`calf_${s}`);
      const foot = i(`foot_${s}`);
      const a = dir(thigh, calf);
      const b = dir(calf, foot);
      return {
        thigh,
        calf,
        foot,
        lenA: a.length(),
        lenB: b.length(),
        thighDir: a.normalize(),
        calfDir: b.normalize(),
        soleOffset: sole.soleBind.clone().sub(rig.bindP[foot] as Vector3),
        bindingX,
        angle,
      };
    };
    // Regular stance: the left foot is the lead foot, towards the nose (+x on the board).
    this.legs = [leg('l', soles.lead, STANCE.halfWidth, STANCE.leadAngle), leg('r', soles.rear, -STANCE.halfWidth, STANCE.rearAngle)];
    const arm = (s: 'l' | 'r', side: 1 | -1): ArmChain => {
      const upper = i(`upperarm_${s}`);
      const lower = i(`lowerarm_${s}`);
      const hand = i(`hand_${s}`);
      const a = dir(upper, lower);
      const b = dir(lower, hand);
      return { upper, lower, hand, lenA: a.length(), lenB: b.length(), upperDir: a.normalize(), lowerDir: b.normalize(), hinge: new Vector3(0, -side, 0), side };
    };
    this.arms = [arm('l', 1), arm('r', -1)];
    this.pelvis = i('pelvis');
    this.spine = [i('spine_01'), i('spine_02'), i('spine_03')];
    this.neck = i('neck_01');
    this.head = i('Head');
    for (const [s, sign] of [
      ['l', -1],
      ['r', 1],
    ] as const) {
      // Fingers point along +-x in the T-pose with the palms down; they curl about -+z.
      const axisModel = new Vector3(0, 0, sign);
      for (const f of FINGERS) {
        for (let k = 1; k <= 3; k++) {
          const idx = i(`${f}_0${k}_${s}`);
          this.fingerBones.push({ index: idx, axis: localAxis(rig, idx, axisModel), curl: FINGER_CURL[k - 1] ?? 1 });
        }
      }
      for (let k = 2; k <= 3; k++) {
        const idx = i(`thumb_0${k}_${s}`);
        this.fingerBones.push({ index: idx, axis: localAxis(rig, idx, axisModel), curl: 0.45 });
      }
    }
  }

  /** Snaps smoothing state to the current physics state (after a restart). */
  reset(): void {
    this.primed = false;
  }

  update(s: RiderState, smoothedNormal: Vector3, dt: number, ground: GroundSampler, timeToLand: number): void {
    const step = Math.min(0.1, Math.max(1e-4, dt));
    // 1. Weights and the blended pose.
    targetWeights({ state: s, timeToLand }, this.target);
    if (!this.primed) {
      for (const n of POSE_NAMES) this.weights[n] = this.target[n];
    } else {
      easeWeights(this.weights, this.target, ANIM.blendRate, step);
    }
    const pose = blendPoses(this.weights, this.pose);

    // 2. Frames.
    this.updateTurn(s, step);
    this.computeFrames(s, smoothedNormal, step, pose);

    // 3. Layers.
    this.updateSprings(s, step);
    const lean = s.mode === 'ground' ? Math.max(-1, Math.min(1, this.turnG)) : 0;
    pose.hip[2] += ANIM.angulation * lean;
    pose.hip[1] += this.knee;
    pose.chest[1] += ANIM.windupChest * s.windup - Math.max(-0.6, Math.min(0.6, ANIM.spinLead * s.spinRate));
    pose.hipRot[1] += ANIM.windupHips * s.windup;

    // 4. Skeleton.
    this.rig.clear();
    this.solveBody(s, pose, ground);
    this.solveLegs(pose);
    this.solveArms(s, pose, ground);
    this.curlFingers(pose.fist);
    this.rig.fk();
    this.rig.write();
    this.primed = true;
  }

  private computeFrames(s: RiderState, n: Vector3, dt: number, pose: BlendedPose): void {
    const ch = Math.cos(s.heading);
    const sh = Math.sin(s.heading);
    // Board: nose along the heading in the snow's plane, then rolled onto its edge.
    if (s.mode === 'air') {
      // Nose follows the flight path a little, so the board does not look glued flat.
      const horiz = Math.hypot(s.vel.x, s.vel.z) || 1;
      const pitch = Math.max(-0.35, Math.min(0.35, Math.atan2(s.vel.y, horiz) * 0.35)) * (Math.cos(s.heading) * s.vel.x + Math.sin(s.heading) * s.vel.z >= 0 ? 1 : -1);
      this.fwd.set(ch * Math.cos(pitch), Math.sin(pitch), sh * Math.cos(pitch));
      this.up.copy(Y).addScaledVector(this.fwd, -this.fwd.y).normalize();
    } else {
      const d = ch * n.x + sh * n.z;
      this.fwd.set(ch - n.x * d, -n.y * d, sh - n.z * d).normalize();
      this.up.copy(n).addScaledVector(this.fwd, -this.fwd.dot(n)).normalize();
    }
    this.side.crossVectors(this.fwd, this.up);
    basisQuat(this.fwd, this.up, this.side, this.boardTarget);
    // Hold the uphill edge on a traverse, so the board does not lie flat across the hill.
    let edge = s.mode === 'ground' ? s.edge : 0;
    if (s.mode === 'ground') edge += Math.asin(Math.max(-1, Math.min(1, this.side.y))) * 0.7 * (1 - Math.min(1, Math.abs(s.edge) * 3));
    this.e.set(pose.board[0] + edge, pose.board[2], pose.board[1], 'XYZ');
    this.boardTarget.multiply(this.q1.setFromEuler(this.e));

    // Body: along the board's pitch, upright across it, leaning into the turn.
    const bodyFwd = this.v1.copy(this.fwd);
    if (s.mode !== 'ground') bodyFwd.set(ch, 0, sh);
    const bodyUp = this.v2.copy(Y).addScaledVector(bodyFwd, -bodyFwd.y).normalize();
    const bodySide = this.v3.crossVectors(bodyFwd, bodyUp);
    basisQuat(bodyFwd, bodyUp, bodySide, this.bodyTarget);
    const leanVis = s.mode === 'ground' ? Math.max(-ANIM.leanMax, Math.min(ANIM.leanMax, Math.atan(this.turnG) * ANIM.leanShare)) * (1 - ANIM.skidUnbank * s.skid) : 0;
    this.bodyTarget.multiply(this.q1.setFromAxisAngle(X, leanVis));

    // The board may roll only so far against the body: a steep traverse on a hard
    // edge tips the board, not the rider onto the snow.
    if (s.mode !== 'crashed') {
      const bn = this.v1.set(0, 1, 0).applyQuaternion(this.boardTarget);
      const bu = this.v2.set(0, 1, 0).applyQuaternion(this.bodyTarget);
      bn.addScaledVector(this.fwd, -bn.dot(this.fwd)).normalize();
      bu.addScaledVector(this.fwd, -bu.dot(this.fwd)).normalize();
      const roll = Math.atan2(this.fwd.dot(this.v3.crossVectors(bu, bn)), bu.dot(bn));
      if (Math.abs(roll) > ANIM.boardTiltMax) {
        this.boardTarget.premultiply(this.q1.setFromAxisAngle(this.fwd, -(roll - Math.sign(roll) * ANIM.boardTiltMax)));
      }
    }

    if (!this.primed) {
      this.boardQ.copy(this.boardTarget);
      this.bodyQ.copy(this.bodyTarget);
    } else {
      const br = s.mode === 'air' ? ANIM.boardRateAir : ANIM.boardRateGround;
      this.boardQ.slerp(this.boardTarget, 1 - Math.exp(-br * dt));
      this.bodyQ.slerp(this.bodyTarget, 1 - Math.exp(-ANIM.bodyRate * dt));
    }
    // On edge the board rests on its low edge: lift the centre by the waist times the roll.
    if (s.mode === 'air') this.boardPos.set(0, 0, 0);
    else {
      const across = this.v1.set(0, 0, 1).applyQuaternion(this.boardQ);
      this.boardPos.copy(n).multiplyScalar(STANCE.waistHalf * Math.abs(across.dot(n)));
    }
  }

  /** Curvature of the travel line times speed: the acceleration the rider banks against. */
  private updateTurn(s: RiderState, dt: number): void {
    const vh = Math.hypot(s.vel.x, s.vel.z);
    const psi = Math.atan2(s.vel.z, s.vel.x);
    let target = 0;
    if (this.primed && s.mode === 'ground' && vh > 1 && this.lastVh > 1) {
      let dpsi = psi - this.lastPsi;
      if (dpsi > Math.PI) dpsi -= 2 * Math.PI;
      if (dpsi < -Math.PI) dpsi += 2 * Math.PI;
      // Turning right of the travel line is towards the toe edge when riding forwards.
      target = Math.max(-2.5, Math.min(2.5, ((vh * dpsi) / dt / 9.81) * s.stance));
    }
    if (!this.primed) this.turnG = 0;
    this.turnG += (target - this.turnG) * (1 - Math.exp(-ANIM.turnRate * dt));
    this.lastPsi = psi;
    this.lastVh = vh;
  }

  private updateSprings(s: RiderState, dt: number): void {
    // Knees: a spring-damper on hip height, kicked by landings and pushed by the
    // board's vertical acceleration over bumps and rolls.
    const vy = (s.pos.y - this.lastY) / dt;
    const ay = this.primed && s.mode === 'ground' && !this.wasAir ? (vy - this.lastVy) / dt : 0;
    if (!this.primed) {
      this.knee = 0;
      this.kneeVel = 0;
      this.lastVel.set(s.vel.x, s.vel.y, s.vel.z);
    }
    if (this.primed && this.wasAir && s.mode === 'ground') this.kneeVel -= Math.min(2.2, s.landImpact * ANIM.landKick);
    const k = ANIM.kneeStiffness;
    const c = 2 * Math.sqrt(k) * ANIM.kneeDamping;
    const force = -k * this.knee - c * this.kneeVel - Math.max(-30, Math.min(30, ay)) * ANIM.terrainAbsorb * k;
    this.kneeVel += force * dt;
    this.knee = Math.max(-0.26, Math.min(0.06, this.knee + this.kneeVel * dt));
    this.lastVy = vy;
    this.lastY = s.pos.y;
    this.wasAir = s.mode === 'air';

    // Arms: a spring per hand, swung by the body's acceleration (seen in the body frame).
    this.accel.set(s.vel.x - this.lastVel.x, s.vel.y - this.lastVel.y, s.vel.z - this.lastVel.z).divideScalar(dt);
    if (this.accel.length() > 60) this.accel.setLength(60);
    this.lastVel.set(s.vel.x, s.vel.y, s.vel.z);
    const inv = this.q2.copy(this.bodyQ).invert();
    const localAccel = this.v1.copy(this.accel).applyQuaternion(inv);
    const ka = ANIM.armStiffness;
    const ca = 2 * Math.sqrt(ka) * ANIM.armDamping;
    for (const sp of this.armSpring) {
      sp.v.addScaledVector(sp.x, -ka * dt).addScaledVector(sp.v, -ca * dt).addScaledVector(localAccel, -ANIM.armInertia * ka * dt);
      sp.x.addScaledVector(sp.v, dt);
      if (sp.x.length() > 0.18) sp.x.setLength(0.18);
    }
  }

  private solveBody(s: RiderState, pose: BlendedPose, ground: GroundSampler): void {
    const rig = this.rig;
    // Pelvis position in the body frame, kept above the snow.
    const hip = this.v1.set(pose.hip[0], pose.hip[1], pose.hip[2]).applyQuaternion(this.bodyQ);
    const floor = ground.heightAt(s.pos.x + hip.x, s.pos.z + hip.z) - s.pos.y + ANIM.pelvisClearance;
    if (hip.y < floor) hip.y = floor;
    this.hipP.copy(hip);
    this.e.set(pose.hipRot[0], pose.hipRot[1], -pose.hipRot[2], 'YXZ');
    this.qPelvis.copy(this.bodyQ).multiply(this.q1.setFromEuler(this.e));
    // Legs must reach the bindings: lower the hips until both feet can.
    for (let iter = 0; iter < 3; iter++) {
      let excess = 0;
      for (let k = 0; k < 2; k++) {
        const leg = this.legs[k] as LegChain;
        const sole = this.soleTarget(leg, this.soleTargets[k] as Vector3, this.q3);
        const target = this.knees.copy(leg.soleOffset).applyQuaternion(this.q3);
        target.subVectors(sole, target);
        const hipJoint = this.v2.subVectors(rig.bindP[leg.thigh] as Vector3, rig.bindP[this.pelvis] as Vector3).applyQuaternion(this.qPelvis).add(this.hipP);
        excess = Math.max(excess, hipJoint.distanceTo(target) - (leg.lenA + leg.lenB) * 0.985);
      }
      if (excess <= 0) break;
      this.hipP.addScaledVector(this.up.set(0, 1, 0).applyQuaternion(this.bodyQ), -(excess + 0.004));
    }
    rig.setModelPosition(this.pelvis, this.hipP);
    rig.setDelta(this.pelvis, this.qPelvis);
    const shares = [0.35, 0.7, 1] as const;
    for (let k = 0; k < 3; k++) {
      const f = shares[k] ?? 1;
      this.e.set(pose.chest[0] * f, pose.chest[1] * f, -pose.chest[2] * f, 'YXZ');
      this.q2.copy(this.qPelvis).multiply(this.q1.setFromEuler(this.e));
      rig.setDelta(this.spine[k] as number, this.q2);
    }
    this.qChest.copy(this.q2);

    // Head: look along the travel line (spotting the landing in the air), within the neck's range.
    const look = this.v2.set(s.vel.x, 0, s.vel.z);
    if (look.lengthSq() < 0.5 || s.mode === 'crashed') look.set(Math.cos(s.heading), 0, Math.sin(s.heading));
    look.normalize();
    const chestFacing = this.v3.copy(Z).applyQuaternion(this.qChest);
    chestFacing.y = 0;
    let yaw = 0;
    if (chestFacing.lengthSq() > 1e-4) {
      chestFacing.normalize();
      // Signed angle about +y from the chest's facing to the look direction.
      yaw = Math.atan2(chestFacing.z * look.x - chestFacing.x * look.z, chestFacing.x * look.x + chestFacing.z * look.z);
    }
    yaw = Math.max(-ANIM.lookMax, Math.min(ANIM.lookMax, yaw)) + pose.head[1];
    const pitch = pose.head[0] + (s.mode === 'air' ? 0.15 : 0) - pose.chest[0] * 0.5 - pose.hipRot[0] * 0.6;
    this.e.set(pitch * ANIM.neckShare, yaw * ANIM.neckShare, 0, 'YXZ');
    rig.setDelta(this.neck, this.q2.copy(this.qChest).multiply(this.q1.setFromEuler(this.e)));
    this.e.set(pitch, yaw, 0, 'YXZ');
    rig.setDelta(this.head, this.q2.copy(this.qChest).multiply(this.q1.setFromEuler(this.e)));
  }

  /** Binding point for a leg in model space; also returns the foot rotation in `footDelta`. */
  private soleTarget(leg: LegChain, out: Vector3, footDelta: Quaternion): Vector3 {
    // Toes point across the board towards the toe edge, turned by the binding angle.
    const toe = this.v3.set(Math.sin(leg.angle), 0, Math.cos(leg.angle)).applyQuaternion(this.boardQ);
    const normal = this.side.set(0, 1, 0).applyQuaternion(this.boardQ);
    alignFrames(Z, Y, toe, normal, footDelta);
    out.set(leg.bindingX, STANCE.soleHeight, 0).applyQuaternion(this.boardQ).add(this.boardPos);
    return out;
  }

  private solveLegs(pose: BlendedPose): void {
    const rig = this.rig;
    rig.fk();
    for (let k = 0; k < 2; k++) {
      const leg = this.legs[k] as LegChain;
      const sole = this.soleTarget(leg, this.soleTargets[k] as Vector3, this.q3);
      const footDelta = this.q3;
      // Ankle so that the sole centre lands on the binding.
      const ankle = this.v1.copy(leg.soleOffset).applyQuaternion(footDelta);
      ankle.subVectors(sole, ankle);
      const hipJoint = rig.modelP[leg.thigh] as Vector3;
      // Knees track over the toes and towards the toe edge.
      const toe = this.v2.set(Math.sin(leg.angle), 0, Math.cos(leg.angle)).applyQuaternion(this.boardQ);
      this.pole.copy(Z).applyQuaternion(this.bodyQ).multiplyScalar(pose.knees).add(toe);
      solveTwoBone(hipJoint, ankle, leg.lenA, leg.lenB, this.pole, this.knees, this.reached);
      (this.anklesReached[k] as Vector3).copy(this.reached);
      const thighDir = this.v2.subVectors(this.knees, hipJoint);
      const shinDir = this.mid.subVectors(this.reached, this.knees);
      this.hinge.crossVectors(thighDir, shinDir);
      if (this.hinge.lengthSq() < 1e-12) this.hinge.crossVectors(this.pole, thighDir);
      this.hinge.normalize();
      rig.setModelRotation(leg.thigh, alignFrames(leg.thighDir, X, thighDir, this.hinge, this.q1).multiply(rig.bindQ[leg.thigh] as Quaternion));
      rig.setModelRotation(leg.calf, alignFrames(leg.calfDir, X, shinDir, this.hinge, this.q1).multiply(rig.bindQ[leg.calf] as Quaternion));
      rig.setModelRotation(leg.foot, this.q2.copy(footDelta).multiply(rig.bindQ[leg.foot] as Quaternion));
    }
  }

  private solveArms(s: RiderState, pose: BlendedPose, ground: GroundSampler): void {
    const rig = this.rig;
    rig.fk();
    for (let k = 0; k < 2; k++) {
      const arm = this.arms[k] as ArmChain;
      const lead = k === 0;
      const shoulder = rig.modelP[arm.upper] as Vector3;
      const offset = lead ? pose.lead : pose.rear;
      const target = this.v1.set(offset[0], offset[1], offset[2]).add((this.armSpring[k] as Spring3).x).applyQuaternion(this.qChest).add(shoulder);
      const grab = lead ? pose.leadGrab : pose.rearGrab;
      if (grab > 0) {
        const at = lead ? pose.leadGrabAt : pose.rearGrabAt;
        const onBoard = this.v2.set(at[0], at[1] + 0.07, at[2]).applyQuaternion(this.boardQ).add(this.boardPos);
        target.lerp(onBoard, Math.min(1, grab));
      }
      const floor = ground.heightAt(s.pos.x + target.x, s.pos.z + target.z) - s.pos.y + ANIM.handClearance;
      if (target.y < floor) target.y = floor;
      this.pole.set(pose.elbow[0] * arm.side, pose.elbow[1], pose.elbow[2]).applyQuaternion(this.qChest);
      solveTwoBone(shoulder, target, arm.lenA, arm.lenB, this.pole, this.mid, this.reached);
      const upperDir = this.v2.subVectors(this.mid, shoulder);
      const lowerDir = this.v3.subVectors(this.reached, this.mid);
      this.hinge.crossVectors(upperDir, lowerDir);
      if (this.hinge.lengthSq() < 1e-12) this.hinge.crossVectors(upperDir, this.pole);
      this.hinge.normalize();
      rig.setModelRotation(arm.upper, alignFrames(arm.upperDir, arm.hinge, upperDir, this.hinge, this.q1).multiply(rig.bindQ[arm.upper] as Quaternion));
      rig.setModelRotation(arm.lower, alignFrames(arm.lowerDir, arm.hinge, lowerDir, this.hinge, this.q1).multiply(rig.bindQ[arm.lower] as Quaternion));
    }
  }

  private curlFingers(fist: number): void {
    const f = Math.max(0, Math.min(1, fist));
    for (const b of this.fingerBones) this.rig.extraLocal[b.index]?.setFromAxisAngle(b.axis, b.curl * f);
  }

  /** Whether a weight set sums to one (for tests). */
  static weightSum(w: PoseWeights): number {
    let sum = 0;
    for (const n of POSE_NAMES) sum += w[n];
    return sum;
  }
}

/** A model-space axis expressed in bone i's bind local frame. */
function localAxis(rig: Rig, i: number, axisModel: Vector3): Vector3 {
  return axisModel.clone().applyQuaternion((rig.bindQ[i] as Quaternion).clone().invert()).normalize();
}

const basisM = { m: new Float64Array(9) };
/** Quaternion of the rotation whose columns are the given orthonormal axes. */
function basisQuat(x: Vector3, y: Vector3, z: Vector3, out: Quaternion): Quaternion {
  const m = basisM.m;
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

