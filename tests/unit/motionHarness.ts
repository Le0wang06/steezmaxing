// Plays the scripted motions (src/character/motionScripts.ts) through the snowboard animator on
// the real skeleton and records, every rendered frame, each joint's rotation: the local rotation
// of every bone under its parent, and the pelvis and the board in the heading's frame (so a spin's
// own yaw does not count as joint motion). From that it measures how far each joint turns in one
// frame, and how much that per-frame turn changes from one frame to the next: a crossfade that
// starts at full speed, or a pose that snaps, shows up as a jump in the second.

import { Bone, Quaternion, Vector3 } from 'three';
import { RiderAnimator, STANCE } from '../../src/character/animator.ts';
import { SKI, SkiAnimator } from '../../src/character/skiAnimator.ts';
import { headingYaw } from '../../src/character/airTilt.ts';
import { MOTIONS, MotionPlayer, type MotionName } from '../../src/character/motionScripts.ts';
import { jointPositions, slimBody } from '../../src/character/physique.ts';
import { Rig } from '../../src/character/rig.ts';
import { buildRider } from '../../src/character/riderBuild.ts';
import { loadRiderFixture } from './riderFixture.ts';

export interface JointPeak {
  /** Largest turn of one joint in one frame (rad). */
  readonly delta: number;
  readonly deltaBone: string;
  readonly deltaAt: number;
  /** Largest change of a joint's per-frame turn between two frames (rad per frame, per frame). */
  readonly jump: number;
  readonly jumpBone: string;
  readonly jumpAt: number;
}

export interface MotionMeasure {
  readonly name: MotionName;
  /** Peaks inside the windows round each transition. */
  readonly transitions: JointPeak;
  /** Peaks over the whole motion. */
  readonly whole: JointPeak;
  /** Worst distance of a boot sole from its binding over the whole motion (m). */
  readonly soleError: number;
  /**
   * The head in the heading's frame, relative to the rider's root: its largest move in one frame (m)
   * and the largest change of that move from one frame to the next (m), with when. A pose that snaps
   * shows as a pop in the second (agent 11 measured a 131 mm head pop on a grab-to-tuck handover).
   */
  readonly headStep: number;
  readonly headStepAt: number;
  readonly headPop: number;
  readonly headPopAt: number;
  readonly marks: readonly { readonly t: number; readonly what: string }[];
  readonly frames: number;
}

/** A fresh copy of the fixture skeleton (a Rig takes its bind pose from the bones as they stand). */
export function freshBones(bones: readonly Bone[]): Bone[] {
  const byName = new Map<string, Bone>();
  for (const b of bones) {
    if (b.parent && (b.parent as Bone).isBone) continue;
    b.clone(true).traverse((o) => {
      if ((o as Bone).isBone) byName.set(o.name, o as Bone);
    });
  }
  return bones.map((b) => {
    const c = byName.get(b.name);
    if (!c) throw new Error(`missing bone ${b.name}`);
    return c;
  });
}

/** Window round each transition that counts as the transition (s before, s after). */
export const WINDOW = { before: 0.1, after: 0.4 } as const;

const tmpQ = new Quaternion();
const tmpR = new Quaternion();
const tmpV = new Vector3();

/** Scaled axis-angle (rad) of the rotation taking a to b, written into out. */
function turnVector(a: Quaternion, b: Quaternion, out: Vector3): Vector3 {
  const d = tmpR.copy(b).multiply(tmpQ.copy(a).invert());
  if (d.w < 0) d.set(-d.x, -d.y, -d.z, -d.w);
  const s = Math.hypot(d.x, d.y, d.z);
  if (s < 1e-12) return out.set(0, 0, 0);
  const angle = 2 * Math.atan2(s, d.w);
  return out.set(d.x, d.y, d.z).multiplyScalar(angle / s);
}

/** Plays `name` at `fps` on a snowboard or skis and measures it. */
export async function measureMotion(name: MotionName, fps = 60, gear: 'snowboard' | 'ski' = 'snowboard'): Promise<MotionMeasure> {
  const fixture = await loadRiderFixture();
  const bones = freshBones(fixture.bones);
  const rig = new Rig(bones);
  const build = buildRider(slimBody(fixture.body, jointPositions(rig.bindP)), gear);
  const board = gear === 'snowboard' ? new RiderAnimator(rig, build.soles) : null;
  const skis = gear === 'ski' ? new SkiAnimator(rig, { left: build.soles.lead, right: build.soles.rear }) : null;
  const anim = (board ?? skis) as RiderAnimator | SkiAnimator;
  const gearQ = board ? board.boardQ : (skis as SkiAnimator).skiQ[0];
  const player = new MotionPlayer(name, gear);
  const dt = 1 / fps;
  const n = bones.length;
  const pelvis = rig.index('pelvis');
  const names = [...bones.map((b) => b.name), gear === 'snowboard' ? 'board' : 'ski_l'];
  const slots = n + 1;
  const prevQ = Array.from({ length: slots }, () => new Quaternion());
  const prevW = Array.from({ length: slots }, () => new Vector3());
  const nowQ = Array.from({ length: slots }, () => new Quaternion());
  const w = new Vector3();
  const yawInv = new Quaternion();
  const feet = [
    { foot: rig.index('foot_l'), sole: build.soles.lead.soleBind, x: STANCE.halfWidth, k: 0 },
    { foot: rig.index('foot_r'), sole: build.soles.rear.soleBind, x: -STANCE.halfWidth, k: 1 },
  ];
  const normal = new Vector3();
  const head = rig.index('Head');
  const headPrev = new Vector3();
  const headMove = new Vector3();
  const headMovePrev = new Vector3();
  const headNow = new Vector3();
  let headStep = 0;
  let headStepAt = 0;
  let headPop = 0;
  let headPopAt = 0;
  const frames: Array<{ t: number; delta: Float64Array; jump: Float64Array }> = [];
  let soleError = 0;
  const steps = Math.round(MOTIONS[name].seconds * fps);
  for (let f = 0; f < steps; f++) {
    const s = player.advance(dt);
    normal.set(s.normal.x, s.normal.y, s.normal.z);
    anim.tilt.update(s, dt);
    anim.update(s, normal, dt, player.ground, player.timeToLand);
    // Joint rotations: locals under the parent; the pelvis and the board in the heading frame.
    headingYaw(s.heading, yawInv).invert();
    for (let i = 0; i < n; i++) {
      const p = rig.parent[i] ?? -1;
      if (i === pelvis || p < 0) nowQ[i]?.copy(yawInv).multiply(rig.modelQ[i] as Quaternion);
      else nowQ[i]?.copy(rig.modelQ[p] as Quaternion).invert().multiply(rig.modelQ[i] as Quaternion);
    }
    nowQ[n]?.copy(yawInv).multiply(gearQ);
    headNow.copy(rig.modelP[head] as Vector3).applyQuaternion(yawInv);
    if (f > 0) {
      headMove.subVectors(headNow, headPrev);
      if (player.t >= 0.5) {
        if (headMove.length() > headStep) {
          headStep = headMove.length();
          headStepAt = player.t;
        }
        const pop = f > 1 ? tmpV.subVectors(headMove, headMovePrev).length() : 0;
        if (pop > headPop) {
          headPop = pop;
          headPopAt = player.t;
        }
      }
      headMovePrev.copy(headMove);
    }
    headPrev.copy(headNow);
    const delta = new Float64Array(slots);
    const jump = new Float64Array(slots);
    for (let i = 0; i < slots; i++) {
      const q = nowQ[i] as Quaternion;
      if (f > 0) {
        turnVector(prevQ[i] as Quaternion, q, w);
        delta[i] = w.length();
        jump[i] = f > 1 ? tmpV.subVectors(w, prevW[i] as Vector3).length() : 0;
        prevW[i]?.copy(w);
      }
      prevQ[i]?.copy(q);
    }
    frames.push({ t: player.t, delta, jump });
    // Boot soles on the bindings.
    for (const ft of feet) {
      const dq = tmpQ.copy(rig.modelQ[ft.foot] as Quaternion).multiply(tmpR.copy(rig.bindQ[ft.foot] as Quaternion).invert());
      const sole = tmpV.copy(ft.sole).sub(rig.bindP[ft.foot] as Vector3).applyQuaternion(dq).add(rig.modelP[ft.foot] as Vector3);
      const binding = board
        ? new Vector3(ft.x, STANCE.soleHeight, 0).applyQuaternion(board.boardQ).add(board.boardPos)
        : new Vector3(-SKI.mount, SKI.stack, 0).applyQuaternion((skis as SkiAnimator).skiQ[ft.k] as Quaternion).add((skis as SkiAnimator).skiPos[ft.k] as Vector3);
      soleError = Math.max(soleError, sole.distanceTo(binding));
    }
  }
  const marks = player.marks.filter((m) => m.t > 0.05);
  const peak = (inside: (t: number) => boolean): JointPeak => {
    let delta = 0;
    let deltaBone = '';
    let deltaAt = 0;
    let jump = 0;
    let jumpBone = '';
    let jumpAt = 0;
    // The first two frames have no history; the first half second settles from the bind pose.
    for (const fr of frames) {
      if (fr.t < 0.5 || !inside(fr.t)) continue;
      for (let i = 0; i < slots; i++) {
        if ((fr.delta[i] ?? 0) > delta) {
          delta = fr.delta[i] ?? 0;
          deltaBone = names[i] ?? '';
          deltaAt = fr.t;
        }
        if ((fr.jump[i] ?? 0) > jump) {
          jump = fr.jump[i] ?? 0;
          jumpBone = names[i] ?? '';
          jumpAt = fr.t;
        }
      }
    }
    return { delta, deltaBone, deltaAt, jump, jumpBone, jumpAt };
  };
  const nearMark = (t: number): boolean => marks.some((m) => t >= m.t - WINDOW.before && t <= m.t + WINDOW.after);
  return { name, transitions: peak(nearMark), whole: peak(() => true), soleError, headStep, headStepAt, headPop, headPopAt, marks, frames: frames.length };
}

/** One table row, in degrees per frame. */
export function row(m: MotionMeasure): string {
  const deg = (r: number): string => ((r * 180) / Math.PI).toFixed(1);
  const t = m.transitions;
  const w = m.whole;
  return `| ${m.name} | ${deg(t.delta)} (${t.deltaBone} @${t.deltaAt.toFixed(2)}s) | ${deg(t.jump)} (${t.jumpBone} @${t.jumpAt.toFixed(2)}s) | ${deg(w.delta)} (${w.deltaBone} @${w.deltaAt.toFixed(2)}s) | ${deg(w.jump)} (${w.jumpBone} @${w.jumpAt.toFixed(2)}s) | ${(m.soleError * 1000).toFixed(1)} mm | ${(m.headStep * 1000).toFixed(0)} mm @${m.headStepAt.toFixed(2)}s, pop ${(m.headPop * 1000).toFixed(0)} mm @${m.headPopAt.toFixed(2)}s | ${m.marks.map((k) => `${k.what}@${k.t.toFixed(2)}`).join('; ')} |`;
}
