// Procedural snowboard animation on the real skeleton, driven by the physics.
//
// Every frame:
// 1. Pose weights from the physics state (poseWeights.ts) blend the pose
//    library (poses.ts) into one pose. Between transitions each weight follows
//    its target on a critically damped spring; at a transition (take-off,
//    landing, a grab, a crash, a stance switch) the new pose plays at once and
//    step 5 blends into it.
// 2. A procedural layer of critically damped springs on a fixed 120 Hz clock
//    (springs.ts) goes on top: the bank from the turn's g, a crouch from speed
//    and the legs' compression (the physics' `absorb` and the knee spring),
//    the hips' shift, the shoulders counter-rotating against the hips, the head
//    looking ahead into the turn, the arms catching balance in a wobble, and
//    the inside hand reaching for the snow in a hard carve. Wind-up and spin
//    lead in the chest, springy arms, and a head that spots the landing.
// 3. The board frame comes from the heading, the snow under it and the edge
//    angle; the body frame from the heading, gravity and the bank; both follow
//    their targets on quaternion springs in the heading's frame. The board may
//    roll against the body only as far as the knees are bent.
// 4. Hips, spine, neck and head are set from the pose; both legs are solved
//    with two-bone IK so the boot soles sit on the bindings; arms reach their
//    targets (or grab points on the board) with soft two-bone IK; fingers curl.
// 5. Inertialization (inertialize.ts): at a transition each joint keeps the
//    offset from where the old pose left it, decaying to zero; the legs are
//    then solved again from the blended hips and board.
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
  blendAboutShoulder,
  legDistance,
  legExcess,
  softLegLength,
  MOTION,
  ARM_SOFT,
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
import { DrawnTilt, headingYaw, keepAbove } from './airTilt.ts';
import { BOARD, edgeHalfWidth } from './board.ts';
import { alignFrames } from './ik.ts';
import { PoseInertializer } from './inertialize.ts';
import { blendPoses, emptyPose, POSE_NAMES, zeroWeights, type BlendedPose, type PoseWeights } from './poses.ts';
import { normaliseWeights, springWeights, targetWeights } from './poseWeights.ts';
import type { Rig } from './rig.ts';
import { smoothMin, SpringClock, TickedQuatSpring, TickedSpring } from './springs.ts';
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
  /** Half-life of the pose weights' springs between transitions (s). */
  weightHalflife: 0.06,
  /** Half-lives of the board's and the body's orientation springs (s). */
  boardHalflifeGround: 0.04,
  boardHalflifeAir: 0.07,
  bodyHalflife: 0.08,
  /** Half-life of the bank (s), on top of the turn meter. */
  bankHalflife: 0.1,
  /**
   * Crouch: the legs' compression (the physics' `absorb`, followed at
   * crouchHalflife s) and a lower stance with speed (up to speedCrouch m,
   * from speedCrouchFrom to speedCrouchFull m/s). The deeper of it and the
   * knee spring wins, blended over crouchBlend m so neither snaps in.
   */
  crouchHalflife: 0.03,
  speedCrouch: 0.06,
  speedCrouchFrom: 6,
  speedCrouchFull: 20,
  crouchBlend: 0.05,
  /** Hips shift fore and aft with a press (m per unit of press), and the springs' half-life (s). */
  pressShift: 0.09,
  shiftHalflife: 0.12,
  /**
   * Shoulders against hips in a carve: the hips turn with the board into the
   * turn by hipTurn, the chest counter-rotates by counter (rad per g of turn,
   * capped at counterMax), at counterHalflife s.
   */
  hipTurn: 0.08,
  counter: 0.24,
  counterMax: 0.28,
  counterHalflife: 0.115,
  /** Head looks ahead into the turn: aheadTime s of the travel line's turn rate, capped (rad), at aheadHalflife s. */
  aheadTime: 0.35,
  aheadMax: 0.5,
  aheadHalflife: 0.2,
  /**
   * Arms catch balance in a wobble: hands out and up by balanceOut / balanceUp
   * (m) at a full wobble, windmilling at balanceHz, on balanceHalflife s
   * springs.
   */
  balanceOut: 0.14,
  balanceUp: 0.22,
  balanceHz: 1.7,
  balanceHalflife: 0.07,
  /**
   * Hand drag: on a hard carve (dragFrom to dragFull g of turn, little skid)
   * the inside hand reaches for the snow, the bank opens up to dragBank more
   * (rad) and the hips drop dragDrop (m), at dragHalflife s.
   */
  dragFrom: 0.75,
  dragFull: 1.45,
  dragBank: 0.22,
  dragDrop: 0.055,
  dragHalflife: 0.15,
  /** Half-life of the knees' push towards the toe edge (the knee pole) between poses (s). */
  kneePoleHalflife: 0.08,
  /** Half-life of a hand's reach to its grab and back (s). */
  grabReachHalflife: 0.13,
  /** Rear hand travels directly to the toe edge on short ollies. */
  indyReachHalflife: 0.062,
  /** Half-life of a free hand's place (off the shoulder, chest frame) between poses (s). */
  handHalflife: 0.07,
  /** Half-life of the elbow's swing round the shoulder-to-hand line (s). */
  elbowSwingHalflife: 0.1,
  /**
   * Bank: from the turn the rider is actually making (the travel line's
   * curvature times speed), not from the edge's grip, which on a traverse only
   * fights gravity. Share of the physical bank shown, its cap (rad).
   */
  leanShare: 0.84,
  leanMax: 0.58,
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
  /** The weights' springs: raw values (may dip a hair below 0) and velocities; `weights` is them normalised. */
  private readonly raw = zeroWeights();
  private readonly rawVel = zeroWeights();
  private readonly clock = new SpringClock();
  private readonly springs = {
    bank: new TickedSpring(ANIM.bankHalflife),
    crouch: new TickedSpring(ANIM.crouchHalflife),
    shiftX: new TickedSpring(ANIM.shiftHalflife),
    shiftZ: new TickedSpring(ANIM.shiftHalflife),
    counter: new TickedSpring(ANIM.counterHalflife),
    ahead: new TickedSpring(ANIM.aheadHalflife),
    drag: new TickedSpring(ANIM.dragHalflife),
    dragHand: [new TickedSpring(ANIM.dragHalflife), new TickedSpring(ANIM.dragHalflife)] as const,
    knees: new TickedSpring(ANIM.kneePoleHalflife),
    hands: [0, 1, 2, 3, 4, 5].map(() => new TickedSpring(ANIM.handHalflife)),
    leadGrab: new TickedSpring(ANIM.grabReachHalflife),
    rearGrab: new TickedSpring(ANIM.grabReachHalflife),
    balance: [0, 1, 2, 3, 4, 5].map(() => new TickedSpring(ANIM.balanceHalflife)),
  };
  private readonly bodySpring = new TickedQuatSpring(ANIM.bodyHalflife);
  /** Each elbow's swing round its shoulder-to-hand line (chest frame), lead then rear. */
  private readonly swingSprings = [new TickedQuatSpring(ANIM.elbowSwingHalflife), new TickedQuatSpring(ANIM.elbowSwingHalflife)] as const;
  private readonly boardSpring = new TickedQuatSpring(ANIM.boardHalflifeGround);
  private readonly inertia: PoseInertializer;
  /** What the last frame's transition check saw. */
  private lastMode = 'ground';
  private lastGrab: string | null = null;
  private lastStance = 1;
  /** The arms' balance offsets this frame (chest frame), lead then rear. */
  private readonly balance = [new Vector3(), new Vector3()] as const;
  private drag = 0;
  /** Each hand's reach for the snow (0..1), lead then rear: each eases in and out on its own. */
  private readonly dragHand = [0, 0];
  private turnG = 0;
  /** Each leg's allowed hip-to-ankle reach this frame (m). */
  private readonly legWant = [0, 0];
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
  private readonly qSwing = new Quaternion();
  /** The body frame the knees point by (bodyQ, turned with the hips while a transition blends). */
  private readonly legBodyQ = new Quaternion();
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
  private readonly rollAxis = new Vector3();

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
    const legBones = new Set<number>();
    for (const leg of this.legs) for (const b of [leg.thigh, leg.calf, leg.foot]) legBones.add(b);
    this.inertia = new PoseInertializer(rig, this.pelvis, legBones, [{ q: this.boardQ, p: this.boardPos }]);
  }

  /** Snaps smoothing state to the current physics state (after a restart). */
  reset(): void {
    this.primed = false;
    this.trick.reset();
    this.inertia.reset();
    this.clock.reset();
  }

  /** Pose transitions blended so far (inertialize.ts). */
  get transitions(): number {
    return this.inertia.transitions;
  }

  update(s: RiderState, smoothedNormal: Vector3, dt: number, ground: GroundSampler, timeToLand: number): void {
    const step = Math.min(0.1, Math.max(1e-4, dt));
    this.step = step;
    this.timeToLand = timeToLand;
    this.clock.advance(step);
    this.trick.update(s, timeToLand, step, this.primed);
    // A transition: the new pose plays from now, and the inertializer blends into it.
    const stance = s.stance < 0 ? -1 : 1;
    const transition = this.primed && (s.mode !== this.lastMode || s.grab !== this.lastGrab || stance !== this.lastStance);
    const crash = transition && s.mode === 'crashed' && this.lastMode !== 'crashed';
    this.lastMode = s.mode;
    this.lastGrab = s.grab;
    this.lastStance = stance;

    // 1. Weights and the blended pose.
    targetWeights({ state: s, timeToLand, stomp: this.trick.stomp(s) }, this.target);
    if (!this.primed || transition) {
      for (const n of POSE_NAMES) {
        this.raw[n] = this.target[n];
        this.rawVel[n] = 0;
      }
    } else {
      springWeights(POSE_NAMES, this.raw, this.rawVel, this.target, ANIM.weightHalflife, step);
    }
    normaliseWeights(POSE_NAMES, this.raw, this.weights);
    const pose = blendPoses(this.weights, this.pose);

    // 2. The turn, the springs that follow it, and the board and body frames.
    const turnG = this.turn.update(s, step, this.primed);
    this.turnG = turnG;
    this.updateSprings(s);
    // (A fall snaps them: the legs fold whichever way the body goes down, and must fold forwards.)
    if (this.primed && !crash) this.springs.knees.update(this.clock, pose.knees);
    else this.springs.knees.snap(pose.knees);
    // The rear hand can reach the toe edge directly on an indy. Use the input
    // envelope here so smoothing the torso first doesn't delay contact past
    // release on a short ollie. Longer reaches swing around with the body.
    for (const [spring, key] of [[this.springs.leadGrab, 'leadGrab'], [this.springs.rearGrab, 'rearGrab']] as const) {
      const direct = key === 'rearGrab' && s.grab === 'indy';
      const goal = direct ? this.target.indy : pose[key];
      if (this.primed) spring.update(this.clock, goal, direct ? ANIM.indyReachHalflife : ANIM.grabReachHalflife);
      else spring.snap(goal);
      pose[key] = Math.max(0, spring.value);
    }
    // The free hands' places off the shoulders, on springs too: a pose that throws an arm from up in front
    // to out behind swings it there rather than flinging it in a few frames.
    for (let k = 0; k < 6; k++) {
      const arm = k < 3 ? pose.lead : pose.rear;
      const spring = this.springs.hands[k] as TickedSpring;
      if (this.primed) spring.update(this.clock, arm[k % 3] as number);
      else spring.snap(arm[k % 3] as number);
      arm[k % 3] = spring.value;
    }
    this.computeFrames(s, smoothedNormal, pose, turnG);

    // 3. Layers.
    this.armSpring.update(s, this.bodyQ, step, this.primed);
    const knee = this.knee.update(s, smoothedNormal, step, this.primed, TRICK.stompKick * this.trick.flipLand);
    const sp = this.springs;
    // The deeper of the knee spring and the crouch (speed and the legs' compression), blended.
    const drop = smoothMin(knee, sp.crouch.value, ANIM.crouchBlend) - ANIM.dragDrop * this.drag;
    pose.hip[0] += sp.shiftX.value;
    pose.hip[2] += sp.shiftZ.value;
    pose.hip[1] += drop;
    pose.chest[0] -= ANIM.absorbChest * Math.min(0, drop);
    pose.chest[1] += ANIM.windupChest * s.windup - Math.max(-0.6, Math.min(0.6, ANIM.spinLead * s.spinRate)) + sp.counter.value;
    pose.hipRot[1] += ANIM.windupHips * s.windup - (ANIM.hipTurn / ANIM.counter) * sp.counter.value;
    pose.head[1] += sp.ahead.value;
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
    this.legBodyQ.copy(this.bodyQ);
    let bend = this.solveLegs();
    this.solveArms(s, pose, ground);
    curlFingers(this.rig, this.fingers, pose.fist);
    // 5. Inertialization: blend from where the last pose left each joint; the legs follow the blended hips and board.
    this.rig.fk();
    this.qSwing.copy(this.rig.modelQ[this.pelvis] as Quaternion).invert();
    if (this.inertia.apply(this.rig, s.heading, step, transition, crash)) {
      // The knees point by the body as it is drawn: turned with the blended hips away from the new pose's.
      this.legBodyQ.copy(this.rig.modelQ[this.pelvis] as Quaternion).multiply(this.qSwing).multiply(this.bodyQ);
      bend = this.solveLegs();
    }
    this.kneeBend = this.primed ? this.kneeBend + (bend - this.kneeBend) * (1 - Math.exp(-MOTION.bendRate * step)) : bend;
    this.rig.fk();
    this.rig.write();
    this.primed = true;
  }

  /** The procedural springs on the fixed clock, their targets from the state and the turn. */
  private updateSprings(s: RiderState): void {
    const sp = this.springs;
    const ground = s.mode === 'ground';
    const speed = Math.hypot(s.vel.x, s.vel.y, s.vel.z);
    const g = this.turnG;
    const lean = ground ? Math.max(-1, Math.min(1, g)) : 0;
    // Hand drag on a hard, clean carve; not while braking or charging an ollie.
    const grip = ground ? (1 - s.skid) * (1 - s.brake) * (1 - Math.min(1, s.charge * 2)) : 0;
    const dragT = smoothstep(ANIM.dragFrom, ANIM.dragFull, Math.abs(g)) * grip;
    // The legs' compression (the physics' landing spring, + = lower) and a lower stance with speed.
    const absorb = Math.max(-0.15, Math.min(0.45, s.absorb));
    // Load the leading boot when setting the edge. As the arc tightens, settle back
    // between the bindings and flex both knees under the increasing lateral load.
    // A traverse has edge but little centripetal force, a skid has little purchase.
    const pressure = smoothstep(0.12, 1.15, Math.abs(g));
    const initiation = smoothstep(0.05, 0.45, Math.abs(s.edge)) * (1 - pressure);
    const crouchT = ground ? -absorb - 0.09 * grip * pressure - ANIM.speedCrouch * smoothstep(ANIM.speedCrouchFrom, ANIM.speedCrouchFull, speed) : -Math.max(0, absorb);
    const counterT = ground ? Math.max(-ANIM.counterMax, Math.min(ANIM.counterMax, ANIM.counter * g * s.stance)) : 0;
    // The travel line's turn rate (rad/s, + as the heading grows) turns the head ahead into the turn.
    const omega = ground ? (g * 9.81 * s.stance) / Math.max(3, speed) : 0;
    const aheadT = Math.max(-ANIM.aheadMax, Math.min(ANIM.aheadMax, -ANIM.aheadTime * omega));
    const shiftXT = ground ? ANIM.pressShift * s.press + 0.065 * s.stance * initiation * grip * (1 - Math.abs(s.press)) : 0;
    const shiftZT = ANIM.angulation * lean;
    // A wobble: both hands thrown out and up, windmilling out of step with each other.
    const wob = ground ? Math.max(0, Math.min(1, s.wobble)) : 0;
    const phase = 2 * Math.PI * ANIM.balanceHz * s.time;
    const swingL = 0.65 + 0.35 * Math.sin(phase);
    const swingR = 0.65 + 0.35 * Math.sin(phase + 2.3);
    // Let the outside arm rise against the bank while the inside hand drops.
    // Spring both through an edge change so they cross the body without a snap.
    const lift = 0.19 * lean * s.stance * grip * (1 - wob);
    const set = (spring: TickedSpring, goal: number): void => {
      if (this.primed) spring.update(this.clock, goal);
      else spring.snap(goal);
    };
    set(sp.drag, dragT);
    // The inside hand: the lead one on the toe side, the rear one on the heel side.
    const inside = g * s.stance > 0 ? 0 : 1;
    sp.dragHand.forEach((h, k) => set(h, k === inside ? dragT : 0));
    set(sp.crouch, crouchT);
    set(sp.shiftX, shiftXT);
    set(sp.shiftZ, shiftZT);
    set(sp.counter, counterT);
    set(sp.ahead, aheadT);
    const b = sp.balance;
    set(b[0]!, ANIM.balanceOut * wob * swingL);
    set(b[1]!, ANIM.balanceUp * wob * swingL + Math.max(0, -lift));
    set(b[2]!, 0.04 * wob);
    set(b[3]!, -ANIM.balanceOut * wob * swingR);
    set(b[4]!, ANIM.balanceUp * wob * swingR + Math.max(0, lift));
    set(b[5]!, 0.04 * wob);
    this.drag = sp.drag.value;
    this.dragHand[0] = Math.max(0, sp.dragHand[0].value);
    this.dragHand[1] = Math.max(0, sp.dragHand[1].value);
    this.balance[0].set(b[0]?.value ?? 0, b[1]?.value ?? 0, b[2]?.value ?? 0);
    this.balance[1].set(b[3]?.value ?? 0, b[4]?.value ?? 0, b[5]?.value ?? 0);
  }

  private computeFrames(s: RiderState, n: Vector3, pose: BlendedPose, turnG: number): void {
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

    // Body: along the board's pitch, upright across it, banked into the turn.
    const bodyFwd = this.v1.copy(this.fwd);
    if (s.mode !== 'ground') bodyFwd.set(ch, 0, sh);
    const bodyUp = this.v2.copy(Y).addScaledVector(bodyFwd, -bodyFwd.y).normalize();
    const bodySide = this.v3.crossVectors(bodyFwd, bodyUp);
    basisQuat(bodyFwd, bodyUp, bodySide, this.bodyTarget);
    // The bank: a share of the turn's own, opened further while the inside hand drags; on a spring.
    const leanMax = ANIM.leanMax + ANIM.dragBank * this.drag;
    const leanT = s.mode === 'ground' ? Math.max(-leanMax, Math.min(leanMax, Math.atan(turnG) * (ANIM.leanShare + 0.25 * this.drag))) * (1 - ANIM.skidUnbank * s.skid) : 0;
    const bankSpring = this.springs.bank;
    if (this.primed) bankSpring.update(this.clock, leanT);
    else bankSpring.snap(leanT);
    const leaned = this.q3.copy(this.bodyTarget).multiply(this.q1.setFromAxisAngle(X, leanT));

    // The board may roll against the body only as far as the knees allow: a
    // straight leg barely tips it, a deep crouch swings it far (a hard carve,
    // a tweaked grab). So a hard edge on a steep traverse never stands the
    // bindings up on their side.
    if (s.mode !== 'crashed') capGearRoll(this.boardTarget, leaned, this.fwd, gearTiltMax(this.kneeBend));

    // Both follow their targets on springs in the heading's frame: they turn with the heading exactly
    // (a spin, a carve) and only ease into the pose, the slope and the bank. (Eased in world space
    // they trailed a fast spin by about a radian.)
    const yaw = headingYaw(s.heading, this.qa);
    const yawInv = this.q4.copy(yaw).invert();
    this.boardTarget.premultiply(yawInv);
    this.bodyTarget.premultiply(yawInv);
    if (!this.primed) {
      this.boardSpring.snap(this.boardTarget);
      this.bodySpring.snap(this.bodyTarget);
    } else {
      this.boardSpring.update(this.clock, this.boardTarget, s.mode === 'air' ? ANIM.boardHalflifeAir : ANIM.boardHalflifeGround);
      this.bodySpring.update(this.clock, this.bodyTarget);
    }
    this.boardQ.copy(yaw).multiply(this.boardSpring.value);
    this.bodyQ.copy(yaw).multiply(this.bodySpring.value).multiply(this.q1.setFromAxisAngle(X, bankSpring.value));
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
    // Legs must reach the bindings: lower the hips until both feet can. Each leg's allowed reach is
    // its soft length for where the pose put the hips (fixed before they move), so a leg nearing
    // straight eases into it instead of the knee locking with a snap.
    for (let iter = 0; iter < 4; iter++) {
      let excess = 0;
      for (let k = 0; k < 2; k++) {
        const leg = this.legs[k] as BoardLeg;
        const sole = this.soleTarget(leg, this.soleTargets[k] as Vector3, this.q3);
        const hipJoint = this.v2.subVectors(rig.bindP[leg.thigh] as Vector3, rig.bindP[this.pelvis] as Vector3).applyQuaternion(this.qPelvis).add(this.hipP);
        if (iter === 0) this.legWant[k] = softLegLength(leg, legDistance(leg, hipJoint, sole, this.q3));
        excess = Math.max(excess, legExcess(leg, hipJoint, sole, this.q3, this.legWant[k]));
      }
      if (excess <= 1e-5) break;
      this.hipP.addScaledVector(this.up.set(0, 1, 0).applyQuaternion(this.bodyQ), -excess);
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
    // Each hand reaches by its own grab weight, the lead hand first. (Reaching only with whichever weighed
    // more swung the spine from one side to the other in a single frame when a grab handed over to a tuck
    // holding the other hand's grab: a 13 cm jump of the head; agent 11, 8178bf8.)
    // The head lifts against most of a grab's extra bend, to keep spotting the landing.
    const leadW = Math.min(1, pose.leadGrab);
    const rearW = Math.min(1, pose.rearGrab);
    let bent = leadW > 0 ? this.reachForGrab(0, pose.leadGrabAt, leadW) : 0;
    if (rearW > 0) bent += this.reachForGrab(1, pose.rearGrabAt, rearW);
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
    // A smooth minimum: the lift eases off as a leg nears its fold limit instead of stopping dead there.
    const lift = Math.max(0, Math.min(room, smoothMin(miss, room, 0.05))) * weight;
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
  private solveLegs(): number {
    this.rig.fk();
    let bend = 0;
    for (let k = 0; k < 2; k++) {
      const leg = this.legs[k] as BoardLeg;
      const sole = this.soleTarget(leg, this.soleTargets[k] as Vector3, this.q3);
      // Knees track over the toes and towards the toe edge.
      const toe = this.v2.set(Math.sin(leg.angle), 0, Math.cos(leg.angle)).applyQuaternion(this.boardQ);
      // The knees' push towards the toe edge follows the pose on a spring: a pose that snaps in at a transition would swing them.
      // The toe direction counts at full strength across the hip-to-ankle line even when the leg lies
      // nearly along it (a fall flat on the back), so the knee still folds over the toes.
      const line = this.r3.copy(leg.soleOffset).applyQuaternion(this.q3).sub(sole).negate().sub(this.rig.modelP[leg.thigh] as Vector3);
      if (line.lengthSq() > 1e-8) {
        line.normalize();
        const across = toe.addScaledVector(line, -toe.dot(line));
        if (across.lengthSq() > 1e-8) across.normalize();
      }
      this.pole.copy(Z).applyQuaternion(this.legBodyQ).multiplyScalar(this.springs.knees.value).add(toe);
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
      const target = this.v1.set(offset[0], offset[1], offset[2]).add(this.armSpring.x[k] as Vector3).add(this.balance[k] as Vector3);
      this.trickReach(target);
      target.applyQuaternion(this.qChest).add(shoulder);
      // A hard carve: the inside hand reaches for the snow beside the board.
      const drag = this.dragHand[k] ?? 0;
      if (drag > 1e-3) {
        const at = this.r2.set(k === 0 ? 0.3 : -0.3, 0, k === 0 ? 0.6 : -0.55).applyQuaternion(this.bodyQ);
        at.y = ground.heightAt(s.pos.x + at.x, s.pos.z + at.z) - s.pos.y + ANIM.handClearance;
        blendAboutShoulder(target, at, shoulder, drag, arm.lenA + arm.lenB);
      }
      const grab = Math.min(1, lead ? pose.leadGrab : pose.rearGrab);
      if (grab > 0) blendAboutShoulder(target, this.grabWrist(k, lead ? pose.leadGrabAt : pose.rearGrabAt, this.q4), shoulder, grab, arm.lenA + arm.lenB);
      else keepAbove(this.tilt, target, s.pos, (x, z) => ground.heightAt(x, z), ANIM.handClearance, this.r1);
      this.pole.set(pose.elbow[0] * arm.side, pose.elbow[1], pose.elbow[2]).applyQuaternion(this.qChest);
      // The elbow's swing round the shoulder-to-hand line, on a spring: where that line passes close to
      // the pose's elbow direction (a hand swung down under the shoulder) the side the elbow points to
      // turns a quarter turn in a frame or two; the spring carries it round instead.
      const along = this.r1.subVectors(target, shoulder);
      if (along.lengthSq() > 1e-8) {
        along.normalize();
        this.pole.addScaledVector(along, -this.pole.dot(along));
      }
      this.pole.applyQuaternion(this.qSwing.copy(this.qChest).invert());
      // As a turn of straight up (where an elbow never points) onto the side it points to, so that the
      // spring turns it the short way round and never through nothing.
      const swing = this.swingSprings[k] as TickedQuatSpring;
      if (this.pole.lengthSq() > 1e-6) this.qSwing.setFromUnitVectors(Y, this.pole.normalize());
      else this.qSwing.copy(swing.value);
      if (this.primed) swing.update(this.clock, this.qSwing);
      else swing.snap(this.qSwing);
      this.pole.copy(Y).applyQuaternion(swing.value);
      this.pole.applyQuaternion(this.qChest);
      // Soft IK eases an arm reaching out instead of snapping it straight; a grabbing fist reaches its edge exactly.
      solveArm(rig, arm, target, this.pole, this.wrist, ARM_SOFT * (1 - grab) ** 1.5);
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

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
