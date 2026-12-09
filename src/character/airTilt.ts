// The drawn rider's tilt in the air: flips, rolls and the off-axis part of
// corks, rodeos and misties (docs/INTERFACES.md, "Tricks").
//
// The physics gives `airTilt`, the whole rider's rotation in the heading
// frame, applied after the heading: drawn rotation = yaw(heading) * airTilt.
// The heading frame has x along the nose, y up and z towards the toe edge (the
// skis' right), and yaw(heading) turns +x onto the nose (cos h, 0, sin h): a
// turn of -heading about world up. Flip and roll are on the rider's body axes:
// the flip (a somersault, + front: the head goes forward over the chest side)
// turns about the shoulder-to-shoulder axis, the roll (a cartwheel) about the
// chest-to-back axis. A snowboarder faces the toe edge, so the flip turns about
// the board's length (+flip about +x tips the head towards +z) and the roll
// about its width (+roll, the nose going down, is -roll about +z). A skier faces
// the tips: the flip is -flip about +z (head towards the tips) and the roll,
// towards the skier's right, +roll about +x. Riding switch on skis the chest
// faces -x, so both turn the other way.
//
// The animators already pose the body in the heading frame (the yaw is in
// their body frame), so the rider model only has to add the world-space tilt
// W = yaw(h) * airTilt * yaw(h)^-1 about the pivot, PHYS.comHeight above the
// physics position along world up: W * yaw(h) = yaw(h) * airTilt.
//
// On the snow the tilt is identity. A landing judged clean may still be a few
// degrees off upright when it touches down (and the frame view snaps the tilt
// to the latest step when the mode changes), so the drawn tilt settles to
// upright over a few hundredths of a second instead of jumping there.

import { Quaternion, Vector3 } from 'three';
import { PHYS, type RiderState } from '../physics/physics.ts';

export const AIR_TILT = {
  /** How fast a tilt left over at touchdown settles upright on the snow, and after a crash (1/s). */
  settleLand: 16,
  settleCrash: 6,
  /** Below this angle (rad) a settling tilt is identity. */
  snap: 1e-4,
} as const;

const UP = new Vector3(0, 1, 0);
const X = new Vector3(1, 0, 0);
const Z = new Vector3(0, 0, 1);
const scratch = { yaw: new Quaternion(), inv: new Quaternion(), roll: new Quaternion() };

/** yaw(heading): the turn of the heading frame's +x onto the nose (cos h, 0, sin h). */
export function headingYaw(heading: number, out: Quaternion): Quaternion {
  return out.setFromAxisAngle(UP, -heading);
}

/**
 * World-space tilt about the pivot that turns a rider drawn at `heading` into
 * yaw(heading) * airTilt. Returns identity for a tilt that is not a finite,
 * non-zero quaternion.
 */
export function worldTilt(heading: number, airTilt: RiderState['airTilt'], out: Quaternion): Quaternion {
  const { x, y, z, w } = airTilt;
  const len = Math.hypot(x, y, z, w);
  if (!(len > 1e-9) || !Number.isFinite(len)) return out.identity();
  out.set(x / len, y / len, z / len, w / len);
  const yaw = headingYaw(heading, scratch.yaw);
  return out.premultiply(yaw).multiply(scratch.inv.copy(yaw).invert());
}

/**
 * Heading-frame tilt from a flip (somersault) then a roll (cartwheel) on the
 * rider's body axes, radians with the contract's signs. `stance` is the skier's
 * (-1 riding switch); a snowboarder faces the toe edge either way.
 */
export function tiltFrom(flip: number, roll: number, discipline: RiderState['discipline'], out: Quaternion, stance = 1): Quaternion {
  if (discipline === 'ski') {
    const f = stance < 0 ? -1 : 1;
    out.setFromAxisAngle(Z, -flip * f);
    return out.multiply(scratch.roll.setFromAxisAngle(X, roll * f));
  }
  out.setFromAxisAngle(X, flip);
  return out.multiply(scratch.roll.setFromAxisAngle(Z, -roll));
}

/** The pivot's height above the physics position (m). */
export const PIVOT = new Vector3(0, PHYS.comHeight, 0);

/**
 * The drawn tilt of one rider: exactly the physics' in the air, settling to
 * upright on the snow. `q` is the world-space tilt about the pivot and `offset`
 * where the model's origin goes relative to the physics position.
 */
export class DrawnTilt {
  readonly q = new Quaternion();
  readonly offset = new Vector3();
  /** True while the tilt is exactly identity (the model is drawn as before tricks existed). */
  upright = true;
  private readonly target = new Quaternion();
  private readonly inv = new Quaternion();
  private readonly up = new Vector3(0, 1, 0);

  update(s: RiderState, dt: number): void {
    if (s.mode === 'air') {
      this.q.copy(worldTilt(s.heading, s.airTilt, this.target));
    } else if (!this.upright && dt > 0) {
      const rate = s.mode === 'crashed' ? AIR_TILT.settleCrash : AIR_TILT.settleLand;
      this.q.slerp(this.target.identity(), 1 - Math.exp(-rate * dt));
    }
    const angle = 2 * Math.acos(Math.min(1, Math.abs(this.q.w)));
    this.upright = angle < AIR_TILT.snap;
    if (this.upright) this.q.identity();
    this.inv.copy(this.q).invert();
    this.up.set(0, 1, 0).applyQuaternion(this.inv);
    // Model origin: the pivot stays where it is, so origin = pivot - W * pivot.
    this.offset.copy(PIVOT).applyQuaternion(this.q).negate().add(PIVOT);
  }

  reset(): void {
    this.q.identity();
    this.offset.set(0, 0, 0);
    this.up.set(0, 1, 0);
    this.inv.identity();
    this.upright = true;
  }

  /** A model-space point as an offset from the physics position in the world, as drawn. */
  toWorld(p: Vector3, out: Vector3): Vector3 {
    if (this.upright) return out.copy(p);
    return out.copy(p).applyQuaternion(this.q).add(this.offset);
  }

  /** A world-space direction in model space. */
  dirToModel(d: Vector3, out: Vector3): Vector3 {
    return this.upright ? out.copy(d) : out.copy(d).applyQuaternion(this.inv);
  }

  /** World up in model space. */
  get modelUp(): Vector3 {
    return this.up;
  }
}

/**
 * Keeps a model-space point at least `clearance` above the snow where it is
 * drawn, moving it along world up (as drawn). `pos` is the physics position.
 */
export function keepAbove(tilt: DrawnTilt, p: Vector3, pos: { x: number; y: number; z: number }, heightAt: (x: number, z: number) => number, clearance: number, scratchV: Vector3): void {
  const w = tilt.toWorld(p, scratchV);
  const floor = heightAt(pos.x + w.x, pos.z + w.z) - pos.y + clearance;
  if (w.y >= floor) return;
  const up = tilt.modelUp;
  // Moving p by d along model "up" moves it by d * |up| = d along world up.
  p.addScaledVector(up, floor - w.y);
}
