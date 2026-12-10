// Inertialization: how every pose transition is blended.
//
// A crossfade starts moving at full speed the instant it begins, so each joint's
// angular velocity jumps at the switch, and the switch is what the eye catches.
// Inertialization (David Bollo, "Inertialization: High-Performance Animation
// Transitions in Gears of War", GDC 2018; the critically damped form from
// Daniel Holden, "Dead Blending", theorangeduck.com/page/dead-blending, and
// "Spring-It-On") plays only the new pose from the moment of the switch, and
// keeps on top of it the offset from where the old one left each joint: its
// rotation, position and velocity. The offset then decays to zero on a
// critically damped spring, so each joint carries on at the speed it had and
// eases into the new pose.
//
// It works on the skeleton the animator has just solved. Each slot is one
// bone's rotation under its parent (the pelvis's, and the board's or skis', in
// the heading's frame, so a spin's own yaw is not an offset), and the pelvis's
// and the gear's position. The legs are left out: once the hips and the gear
// have their offsets, the animator solves the legs again, so the boots never
// leave the bindings during a blend.
//
// A transition is either named by the animator (a mode change, a grab, a
// switch of stance) or found here: a joint of the new pose whose speed changes
// in one frame by more than any limb's does (`INERTIA.spikeRate`).

import { Quaternion, Vector3 } from 'three';
import { decayVec, quatToVec, vecToQuat } from './springs.ts';
import type { Rig } from './rig.ts';

export const INERTIA = {
  /** Half-life of the offsets' decay (s): about how long a transition takes to settle half way. */
  halflife: 0.09,
  /** A slower one for a fall: the body goes down over a longer time. */
  crashHalflife: 0.14,
  /** A joint of the new pose whose angular velocity changes by more than this in one frame has jumped (rad/s). */
  spikeRate: 16,
  /** The same for a pose position's velocity (m/s). */
  spikeSpeed: 4,
} as const;

/** A rigid piece of gear posed with the body (the board): its rotation and position in model space, written in place. */
export interface GearSlot {
  readonly q: Quaternion;
  readonly p: Vector3;
}

interface Slot {
  /** Bone index, or -1 for a gear slot. */
  readonly bone: number;
  /** Parent bone, or -1 when the slot is in the heading frame (the pelvis's parent is the fixed root). */
  readonly parent: number;
  readonly inSlots: boolean;
  readonly gear: GearSlot | null;
  readonly hasPos: boolean;
  /** Whether a jump in this joint's speed counts as a transition (no for designed fast moves). */
  readonly watch: boolean;
  /** This frame's source and output, and the last frame's output (local or heading frame). */
  readonly src: Quaternion;
  readonly srcPrev: Quaternion;
  readonly out: Quaternion;
  readonly outPrev: Quaternion;
  readonly srcP: Vector3;
  readonly srcPPrev: Vector3;
  readonly outP: Vector3;
  readonly outPPrev: Vector3;
  /** Output's angular and linear velocity (last frame). */
  readonly w: Vector3;
  readonly vp: Vector3;
  /** The source's angular and linear velocity: this frame's, and the frame before's (the new pose's speed at a switch). */
  readonly sw: Vector3;
  readonly svp: Vector3;
  readonly swPrev: Vector3;
  readonly svpPrev: Vector3;
  /** The offset (scaled axis-angle, and a position) and its velocity. */
  readonly x: Vector3;
  readonly xv: Vector3;
  readonly xp: Vector3;
  readonly xpv: Vector3;
}

function slot(bone: number, parent: number, inSlots: boolean, gear: GearSlot | null, hasPos: boolean, watch: boolean): Slot {
  return {
    bone,
    parent,
    inSlots,
    gear,
    hasPos,
    watch,
    src: new Quaternion(),
    srcPrev: new Quaternion(),
    out: new Quaternion(),
    outPrev: new Quaternion(),
    srcP: new Vector3(),
    srcPPrev: new Vector3(),
    outP: new Vector3(),
    outPPrev: new Vector3(),
    w: new Vector3(),
    vp: new Vector3(),
    sw: new Vector3(),
    svp: new Vector3(),
    swPrev: new Vector3(),
    svpPrev: new Vector3(),
    x: new Vector3(),
    xv: new Vector3(),
    xp: new Vector3(),
    xpv: new Vector3(),
  };
}

const t = { q: new Quaternion(), r: new Quaternion(), h: new Quaternion(), hi: new Quaternion(), v: new Vector3() };

export class PoseInertializer {
  /** Transitions so far (for tests and the studio). */
  transitions = 0;
  /** True while any offset is still being decayed. */
  active = false;
  private readonly slots: Slot[] = [];
  private readonly model: Quaternion[];
  private readonly pelvis: number;
  private primed = false;
  private halflife: number = INERTIA.halflife;
  /** A switch was taken last frame: its jump is still in the source's speed, so this frame looks for none. */
  private justStarted = false;

  /**
   * `skip`: bones left to the animator (the legs, solved again after the
   * blend). `gear`: rigid gear in model space. `pelvis` is the one bone whose
   * position is blended too. `quiet`: bones (with everything under them)
   * whose sudden speed is a designed move, not a seam, so it starts no blend
   * on its own (the skier's arms, which snap a pole forward to plant it);
   * a named transition still blends them.
   */
  constructor(rig: Rig, pelvis: number, skip: ReadonlySet<number>, gear: readonly GearSlot[], quiet: ReadonlySet<number> = new Set()) {
    this.pelvis = pelvis;
    this.model = rig.bones.map(() => new Quaternion());
    const included = new Set<number>();
    for (let i = 0; i < rig.bones.length; i++) {
      if (skip.has(i)) continue;
      // Nothing under a skipped bone either: it follows its parent's solve.
      let p = rig.parent[i] ?? -1;
      let underSkip = false;
      let watch = !quiet.has(i);
      while (p >= 0) {
        if (skip.has(p)) underSkip = true;
        if (quiet.has(p)) watch = false;
        p = rig.parent[p] ?? -1;
      }
      if (underSkip) continue;
      const parent = rig.parent[i] ?? -1;
      // The pelvis (and anything else under a bone that is not blended) is blended in the heading frame.
      const inSlots = parent >= 0 && included.has(parent);
      if (!inSlots && i !== pelvis) continue;
      included.add(i);
      this.slots.push(slot(i, inSlots ? parent : -1, inSlots, null, i === pelvis, watch));
    }
    for (const g of gear) this.slots.push(slot(-1, -1, false, g, true, true));
  }

  /** The next apply starts afresh from the pose it is given. */
  reset(): void {
    this.primed = false;
    this.active = false;
    for (const s of this.slots) {
      s.x.set(0, 0, 0);
      s.xv.set(0, 0, 0);
      s.xp.set(0, 0, 0);
      s.xpv.set(0, 0, 0);
    }
  }

  /**
   * Blends the pose the animator has just solved (after a fresh FK pass) with
   * the offsets, and drives the rig and the gear to the result. `transition`
   * names a switch this frame; `heading` is the frame the pelvis and gear are
   * blended in. Returns whether anything was offset (the legs then need
   * solving again).
   */
  apply(rig: Rig, heading: number, dt: number, transition: boolean, crash = false): boolean {
    const h = t.h.setFromAxisAngle(UP, -heading);
    const hi = t.hi.copy(h).invert();
    // 1. Read the new pose.
    for (const s of this.slots) {
      s.srcPrev.copy(s.src);
      s.srcPPrev.copy(s.srcP);
      if (s.gear) {
        s.src.copy(hi).multiply(s.gear.q);
        s.srcP.copy(s.gear.p).applyQuaternion(hi);
      } else if (s.inSlots) {
        s.src.copy(rig.modelQ[s.parent] as Quaternion).invert().multiply(rig.modelQ[s.bone] as Quaternion);
      } else {
        s.src.copy(hi).multiply(rig.modelQ[s.bone] as Quaternion);
        if (s.hasPos) s.srcP.copy(rig.modelP[s.bone] as Vector3).applyQuaternion(hi);
      }
      if (s.src.dot(s.srcPrev) < 0) s.src.set(-s.src.x, -s.src.y, -s.src.z, -s.src.w);
    }
    if (!this.primed) {
      for (const s of this.slots) {
        s.out.copy(s.src);
        s.outPrev.copy(s.src);
        s.outP.copy(s.srcP);
        s.outPPrev.copy(s.srcP);
        s.w.set(0, 0, 0);
        s.vp.set(0, 0, 0);
        s.sw.set(0, 0, 0);
        s.svp.set(0, 0, 0);
      }
      this.primed = true;
      this.active = false;
      return false;
    }
    const step = Math.max(1e-4, dt);
    // The source's own speed, this frame and the frame before.
    for (const s of this.slots) {
      s.swPrev.copy(s.sw);
      s.svpPrev.copy(s.svp);
      quatToVec(t.q.copy(s.src).multiply(t.r.copy(s.srcPrev).invert()), s.sw).divideScalar(step);
      if (s.hasPos) s.svp.subVectors(s.srcP, s.srcPPrev).divideScalar(step);
    }
    // 2. A jump in the new pose that nobody named is a transition too: a joint whose speed changes by
    //    more in one frame than any limb's does (a fast but steady motion is not one).
    let start = transition;
    if (!start && !this.justStarted) {
      for (const s of this.slots) {
        if (!s.watch) continue;
        if (t.v.subVectors(s.sw, s.swPrev).length() > INERTIA.spikeRate || (s.hasPos && t.v.subVectors(s.svp, s.svpPrev).length() > INERTIA.spikeSpeed)) {
          start = true;
          break;
        }
      }
    }
    // 3. At a transition the offset is where the old motion would be now (the last output carried on at
    //    its speed for one frame) less the new pose, and its velocity is the old speed less the new pose's
    //    (taken from the frame before the switch, since this frame's source speed is the jump itself).
    //    So the output carries straight on through the switch: no stall, and no catch-up after one.
    if (start) {
      this.transitions++;
      this.halflife = crash ? INERTIA.crashHalflife : INERTIA.halflife;
      for (const s of this.slots) {
        const ahead = vecToQuat(t.v.copy(s.w).multiplyScalar(step), t.q).multiply(s.outPrev);
        quatToVec(ahead.multiply(t.r.copy(s.src).invert()), s.x);
        s.xv.subVectors(s.w, s.swPrev);
        if (s.hasPos) {
          s.xp.copy(s.outPPrev).addScaledVector(s.vp, step).sub(s.srcP);
          s.xpv.subVectors(s.vp, s.svpPrev);
        }
      }
      this.active = true;
    }
    this.justStarted = start;
    if (this.active && !start) {
      // 4. Decay the offsets.
      let left = 0;
      for (const s of this.slots) {
        decayVec(s.x, s.xv, this.halflife, step);
        if (s.hasPos) decayVec(s.xp, s.xpv, this.halflife, step);
        left = Math.max(left, s.x.lengthSq(), s.xv.lengthSq() * 1e-4, s.xp.lengthSq(), s.xpv.lengthSq() * 1e-4);
      }
      if (left < 1e-12) {
        this.active = false;
        for (const s of this.slots) {
          s.x.set(0, 0, 0);
          s.xv.set(0, 0, 0);
          s.xp.set(0, 0, 0);
          s.xpv.set(0, 0, 0);
        }
      }
    }
    // 5. Output = offset on top of the new pose; its velocity for the next transition.
    for (const s of this.slots) {
      if (this.active) {
        s.out.copy(vecToQuat(s.x, t.q)).multiply(s.src).normalize();
        if (s.hasPos) s.outP.addVectors(s.srcP, s.xp);
      } else {
        s.out.copy(s.src);
        s.outP.copy(s.srcP);
      }
      if (s.out.dot(s.outPrev) < 0) s.out.set(-s.out.x, -s.out.y, -s.out.z, -s.out.w);
      quatToVec(t.q.copy(s.out).multiply(t.r.copy(s.outPrev).invert()), s.w).divideScalar(step);
      s.outPrev.copy(s.out);
      if (s.hasPos) {
        s.vp.subVectors(s.outP, s.outPPrev).divideScalar(step);
        s.outPPrev.copy(s.outP);
      }
    }
    if (!this.active) return false;
    // 6. Drive the rig and the gear, parents first.
    for (const s of this.slots) {
      if (s.gear) {
        s.gear.q.copy(h).multiply(s.out);
        s.gear.p.copy(s.outP).applyQuaternion(h);
        continue;
      }
      const m = this.model[s.bone] as Quaternion;
      if (s.inSlots) m.copy(this.model[s.parent] as Quaternion).multiply(s.out);
      else m.copy(h).multiply(s.out);
      rig.setModelRotation(s.bone, m);
      if (s.bone === this.pelvis) rig.setModelPosition(s.bone, t.v.copy(s.outP).applyQuaternion(h));
    }
    return true;
  }
}

const UP = new Vector3(0, 1, 0);
