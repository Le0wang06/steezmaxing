// Procedural ski animation on the same skeleton, driven by the physics.
//
// Every frame:
// 1. Pose weights from the physics state (skiPoses.ts), eased, blend the ski
//    pose library into one pose.
// 2. Each ski's frame: on the snow, along the heading in the snow's plane,
//    rolled onto the edge (the inside edges in a snowplough, tips together);
//    in the air, under the body where the pose puts it. Skis may roll against
//    the body only as far as the knees are bent.
// 3. The body frame faces the ski tips and banks into the turn; the chest and
//    hips turn towards the fall line, so the upper body stays quiet while the
//    skis swing under it.
// 4. Hips, spine, neck and head from the pose; both legs solved with two-bone
//    IK so each boot sole sits on its binding; arms reach for the pole grips
//    (or a grab point on a ski); each hand turns so its pole points where the
//    pose, or a pole plant, wants it.
//
// Pole plants: as a turn starts the physics picks the inside pole and a point
// on the snow beside the tips (physics.ts). The tip swings forward to that
// point, stays pinned there while the skier passes it, then lifts and swings
// back to its carry. The grip always sits one pole length from the tip.
//
// Model space is the armature's: world axes, origin at the physics position.
// docs/MOVEMENT.md has the numbers.

import { Euler, Quaternion, Vector3 } from 'three';
import { SKI_PHYS, type RiderState } from '../physics/physics.ts';
import {
  aimHead,
  ArmSprings,
  armChain,
  basisQuat,
  capGearRoll,
  curlFingers,
  fingerBones,
  gearTiltMax,
  GRIP,
  gripFrame,
  KneeSpring,
  legChain,
  ARM_SOFT,
  legDistance,
  legExcess,
  softLegLength,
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
import { DrawnTilt, keepAbove } from './airTilt.ts';
import { alignFrames } from './ik.ts';
import type { Rig } from './rig.ts';
import { TRICK, TrickMotion } from './trickMotion.ts';
import { PoseInertializer } from './inertialize.ts';
import { normaliseWeights, springWeights } from './poseWeights.ts';
import { blendSkiPoses, emptySkiPose, SKI_POSE_NAMES, targetSkiWeights, zeroSkiWeights, type MutableSkiPose, type SkiPoseWeights } from './skiPoses.ts';

export { gripFrame, type GripFrame } from './animatorCore.ts';

/** The skis and how they sit under the boots. */
export const SKI = {
  /** Length (m) and sidecut radius (m) for the 15 m the physics carves on. */
  length: 1.7,
  sidecut: 15,
  /** Half widths at the tip, waist and tail (m): 130/85/115 mm. */
  tipHalf: 0.065,
  waistHalf: 0.0425,
  tailHalf: 0.0575,
  /** The sidecut runs between the contact points, this far either side of the centre (m). */
  contactHalf: 0.75,
  /** Tip and tail rise (m) over the last part of each end. */
  tipRise: 0.055,
  tailRise: 0.028,
  /** Thickness at the waist and at the ends (m). */
  thickWaist: 0.017,
  thickEnd: 0.008,
  /** Base to boot sole: ski, plate and binding (m). */
  stack: 0.043,
  /** Boot centre behind the ski centre (m). */
  mount: 0.04,
  /** Half the distance between the ski centres when running (m): hip width. */
  halfSpacing: 0.11,
  /** The inside ski runs this far ahead of the outside one in a full carve (m). */
  insideLead: 0.08,
  /** Snowplough: each ski's tip turned in (rad), its inside edge (rad), and the extra spread (m). */
  ploughYaw: 0.2,
  ploughEdge: 0.22,
} as const;

/** The poles. */
export const POLE = {
  length: 1.25,
  /** Grip centre to tip (m); the rest of the length is the grip above the hand. */
  gripToTip: 1.17,
  /** Grip centre: along the fingers from the wrist joint, and out of the palm (m). */
  gripAlong: GRIP.along,
  gripPalm: GRIP.palm,
} as const;

export const SKI_ANIM = {
  /** Half-life of the pose weights' springs (s), as the snowboarder's (animator.ts ANIM.weightHalflife). */
  weightHalflife: 0.06,
  skiRateGround: 18,
  skiRateAir: 10,
  bodyRate: 9,
  /** Bank shown from the turn actually made (see animator.ts), its cap, and what a skid gives up. */
  leanShare: 0.72,
  leanMax: 0.55,
  skidUnbank: 0.6,
  /** Upper body to the fall line: the largest turn (rad), the chest's and hips' shares, and the rate (1/s). */
  faceMax: 1.0,
  faceChest: 0.7,
  faceHips: 0.3,
  faceRate: 5,
  /** Chest wind-up against a coming spin and its lead while spinning (as for the board). */
  windupChest: 0.6,
  windupHips: 0.25,
  spinLead: 0.05,
  /** Pole plant: the planting hand's reach forward (m), the longest hold (s), the grip-to-tip distance across the snow that pulls the tip out (m), and the swing back (s). */
  plantReach: 0.12,
  plantHold: 0.3,
  plantRelease: 0.6,
  plantReturn: 0.22,
  /** Lowest a hand, a pole tip and the pelvis may go relative to the snow (m). */
  handClearance: 0.04,
  tipClearance: 0.03,
  pelvisClearance: 0.12,
  /** Chest pitch forward per metre the knees absorb (rad/m), as for the board. */
  absorbChest: 1.2,
  /** Tricks, as for the board (animator.ts ANIM): the chest leads a flip, the hands reach into it and sweep into a spin, a cork drops the leading shoulder. */
  flipChest: 0.3,
  flipRoll: 0.32,
  flipReach: 0.12,
  spinSweep: 0.55,
  /**
   * Larger than the board's 0.42: a skier folds forward in the air, and the spin's chest lead twisting a
   * folded torso lifts the leading shoulder by about 16 cm on its own; 0.42 only levelled it.
   */
  corkRoll: 0.75,
  corkFold: 0.18,
} as const;

export interface SkiBinding {
  /** Boot sole centre in bind space (bottom of the sole). */
  readonly soleBind: Vector3;
}

interface SkiLeg extends LegChain {
  /** 0 = left ski, 1 = right. */
  readonly k: 0 | 1;
}

interface PoleArm extends ArmChain {
  readonly gripOffset: Vector3;
  readonly shaftBind: Vector3;
  readonly fingerBind: Vector3;
}

export class SkiAnimator implements GearAnimator {
  readonly weights: SkiPoseWeights = zeroSkiWeights();
  readonly pose: MutableSkiPose = emptySkiPose();
  /** Each ski's frame in model space (x along to the tip, y out of the topsheet, z to the right edge) and base centre. */
  readonly skiQ: readonly [Quaternion, Quaternion] = [new Quaternion(), new Quaternion()];
  readonly skiPos: readonly [Vector3, Vector3] = [new Vector3(), new Vector3()];
  readonly bodyQ = new Quaternion();
  readonly contacts: readonly GearContact[];
  readonly soleTargets = [new Vector3(), new Vector3()];
  readonly anklesReached = [new Vector3(), new Vector3()];
  /** Pole grips and tips (model space) after the last update, left then right. */
  readonly grips = [new Vector3(), new Vector3()];
  readonly tips = [new Vector3(), new Vector3()];
  kneeBend = 1;
  readonly tilt = new DrawnTilt();
  readonly trick = new TrickMotion('ski');

  private readonly rig: Rig;
  private readonly legs: [SkiLeg, SkiLeg];
  private readonly arms: [PoleArm, PoleArm];
  private readonly pelvis: number;
  private readonly spine: [number, number, number];
  private readonly neck: number;
  private readonly head: number;
  private readonly fingers: FingerBone[];
  private readonly target = zeroSkiWeights();
  private readonly turn = new TurnMeter();
  private readonly knee = new KneeSpring();
  private readonly armSpring = new ArmSprings();
  private primed = false;
  private face = 0;
  /** The plant in progress: its start (the physics' poleTime runs from it) and when its tip pulled out (-1 = still in). */
  private lastPoleTime = 10;
  private releaseAt = -1;
  private plantDone = true;
  private readonly releaseTip = new Vector3();

  // Scratch.
  private readonly skiTargetQ: [Quaternion, Quaternion] = [new Quaternion(), new Quaternion()];
  private readonly skiTargetP: [Vector3, Vector3] = [new Vector3(), new Vector3()];
  private readonly bodyTarget = new Quaternion();
  private readonly qPelvis = new Quaternion();
  private readonly qChest = new Quaternion();
  private readonly q1 = new Quaternion();
  private readonly q2 = new Quaternion();
  private readonly q3 = new Quaternion();
  private readonly e = new Euler(0, 0, 0, 'YXZ');
  private readonly v1 = new Vector3();
  private readonly v2 = new Vector3();
  private readonly v3 = new Vector3();
  private readonly fwd = new Vector3();
  private readonly up = new Vector3();
  private readonly rgt = new Vector3();
  private readonly hipP = new Vector3();
  private readonly kneeP = new Vector3();
  private readonly pole = new Vector3();
  private readonly wrist = new Vector3();
  private readonly shaft = new Vector3();
  private readonly bodyLeft = new Vector3();
  private readonly touch = new Vector3();
  private readonly w1 = new Vector3();
  private readonly w2 = new Vector3();
  private readonly look = { yaw: 0, pitch: 0, weight: 0 };
  private step = 1 / 60;
  private timeToLand = 3;
  private bodyRoll = 0;
  private lastHeading = 0;
  /** The weights' springs (raw values and velocities); `weights` is them normalised. */
  private readonly raw = zeroSkiWeights();
  private readonly rawVel = zeroSkiWeights();
  private readonly inertia: PoseInertializer;
  private lastMode = 'ground';
  private lastGrab: string | null = null;
  /** Each leg's allowed hip-to-ankle reach this frame (m). */
  private readonly legWant = [0, 0];
  private readonly rollAxis = new Vector3();
  private readonly carry = new Quaternion();

  constructor(rig: Rig, soles: { left: SkiBinding; right: SkiBinding }) {
    this.rig = rig;
    this.legs = [
      { ...legChain(rig, 'l', soles.left.soleBind), k: 0 },
      { ...legChain(rig, 'r', soles.right.soleBind), k: 1 },
    ];
    const arm = (s: 'l' | 'r'): PoleArm => {
      const g = gripFrame(rig, s);
      const chain = armChain(rig, s);
      return { ...chain, gripOffset: g.grip.clone().sub(rig.bindP[chain.hand] as Vector3), shaftBind: g.shaft, fingerBind: g.finger };
    };
    this.arms = [arm('l'), arm('r')];
    this.pelvis = rig.index('pelvis');
    this.spine = [rig.index('spine_01'), rig.index('spine_02'), rig.index('spine_03')];
    this.neck = rig.index('neck_01');
    this.head = rig.index('Head');
    this.fingers = fingerBones(rig);
    const half = SKI.length / 2;
    this.contacts = [0, 1].map((k) => ({ q: this.skiQ[k] as Quaternion, pos: this.skiPos[k] as Vector3, halfWidth: SKI.waistHalf, front: half, back: half }));
    const legBones = new Set<number>();
    for (const leg of this.legs) for (const b of [leg.thigh, leg.calf, leg.foot]) legBones.add(b);
    // A pole plant swings the arm forward on purpose: only a named transition blends the arms.
    const armBones = new Set<number>(this.arms.map((a) => a.upper));
    this.inertia = new PoseInertializer(rig, this.pelvis, legBones, [0, 1].map((k) => ({ q: this.skiQ[k] as Quaternion, p: this.skiPos[k] as Vector3 })), armBones);
  }

  /** Pose transitions blended so far (inertialize.ts). */
  get transitions(): number {
    return this.inertia.transitions;
  }

  reset(): void {
    this.primed = false;
    this.releaseAt = -1;
    this.lastPoleTime = 10;
    this.plantDone = true;
    this.face = 0;
    this.trick.reset();
    this.inertia.reset();
  }

  update(s: RiderState, smoothedNormal: Vector3, dt: number, ground: GroundSampler, timeToLand: number): void {
    const step = Math.min(0.1, Math.max(1e-4, dt));
    this.step = step;
    this.timeToLand = timeToLand;
    this.trick.update(s, timeToLand, step, this.primed);
    // A transition: the new pose plays from now, and the inertializer blends into it (as on the board).
    const transition = this.primed && (s.mode !== this.lastMode || s.grab !== this.lastGrab);
    const crash = transition && s.mode === 'crashed';
    this.lastMode = s.mode;
    this.lastGrab = s.grab;
    targetSkiWeights(s, timeToLand, this.target, this.trick.stomp(s));
    if (!this.primed || transition) {
      for (const n of SKI_POSE_NAMES) {
        this.raw[n] = this.target[n];
        this.rawVel[n] = 0;
      }
    } else {
      springWeights(SKI_POSE_NAMES, this.raw, this.rawVel, this.target, SKI_ANIM.weightHalflife, step);
    }
    normaliseWeights(SKI_POSE_NAMES, this.raw, this.weights);
    const pose = blendSkiPoses(this.weights, this.pose);

    const turnG = this.turn.update(s, step, this.primed);
    // In the air the smoothing runs in the heading's frame, as on the board (animator.ts): the body and
    // skis turn with the spin exactly and only ease into the pose.
    if (this.primed && s.mode === 'air') {
      this.carry.setFromAxisAngle(Y, -(s.heading - this.lastHeading));
      this.bodyQ.premultiply(this.carry);
      for (let k = 0; k < 2; k++) {
        (this.skiQ[k] as Quaternion).premultiply(this.carry);
        (this.skiPos[k] as Vector3).applyQuaternion(this.carry);
      }
    }
    this.lastHeading = s.heading;
    this.computeBody(s, smoothedNormal, step, turnG);
    this.computeSkis(s, smoothedNormal, step, pose);

    this.armSpring.update(s, this.bodyQ, step, this.primed);
    const knee = this.knee.update(s, smoothedNormal, step, this.primed, TRICK.stompKick * this.trick.flipLand);
    const lean = s.mode === 'ground' ? Math.max(-1, Math.min(1, turnG)) : 0;
    // Angulation follows the turn actually made, on top of the pose's own.
    pose.hip[0] = (pose.hip[0] ?? 0) - 0.03 * lean;
    pose.hip[1] = (pose.hip[1] ?? 0) + knee;
    pose.chest[0] = (pose.chest[0] ?? 0) - SKI_ANIM.absorbChest * Math.min(0, knee);
    const faceTarget = s.mode === 'ground' ? this.fallLineYaw(s, smoothedNormal) : 0;
    this.face = this.primed ? this.face + (faceTarget - this.face) * (1 - Math.exp(-SKI_ANIM.faceRate * step)) : faceTarget;
    pose.chest[1] = (pose.chest[1] ?? 0) + this.face * SKI_ANIM.faceChest + SKI_ANIM.windupChest * s.windup - Math.max(-0.6, Math.min(0.6, SKI_ANIM.spinLead * s.spinRate));
    pose.hipRot[1] = (pose.hipRot[1] ?? 0) + this.face * SKI_ANIM.faceHips + SKI_ANIM.windupHips * s.windup;
    // Flips and corks, as on the board: a skier faces the tips, so the flip is the somersault and the
    // roll the cartwheel (+ to the right); in a cork the shoulder on the spin's side drops.
    const t = this.trick;
    pose.chest[0] = (pose.chest[0] ?? 0) + SKI_ANIM.flipChest * t.somLead + SKI_ANIM.corkFold * t.cork;
    // About the body's facing (the tips), so it drops a shoulder even in a tuck: + tips the head to the right.
    this.bodyRoll = SKI_ANIM.flipRoll * t.cartLead + SKI_ANIM.corkRoll * t.cork * Math.sign(t.spin);

    this.rig.clear();
    this.solveBody(s, pose, ground);
    let bend = this.solveLegs(pose);
    this.solveArms(s, pose, ground);
    curlFingers(this.rig, this.fingers, pose.fist);
    // Inertialization: blend from where the last pose left each joint; the legs follow the blended hips
    // and skis, and the poles stay in the hands.
    this.rig.fk();
    if (this.inertia.apply(this.rig, s.heading, step, transition, crash)) {
      bend = this.solveLegs(pose);
      this.rig.fk();
      this.polesToHands();
    }
    this.kneeBend = this.primed ? this.kneeBend + (bend - this.kneeBend) * (1 - Math.exp(-MOTION.bendRate * step)) : bend;
    this.rig.fk();
    this.rig.write();
    this.primed = true;
  }

  /** Carries each pole's grip and tip with its hand as the hand is finally drawn (after a blend moved it). */
  private polesToHands(): void {
    for (let k = 0; k < 2; k++) {
      const arm = this.arms[k] as PoleArm;
      const turn = this.q1.copy(this.rig.modelQ[arm.hand] as Quaternion).multiply(this.q2.copy(this.rig.bindQ[arm.hand] as Quaternion).invert());
      const grip = (this.grips[k] as Vector3).copy(arm.gripOffset).applyQuaternion(turn).add(this.rig.modelP[arm.hand] as Vector3);
      const shaft = this.v1.copy(arm.shaftBind).applyQuaternion(turn).normalize();
      (this.tips[k] as Vector3).copy(grip).addScaledVector(shaft, POLE.gripToTip);
    }
  }

  /** How far the chest would turn (+ left) from the skis' heading to face down the fall line, clamped. */
  private fallLineYaw(s: RiderState, n: Vector3): number {
    let dx = n.x;
    let dz = n.z;
    // On the flat there is no fall line: face along the travel line instead.
    if (Math.hypot(dx, dz) < 0.05) {
      dx = s.vel.x;
      dz = s.vel.z;
    }
    if (Math.hypot(dx, dz) < 1e-6) return 0;
    const fx = Math.cos(s.heading) * s.stance;
    const fz = Math.sin(s.heading) * s.stance;
    const yaw = Math.atan2(fz * dx - fx * dz, fx * dx + fz * dz);
    return Math.max(-SKI_ANIM.faceMax, Math.min(SKI_ANIM.faceMax, yaw));
  }

  private computeBody(s: RiderState, n: Vector3, dt: number, turnG: number): void {
    const ch = Math.cos(s.heading);
    const sh = Math.sin(s.heading);
    // Along the skis, pitched with the snow; upright across it; banked into the turn.
    if (s.mode === 'ground') {
      const d = ch * n.x + sh * n.z;
      this.fwd.set(ch - n.x * d, -n.y * d, sh - n.z * d).normalize();
    } else {
      this.fwd.set(ch, 0, sh);
    }
    const up = this.v1.copy(Y).addScaledVector(this.fwd, -this.fwd.y).normalize();
    const left = this.v2.crossVectors(up, this.fwd);
    basisQuat(left, up, this.fwd, this.bodyTarget);
    const leanVis = s.mode === 'ground' ? Math.max(-SKI_ANIM.leanMax, Math.min(SKI_ANIM.leanMax, Math.atan(turnG) * SKI_ANIM.leanShare)) * (1 - SKI_ANIM.skidUnbank * s.skid) : 0;
    this.bodyTarget.multiply(this.q1.setFromAxisAngle(Z, leanVis));
    if (!this.primed) this.bodyQ.copy(this.bodyTarget);
    else this.bodyQ.slerp(this.bodyTarget, 1 - Math.exp(-SKI_ANIM.bodyRate * dt));
  }

  private computeSkis(s: RiderState, n: Vector3, dt: number, pose: MutableSkiPose): void {
    const ch = Math.cos(s.heading);
    const sh = Math.sin(s.heading);
    const tilt = gearTiltMax(this.kneeBend);
    for (let k = 0; k < 2; k++) {
      const out = k === 0 ? -1 : 1; // along the skis' right
      const q = this.skiTargetQ[k] as Quaternion;
      const p = this.skiTargetP[k] as Vector3;
      if (s.mode === 'air') {
        // Under the body where the pose puts it: body frame [out, up, forward] mirrored per side.
        const at = k === 0 ? pose.skiL : pose.skiR;
        const rot = k === 0 ? pose.skiRotL : pose.skiRotR;
        const sigma = k === 0 ? 1 : -1;
        p.set(sigma * (at[0] ?? 0), at[1] ?? 0, at[2] ?? 0).applyQuaternion(this.bodyQ);
        // Ski frame in the body frame: x along the tips (body z), y up, z to the right (body -x).
        basisQuat(Z, Y, this.v1.set(-1, 0, 0), q);
        q.premultiply(this.bodyQ);
        q.multiply(this.q1.setFromAxisAngle(Y, sigma * (rot[1] ?? 0)));
        q.multiply(this.q1.setFromAxisAngle(Z, rot[0] ?? 0));
        q.multiply(this.q1.setFromAxisAngle(X, sigma * (rot[2] ?? 0)));
      } else {
        const d = ch * n.x + sh * n.z;
        this.fwd.set(ch - n.x * d, -n.y * d, sh - n.z * d).normalize();
        this.up.copy(n).addScaledVector(this.fwd, -this.fwd.dot(n)).normalize();
        this.rgt.crossVectors(this.fwd, this.up);
        // Snowplough: tips turned in, inside edges down. In a wipeout the pose twists the skis
        // apart instead (its yaw splays a tip out, its roll lifts an edge).
        const crashRot = s.mode === 'crashed' ? (k === 0 ? pose.skiRotL : pose.skiRotR) : null;
        const yaw = out * SKI.ploughYaw * s.plough + (crashRot ? -out * (crashRot[1] ?? 0) : 0);
        let edge = s.edge * (1 - s.plough) + out * -SKI.ploughEdge * s.plough + (crashRot ? -out * (crashRot[2] ?? 0) : 0);
        // Hold the uphill edges on a traverse, so the skis do not lie flat across the hill.
        if (s.mode === 'ground') edge += Math.asin(Math.max(-1, Math.min(1, this.rgt.y))) * 0.7 * (1 - Math.min(1, Math.abs(s.edge) * 3)) * (1 - s.plough);
        const spread = (pose.spread ?? SKI.halfSpacing) + 0.08 * s.plough;
        // The inside ski runs a little ahead in a carve.
        const inside = Math.sign(s.edge) === out ? 1 : -1;
        const lead = 0.5 * SKI.insideLead * Math.min(1, Math.abs(s.edge) / SKI_PHYS.maxEdge) * inside * (1 - s.plough);
        basisQuat(this.fwd, this.up, this.rgt, q);
        if (yaw !== 0) q.premultiply(this.q1.setFromAxisAngle(this.up, yaw));
        q.multiply(this.q1.setFromAxisAngle(X, edge));
        // Rest on the low edge: the centre lifts by the half width times the roll.
        p.copy(this.rgt).multiplyScalar(out * spread).addScaledVector(this.fwd, lead).addScaledVector(this.up, SKI.waistHalf * Math.abs(Math.sin(edge)));
        if (s.mode !== 'crashed') {
          this.v1.set(1, 0, 0).applyQuaternion(q);
          capGearRoll(q, this.bodyTarget, this.v1, tilt);
        }
      }
      const sq = this.skiQ[k] as Quaternion;
      const sp = this.skiPos[k] as Vector3;
      if (!this.primed) {
        sq.copy(q);
        sp.copy(p);
      } else {
        const rate = 1 - Math.exp(-(s.mode === 'air' ? SKI_ANIM.skiRateAir : SKI_ANIM.skiRateGround) * dt);
        sq.slerp(q, rate);
        sp.lerp(p, rate);
      }
    }
  }

  private solveBody(s: RiderState, pose: MutableSkiPose, ground: GroundSampler): void {
    const rig = this.rig;
    const hip = this.v1.set(pose.hip[0] ?? 0, pose.hip[1] ?? 0, pose.hip[2] ?? 0).applyQuaternion(this.bodyQ);
    keepAbove(this.tilt, hip, s.pos, (x, z) => ground.heightAt(x, z), SKI_ANIM.pelvisClearance, this.w1);
    this.hipP.copy(hip);
    this.e.set(pose.hipRot[0] ?? 0, pose.hipRot[1] ?? 0, pose.hipRot[2] ?? 0, 'YXZ');
    this.qPelvis.copy(this.bodyQ).multiply(this.q1.setFromEuler(this.e));
    // Both feet must reach their bindings: lower the hips until they do.
    // Each leg's allowed reach is its soft length (fixed before the hips move), as on the board.
    for (let iter = 0; iter < 4; iter++) {
      let excess = 0;
      for (const leg of this.legs) {
        const sole = this.soleTarget(leg, this.soleTargets[leg.k] as Vector3, this.q3);
        const hipJoint = this.v2.subVectors(rig.bindP[leg.thigh] as Vector3, rig.bindP[this.pelvis] as Vector3).applyQuaternion(this.qPelvis).add(this.hipP);
        if (iter === 0) this.legWant[leg.k] = softLegLength(leg, legDistance(leg, hipJoint, sole, this.q3));
        excess = Math.max(excess, legExcess(leg, hipJoint, sole, this.q3, this.legWant[leg.k]));
      }
      if (excess <= 1e-5) break;
      this.hipP.addScaledVector(this.up.set(0, 1, 0).applyQuaternion(this.bodyQ), -excess);
    }
    rig.setModelPosition(this.pelvis, this.hipP);
    rig.setDelta(this.pelvis, this.qPelvis);
    const shares = [0.35, 0.7, 1] as const;
    this.rollAxis.copy(Z).applyQuaternion(this.bodyQ);
    for (let k = 0; k < 3; k++) {
      const f = shares[k] ?? 1;
      this.e.set((pose.chest[0] ?? 0) * f, (pose.chest[1] ?? 0) * f, (pose.chest[2] ?? 0) * f, 'YXZ');
      this.q2.copy(this.qPelvis).multiply(this.q1.setFromEuler(this.e));
      if (this.bodyRoll !== 0) this.q2.premultiply(this.q1.setFromAxisAngle(this.rollAxis, this.bodyRoll * f));
      rig.setDelta(this.spine[k] as number, this.q2);
    }
    this.qChest.copy(this.q2);
    const pitch = (pose.head[0] ?? 0) + (s.mode === 'air' ? 0.15 : 0) - (pose.chest[0] ?? 0) * 0.5 - (pose.hipRot[0] ?? 0) * 0.6;
    if (s.mode === 'air') {
      rig.fk();
      this.trick.aimSpot(s, this.tilt, rig.modelP[this.head] as Vector3, this.qChest, this.timeToLand, this.step, this.primed);
    }
    aimHead(rig, this.neck, this.head, s, this.qChest, pitch, pose.head[1] ?? 0, this.trick.look(pitch, this.look));
  }

  /** Binding point for a leg in model space; also returns the foot's rotation from the bind pose in `footDelta`. */
  private soleTarget(leg: SkiLeg, out: Vector3, footDelta: Quaternion): Vector3 {
    const q = this.skiQ[leg.k] as Quaternion;
    const along = this.v3.set(1, 0, 0).applyQuaternion(q);
    const normal = this.shaft.set(0, 1, 0).applyQuaternion(q);
    // The boot's toe (+z in the bind pose) points along the ski, its sole flat on the binding.
    alignFrames(Z, Y, along, normal, footDelta);
    out.copy(this.skiPos[leg.k] as Vector3).addScaledVector(normal, SKI.stack).addScaledVector(along, -SKI.mount);
    return out;
  }

  private solveLegs(pose: MutableSkiPose): number {
    this.rig.fk();
    let bend = 0;
    for (const leg of this.legs) {
      const sole = this.soleTarget(leg, this.soleTargets[leg.k] as Vector3, this.q3);
      // Knees forward over the tips, and in towards each other as the pose asks.
      const along = this.v1.set(1, 0, 0).applyQuaternion(this.skiQ[leg.k] as Quaternion);
      const inward = this.v2.set(leg.k === 0 ? -1 : 1, 0, 0).applyQuaternion(this.bodyQ);
      this.pole.copy(along).multiplyScalar(pose.knees).addScaledVector(inward, pose.kneesIn);
      bend += solveLeg(this.rig, leg, sole, this.q3, this.pole, this.kneeP, this.anklesReached[leg.k] as Vector3) / 2;
    }
    return bend;
  }

  private solveArms(s: RiderState, pose: MutableSkiPose, ground: GroundSampler): void {
    const rig = this.rig;
    rig.fk();
    // A new plant: the physics' clock for it starts again.
    if (s.poleTime < this.lastPoleTime) {
      this.releaseAt = -1;
      this.plantDone = false;
    }
    this.lastPoleTime = s.poleTime;
    const lead = SKI_PHYS.poleLead;
    // A plant long over (after a reset, say) is not picked up halfway.
    if (s.poleTime > lead + SKI_ANIM.plantHold + SKI_ANIM.plantReturn + 0.1) this.plantDone = true;
    const plantK = s.poleSide > 0 ? 1 : s.poleSide < 0 ? 0 : -1;
    const planting = plantK >= 0 && s.mode === 'ground' && !this.plantDone;
    const bodyFwd = this.v3.set(0, 0, 1).applyQuaternion(this.bodyQ);
    const bodyLeft = this.bodyLeft.set(1, 0, 0).applyQuaternion(this.bodyQ);

    for (let k = 0; k < 2; k++) {
      const arm = this.arms[k] as PoleArm;
      const sigma = k === 0 ? 1 : -1;
      const shoulder = rig.modelP[arm.upper] as Vector3;
      const hand = k === 0 ? pose.handL : pose.handR;
      const grip = (this.grips[k] as Vector3).set(sigma * (hand[0] ?? 0), hand[1] ?? 0, hand[2] ?? 0).add(this.armSpring.x[k] as Vector3);
      this.trickReach(grip);
      grip.applyQuaternion(this.qChest).add(shoulder);
      const carry = k === 0 ? pose.poleL : pose.poleR;
      const shaft = this.shaft.set(sigma * (carry[0] ?? 0), carry[1] ?? 0, carry[2] ?? 0).applyQuaternion(this.bodyQ).normalize();

      // A grab takes the hand to a point on a ski.
      const grabW = Math.min(1, k === 0 ? pose.grabL : pose.grabR);
      if (grabW > 0) {
        const at = k === 0 ? pose.grabAtL : pose.grabAtR;
        const ski = (at[0] ?? 1) >= 0 ? k : 1 - k;
        const outer = ski === 0 ? -1 : 1;
        const onSki = this.v1.set(at[1] ?? 0, SKI.thickWaist + 0.03, outer * (at[2] ?? 0)).applyQuaternion(this.skiQ[ski] as Quaternion).add(this.skiPos[ski] as Vector3);
        grip.lerp(onSki, grabW);
      }
      keepAbove(this.tilt, grip, s.pos, (x, z) => ground.heightAt(x, z), SKI_ANIM.handClearance, this.w1);

      // Carry: keep the tip off the snow by swinging the shaft up.
      this.keepTipUp(s, grip, shaft, ground);
      const tip = this.tips[k] as Vector3;
      tip.copy(grip).addScaledVector(shaft, POLE.gripToTip);

      if (planting && k === plantK) {
        this.touch.set(s.poleX - s.pos.x, ground.heightAt(s.poleX, s.poleZ) - s.pos.y, s.poleZ - s.pos.z);
        const t = s.poleTime;
        // The hand reaches forward as the tip swings in.
        grip.addScaledVector(bodyFwd, SKI_ANIM.plantReach * smoothstep(0, lead, t) * (this.releaseAt < 0 ? 1 : 1 - smoothstep(0, SKI_ANIM.plantReturn, t - this.releaseAt)));
        // Planted, the tip is on `planted` and the grip one pole length from it, towards where the hand
        // wants to be. The hand blends from its carry to that hold and back, grip and shaft together, so the
        // tip swings in on an arc and the wrist turns evenly. (Moving the tip in a straight line and pushing
        // the grip along to keep the pole's length shoved the hand 10 cm and turned it 40 degrees a frame.)
        let planted = this.touch;
        let b: number;
        const returning = this.releaseAt >= 0;
        if (t < lead) {
          b = smoothstep(0, lead, t);
        } else if (!returning) {
          b = 1;
          const across = Math.hypot(grip.x - this.touch.x, grip.z - this.touch.z);
          if (t > lead + SKI_ANIM.plantHold || across > SKI_ANIM.plantRelease) {
            this.releaseAt = t;
            this.releaseTip.copy(this.touch);
          }
        } else {
          planted = this.releaseTip;
          b = 1 - smoothstep(0, SKI_ANIM.plantReturn, t - this.releaseAt);
        }
        this.v1.subVectors(grip, planted);
        if (this.v1.lengthSq() < 1e-8) this.v1.copy(Y);
        this.v1.normalize();
        grip.lerp(this.v2.copy(planted).addScaledVector(this.v1, POLE.gripToTip), b);
        shaft.lerp(this.v1.negate(), b);
        if (shaft.lengthSq() < 1e-8) shaft.copy(this.v1);
        shaft.normalize();
        // Pulled out, the tip swings back clear of the snow.
        if (returning) this.keepTipUp(s, grip, shaft, ground);
        tip.copy(grip).addScaledVector(shaft, POLE.gripToTip);
      }

      // Hand: its pole along `shaft`, fingers round the grip across the shaft in the body's fore-aft plane
      // (forward and down on a carried pole). The line from the shoulder, used before, lies along the shaft
      // partway through a plant, so the hand turned half round the pole there in a frame or two (140 degrees).
      const fingers = this.v2.crossVectors(shaft, bodyLeft);
      if (fingers.lengthSq() < 1e-6) fingers.copy(bodyFwd).addScaledVector(shaft, -bodyFwd.dot(shaft));
      const handQ = alignFrames(arm.shaftBind, arm.fingerBind, shaft, fingers, this.q2);
      this.wrist.copy(arm.gripOffset).applyQuaternion(handQ);
      this.wrist.subVectors(grip, this.wrist);
      this.pole.set(sigma * (pose.elbow[0] ?? 0), pose.elbow[1] ?? 0, pose.elbow[2] ?? 0).applyQuaternion(this.qChest);
      solveArm(rig, arm, this.wrist, this.pole, this.v1, ARM_SOFT);
      rig.setModelRotation(arm.hand, this.q1.copy(handQ).multiply(rig.bindQ[arm.hand] as Quaternion));
      // Where the hand actually ended up carries the grip and the tip with it.
      this.v1.sub(this.wrist);
      grip.add(this.v1);
      tip.copy(grip).addScaledVector(shaft, POLE.gripToTip);
    }
    if (this.releaseAt >= 0 && s.poleTime > this.releaseAt + SKI_ANIM.plantReturn) this.plantDone = true;
  }

  /**
   * The hands in a trick (an offset from the shoulder in the chest frame: x to
   * the left, y up, z towards the tips): they reach into a flip and sweep round
   * into a spin with the chest.
   */
  private trickReach(o: Vector3): void {
    const t = this.trick;
    const som = t.somLead;
    const cart = t.cartLead;
    if (som === 0 && cart === 0 && t.spin === 0) return;
    o.x -= SKI_ANIM.flipReach * cart;
    o.y += SKI_ANIM.flipReach * 0.8 * Math.max(Math.abs(som), Math.abs(cart));
    o.z += SKI_ANIM.flipReach * som;
    o.applyAxisAngle(Y, -SKI_ANIM.spinSweep * t.spinLead);
  }

  /** Swings a carried pole's shaft up so its tip stays off the snow (as drawn, so also in a flip). */
  private keepTipUp(s: RiderState, grip: Vector3, shaft: Vector3, ground: GroundSampler): void {
    const g = this.tilt.toWorld(grip, this.w1);
    const d = this.w2.copy(shaft);
    if (!this.tilt.upright) d.applyQuaternion(this.tilt.q);
    const tipX = g.x + d.x * POLE.gripToTip;
    const tipZ = g.z + d.z * POLE.gripToTip;
    const floor = ground.heightAt(s.pos.x + tipX, s.pos.z + tipZ) - s.pos.y + SKI_ANIM.tipClearance;
    const minY = Math.max(-1, Math.min(1, (floor - g.y) / POLE.gripToTip));
    if (d.y >= minY) return;
    const h = Math.hypot(d.x, d.z);
    const scale = h > 1e-6 ? Math.sqrt(1 - minY * minY) / h : 0;
    d.set(d.x * scale, minY, d.z * scale);
    if (h <= 1e-6) d.set(0, minY, Math.sqrt(1 - minY * minY));
    this.tilt.dirToModel(d, shaft);
  }
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
