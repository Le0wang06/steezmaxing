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
  gripFrame,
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
  type GripFrame,
  type GroundSampler,
  type LegChain,
} from './animatorCore.ts';
import { DrawnTilt, keepAbove } from './airTilt.ts';
import { BOARD, edgeHalfWidth } from './board.ts';
import { alignFrames } from './ik.ts';
import { blendPoses, emptyPose, POSE_NAMES, zeroWeights, type BlendedPose, type PoseWeights } from './poses.ts';
import { easeWeights, targetWeights } from './poseWeights.ts';
import type { Rig } from './rig.ts';
import { TRICK, TrickMotion } from './trickMotion.ts';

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
  /** Chest pitch towards the toes per metre the knees absorb (rad/m): the chest folds over a landing. */
  absorbChest: 1.2,
  /**
   * Reaching a grab: the knees pull the board up towards the hand by up to
   * grabLiftMax (m), never folding a leg shorter than grabLegMin of its
   * length; then the spine bends towards it by up to grabSpineMax (rad).
   */
  grabSpineMax: 0.9,
  grabLiftMax: 0.35,
  grabLegMin: 0.34,
  /** Share of a grab's extra spine bend the head takes back (it keeps looking ahead). */
  grabHeadLift: 0.7,
  /**
   * Tricks (trickMotion.ts): chest pitch per unit of somersault lead and roll per
   * unit of cartwheel lead (rad); how far the hands reach into a flip (m) and
   * sweep round into a spin (rad at a full spin); a cork's chest roll (the
   * leading shoulder drops) and fold (rad).
   */
  flipChest: 0.3,
  flipRoll: 0.32,
  flipReach: 0.12,
  spinSweep: 0.55,
  corkRoll: 0.42,
  corkFold: 0.18,
} as const;

const SPINE_SHARES = [0.35, 0.7, 1] as const;

/**
 * How far a sole can move along the unit vector `dir` before its distance to
 * the hip (`d`, sole minus hip, at no lift) leaves [minLen, maxLen]: the first
 * root of |d + t dir|^2 = len^2. Infinite when it never leaves.
 */
export function liftRoom(d: Vector3, dir: Vector3, minLen: number, maxLen: number): number {
  const a = d.dot(dir);
  const c = d.lengthSq();
  let room = Infinity;
  // Folding: the distance only shrinks while moving against d, down to the line's closest point.
  if (a < 0) {
    if (c <= minLen * minLen) return 0;
    const disc = a * a - (c - minLen * minLen);
    if (disc > 0) room = -a - Math.sqrt(disc);
  }
  // Stretching: a sole already at full length cannot move further out; otherwise it reaches it at the positive root.
  if (c >= maxLen * maxLen) return a >= 0 ? 0 : room;
  return Math.min(room, -a + Math.sqrt(a * a - (c - maxLen * maxLen)));
}

const PALM = new Vector3(0, -1, 0);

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
  readonly tilt = new DrawnTilt();
  readonly trick = new TrickMotion('snowboard');

  private readonly rig: Rig;
  private readonly legs: [BoardLeg, BoardLeg];
  private readonly arms: [ArmChain, ArmChain];
  private readonly pelvis: number;
  private readonly spine: [number, number, number];
  private readonly neck: number;
  private readonly head: number;
  private readonly fingers: FingerBone[];
  private readonly grips: readonly [GripFrame, GripFrame];
  private readonly target = zeroWeights();
  private readonly turn = new TurnMeter();
  private readonly knee = new KneeSpring();
  private readonly armSpring = new ArmSprings();
  private primed = false;

  // Scratch.
  private readonly q1 = new Quaternion();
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
  private readonly edgeOut = new Vector3();
  private readonly q4 = new Quaternion();
  private readonly qa = new Quaternion();
  private readonly r1 = new Vector3();
  private readonly r2 = new Vector3();
  private readonly r3 = new Vector3();
  private readonly spineQ = [new Quaternion(), new Quaternion(), new Quaternion()] as const;
  private readonly boardTarget = new Quaternion();
  private readonly bodyTarget = new Quaternion();
  private readonly look = { yaw: 0, pitch: 0, weight: 0 };
  private step = 1 / 60;
  private timeToLand = 3;
  private bodyRoll = 0;
  private lastHeading = 0;
  private readonly rollAxis = new Vector3();
  private readonly carry = new Quaternion();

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
    this.grips = [gripFrame(rig, 'l'), gripFrame(rig, 'r')];
    this.contacts = [{ q: this.boardQ, pos: this.boardPos, halfWidth: STANCE.waistHalf, front: 0.72, back: 0.39 }];
  }

  /** Snaps smoothing state to the current physics state (after a restart). */
  reset(): void {
    this.primed = false;
    this.trick.reset();
  }

  update(s: RiderState, smoothedNormal: Vector3, dt: number, ground: GroundSampler, timeToLand: number): void {
    const step = Math.min(0.1, Math.max(1e-4, dt));
    this.step = step;
    this.timeToLand = timeToLand;
    this.trick.update(s, timeToLand, step, this.primed);
    // 1. Weights and the blended pose.
    targetWeights({ state: s, timeToLand, stomp: this.trick.stomp(s) }, this.target);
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
    const knee = this.knee.update(s, smoothedNormal, step, this.primed, TRICK.stompKick * this.trick.flipLand);
    const lean = s.mode === 'ground' ? Math.max(-1, Math.min(1, turnG)) : 0;
    pose.hip[2] += ANIM.angulation * lean;
    pose.hip[1] += knee;
    pose.chest[0] -= ANIM.absorbChest * Math.min(0, knee);
    pose.chest[1] += ANIM.windupChest * s.windup - Math.max(-0.6, Math.min(0.6, ANIM.spinLead * s.spinRate));
    pose.hipRot[1] += ANIM.windupHips * s.windup;
    // Flips and corks: the chest leads the rotation (a forward somersault folds it towards the toes,
    // a cartwheel tips the head towards the nose or tail), and in a cork the leading shoulder, the
    // one the chest turns towards, drops: the rear one for a positive spin.
    const t = this.trick;
    pose.chest[0] += ANIM.flipChest * t.somLead + ANIM.corkFold * t.cork;
    // The roll is about the body's facing (not the folded chest's), so it drops a shoulder even in a tuck;
    // a turn of -r about the facing tips the head by r towards the nose.
    this.bodyRoll = -(ANIM.flipRoll * t.cartLead - ANIM.corkRoll * t.cork * Math.sign(t.spin));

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

    // In the air the smoothing runs in the heading's frame: the board and body turn with the spin
    // exactly, and only ease into the pose. (Eased in world space they trailed a full spin by about a
    // radian, and by more at lower frame rates.)
    if (this.primed && s.mode === 'air') {
      this.carry.setFromAxisAngle(Y, -(s.heading - this.lastHeading));
      this.boardQ.premultiply(this.carry);
      this.bodyQ.premultiply(this.carry);
    }
    this.lastHeading = s.heading;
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
    keepAbove(this.tilt, hip, s.pos, (x, z) => ground.heightAt(x, z), ANIM.pelvisClearance, this.r1);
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
    this.rollAxis.copy(Z).applyQuaternion(this.bodyQ);
    for (let k = 0; k < 3; k++) {
      const f = SPINE_SHARES[k] ?? 1;
      this.e.set(pose.chest[0] * f, pose.chest[1] * f, -pose.chest[2] * f, 'YXZ');
      const q = (this.spineQ[k] as Quaternion).copy(this.qPelvis).multiply(this.q1.setFromEuler(this.e));
      if (this.bodyRoll !== 0) q.premultiply(this.q1.setFromAxisAngle(this.rollAxis, this.bodyRoll * f));
      rig.setDelta(this.spine[k] as number, q);
    }
    this.qChest.copy(this.spineQ[2]);
    const reachK = pose.leadGrab >= pose.rearGrab ? 0 : 1;
    const reachW = Math.min(1, Math.max(pose.leadGrab, pose.rearGrab));
    // The head lifts against most of a grab's extra bend, to keep spotting the landing.
    const bent = reachW > 0 ? this.reachForGrab(reachK, reachK === 0 ? pose.leadGrabAt : pose.rearGrabAt, reachW) : 0;
    const pitch = pose.head[0] + (s.mode === 'air' ? 0.15 : 0) - pose.chest[0] * 0.5 - pose.hipRot[0] * 0.6 - ANIM.grabHeadLift * bent;
    if (s.mode === 'air') {
      rig.fk();
      this.trick.aimSpot(s, this.tilt, rig.modelP[this.head] as Vector3, this.qChest, this.timeToLand, this.step, this.primed);
    }
    aimHead(rig, this.neck, this.head, s, this.qChest, pitch, pose.head[1], this.trick.look(pitch, this.look));
  }

  /**
   * A grab the arm cannot reach from where the pose put the shoulder. First the
   * knees pull the board up towards the hand, as far as the legs can fold (the
   * knees come up to the chest); then the spine bends only as far as the hand
   * still needs, so the back stays fairly upright and the head up. Both scale
   * with the grab's weight, so they ease in and out with it. Returns the bend.
   */
  private reachForGrab(k: number, at: readonly [number, number], weight: number): number {
    const rig = this.rig;
    const arm = this.arms[k] as ArmChain;
    const reach = (arm.lenA + arm.lenB) * 0.97;
    rig.fk();
    const shoulder = rig.modelP[arm.upper] as Vector3;
    let target = this.grabWrist(k, at, this.q4);
    let miss = shoulder.distanceTo(target) - reach;
    if (miss <= 0) return 0;
    // 1. Lift the board straight at the shoulder until a leg would fold past grabLegMin or stretch
    //    straight: each sole moves with the board, so its distance to the hip is a quadratic in the lift.
    const dir = this.r1.subVectors(shoulder, target).normalize();
    let room: number = ANIM.grabLiftMax;
    for (const leg of this.legs) {
      const hipJoint = this.r2.subVectors(rig.bindP[leg.thigh] as Vector3, rig.bindP[this.pelvis] as Vector3).applyQuaternion(this.qPelvis).add(this.hipP);
      const d = this.soleTarget(leg, this.r3, this.q3).sub(hipJoint);
      room = Math.min(room, liftRoom(d, dir, ANIM.grabLegMin * (leg.lenA + leg.lenB), 0.98 * (leg.lenA + leg.lenB)));
    }
    const lift = Math.max(0, Math.min(miss, room)) * weight;
    if (lift > 0) {
      this.boardPos.addScaledVector(dir, lift);
      target = this.grabWrist(k, at, this.q4);
      miss = shoulder.distanceTo(target) - reach;
      if (miss <= 0) return 0;
    }
    // 2. Bend the spine about the hips by the smallest angle that brings the shoulder within reach
    //    (law of cosines on hip, shoulder and wrist target). The vertebrae share the bend, so the
    //    shoulder swings a little less than a rigid torso would: a second pass takes up the rest.
    let bent = 0;
    for (let pass = 0; pass < 2 && miss > 1e-4; pass++) {
      const fromHip = this.r1.subVectors(shoulder, this.hipP);
      const toGrab = this.r2.subVectors(target, this.hipP);
      const a = fromHip.length();
      const t = toGrab.length();
      const cosNeeded = (a * a + t * t - reach * reach) / (2 * a * t);
      const total = fromHip.angleTo(toGrab);
      const needed = cosNeeded >= 1 ? total : Math.max(0, total - Math.acos(Math.max(-1, cosNeeded)));
      const angle = Math.min(ANIM.grabSpineMax * weight - bent, needed * weight);
      const axis = fromHip.cross(toGrab);
      if (axis.lengthSq() < 1e-10 || angle < 1e-6) break;
      axis.normalize();
      for (let i = 0; i < 3; i++) {
        const q = (this.spineQ[i] as Quaternion).premultiply(this.qa.setFromAxisAngle(axis, angle * (SPINE_SHARES[i] ?? 1)));
        rig.setDelta(this.spine[i] as number, q);
      }
      bent += angle;
      rig.fk();
      miss = shoulder.distanceTo(target) - reach;
    }
    this.qChest.copy(this.spineQ[2]);
    return bent;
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
      const target = this.v1.set(offset[0], offset[1], offset[2]).add(this.armSpring.x[k] as Vector3);
      this.trickReach(target);
      target.applyQuaternion(this.qChest).add(shoulder);
      const grab = Math.min(1, lead ? pose.leadGrab : pose.rearGrab);
      if (grab > 0) target.lerp(this.grabWrist(k, lead ? pose.leadGrabAt : pose.rearGrabAt, this.q4), grab);
      else keepAbove(this.tilt, target, s.pos, (x, z) => ground.heightAt(x, z), ANIM.handClearance, this.r1);
      this.pole.set(pose.elbow[0] * arm.side, pose.elbow[1], pose.elbow[2]).applyQuaternion(this.qChest);
      solveArm(rig, arm, target, this.pole, this.wrist);
      if (grab > 0) {
        // The hand turns from following the forearm to its grip on the edge.
        rig.fk();
        rig.deltaOf(arm.lower, this.q1).slerp(this.q4, grab);
        rig.setDelta(arm.hand, this.q1);
      }
    }
  }

  /**
   * The hands in a trick (an offset from the shoulder in the chest frame:
   * x towards the nose, y up, z towards the toes): they reach into a flip,
   * ahead of the head, and sweep round into a spin with the chest.
   */
  private trickReach(o: Vector3): void {
    const t = this.trick;
    const som = t.somLead;
    const cart = t.cartLead;
    if (som === 0 && cart === 0 && t.spin === 0) return;
    o.x += ANIM.flipReach * cart;
    o.y += ANIM.flipReach * 0.8 * Math.max(Math.abs(som), Math.abs(cart));
    o.z += ANIM.flipReach * som;
    o.applyAxisAngle(Y, -ANIM.spinSweep * t.spinLead);
  }

  /**
   * A fist closed on the board's edge at `at` = [x along the board, edge]:
   * the hand hangs over the edge from above, palm against the sidewall, so the
   * curled fingers wrap under the base. Writes the hand's rotation from the
   * bind pose to `handDelta`; returns the wrist joint that puts the fist's
   * centre on the edge (model space, in this.v2).
   */
  private grabWrist(k: number, at: readonly [number, number], handDelta: Quaternion): Vector3 {
    const g = this.grips[k] as GripFrame;
    const edge = at[1] >= 0 ? 1 : -1;
    const down = this.v3.set(0, -1, 0).applyQuaternion(this.boardQ);
    const inward = this.edgeOut.set(0, 0, -edge).applyQuaternion(this.boardQ);
    alignFrames(g.finger, PALM, down, inward, handDelta);
    const onEdge = this.v2.set(at[0], BOARD.thickCentre / 2, edge * edgeHalfWidth(at[0])).applyQuaternion(this.boardQ).add(this.boardPos);
    // Wrist = fist centre minus the hand's own wrist-to-fist offset, turned.
    const offset = this.v3.subVectors(g.grip, this.rig.bindP[(this.arms[k] as ArmChain).hand] as Vector3).applyQuaternion(handDelta);
    return onEdge.sub(offset);
  }

  /** Whether a weight set sums to one (for tests). */
  static weightSum(w: PoseWeights): number {
    let sum = 0;
    for (const n of POSE_NAMES) sum += w[n];
    return sum;
  }
}
