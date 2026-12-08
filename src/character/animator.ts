// Procedural snowboard animation on the real skeleton, driven by the physics.
//
// Every frame:
// 1. Pose weights from the physics state (poseWeights.ts), eased over time,
//    blend the pose library (poses.ts) into one pose.
// 2. Layers go on top: lean into the turn, wind-up and spin lead in the chest,
//    a spring-damper in the knees for landings and terrain, springy arms, and a
//    head that looks along the travel line and spots the landing in spins.
// 3. The board frame comes from the heading, the snow under it and the edge
//    angle; the body frame from the heading, gravity and the lean. The board
//    may roll against the body only as far as the knees are bent.
// 4. Hips, spine, neck and head are set from the pose; both legs are solved
//    with two-bone IK so the boot soles sit on the bindings; arms reach their
//    targets (or grab points on the board) with two-bone IK; fingers curl.
//
// Model space is the armature's: world axes, origin at the board centre on the
// snow (the physics position). docs/MOVEMENT.md has the numbers. The skier's
// animator (skiAnimator.ts) shares the pieces in animatorCore.ts.

import { Euler, Quaternion, Vector3 } from 'three';
import type { RiderState } from '../physics/physics.ts';
import {
  aimHead,
  ArmSprings,
  armChain,
  basisQuat,
  capGearRoll,
  curlFingers,
  fingerBones,
  gearTiltMax,
  KneeSpring,
  legChain,
  legExcess,
  MOTION,
  solveArm,
  solveLeg,
  TurnMeter,
  X,
  Y,
  Z,
  type ArmChain,
  type FingerBone,
  type GearAnimator,
  type GearContact,
  type GroundSampler,
  type LegChain,
} from './animatorCore.ts';
import { alignFrames } from './ik.ts';
import { blendPoses, emptyPose, POSE_NAMES, zeroWeights, type BlendedPose, type PoseWeights } from './poses.ts';
import { easeWeights, targetWeights } from './poseWeights.ts';
import type { Rig } from './rig.ts';

export type { GroundSampler } from './animatorCore.ts';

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
   * fights gravity. Share of the physical bank shown, its cap (rad).
   */
  leanShare: 0.75,
  leanMax: 0.5,
  /** Share of the bank given up in a full skid: a sliding board is not carved against. */
  skidUnbank: 0.6,
  /** Extra hip shift into the turn per g of turn (m): angulation. */
  angulation: 0.03,
  /** Chest wind-up against the coming spin, and its lead while spinning. */
  windupChest: 0.6,
  windupHips: 0.25,
  spinLead: 0.05,
  /** Lowest a hand and the pelvis may go relative to the snow (m). */
  handClearance: 0.035,
  pelvisClearance: 0.12,
} as const;

export interface BindingSpec {
  /** Boot sole centre in bind space (bottom of the sole). */
  readonly soleBind: Vector3;
}

interface BoardLeg extends LegChain {
  readonly bindingX: number;
  readonly angle: number;
}

export class RiderAnimator implements GearAnimator {
  readonly weights: PoseWeights = zeroWeights();
  readonly pose: BlendedPose = emptyPose();
  /** Board orientation in model space (x nose, y topsheet normal, z toe edge). */
  readonly boardQ = new Quaternion();
  /** Board centre (base) in model space: lifted so the low edge, not the centre, meets the snow. */
  readonly boardPos = new Vector3();
  /** Body frame orientation in model space. */
  readonly bodyQ = new Quaternion();
  readonly contacts: readonly GearContact[];
  /** Latest solved targets, for tests and debugging (model space). */
  readonly soleTargets = [new Vector3(), new Vector3()];
  readonly anklesReached = [new Vector3(), new Vector3()];
  kneeBend = 1.2;

  private readonly rig: Rig;
  private readonly legs: [BoardLeg, BoardLeg];
  private readonly arms: [ArmChain, ArmChain];
  private readonly pelvis: number;
  private readonly spine: [number, number, number];
  private readonly neck: number;
  private readonly head: number;
  private readonly fingers: FingerBone[];
  private readonly target = zeroWeights();
  private readonly turn = new TurnMeter();
  private readonly knee = new KneeSpring();
  private readonly armSpring = new ArmSprings();
  private primed = false;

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
  private readonly wrist = new Vector3();
  private readonly pole = new Vector3();
  private readonly boardTarget = new Quaternion();
  private readonly bodyTarget = new Quaternion();

  constructor(rig: Rig, soles: { lead: BindingSpec; rear: BindingSpec }) {
    this.rig = rig;
    // Regular stance: the left foot is the lead foot, towards the nose (+x on the board).
    this.legs = [
      { ...legChain(rig, 'l', soles.lead.soleBind), bindingX: STANCE.halfWidth, angle: STANCE.leadAngle },
      { ...legChain(rig, 'r', soles.rear.soleBind), bindingX: -STANCE.halfWidth, angle: STANCE.rearAngle },
    ];
    this.arms = [armChain(rig, 'l'), armChain(rig, 'r')];
    this.pelvis = rig.index('pelvis');
    this.spine = [rig.index('spine_01'), rig.index('spine_02'), rig.index('spine_03')];
    this.neck = rig.index('neck_01');
    this.head = rig.index('Head');
    this.fingers = fingerBones(rig);
    this.contacts = [{ q: this.boardQ, pos: this.boardPos, halfWidth: STANCE.waistHalf, front: 0.72, back: 0.39 }];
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
    const turnG = this.turn.update(s, step, this.primed);
    this.computeFrames(s, smoothedNormal, step, pose, turnG);

    // 3. Layers.
    this.armSpring.update(s, this.bodyQ, step, this.primed);
    const knee = this.knee.update(s, step, this.primed);
    const lean = s.mode === 'ground' ? Math.max(-1, Math.min(1, turnG)) : 0;
    pose.hip[2] += ANIM.angulation * lean;
    pose.hip[1] += knee;
    pose.chest[1] += ANIM.windupChest * s.windup - Math.max(-0.6, Math.min(0.6, ANIM.spinLead * s.spinRate));
    pose.hipRot[1] += ANIM.windupHips * s.windup;

    // 4. Skeleton.
    this.rig.clear();
    this.solveBody(s, pose, ground);
    const bend = this.solveLegs(pose);
    this.kneeBend = this.primed ? this.kneeBend + (bend - this.kneeBend) * (1 - Math.exp(-MOTION.bendRate * step)) : bend;
    this.solveArms(s, pose, ground);
    curlFingers(this.rig, this.fingers, pose.fist);
    this.rig.fk();
    this.rig.write();
    this.primed = true;
  }

  private computeFrames(s: RiderState, n: Vector3, dt: number, pose: BlendedPose, turnG: number): void {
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
    const leanVis = s.mode === 'ground' ? Math.max(-ANIM.leanMax, Math.min(ANIM.leanMax, Math.atan(turnG) * ANIM.leanShare)) * (1 - ANIM.skidUnbank * s.skid) : 0;
    this.bodyTarget.multiply(this.q1.setFromAxisAngle(X, leanVis));

    // The board may roll against the body only as far as the knees allow: a
    // straight leg barely tips it, a deep crouch swings it far (a hard carve,
    // a tweaked grab). So a hard edge on a steep traverse never stands the
    // bindings up on their side.
    if (s.mode !== 'crashed') capGearRoll(this.boardTarget, this.bodyTarget, this.fwd, gearTiltMax(this.kneeBend));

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
        const leg = this.legs[k] as BoardLeg;
        const sole = this.soleTarget(leg, this.soleTargets[k] as Vector3, this.q3);
        const hipJoint = this.v2.subVectors(rig.bindP[leg.thigh] as Vector3, rig.bindP[this.pelvis] as Vector3).applyQuaternion(this.qPelvis).add(this.hipP);
        excess = Math.max(excess, legExcess(leg, hipJoint, sole, this.q3));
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
    const pitch = pose.head[0] + (s.mode === 'air' ? 0.15 : 0) - pose.chest[0] * 0.5 - pose.hipRot[0] * 0.6;
    aimHead(rig, this.neck, this.head, s, this.qChest, pitch, pose.head[1]);
  }

  /** Binding point for a leg in model space; also returns the foot rotation in `footDelta`. */
  private soleTarget(leg: BoardLeg, out: Vector3, footDelta: Quaternion): Vector3 {
    // Toes point across the board towards the toe edge, turned by the binding angle.
    const toe = this.v3.set(Math.sin(leg.angle), 0, Math.cos(leg.angle)).applyQuaternion(this.boardQ);
    const normal = this.side.set(0, 1, 0).applyQuaternion(this.boardQ);
    alignFrames(Z, Y, toe, normal, footDelta);
    out.set(leg.bindingX, STANCE.soleHeight, 0).applyQuaternion(this.boardQ).add(this.boardPos);
    return out;
  }

  /** Solves both legs; returns their mean knee bend (rad). */
  private solveLegs(pose: BlendedPose): number {
    this.rig.fk();
    let bend = 0;
    for (let k = 0; k < 2; k++) {
      const leg = this.legs[k] as BoardLeg;
      const sole = this.soleTarget(leg, this.soleTargets[k] as Vector3, this.q3);
      // Knees track over the toes and towards the toe edge.
      const toe = this.v2.set(Math.sin(leg.angle), 0, Math.cos(leg.angle)).applyQuaternion(this.boardQ);
      this.pole.copy(Z).applyQuaternion(this.bodyQ).multiplyScalar(pose.knees).add(toe);
      bend += solveLeg(this.rig, leg, sole, this.q3, this.pole, this.knees, this.anklesReached[k] as Vector3) / 2;
    }
    return bend;
  }

  private solveArms(s: RiderState, pose: BlendedPose, ground: GroundSampler): void {
    const rig = this.rig;
    rig.fk();
    for (let k = 0; k < 2; k++) {
      const arm = this.arms[k] as ArmChain;
      const lead = k === 0;
      const shoulder = rig.modelP[arm.upper] as Vector3;
      const offset = lead ? pose.lead : pose.rear;
      const target = this.v1.set(offset[0], offset[1], offset[2]).add(this.armSpring.x[k] as Vector3).applyQuaternion(this.qChest).add(shoulder);
      const grab = lead ? pose.leadGrab : pose.rearGrab;
      if (grab > 0) {
        const at = lead ? pose.leadGrabAt : pose.rearGrabAt;
        const onBoard = this.v2.set(at[0], at[1] + 0.07, at[2]).applyQuaternion(this.boardQ).add(this.boardPos);
        target.lerp(onBoard, Math.min(1, grab));
      }
      const floor = ground.heightAt(s.pos.x + target.x, s.pos.z + target.z) - s.pos.y + ANIM.handClearance;
      if (target.y < floor) target.y = floor;
      this.pole.set(pose.elbow[0] * arm.side, pose.elbow[1], pose.elbow[2]).applyQuaternion(this.qChest);
      solveArm(rig, arm, target, this.pole, this.wrist);
    }
  }

  /** Whether a weight set sums to one (for tests). */
  static weightSum(w: PoseWeights): number {
    let sum = 0;
    for (const n of POSE_NAMES) sum += w[n];
    return sum;
  }
}
