// The rider camera: a chase view behind the rider and a first-person view from
// the rider's head (C, right stick press, or the touch view button switches).
//
// Everything that moves is a critically damped spring solved exactly over each
// frame (springTo below), so the camera moves the same at 30, 60, 120 or 144 Hz
// and never overshoots. A spring can be given the target's own velocity
// ("lead"): with full lead it follows a steadily moving target with no lag and
// smooths only changes of speed (facets, landings), which is how the chase view
// keeps up at 100 km/h without bobbing over every triangle.
//
// Chase view:
// - It sits behind the direction of travel; its yaw springs towards the travel
//   line, softer in the air so spins read on the rider, not the world.
// - Its height and distance ease out with speed, and the field of view opens a
//   little with speed (capped).
// - Framing: the view pitches so the rider stays in the lower-middle of the
//   frame. In the air it follows the arc and, as the landing nears, pitches
//   towards the predicted touchdown point, keeping the rider within the band.
// - In a crash it holds the line it had and eases back and up, slowly, with a
//   capped turn rate: the tumble plays out in front of a calm camera.
// - Collision: it never goes under the snow or close enough to a slope for the
//   near plane to cut into it, and it rises to keep the rider in sight over a
//   ridge (fast up, slow down).
//
// First-person: the eye rides at head height above the board, looking down the
// travel line and a little down the slope; it rolls with the lean, follows the
// arc in the air and looks to the landing.
//
// Hard landings and crashes add trauma: shake of size trauma squared that
// decays. Shake has a scale (a setting) and is off under reduced motion, which
// also halves the roll and the speed widening of the field of view.

import type { PerspectiveCamera } from 'three';
import { speedOf, type RiderState } from '../physics/physics.ts';

/** The ground the camera keeps clear of: the ground the rider rides (terrain plus kickers). */
export interface CameraGround {
  heightAt(x: number, z: number): number;
}

export type CameraView = 'chase' | 'first';

export interface CameraOptions {
  /** Which view is drawn. */
  readonly view: CameraView;
  /** 0..1 scale on impact shake; 0 turns it off. */
  readonly shake: number;
  /** No shake, half the roll and half the speed widening. Follows the system preference until set. */
  readonly reducedMotion: boolean;
}

export const CAMERA = {
  /** Field of view (degrees): at rest, widening at full speed, the speed it is full at (m/s); first-person the same. */
  fovBase: 60,
  fovSpeed: 9,
  fovFullSpeed: 27.8,
  fpFovBase: 72,
  fpFovSpeed: 8,
  /** Spring rate of the field of view (rad/s). */
  fovRate: 2.2,
  /** Roll per radian of the rider's lean, its cap (rad) and spring rate: chase, then first-person. */
  rollShare: 0.08,
  rollMax: 0.07,
  fpRollShare: 0.32,
  fpRollMax: 0.2,
  rollRate: 5,
  /** Trauma decay (1/s); shake at full trauma: offset (m) and angle (rad); noise frequency (Hz). */
  traumaDecay: 4,
  shakeOffset: 0.22,
  shakeAngle: 0.035,
  shakeHz: 19,
  /**
   * Where the rider's chest sits, as a share of the half frame height below the
   * centre: held in the air, kept within [frameMin, frameMax] always (frameLand
   * replaces frameMin while looking to a landing, so the rider may rise a little
   * above the centre). The framing eases in over takeoff and back out after landing (1/s).
   */
  frameAir: 0.22,
  frameMin: 0.08,
  frameLand: -0.12,
  frameMax: 0.42,
  frameIn: 7,
  frameOut: 2.5,
  /** Height of the rider's chest above the physics position (m). */
  chest: 0.9,
  /** Chase distance and height (m) at rest and per m/s of speed; their spring rate. */
  distance: 6.2,
  distancePerSpeed: 0.08,
  height: 2.3,
  heightPerSpeed: 0.025,
  offsetRate: 2.5,
  /** A crash pulls the chase view back and up this far (m). */
  crashBack: 1.6,
  crashUp: 0.8,
  /** Yaw spring rate (rad/s) on the ground, in the air and in a crash; share of the turn rate it leads by. */
  yawRate: 5.5,
  yawRateAir: 2.2,
  yawRateCrash: 1.2,
  yawLead: 0.3,
  /** Fastest the chase view may turn in a crash (rad/s): no whip as the rider tumbles. */
  crashTurnMax: 0.9,
  /** Anchor (the point the view follows) spring rates: horizontal, vertical on the ground, in the air, in a crash. */
  anchorRate: 18,
  anchorRateY: 9,
  anchorRateYAir: 11,
  anchorRateCrash: 3,
  /** Pitch spring rate (rad/s). */
  pitchRate: 8,
  /** Look-to-landing: starts this many seconds before touchdown, full at `landFull`, after at least `landMinAir` of air. */
  landStart: 1.2,
  landFull: 0.35,
  landMinAir: 0.3,
  landRate: 6,
  /** Closest the eye may come to the snow under and around it (m): more than the near plane's corner (0.5 m near, about 0.9 m). */
  clearance: 1.0,
  /** Radius around the eye checked for a rising slope (m). */
  clearanceReach: 0.9,
  /** Height the sight line from the eye to the rider's chest keeps above the snow (m). */
  sightMargin: 0.35,
  /** The sight line is also kept clear to where the rider will be this many seconds ahead. */
  sightAhead: 0.25,
  /** The eye's lift over a ridge: rises at liftUp, settles back at liftDown (rad/s). */
  liftUp: 20,
  liftDown: 2.5,
  /** First-person: eye height above the board, how much a crouch lowers it, and how far ahead of the head it sits (m). */
  fpEye: 1.62,
  fpCrouch: 0.5,
  fpAhead: 0.55,
  /** First-person: how far below the travel line the view looks (rad) and spring rates (rad/s). */
  fpDown: 0.1,
  fpEyeRate: 30,
  fpEyeRateY: 16,
  fpYawRate: 7,
  fpPitchRate: 6,
  /** A move further than this in one frame is a respawn: the camera starts over there (m). */
  teleport: 25,
} as const;

// ---------------------------------------------------------------------------
// Options: the view, the shake scale and reduced motion. The settings screen
// (agent 08) wires these through setCameraOptions; nothing here persists them.
// ---------------------------------------------------------------------------

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

function systemReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

let options: CameraOptions = { view: 'chase', shake: 1, reducedMotion: systemReducedMotion() };
/** Set once the game sets reduced motion itself; until then it follows the system preference. */
let reducedMotionChosen = false;
const optionListeners = new Set<(o: CameraOptions) => void>();

if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
  const query = window.matchMedia(REDUCED_MOTION_QUERY);
  if (typeof query.addEventListener === 'function') {
    query.addEventListener('change', (e) => {
      if (!reducedMotionChosen) applyOptions({ ...options, reducedMotion: e.matches });
    });
  }
}

function applyOptions(next: CameraOptions): void {
  const changed = next.view !== options.view || next.shake !== options.shake || next.reducedMotion !== options.reducedMotion;
  options = next;
  if (changed) for (const l of optionListeners) l(options);
}

/** The camera options in force. */
export function cameraOptions(): CameraOptions {
  return options;
}

/** Changes some options (invalid values are ignored) and returns the options in force. */
export function setCameraOptions(patch: Partial<CameraOptions>): CameraOptions {
  const view: CameraView = patch.view === 'first' || patch.view === 'chase' ? patch.view : options.view;
  const shake = typeof patch.shake === 'number' && Number.isFinite(patch.shake) ? Math.min(1, Math.max(0, patch.shake)) : options.shake;
  let reducedMotion = options.reducedMotion;
  if (typeof patch.reducedMotion === 'boolean') {
    reducedMotion = patch.reducedMotion;
    reducedMotionChosen = true;
  }
  applyOptions({ view, shake, reducedMotion });
  return options;
}

/** Switches between the chase and first-person views; returns the new one. */
export function toggleCameraView(): CameraView {
  return setCameraOptions({ view: options.view === 'chase' ? 'first' : 'chase' }).view;
}

/** Calls `listener` on every change of the options; returns a function that stops it. */
export function onCameraOptions(listener: (o: CameraOptions) => void): () => void {
  optionListeners.add(listener);
  return () => optionListeners.delete(listener);
}

// ---------------------------------------------------------------------------
// Springs.
// ---------------------------------------------------------------------------

/** One axis of a spring: position and velocity. */
export interface SpringState {
  x: number;
  v: number;
}

/**
 * Advances a critically damped spring of natural frequency `omega` (rad/s) by `dt` seconds towards a
 * target that moved from `from` to `to` over that time. It is solved exactly for a target moving in a
 * straight line over the step, so a stretch of time gives the same result however it is cut into
 * frames, and it never overshoots a target that stops.
 *
 * `lead` (0..1) is the share of the target's own velocity fed to the spring. 1 follows a steadily
 * moving target with no lag and smooths only its changes of speed; 0 is a plain spring, which trails
 * a target moving at speed u by 2 (1 - lead) u / omega.
 */
export function springTo(s: SpringState, from: number, to: number, omega: number, lead: number, dt: number): void {
  if (!(dt > 0) || !Number.isFinite(to) || !Number.isFinite(from)) return;
  const u = (to - from) / dt;
  if (!(omega > 0)) {
    s.x = to;
    s.v = u;
    return;
  }
  // In coordinates moving with the target's steady-state point, the spring is a pure decay.
  const lag = (2 * (1 - lead) * u) / omega;
  const y = s.x - (from - lag);
  const c2 = s.v - u + omega * y;
  const e = Math.exp(-omega * dt);
  const yEnd = (y + c2 * dt) * e;
  s.x = to - lag + yEnd;
  s.v = u + (c2 - omega * (y + c2 * dt)) * e;
}

/** The signed difference b - a wrapped into [-pi, pi]. */
function wrap(d: number): number {
  return d - 2 * Math.PI * Math.round(d / (2 * Math.PI));
}

/** springTo for an angle: the target is taken along the short way round from where the spring is. */
export function springAngle(s: SpringState, from: number, to: number, omega: number, lead: number, dt: number): void {
  const t = s.x + wrap(to - s.x);
  springTo(s, t - wrap(to - from), t, omega, lead, dt);
}

function spring(x = 0): SpringState {
  return { x, v: 0 };
}

function settle(s: SpringState, x: number): void {
  s.x = x;
  s.v = 0;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(a: number, b: number, v: number): number {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Moves `value` towards `target` at an exponential rate (1/s), the same over any split of dt. */
function ease(value: number, target: number, rate: number, dt: number): number {
  return target + (value - target) * Math.exp(-rate * dt);
}

/** Smooth pseudo-noise in [-1, 1] from a time and a channel. */
function noise(t: number, channel: number): number {
  return Math.sin(t * 1.0 + channel * 1.7) * 0.5 + Math.sin(t * 2.31 + channel * 3.1) * 0.3 + Math.sin(t * 4.17 + channel * 5.3) * 0.2;
}

/** Yaw (radians from +x towards +z) of the rider's horizontal travel, or null when barely moving. */
function travelYaw(s: RiderState): number | null {
  const horiz = Math.hypot(s.vel.x, s.vel.z);
  return horiz > 1.5 ? Math.atan2(s.vel.z, s.vel.x) : null;
}

/** Unit offsets of the ring checked around the eye: eight at full reach, four at half. */
const RING: readonly (readonly [number, number])[] = [
  [1, 0], [-1, 0], [0, 1], [0, -1],
  [Math.SQRT1_2, Math.SQRT1_2], [-Math.SQRT1_2, Math.SQRT1_2], [Math.SQRT1_2, -Math.SQRT1_2], [-Math.SQRT1_2, -Math.SQRT1_2],
  [0.5, 0], [-0.5, 0], [0, 0.5], [0, -0.5],
];

/** The snow under and around (x, z): the highest of the point and the ring `reach` metres round it. */
function groundAround(ground: CameraGround, x: number, z: number, reach: number): number {
  let h = ground.heightAt(x, z);
  for (const [ox, oz] of RING) h = Math.max(h, ground.heightAt(x + ox * reach, z + oz * reach));
  return h;
}

/** Sight-line samples between the rider's chest (0) and the eye (1). */
const SIGHT_SAMPLES = [0.12, 0.2, 0.28, 0.36, 0.44, 0.52, 0.6, 0.68, 0.76, 0.84, 0.9, 0.95] as const;

// ---------------------------------------------------------------------------
// The camera.
// ---------------------------------------------------------------------------

/** The chase and first-person camera. One per game; `update` once per rendered frame with the frame view. */
export class ChaseCamera {
  // Chase state.
  private readonly ax = spring();
  private readonly ay = spring();
  private readonly az = spring();
  private readonly yaw = spring();
  private readonly dist = spring(CAMERA.distance);
  private readonly high = spring(CAMERA.height);
  private readonly pitch = spring();
  private readonly lift = spring();
  // First-person state.
  private readonly ex = spring();
  private readonly ey = spring();
  private readonly ez = spring();
  private readonly fpYaw = spring();
  private readonly fpPitch = spring();
  // Shared.
  private readonly roll = spring();
  private readonly fov = spring(CAMERA.fovBase);
  /** Last frame's spring targets, so each spring knows how its target moved over the frame. */
  private readonly last = { x: 0, y: 0, z: 0, yaw: 0, dist: 0, high: 0, pitch: 0, lift: 0, ex: 0, ey: 0, ez: 0, fpYaw: 0, fpPitch: 0 };
  private air = 0;
  private land = 0;
  private trauma = 0;
  private clock = 0;
  private primed = false;
  private viewDrawn: CameraView = options.view;
  /** Line held through a crash. */
  private crashYaw: number | null = null;
  /** Where the view looks this frame. */
  private lookX = 0;
  private lookY = 0;
  private lookZ = 0;
  /** Where the eye is this frame (before shake), for tests and debugging. */
  readonly eye = { x: 0, y: 0, z: 0 };

  /** Adds camera trauma (0..1); shake is trauma squared, so small knocks barely show. */
  addTrauma(amount: number): void {
    if (Number.isFinite(amount)) this.trauma = Math.min(1, this.trauma + Math.max(0, amount));
  }

  /** The view drawn last frame. */
  get view(): CameraView {
    return this.viewDrawn;
  }

  /** Starts over at rest behind `s` (a new run or a respawn). */
  reset(s: RiderState): void {
    const yaw = travelYaw(s) ?? s.heading;
    const speed = speedOf(s);
    settle(this.ax, s.pos.x);
    settle(this.ay, s.pos.y);
    settle(this.az, s.pos.z);
    settle(this.yaw, yaw);
    settle(this.dist, CAMERA.distance + speed * CAMERA.distancePerSpeed);
    settle(this.high, CAMERA.height + speed * CAMERA.heightPerSpeed);
    settle(this.lift, 0);
    settle(this.roll, 0);
    settle(this.fov, (options.view === 'first' ? CAMERA.fpFovBase : CAMERA.fovBase) + this.fovWiden(speed));
    this.air = s.mode === 'air' ? 1 : 0;
    this.land = 0;
    this.trauma = 0;
    this.crashYaw = null;
    const l = this.last;
    l.x = s.pos.x;
    l.y = s.pos.y;
    l.z = s.pos.z;
    l.yaw = yaw;
    l.dist = this.dist.x;
    l.high = this.high.x;
    l.lift = 0;
    // The pitch that frames the rider on the ground, from the resting eye.
    const reach = this.dist.x + 4;
    const p = Math.atan2(CAMERA.chest - this.high.x, reach);
    settle(this.pitch, p);
    l.pitch = p;
    this.primeFirstPerson(s, yaw);
    this.primed = true;
  }

  private primeFirstPerson(s: RiderState, yaw: number): void {
    const l = this.last;
    this.fpEyeTarget(s, yaw);
    settle(this.ex, l.ex);
    settle(this.ey, l.ey);
    settle(this.ez, l.ez);
    settle(this.fpYaw, yaw);
    l.fpYaw = yaw;
    const p = this.fpPitchTarget(s, 3);
    settle(this.fpPitch, p);
    l.fpPitch = p;
  }

  /** Places `camera` for this frame. `landIn` is the seconds to touchdown while in the air (3 or more: not soon). */
  update(camera: PerspectiveCamera, s: RiderState, ground: CameraGround, dt: number, landIn = 3): void {
    if (!this.primed || Math.hypot(s.pos.x - this.ax.x, s.pos.z - this.az.x) > CAMERA.teleport) this.reset(s);
    const view = options.view;
    if (view !== this.viewDrawn) {
      // A cut to the other view, which starts at rest where it should be.
      this.viewDrawn = view;
      this.reset(s);
    }
    const reduced = options.reducedMotion;
    const speed = speedOf(s);
    // Air and landing weights shared by both views.
    const inAir = s.mode === 'air';
    this.air = ease(this.air, inAir ? 1 : 0, inAir ? CAMERA.frameIn : CAMERA.frameOut, dt);
    const landWant = inAir && s.airTime >= CAMERA.landMinAir ? smoothstep(CAMERA.landStart, CAMERA.landFull, landIn) : 0;
    this.land = ease(this.land, landWant, CAMERA.landRate, dt);
    // The line held through a crash is the one the view had when it began.
    if (s.mode === 'crashed') this.crashYaw ??= view === 'first' ? this.fpYaw.x : this.yaw.x;
    else this.crashYaw = null;

    if (view === 'first') this.firstPerson(camera, s, ground, dt, landIn, reduced);
    else this.chase(camera, s, ground, dt, landIn, reduced, speed);

    // Field of view.
    const fovTarget = (view === 'first' ? CAMERA.fpFovBase : CAMERA.fovBase) + this.fovWiden(speed) * (reduced ? 0.5 : 1) * (view === 'first' ? CAMERA.fpFovSpeed / CAMERA.fovSpeed : 1);
    springTo(this.fov, fovTarget, fovTarget, CAMERA.fovRate, 0, dt);
    if (Math.abs(camera.fov - this.fov.x) > 0.01) {
      camera.fov = this.fov.x;
      camera.updateProjectionMatrix();
    }

    // Shake, last, so it never moves the springs.
    this.clock += dt;
    this.trauma = Math.max(0, this.trauma - CAMERA.traumaDecay * dt);
    const shake = reduced ? 0 : this.trauma * this.trauma * options.shake;
    if (shake > 0) {
      const t = this.clock * CAMERA.shakeHz;
      camera.position.x += noise(t, 1) * CAMERA.shakeOffset * shake;
      camera.position.y += noise(t, 2) * CAMERA.shakeOffset * shake;
      camera.position.z += noise(t, 3) * CAMERA.shakeOffset * shake;
      // Shake never pushes the eye into the snow.
      camera.position.y = Math.max(camera.position.y, ground.heightAt(camera.position.x, camera.position.z) + CAMERA.clearance * 0.8);
    }
    camera.lookAt(this.lookX, this.lookY, this.lookZ);
    camera.rotateZ(this.roll.x + (shake > 0 ? noise(this.clock * CAMERA.shakeHz, 4) * CAMERA.shakeAngle * shake : 0));
  }

  /** Degrees the field of view widens at `speed` (full at fovFullSpeed, eased in). */
  private fovWiden(speed: number): number {
    return smoothstep(0, 1, speed / CAMERA.fovFullSpeed) * CAMERA.fovSpeed;
  }

  private chase(camera: PerspectiveCamera, s: RiderState, ground: CameraGround, dt: number, landIn: number, reduced: boolean, speed: number): void {
    const l = this.last;
    const crashed = s.mode === 'crashed';
    const inAir = s.mode === 'air';

    // Yaw: towards the travel line (held through a crash, with a capped turn rate).
    const want = crashed && this.crashYaw !== null ? this.crashYaw : (travelYaw(s) ?? l.yaw);
    const yawRate = crashed ? CAMERA.yawRateCrash : inAir ? CAMERA.yawRateAir : CAMERA.yawRate;
    springAngle(this.yaw, l.yaw, want, yawRate, crashed ? 0 : CAMERA.yawLead, dt);
    if (crashed) this.yaw.v = clamp(this.yaw.v, -CAMERA.crashTurnMax, CAMERA.crashTurnMax);
    l.yaw = want;
    const dx = Math.cos(this.yaw.x);
    const dz = Math.sin(this.yaw.x);

    // Anchor: the point followed, with the rider's velocity fed in (no lag at speed).
    const lead = crashed ? 0.4 : 1;
    springTo(this.ax, l.x, s.pos.x, crashed ? CAMERA.anchorRateCrash : CAMERA.anchorRate, lead, dt);
    springTo(this.az, l.z, s.pos.z, crashed ? CAMERA.anchorRateCrash : CAMERA.anchorRate, lead, dt);
    springTo(this.ay, l.y, s.pos.y, crashed ? CAMERA.anchorRateCrash : inAir ? CAMERA.anchorRateYAir : CAMERA.anchorRateY, lead, dt);
    l.x = s.pos.x;
    l.y = s.pos.y;
    l.z = s.pos.z;
    // Keep the anchor within a few metres of the rider vertically, whatever happened.
    if (Math.abs(s.pos.y - this.ay.x) > 6) settle(this.ay, s.pos.y + Math.sign(this.ay.x - s.pos.y) * 6);

    // Distance and height ease out with speed; a crash pulls back and up.
    const distWant = CAMERA.distance + speed * CAMERA.distancePerSpeed + (crashed ? CAMERA.crashBack : 0);
    const highWant = CAMERA.height + speed * CAMERA.heightPerSpeed + (crashed ? CAMERA.crashUp : 0);
    springTo(this.dist, l.dist, distWant, CAMERA.offsetRate, 0, dt);
    springTo(this.high, l.high, highWant, CAMERA.offsetRate, 0, dt);
    l.dist = distWant;
    l.high = highWant;

    // The eye before collision.
    const ex = this.ax.x - dx * this.dist.x;
    const ez = this.az.x - dz * this.dist.x;
    const ey0 = this.ay.x + this.high.x;

    // Collision. Keep the sight line from the eye to the chest clear of the snow (lift, sprung: fast up,
    // slow down), then never closer to the snow under and around the eye than the clearance (hard).
    const cy = s.pos.y + CAMERA.chest;
    let need = this.sightNeed(ground, s.pos.x, cy, s.pos.z, ex, ey0, ez);
    // And to where the rider will be shortly, so the lift starts rising before a ridge hides them.
    if (!crashed) {
      const t = CAMERA.sightAhead;
      const px = s.pos.x + s.vel.x * t;
      const pz = s.pos.z + s.vel.z * t;
      const py = inAir ? s.pos.y + s.vel.y * t - 4.905 * t * t : ground.heightAt(px, pz);
      need = Math.max(need, this.sightNeed(ground, px, py + CAMERA.chest, pz, ex + s.vel.x * t, ey0, ez + s.vel.z * t));
    }
    const liftWant = need - ey0;
    // Rising, the lift is given the requirement's own rate (no lag behind a growing ridge); settling, it eases.
    const rising = liftWant > this.lift.x;
    springTo(this.lift, rising ? l.lift : liftWant, liftWant, rising ? CAMERA.liftUp : CAMERA.liftDown, rising ? 1 : 0, dt);
    l.lift = liftWant;
    if (this.lift.x < 0) settle(this.lift, 0);
    const floor = groundAround(ground, ex, ez, CAMERA.clearanceReach) + CAMERA.clearance;
    const ey = Math.max(ey0 + this.lift.x, floor);
    camera.position.set(ex, ey, ez);
    this.eye.x = ex;
    this.eye.y = ey;
    this.eye.z = ez;

    // Pitch: on the ground, towards a point 4 m ahead of the anchor at chest height; in the air, the
    // rider held at frameAir below the centre, turning towards the landing as it nears.
    const riderReach = Math.max(1e-3, Math.hypot(s.pos.x - ex, s.pos.z - ez));
    const elevation = Math.atan2(cy - ey, riderReach);
    const halfTan = Math.tan((this.fov.x * Math.PI) / 360);
    const groundPitch = Math.atan2(this.ay.x + CAMERA.chest - ey, this.dist.x + 4);
    // The pitch that puts the chest `share` of the half height below the centre is elevation + atan(share x halfTan).
    let airPitch = elevation + Math.atan(CAMERA.frameAir * halfTan);
    if (this.land > 1e-3) {
      const t = Math.min(landIn, 3);
      const lx = s.pos.x + s.vel.x * t;
      const lz = s.pos.z + s.vel.z * t;
      const ly = s.pos.y + s.vel.y * t - 4.905 * t * t;
      const landPitch = Math.atan2(ly + CAMERA.chest - ey, Math.max(1, Math.hypot(lx - ex, lz - ez)));
      airPitch += (landPitch - airPitch) * this.land * 0.6;
    }
    const pitchWant = groundPitch + (airPitch - groundPitch) * this.air;
    springTo(this.pitch, l.pitch, pitchWant, CAMERA.pitchRate, 1, dt);
    l.pitch = pitchWant;
    // Hard framing band: the rider never leaves it, whatever the springs are doing.
    const frameMin = CAMERA.frameMin + (CAMERA.frameLand - CAMERA.frameMin) * this.land * this.air;
    const lo = elevation + Math.atan(frameMin * halfTan);
    const hi = elevation + Math.atan(CAMERA.frameMax * halfTan);
    if (this.pitch.x < lo || this.pitch.x > hi) settle(this.pitch, clamp(this.pitch.x, lo, hi));

    const cosP = Math.cos(this.pitch.x);
    this.lookX = ex + dx * cosP * 10;
    this.lookY = ey + Math.sin(this.pitch.x) * 10;
    this.lookZ = ez + dz * cosP * 10;

    // Roll with the lean so a carve feels banked; none in the air or a crash.
    const rollWant = s.mode === 'ground' ? clamp(-s.lean * CAMERA.rollShare, -CAMERA.rollMax, CAMERA.rollMax) * (reduced ? 0.5 : 1) : 0;
    springTo(this.roll, rollWant, rollWant, CAMERA.rollRate, 0, dt);
  }

  /** Lowest eye height at (ex, ez) whose line to the chest (cx, cy, cz) clears the snow by sightMargin; at least ey. */
  private sightNeed(ground: CameraGround, cx: number, cy: number, cz: number, ex: number, ey: number, ez: number): number {
    let need = ey;
    for (const f of SIGHT_SAMPLES) {
      const g = ground.heightAt(cx + (ex - cx) * f, cz + (ez - cz) * f) + CAMERA.sightMargin;
      if (g > cy + (ey - cy) * f) need = Math.max(need, cy + (g - cy) / f);
    }
    return need;
  }

  /** The first-person eye target for `s` looking along `yaw`, into last.ex/ey/ez. */
  private fpEyeTarget(s: RiderState, yaw: number): void {
    const n = s.normal;
    // The body stands between plumb and the slope's normal.
    const ux = n.x * 0.4;
    const uz = n.z * 0.4;
    const uy = 0.6 + n.y * 0.4;
    const ul = Math.hypot(ux, uy, uz) || 1;
    const h = CAMERA.fpEye - CAMERA.fpCrouch * clamp(s.crouch, 0, 1);
    this.last.ex = s.pos.x + (ux / ul) * h + Math.cos(yaw) * CAMERA.fpAhead;
    this.last.ey = s.pos.y + (uy / ul) * h;
    this.last.ez = s.pos.z + (uz / ul) * h + Math.sin(yaw) * CAMERA.fpAhead;
  }

  /** First-person pitch: a little below the travel line; towards the landing as it nears. */
  private fpPitchTarget(s: RiderState, landIn: number): number {
    const horiz = Math.hypot(s.vel.x, s.vel.z);
    let p = (horiz > 1 ? Math.atan2(s.vel.y, horiz) * 0.8 : 0) - CAMERA.fpDown;
    if (this.land > 1e-3 && s.mode === 'air') {
      const t = Math.min(landIn, 3);
      const lx = s.vel.x * t;
      const lz = s.vel.z * t;
      const ly = s.vel.y * t - 4.905 * t * t - CAMERA.fpEye;
      p += (Math.atan2(ly, Math.max(1, Math.hypot(lx, lz))) - p) * this.land * 0.7;
    }
    return clamp(p, -1.2, 0.5);
  }

  private firstPerson(camera: PerspectiveCamera, s: RiderState, ground: CameraGround, dt: number, landIn: number, reduced: boolean): void {
    const l = this.last;
    const crashed = s.mode === 'crashed';
    const want = crashed && this.crashYaw !== null ? this.crashYaw : (travelYaw(s) ?? l.fpYaw);
    springAngle(this.fpYaw, l.fpYaw, want, crashed ? CAMERA.yawRateCrash : CAMERA.fpYawRate, crashed ? 0 : 0.6, dt);
    if (crashed) this.fpYaw.v = clamp(this.fpYaw.v, -CAMERA.crashTurnMax, CAMERA.crashTurnMax);
    l.fpYaw = want;

    const fx = l.ex;
    const fy = l.ey;
    const fz = l.ez;
    this.fpEyeTarget(s, this.fpYaw.x);
    const lead = crashed ? 0.4 : 1;
    springTo(this.ex, fx, l.ex, crashed ? CAMERA.anchorRateCrash : CAMERA.fpEyeRate, lead, dt);
    springTo(this.ez, fz, l.ez, crashed ? CAMERA.anchorRateCrash : CAMERA.fpEyeRate, lead, dt);
    springTo(this.ey, fy, l.ey, crashed ? CAMERA.anchorRateCrash : CAMERA.fpEyeRateY, lead, dt);
    const floor = groundAround(ground, this.ex.x, this.ez.x, CAMERA.clearanceReach * 0.6) + CAMERA.clearance * 0.9;
    const ey = Math.max(this.ey.x, floor);
    camera.position.set(this.ex.x, ey, this.ez.x);
    this.eye.x = this.ex.x;
    this.eye.y = ey;
    this.eye.z = this.ez.x;

    const pitchWant = crashed ? -0.35 : this.fpPitchTarget(s, landIn);
    springTo(this.fpPitch, l.fpPitch, pitchWant, crashed ? 2 : CAMERA.fpPitchRate, 0.5, dt);
    l.fpPitch = pitchWant;
    const cosP = Math.cos(this.fpPitch.x);
    this.lookX = this.ex.x + Math.cos(this.fpYaw.x) * cosP * 10;
    this.lookY = ey + Math.sin(this.fpPitch.x) * 10;
    this.lookZ = this.ez.x + Math.sin(this.fpYaw.x) * cosP * 10;

    const rollWant = s.mode === 'ground' ? clamp(-s.lean * CAMERA.fpRollShare, -CAMERA.fpRollMax, CAMERA.fpRollMax) * (reduced ? 0.4 : 1) : 0;
    springTo(this.roll, rollWant, rollWant, CAMERA.rollRate, 0, dt);
  }
}
