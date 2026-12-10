// Critically damped springs for the procedural layer, and the fixed clock
// they run on.
//
// The closed forms are Daniel Holden's, from "Spring-It-On: The Game Developer's
// Spring-Roll-Call" (theorangeduck.com/page/spring-roll-call, 2021): a
// critically damped spring-damper solved exactly for a step of any length, so
// it never overshoots a step change, never goes unstable, and its velocity is
// continuous whatever the target does. Each spring is set by its half-life: the
// time it takes to cover half the distance to a still target.
//
// The springs run on a fixed 120 Hz clock (the physics' own step) inside the
// character, with each frame's target eased in across the ticks the frame
// spans, and each frame samples them between the last two ticks (Glenn
// Fiedler's "Fix Your Timestep!"). So the motion is the same at 30, 60 or 144
// frames a second, and never snaps from one frame to the next.

import { Quaternion, Vector3 } from 'three';

/** The springs' tick (s): the physics' fixed step. */
export const SPRING_TICK = 1 / 120;

/** Damping (1/s) of a critically damped spring with this half-life (s). */
export function halflifeToDamping(halflife: number): number {
  return (4 * Math.LN2) / (halflife + 1e-5);
}

/** A scalar's position and velocity. */
export interface SpringState {
  x: number;
  v: number;
}

/** One exact step of a critically damped spring towards a still goal (Holden, simple_spring_damper_exact). */
export function springStep(s: SpringState, goal: number, halflife: number, dt: number): void {
  const y = halflifeToDamping(halflife) / 2;
  const j0 = s.x - goal;
  const j1 = s.v + j0 * y;
  const e = Math.exp(-y * dt);
  s.x = e * (j0 + j1 * dt) + goal;
  s.v = e * (s.v - j1 * y * dt);
}

/** One exact step of a critically damped decay to zero (Holden, decay_spring_damper_exact): an inertialization offset. */
export function decayStep(s: SpringState, halflife: number, dt: number): void {
  const y = halflifeToDamping(halflife) / 2;
  const j1 = s.v + s.x * y;
  const e = Math.exp(-y * dt);
  s.x = e * (s.x + j1 * dt);
  s.v = e * (s.v - j1 * y * dt);
}

/** The same decay on a vector offset and its velocity, in place. */
export function decayVec(x: Vector3, v: Vector3, halflife: number, dt: number): void {
  const y = halflifeToDamping(halflife) / 2;
  const e = Math.exp(-y * dt);
  const jx = v.x + x.x * y;
  const jy = v.y + x.y * y;
  const jz = v.z + x.z * y;
  x.set(e * (x.x + jx * dt), e * (x.y + jy * dt), e * (x.z + jz * dt));
  v.set(e * (v.x - jx * y * dt), e * (v.y - jy * y * dt), e * (v.z - jz * y * dt));
}

/** Scaled axis-angle (axis times angle, rad) of a unit quaternion, on the short way round. */
export function quatToVec(q: Quaternion, out: Vector3): Vector3 {
  const sgn = q.w < 0 ? -1 : 1;
  const x = q.x * sgn;
  const y = q.y * sgn;
  const z = q.z * sgn;
  const w = q.w * sgn;
  const s = Math.hypot(x, y, z);
  if (s < 1e-9) return out.set(2 * x, 2 * y, 2 * z);
  const angle = 2 * Math.atan2(s, w);
  return out.set(x, y, z).multiplyScalar(angle / s);
}

/** The unit quaternion of a scaled axis-angle (rad). */
export function vecToQuat(v: Vector3, out: Quaternion): Quaternion {
  const angle = v.length();
  if (angle < 1e-9) return out.set(v.x / 2, v.y / 2, v.z / 2, 1).normalize();
  const s = Math.sin(angle / 2) / angle;
  return out.set(v.x * s, v.y * s, v.z * s, Math.cos(angle / 2));
}

/** Smooth minimum of a and b over a blend width k (m): the lower one, with no kink where they cross. */
export function smoothMin(a: number, b: number, k: number): number {
  const h = Math.max(0, Math.min(1, 0.5 + (0.5 * (b - a)) / k));
  return b + (a - b) * h - k * h * (1 - h);
}

/** Counts the fixed ticks a frame spans and where the frame falls between the last two. */
export class SpringClock {
  /** Ticks the last advance ran, and the share of a tick the frame sits past the last one (0..1). */
  ticks = 0;
  alpha = 1;
  private acc = 0;

  /** Moves on by a frame of `dt` seconds; returns how many ticks to run (0 when the frame falls inside one). */
  advance(dt: number): number {
    this.acc += Math.max(0, dt);
    const n = Math.floor(this.acc / SPRING_TICK + 1e-9);
    this.acc = Math.max(0, this.acc - n * SPRING_TICK);
    this.ticks = n;
    this.alpha = Math.min(1, this.acc / SPRING_TICK);
    return n;
  }

  reset(): void {
    this.acc = 0;
    this.ticks = 0;
    this.alpha = 1;
  }
}

/**
 * A scalar on the tick clock: each frame its goal is eased in from the last
 * frame's across the ticks run, and the value read is between the last two
 * ticks by the clock's alpha.
 */
export class TickedSpring {
  readonly halflife: number;
  value = 0;
  private readonly s: SpringState = { x: 0, v: 0 };
  private prev = 0;
  private lastGoal = 0;

  constructor(halflife: number) {
    this.halflife = halflife;
  }

  /** Puts the spring at rest on `x`. */
  snap(x: number): void {
    this.s.x = x;
    this.s.v = 0;
    this.prev = x;
    this.lastGoal = x;
    this.value = x;
  }

  update(clock: SpringClock, goal: number, halflife = this.halflife): number {
    const n = clock.ticks;
    for (let k = 1; k <= n; k++) {
      this.prev = this.s.x;
      springStep(this.s, this.lastGoal + (goal - this.lastGoal) * (k / n), halflife, SPRING_TICK);
    }
    this.lastGoal = goal;
    this.value = this.prev + (this.s.x - this.prev) * clock.alpha;
    return this.value;
  }

  get velocity(): number {
    return this.s.v;
  }
}

const qs = { a: new Quaternion(), b: new Quaternion(), goal: new Quaternion(), v: new Vector3(), j: new Vector3() };

/**
 * An orientation on the tick clock (Holden, simple_spring_damper_exact_quat):
 * the offset from the goal, as a scaled axis-angle, and the angular velocity
 * decay together, so a turn eases in and out without a jolt.
 */
export class TickedQuatSpring {
  readonly halflife: number;
  /** The orientation read this frame. */
  readonly value = new Quaternion();
  private readonly x = new Quaternion();
  private readonly prev = new Quaternion();
  private readonly w = new Vector3();
  private readonly lastGoal = new Quaternion();

  constructor(halflife: number) {
    this.halflife = halflife;
  }

  snap(q: Quaternion): void {
    this.x.copy(q);
    this.prev.copy(q);
    this.lastGoal.copy(q);
    this.value.copy(q);
    this.w.set(0, 0, 0);
  }

  update(clock: SpringClock, goal: Quaternion, halflife = this.halflife): Quaternion {
    const n = clock.ticks;
    const y = halflifeToDamping(halflife) / 2;
    const e = Math.exp(-y * SPRING_TICK);
    if (this.lastGoal.dot(goal) < 0) this.lastGoal.set(-this.lastGoal.x, -this.lastGoal.y, -this.lastGoal.z, -this.lastGoal.w);
    for (let k = 1; k <= n; k++) {
      this.prev.copy(this.x);
      const g = qs.goal.copy(this.lastGoal).slerp(goal, k / n);
      // j0 = log(x * goal^-1), j1 = w + j0 * y
      const j0 = quatToVec(qs.a.copy(this.x).multiply(qs.b.copy(g).invert()), qs.v);
      const j1 = qs.j.copy(this.w).addScaledVector(j0, y);
      j0.addScaledVector(j1, SPRING_TICK).multiplyScalar(e);
      this.x.copy(vecToQuat(j0, qs.a)).multiply(g).normalize();
      this.w.addScaledVector(j1, -y * SPRING_TICK).multiplyScalar(e);
    }
    this.lastGoal.copy(goal);
    if (this.prev.dot(this.x) < 0) this.prev.set(-this.prev.x, -this.prev.y, -this.prev.z, -this.prev.w);
    this.value.copy(this.prev).slerp(this.x, clock.alpha);
    return this.value;
  }
}
