// Cheap secondary motion for the jacket: the hem and the hood each hang on a
// damped spring off the bone they are sewn to. The spring is pushed by what
// the rider's body does that the cloth does not: the anchor's acceleration
// (a landing drops the hem, freefall lets it float, a hard edge change swings
// it out), the wind of the rider's own speed (the hem and hood stream back,
// fluttering), and spin (the hem flares out from the body). The front of the
// hem also tents over each thigh as it swings forward (a kinematic offset, no
// spring): the jacket follows the pelvis only, so without it the pants' thighs
// push through the hem whenever the hips flex. Folded further, knees to the
// chest in a flip's tuck, the band of jacket that hung round the upper thighs
// would stand out empty as an open tube: there the hem rides up towards the
// waist and draws in round the hips instead (also kinematic).
//
// The fabric shader adds the offsets before skinning, weighted per vertex by
// the swing weights baked into the _cloth attribute, so they are expressed in
// the anchor bone's bind frame. Fixed 240 Hz substeps keep the springs the same
// at any frame rate.

import { Quaternion, Vector3 } from 'three';

export interface SwingSpring {
  /** Natural frequency, Hz. */
  readonly freq: number;
  /** Damping ratio (1 = critical). */
  readonly damping: number;
  /** Largest offset, metres. */
  readonly max: number;
  /** Wind push per (m/s)^2 of airspeed, m/s^2. */
  readonly drag: number;
  /** Flutter amplitude at full speed, m/s^2. */
  readonly flutter: number;
}

export const HEM_SPRING: SwingSpring = { freq: 2.4, damping: 0.35, max: 0.07, drag: 0.016, flutter: 2.5 };
export const HOOD_SPRING: SwingSpring = { freq: 1.8, damping: 0.3, max: 0.06, drag: 0.012, flutter: 3.5 };

/** The hem's flare per (rad/s)^2 of spin, metres, and its cap. */
const FLARE_PER_SPIN2 = 0.0011;
const FLARE_MAX = 0.05;
/** How far the front of the hem tents forward and up over a thigh swung fully forward, metres. */
export const HEM_TENT = { forward: 0.2, up: 0.06 } as const;
const THIGH_BIND_DIR = new Vector3(0, -1, 0);
const tentQ = new Quaternion();

/**
 * The tent of the hem's front over one thigh, in the pelvis' bind frame: zero
 * while the thigh hangs straight down from the pelvis or swings back, growing
 * with the sine of its swing forward. Rotations are each bone's from its bind
 * pose to now, in the same (model) space.
 */
export function hemTent(pelvis: Quaternion, thigh: Quaternion, out: Vector3): Vector3 {
  const d = out.copy(THIGH_BIND_DIR).applyQuaternion(tentQ.copy(pelvis).invert().multiply(thigh));
  const forward = Math.max(0, Math.min(1, d.z));
  return out.set(0, HEM_TENT.up * forward, HEM_TENT.forward * forward);
}

/**
 * The hem riding up in a deep fold: the thighs' swing from hanging (rad, from
 * the pelvis' frame) over which it comes in, how far the hem's edge rises
 * towards the waist along the pelvis (m) and how far it draws in round the hips
 * (m). Riding (40 to 50 degrees) and a landing's crouch stay
 * below `from` (106 degrees; a ski landing reaches about 102); a flip's tuck folds
 * about 120 (board) to 145 degrees (skis).
 */
export const HEM_TUCK = { from: 1.85, full: 2.25, rise: 0.13, cinch: 0.045 } as const;
const tuckDir = new Vector3();

/** How far (0..1) the hem rides up for these thighs, from both thighs' swing forward and up in the pelvis' frame. */
export function hemTuck(pelvis: Quaternion, thighL: Quaternion, thighR: Quaternion): number {
  const inv = tentQ.copy(pelvis).invert();
  const fold = (thigh: Quaternion): number => {
    const d = tuckDir.copy(THIGH_BIND_DIR).applyQuaternion(thigh).applyQuaternion(inv);
    return Math.acos(Math.max(-1, Math.min(1, -d.y)));
  };
  const angle = (fold(thighL) + fold(thighR)) / 2;
  const t = Math.max(0, Math.min(1, (angle - HEM_TUCK.from) / (HEM_TUCK.full - HEM_TUCK.from)));
  return t * t * (3 - 2 * t);
}

/** Accelerations beyond this are clamped (teleports, restarts, single-frame spikes), m/s^2. */
const MAX_ACCEL = 45;
/** An anchor that lands further than this from where its last velocity was taking it was teleported (a restart, a respawn): the cloth starts at rest. */
const TELEPORT = 2;
const SUBSTEP = 1 / 240;
/** Airspeed at which the flutter is full, m/s. */
const FLUTTER_SPEED = 22;

class Spring {
  /** World-space offset of the cloth from its rest shape. */
  readonly x = new Vector3();
  readonly v = new Vector3();
  private readonly lastAnchor = new Vector3();
  private readonly anchorVel = new Vector3();
  private readonly accel = new Vector3();
  private readonly force = new Vector3();
  private readonly expected = new Vector3();
  private primed = 0;
  private phase = 0;
  private readonly k: SwingSpring;

  constructor(k: SwingSpring) {
    this.k = k;
  }

  reset(): void {
    this.x.set(0, 0, 0);
    this.v.set(0, 0, 0);
    this.primed = 0;
  }

  step(anchor: Vector3, dt: number, seed: number): void {
    if (this.primed > 0 && this.expected.copy(this.lastAnchor).addScaledVector(this.anchorVel, dt).distanceTo(anchor) > TELEPORT) this.reset();
    if (this.primed === 0) {
      this.lastAnchor.copy(anchor);
      this.anchorVel.set(0, 0, 0);
      this.primed = 1;
      return;
    }
    const vx = (anchor.x - this.lastAnchor.x) / dt;
    const vy = (anchor.y - this.lastAnchor.y) / dt;
    const vz = (anchor.z - this.lastAnchor.z) / dt;
    this.lastAnchor.copy(anchor);
    // The first frame has no previous velocity to difference against.
    if (this.primed === 1) this.accel.set(0, 0, 0);
    else this.accel.set((vx - this.anchorVel.x) / dt, (vy - this.anchorVel.y) / dt, (vz - this.anchorVel.z) / dt).clampLength(0, MAX_ACCEL);
    this.anchorVel.set(vx, vy, vz);
    this.primed = 2;

    // Cloth feels the body's acceleration backwards, and the air going past.
    const speed = this.anchorVel.length();
    this.force.copy(this.accel).negate().addScaledVector(this.anchorVel, -this.k.drag * speed);
    const w = 2 * Math.PI * this.k.freq;
    const steps = Math.max(1, Math.ceil(dt / SUBSTEP));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      this.phase += h * (9 + speed * 0.5);
      const f = this.k.flutter * Math.min(1, speed / FLUTTER_SPEED) ** 2;
      // Semi-implicit Euler: stable for these stiffnesses at 240 Hz.
      this.v.x += h * (this.force.x - w * w * this.x.x - 2 * this.k.damping * w * this.v.x + f * Math.sin(this.phase + seed));
      this.v.y += h * (this.force.y - w * w * this.x.y - 2 * this.k.damping * w * this.v.y + f * Math.sin(this.phase * 1.37 + seed * 2.1));
      this.v.z += h * (this.force.z - w * w * this.x.z - 2 * this.k.damping * w * this.v.z + f * Math.sin(this.phase * 0.83 + seed * 3.7));
      this.x.addScaledVector(this.v, h);
      if (this.x.length() > this.k.max) {
        this.x.setLength(this.k.max);
        // Stop moving further out at the limit, so it does not stick there.
        const out = this.v.dot(this.x) / (this.k.max * this.k.max);
        if (out > 0) this.v.addScaledVector(this.x, -out);
      }
    }
  }
}

export class ClothSwing {
  /** The hem's offset in its anchor bone's bind frame (the shader's uHem). */
  readonly hem = new Vector3();
  /** The hood's offset in its anchor bone's bind frame (uHood). */
  readonly hood = new Vector3();
  /** How far the hem flares out from the body, metres. */
  flare = 0;
  private readonly hemSpring = new Spring(HEM_SPRING);
  private readonly hoodSpring = new Spring(HOOD_SPRING);
  private readonly lastFrame = new Quaternion();
  private spin = 0;
  private hasFrame = false;
  private readonly inv = new Quaternion();
  private readonly dq = new Quaternion();

  /**
   * Advances the springs. Anchors are world positions; frames are each anchor
   * bone's rotation from its bind pose to now, in world space.
   */
  update(hemAnchor: Vector3, hemFrame: Quaternion, hoodAnchor: Vector3, hoodFrame: Quaternion, dt: number): void {
    if (!(dt > 0) || !Number.isFinite(dt)) return;
    this.hemSpring.step(hemAnchor, dt, 0.3);
    this.hoodSpring.step(hoodAnchor, dt, 1.9);
    this.hem.copy(this.hemSpring.x).applyQuaternion(this.inv.copy(hemFrame).invert());
    this.hood.copy(this.hoodSpring.x).applyQuaternion(this.inv.copy(hoodFrame).invert());

    // Spin rate of the hem's bone, smoothed (a quarter second), drives the flare.
    if (this.hasFrame) {
      this.dq.copy(hemFrame).multiply(this.inv.copy(this.lastFrame).invert());
      const angle = 2 * Math.acos(Math.min(1, Math.abs(this.dq.w)));
      const rate = angle / dt;
      this.spin += (rate - this.spin) * (1 - Math.exp(-dt / 0.25));
    }
    this.lastFrame.copy(hemFrame);
    this.hasFrame = true;
    this.flare = Math.min(FLARE_MAX, FLARE_PER_SPIN2 * this.spin * this.spin);
  }

  reset(): void {
    this.hemSpring.reset();
    this.hoodSpring.reset();
    this.hem.set(0, 0, 0);
    this.hood.set(0, 0, 0);
    this.flare = 0;
    this.spin = 0;
    this.hasFrame = false;
  }
}
