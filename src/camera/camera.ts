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
// Chase view (tuned towards Riders Republic's: close and narrow, the rider near half the frame tall):
// - The eye sits on a boom measured in the snow line from under the rider to
//   under the eye (so a steep slope or a steep landing never pushes it up and
//   away), pivoting about the framed point: the chest, lowered with the crouch.
//   Its length follows the speed (2.6 m behind the board at a crawl, 2.7 m from
//   108 km/h, on a slow spring so it never pumps) and the rider's height (a tuck
//   draws it in and down), at a fixed angle of about 13 degrees.
// - Size held: the camera measures the rider's height on screen through its own
//   pose each frame (the box framing.ts records) and keeps it in a band, 45% to
//   52% of the frame on the snow, 30% in the air: the boom draws in (to half its
//   length at most) or lets out (to 1.3 times) on springs, held through the air
//   until the landing nears. Under that a hard floor (43% on the snow, 23% in the
//   air) moves the eye in along its line to the rider for any frame still under
//   it (and a ceiling, 56%, out along it for any frame over), and an edge guard tips the view so the rider's box stays inside 93% of
//   the half frame top and bottom.
// - Loose follow: the point followed is a spring with a 0.15 s time constant
//   (fed the rider's velocity, so a steady speed has no lag and only changes of
//   speed or line show), and the boom's yaw follows the travel line with a 0.3 s
//   time constant, so a carve swings the eye round the rider.
// - Anticipation: the view looks along the predicted path, not at the rider. The
//   path is the followed point's own velocity and turn rate carried 0.5 s ahead
//   (a constant turn); the view aims at chest height a share of the way along it
//   (2 m at a crawl, 3 m at 72 km/h, 4.5 m at 108 km/h). In a carve that turns the
//   look a little into the turn (at most 0.15 rad), so the rider sits slightly to
//   the outside of the frame and more of where they are going shows.
// - Speed: the field of view opens from 55 degrees at rest to 61 at 30 m/s
//   (108 km/h), eased in from 10 m/s (the boom holds the rider's size through it);
//   the speed sense is the radial blur, the near-snow detail and, from 15 m/s, a
//   rattle, up to half a degree at 130 km/h.
// - Bank: the view rolls with the rider's lean, up to 9 degrees.
// - Jumps: in the air the boom pulls back (up to 0.5 m) and rises (up to 0.6 m),
//   by the jump's size (its predicted air time, 0.3 s to 2 s), and the view pitches
//   so the rider and the predicted landing spot are both in frame. The landing
//   spot is a ballistic arc cast against the ground (the frame loop's coarse time
//   to touchdown refined by bisection, or the camera's own sweep), smoothed so a
//   spot that jumps from one slope to the next glides there.
// - Landing: a dip of the eye, scaled by the impact (the physics' landImpact, or
//   the speed into the slope measured here at touchdown): deepest 70 ms after
//   the touchdown, a sixth of it left at 0.3 s. The landing's shake is capped
//   small, and through the frame loop's hit-stop (the rider held still) the camera
//   runs at a tenth of real time, so it neither surges into the frozen rider nor
//   stops dead. The air framing eases out over about half a second.
// - Framing: the view pitches so the rider stays in the lower-middle of the
//   frame. In the air it follows the arc and, as the landing nears, pitches
//   towards the predicted touchdown point, keeping the rider within the band.
// - In a crash it holds the line it had and pulls back (3 m) and up to a wide shot,
//   quickly: the eye follows on a slower spring and the view pans to keep the rider
//   framed, its turn capped at 0.9 rad/s, so the tumble plays out in front of a
//   calm camera. The size band is off in a crash.
// - Collision: the eye is a sphere (0.85 m) kept clear of the snow under and round
//   it, and it rises to keep the rider in sight over a ridge or a rock (the
//   registered sight occluders, occluders.ts). Both are one sprung lift (fast up,
//   slow down), so the snow's facets never jolt the eye; a lift tips the boom up
//   about the framed point rather than raising it, so the rider keeps its size.
//   Under it a hard floor at 0.5 m over the snow and the near rocks, joined by a
//   smooth maximum, is the backstop that holds whatever the springs are doing.
//
// Flips and corks (phase 2 tricks contract):
// - The view never rolls or pitches with the rider: it reads the travel line,
//   the arc and the pivot (CAMERA.chest = PHYS.comHeight above pos, the point
//   the drawn rider turns about), never the flip, roll or air tilt; the size it
//   holds is measured from an upright box on the travel line with the take-off
//   crouch, so a trick never moves the boom. Up is world up, so the horizon is level; the carve's bank levels out fast in the air and
//   the speed rattle (snow chatter) fades out there.
// - In the air it keeps tracking the rider's position but holds the heading of
//   the take-off line: nothing the rider does in the air turns it. After the
//   landing it eases back to following the travel line over 0.4 s. The field of
//   view holds the take-off speed, so a fall never pumps it.
//
// First-person: the eye rides at head height above the board, looking down the
// travel line and a little down the slope; it rolls with the lean, follows the
// arc in the air and looks to the landing. Through a flip or a roll it pulls
// back to the chase view (blending eye, direction, roll and field of view), so
// the trick is seen and the horizon stays level, and eases back to the eyes
// after the landing. Spinning the eyes through a flip would turn the world
// over twice a second; holding them level would hide the trick. Under reduced
// motion it stays in the eyes, level, with no pull-back.
//
// Hard landings and crashes add trauma: shake of size trauma squared that
// decays. Shake has a scale (a setting) that also scales the landing dip and the
// speed rattle; all three are off under reduced motion, which also halves the
// roll and the speed widening of the field of view (and turns the radial speed
// blur off, in rendering/world.ts).

import { PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { PHYS, speedOf, type RiderState } from '../physics/physics.ts';
import { RIDER_BOX, recordFraming } from './framing.ts';
import { sightOccluders } from './occluders.ts';
import { noteRiderMode } from './riderSeen.ts';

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
  /**
   * Field of view (degrees): at rest, and how much it widens by full speed; the widening eases in
   * (smoothstep) from fovFrom to fovFull (m/s). First person opens by the same amount over the same speeds.
   */
  fovBase: 55,
  fovSpeed: 6,
  fovFrom: 10,
  fovFull: 30,
  fpFovBase: 72,
  fpFovSpeed: 20,
  /** Spring rate of the field of view (rad/s). */
  fovRate: 2.2,
  /** Roll per radian of the rider's lean, its cap (rad, 9 degrees) and spring rate: chase, then first-person. */
  rollShare: 0.17,
  rollMax: (9 * Math.PI) / 180,
  fpRollShare: 0.32,
  fpRollMax: 0.2,
  rollRate: 5,
  /** In the air the view levels faster (rad/s): the horizon is level through every flip. */
  rollRateAir: 9,
  /** Trauma decay (1/s); shake at full trauma: offset (m) and angle (rad); noise frequency (Hz). */
  traumaDecay: 4,
  shakeOffset: 0.22,
  shakeAngle: 0.035,
  shakeHz: 19,
  /**
   * Speed rattle: comes in from and is full at (m/s, 54 and 130 km/h); at full, the sway round the
   * rider and the roll round the line of sight (rad: 0.35 and 0.5 degrees at most); noise frequency (Hz).
   */
  speedShakeFrom: 15,
  speedShakeFull: 36.1,
  speedShakeSway: (0.35 * Math.PI) / 180,
  speedShakeRoll: (0.5 * Math.PI) / 180,
  speedShakeHz: 24,
  /**
   * Landing dip: the eye drops this far per m/s of impact (the speed into the slope at touchdown), at
   * most landDipMax (m), and springs back at landDipRate (rad/s; the deepest point is 1/rate after the
   * touchdown, about 70 ms; a sixth of the dip is left at 0.3 s, under 2% at 0.5 s). Impacts under
   * landDipFrom (m/s) are soaked up by the legs: no dip.
   */
  landDipPerImpact: 0.04,
  landDipMax: 0.35,
  landDipFrom: 1,
  landDipRate: 14,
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
  /**
   * The point the camera frames, above the physics position (m): the rider's centre of mass, the pivot
   * the drawn rider turns about through flips and corks (PHYS.comHeight, docs/INTERFACES.md "Tricks").
   */
  chest: PHYS.comHeight,
  /**
   * The boom at 20 m/s (72 km/h): the eye this far behind the board along the snow line, and this far above
   * it across the snow line (m). It sets the boom's angle; its length follows the speed (below).
   */
  followBack: 4.5,
  followUp: 1.9,
  /**
   * The eye's distance behind the board at a crawl and at full speed (m), eased (smoothstep) over the field
   * of view's speeds (fovFrom to fovFull), at the boom's angle. The speed it reads is a spring (paceRate,
   * rad/s) on the framing speed, so a carve's rise and fall of speed never pumps it.
   */
  followBackSlow: 2.6,
  followBackFast: 2.7,
  paceRate: 1.6,
  /**
   * The boom scales with the rider's height on the board (framing.ts RIDER_BOX), against the riding stance
   * (stanceCrouch): a full tuck brings the eye in by about a quarter, so a tucked rider fills the frame as
   * a standing one does. The crouch it reads is a spring (stanceRate, rad/s), held at its take-off value
   * through the air, so a pop, a grab or a landing's squat never pumps the boom.
   */
  stanceCrouch: 0.15,
  stanceRate: 2.5,
  /**
   * Holding the rider's size: the chase view measures the rider's height on screen (as framing.ts does) and
   * holds it in a band. Under fillSnow of the frame on the snow, or fillAir in the air (a steep face seen from
   * above, the eye lifted over a crest, a lagging follow), the boom draws in until it is back, to at most
   * fillMin of its length; over fillCap (a rider standing tall at rest, a face rising ahead) it lets out, to
   * at most fillMax; inside the band it goes back toward its own length while the size stays inside. Sprung
   * (fillIn drawing in, fillOut letting out, rad/s). Under it a hard floor: should the rider still measure
   * under fillHardSnow (fillHardAir in the air) through this frame's pose, the eye moves in along its line to
   * the rider until they do (and out, over fillHardCap). All are off in a crash, which pulls back to show the tumble.
   */
  fillSnow: 0.45,
  fillAir: 0.3,
  fillCap: 0.52,
  fillMin: 0.5,
  fillMax: 1.3,
  fillIn: 8,
  fillOut: 10,
  fillHardSnow: 0.43,
  fillHardAir: 0.23,
  /** The hard ceiling: a rider measured over this share has the eye moved out along its line until it is not. */
  fillHardCap: 0.56,
  /** The size targets ease from the air's to the snow's as the landing nears (the look-to-landing weight), and at sizeOut (1/s) after it. */
  sizeOut: 15,
  /** The edge guard: the rider's box is kept inside this share of the half frame, top and bottom. */
  frameEdge: 0.93,
  /** How fast the crouch the size is measured with follows the rider's (rad/s). */
  seenRate: 30,
  /**
   * Jumps: at full size the boom pulls back this far along itself and the eye rises this far (m). The size
   * eases in with the predicted air time (take-off to touchdown, s), springing in at airPullIn and back out
   * after the landing at airPullOut (rad/s).
   */
  airBack: 0.5,
  airUp: 0.6,
  jumpFrom: 0.3,
  jumpFull: 2.0,
  airPullIn: 3,
  airPullOut: 1.8,
  /**
   * In the air the landing spot is kept at most this share of the half frame height below the centre; the
   * spot springs towards the latest cast at landSpotRate (rad/s), and the fit eases in at spotIn (1/s).
   */
  landFrameMax: 0.72,
  landSpotRate: 8,
  spotIn: 5,
  /**
   * Anticipation: the path is predicted this far ahead (s) from the followed point's velocity and turn rate
   * (the turn rate from a spring on its travel line, travelRate rad/s, at most turnRateMax rad/s). The view
   * aims lookShare of the way along it, between lookAhead (above) and lookAheadMax (m).
   */
  predictTime: 0.5,
  travelRate: 8,
  turnRateMax: 1.5,
  lookShare: 0.3,
  lookAheadMax: 6,
  /** The look turns this share of the way to the predicted point, at most lookTurnMax (rad, a soft limit), sprung at lookRate (rad/s). */
  lookTurnShare: 0.7,
  lookTurnMax: 0.15,
  lookRate: 4,
  /** Fastest the look may turn outside a crash (rad/s): only ever reached catching up after one. */
  lookTurnLimit: 6,
  /** Lowest the boom may sit above level, whatever the slope (rad). */
  elevationMin: 0.09,
  /** The snow line the boom stands on: spring rate (rad/s) and limits (rad, + rising behind the rider). */
  slopeRate: 3,
  slopeMin: -0.35,
  slopeMax: 1.0,
  /** On the snow the view looks at a point this far ahead of the rider down the slope, at chest height (m). */
  lookAhead: 2,
  /**
   * A crash pulls the chase view back and up this far (m), at this spring rate (rad/s): from the close riding
   * boom to a wide shot of the tumble, quickly, since the pan that follows a rider thrown sideways is slow.
   */
  crashBack: 3,
  crashUp: 0.8,
  offsetRate: 8,
  /**
   * In a crash the view pans to keep the rider framed: towards the rider's bearing, at most crashLookMax (rad,
   * a soft limit) off the held line, sprung at crashLookRate (rad/s); the pitch holds the rider crashFrame of
   * the half height below the centre, sprung at crashPitchRate (rad/s).
   */
  crashLookMax: 0.6,
  crashLookRate: 2.5,
  crashFrame: 0.1,
  crashPitchRate: 4,
  /**
   * Yaw spring rate (rad/s) on the ground (a 0.3 s time constant), in the air and in a crash; share of the
   * turn rate it leads by. With a lead of 0.3 a steady turn at r rad/s leaves the view 1.4 r / yawRate
   * behind the travel line: 0.25 rad at a carve's 0.6 rad/s, the swing that shows the carve.
   */
  yawRate: 1 / 0.3,
  yawRateAir: 2.2,
  yawRateCrash: 1.2,
  yawLead: 0.3,
  /** After a landing the yaw eases from the take-off line it held through the air back to the travel line over this long (s). */
  airYawRelease: 0.4,
  /** Fastest the chase view may turn in a crash (rad/s): no whip as the rider tumbles. */
  crashTurnMax: 0.9,
  /**
   * Anchor (the point the view follows) spring rates (rad/s): horizontal and vertical on the ground (a
   * 0.15 s time constant), vertical in the air (tighter, to keep the arc in frame), and in a crash.
   */
  anchorRate: 1 / 0.15,
  anchorRateY: 12,
  anchorRateYAir: 11,
  anchorRateCrash: 2.2,
  /** Pitch spring rate (rad/s). */
  pitchRate: 8,
  /** Look-to-landing: starts this many seconds before touchdown, full at `landFull`, after at least `landMinAir` of air. */
  landStart: 1.2,
  landFull: 0.35,
  landMinAir: 0.3,
  landRate: 6,
  /** Share of the chase view's look to the landing kept at touchdown (eased from landFull down to it). */
  landSettle: 0.3,
  /**
   * The eye is a sphere of this radius kept clear of the snow (m): more than the near plane's reach below and
   * beside the eye (0.5 m near, its bottom corners about 0.6 m below the eye at 90 degrees). Checked at the eye
   * and on rings clearanceReach and half of it round the eye: a sample d metres off needs the eye sqrt(r^2 - d^2)
   * over it, which is what a sphere resting on that point needs.
   */
  clearance: 0.85,
  clearanceReach: 0.7,
  /** The hard floor under the eye: never lower than this over the snow (m), joined by a smooth maximum this wide (m). */
  floorHard: 0.5,
  floorSoft: 0.12,
  /** First person and the blend to it: closest the eye comes to the snow under and round it (m). */
  fpClearance: 0.9,
  /** A landing caps the camera's trauma here: its shake is small; the dip carries the impact. */
  landTrauma: 0.4,
  /** While the frame loop holds the rider still (a hit-stop), the camera runs at this share of real time. */
  freezeTime: 0.1,
  /** Height the sight line from the eye to the rider's chest keeps above the snow (m). */
  sightMargin: 0.35,
  /** The sight line is also kept clear to where the rider will be this many seconds ahead. */
  sightAhead: 0.25,
  /** The eye's lift over a ridge: rises at liftUp, settles back at liftDown (rad/s); it turns the boom up about the rider up to liftTiltMax above level (rad), and rises past that. */
  liftTiltMax: 1.4,
  liftUp: 20,
  liftDown: 3.5,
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
  /**
   * First person through a flip or a roll: the view pulls back to the chase view for the trick (in, 1/s;
   * about a quarter of a second), and eases back to the eyes after the landing (out, 1/s). A flip or roll counts once past flipSeen (rad)
   * or turning faster than flipRateSeen (rad/s). Reduced motion keeps the eyes, with a level horizon.
   */
  pullIn: 12,
  pullOut: 5,
  /** On the way between the eyes and the chase view the eye arcs this far up at half way (m), over the head, not through it. */
  pullArc: 0.9,
  flipSeen: 0.35,
  flipRateSeen: 2,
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

function settle(s: SpringState, x: number, v = 0): void {
  s.x = x;
  s.v = v;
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

/**
 * The snow's slope along `yaw` under the rider, from its normal (rad, + falling along yaw): the boom's
 * slope at a reset, before the snow behind has been looked at.
 */
function normalSlope(s: RiderState, yaw: number): number {
  const raw = Math.atan2(s.normal.x * Math.cos(yaw) + s.normal.z * Math.sin(yaw), Math.max(1e-3, s.normal.y));
  return clamp(raw, CAMERA.slopeMin, CAMERA.slopeMax);
}

/**
 * The snow line the boom stands on (rad, + rising behind): from the snow under (x, z) back along
 * (-dx, -dz) to the snow under the eye `back` metres away, and to half way (the steeper of the two), so
 * the eye keeps its height over the snow it is actually above, on the ground and in the air alike.
 */
function snowSlope(ground: CameraGround, x: number, z: number, dx: number, dz: number, back: number): number {
  const g0 = ground.heightAt(x, z);
  const far = Math.max(1, back);
  const half = far / 2;
  const raw = Math.max(Math.atan2(ground.heightAt(x - dx * far, z - dz * far) - g0, far), Math.atan2(ground.heightAt(x - dx * half, z - dz * half) - g0, half));
  return clamp(Number.isFinite(raw) ? raw : 0, CAMERA.slopeMin, CAMERA.slopeMax);
}

/** The boom's angle above the snow line, from the chest to the eye (rad): the same at every length. */
const BOOM_ANGLE = Math.atan2(CAMERA.followUp - CAMERA.chest, CAMERA.followBack);

/** The eye's distance behind the board at `speed` (m/s), along the snow line (m): 3.8 m slow to 5.2 m fast. */
export function boomBack(speed: number): number {
  return CAMERA.followBackSlow + (CAMERA.followBackFast - CAMERA.followBackSlow) * smoothstep(CAMERA.fovFrom, CAMERA.fovFull, speed);
}

/** The boom's length from the chest to the eye at `speed` (m), in the riding stance. */
function boomLength(speed: number): number {
  return boomBack(speed) / Math.cos(BOOM_ANGLE);
}

/** The rider's height on the board in `crouch` (m): the box the framing measures (framing.ts RIDER_BOX). */
function riderHeight(crouch: number): number {
  return RIDER_BOX.height - RIDER_BOX.crouch * clamp(crouch, 0, 1);
}

/**
 * The boom's scale for a rider in `crouch` (0..1): their height on the board over the riding stance's, so a
 * tuck (crouch 1, 1.05 m) brings the eye in to 0.73 of the stance's boom and the rider keeps their size.
 */
export function boomScale(crouch: number): number {
  return riderHeight(crouch) / riderHeight(CAMERA.stanceCrouch);
}

/** `v` limited to (-max, max) smoothly (tanh): close to v while small, never past max. */
function softClamp(v: number, max: number): number {
  return max * Math.tanh(v / max);
}

/**
 * A smooth maximum of a and b, `width` wide: at least the larger of the two, within width ln 2 of it where
 * they meet and within a millimetre of it once they are 6 widths apart. Its slope blends from one to the
 * other, so a floor it holds the eye above passes on none of the floor's corners.
 */
export function softMax(a: number, b: number, width: number): number {
  const d = (a - b) / width;
  return d > 0 ? a + width * Math.log1p(Math.exp(-d)) : b + width * Math.log1p(Math.exp(d));
}

/** Degrees the chase field of view widens at `speed` (m/s): eased in from fovFrom, full at fovFull. */
export function fovWiden(speed: number): number {
  return smoothstep(CAMERA.fovFrom, CAMERA.fovFull, speed) * CAMERA.fovSpeed;
}

/** Degrees the first-person field of view widens at `speed`, over the same speeds. */
function fpFovWiden(speed: number): number {
  return smoothstep(CAMERA.fovFrom, CAMERA.fovFull, speed) * CAMERA.fpFovSpeed;
}

/** The eye's drop (m) for a landing `impact` m/s into the slope. */
export function landDip(impact: number): number {
  if (!Number.isFinite(impact)) return 0;
  return Math.min(CAMERA.landDipMax, CAMERA.landDipPerImpact * Math.max(0, impact - CAMERA.landDipFrom));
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

/**
 * The lowest eye height over (x, z) at which a sphere of `radius` round the eye clears the snow: the snow at
 * the eye plus the radius, and on the rings round it the snow d metres off plus sqrt(radius^2 - d^2).
 */
function sphereNeed(ground: CameraGround, x: number, z: number, radius: number, reach: number): number {
  let need = ground.heightAt(x, z) + radius;
  const r2 = radius * radius;
  for (const [ox, oz] of RING) {
    const d2 = (ox * ox + oz * oz) * reach * reach;
    if (d2 >= r2) continue;
    need = Math.max(need, ground.heightAt(x + ox * reach, z + oz * reach) + Math.sqrt(r2 - d2));
  }
  return need;
}

/**
 * Where a rider travelling at horizontal speed `h` (m/s) along `yaw` (rad), turning at `rate` (rad/s), is
 * `t` seconds on (a constant turn): the horizontal offset, into out.x and out.z.
 */
export function predictArc(h: number, yaw: number, rate: number, t: number, out: { x: number; z: number }): void {
  const a = rate * t;
  if (Math.abs(a) < 1e-4) {
    out.x = h * t * Math.cos(yaw + a / 2);
    out.z = h * t * Math.sin(yaw + a / 2);
    return;
  }
  out.x = (h / rate) * (Math.sin(yaw + a) - Math.sin(yaw));
  out.z = (h / rate) * (Math.cos(yaw) - Math.cos(yaw + a));
}

/** A predicted touchdown: whether one was found, when (s from now), and where (on the snow). */
export interface LandingSpot {
  found: boolean;
  t: number;
  x: number;
  y: number;
  z: number;
}

/** How far ahead the landing is cast (s): the frame loop's time to touchdown says 3 when none comes sooner. */
const LAND_HORIZON = 3;

/**
 * Casts the ballistic arc from `pos` at `vel` (drag ignored, as the frame loop's timeToLand) against the
 * ground and writes the first touchdown into `out`. `hint` is the frame loop's coarse time to touchdown
 * (the first 0.02 s step at or under the snow): the crossing is refined by bisection inside it. When the hint
 * is LAND_HORIZON or more there is no touchdown within the horizon; when it is missing or does not bracket a
 * crossing, the arc is swept in 1/30 s steps first.
 */
export function predictLanding(ground: CameraGround, pos: Readonly<{ x: number; y: number; z: number }>, vel: Readonly<{ x: number; y: number; z: number }>, hint: number, out: LandingSpot): LandingSpot {
  const g = PHYS.gravity / 2;
  const gap = (t: number): number => pos.y + vel.y * t - g * t * t - ground.heightAt(pos.x + vel.x * t, pos.z + vel.z * t);
  let lo = -1;
  let hi = -1;
  if (Number.isFinite(hint) && hint >= LAND_HORIZON) {
    out.found = false;
  } else {
    if (Number.isFinite(hint) && hint > 0) {
      const a = Math.max(0, hint - 0.025);
      if (gap(a) > 0 && gap(hint) <= 0) {
        lo = a;
        hi = hint;
      }
    }
    if (hi < 0) {
      // The first crossing from above the snow to under it (a start at or under the lip is skipped).
      const step = 1 / 30;
      let above = -1;
      for (let k = 0; k * step <= LAND_HORIZON + 1e-9; k++) {
        const t = k * step;
        if (gap(t) > 0) above = t;
        else if (above >= 0) {
          lo = above;
          hi = t;
          break;
        }
      }
    }
    out.found = hi >= 0;
  }
  if (!out.found) {
    out.t = LAND_HORIZON;
    out.x = pos.x + vel.x * LAND_HORIZON;
    out.z = pos.z + vel.z * LAND_HORIZON;
    out.y = pos.y + vel.y * LAND_HORIZON - g * LAND_HORIZON * LAND_HORIZON;
    return out;
  }
  for (let k = 0; k < 10; k++) {
    const m = (lo + hi) / 2;
    if (gap(m) > 0) lo = m;
    else hi = m;
  }
  out.t = hi;
  out.x = pos.x + vel.x * hi;
  out.z = pos.z + vel.z * hi;
  out.y = ground.heightAt(out.x, out.z);
  return out;
}

/**
 * The boom's share of its length that brings the rider's measured size `share`, seen at boom share `fill`,
 * into the band from `want` to CAMERA.fillCap, the size taken to go as the inverse of the boom's length (the
 * hard floor in chase covers the rest); inside the band the boom goes back toward its own length (1) as far as
 * the band allows.
 */
export function fillTarget(fill: number, share: number, want: number): number {
  const cap = Math.max(want, CAMERA.fillCap);
  const under = share / want;
  const over = share / cap;
  let to: number;
  if (under < 1) to = fill * under;
  else if (over > 1) to = fill * over;
  else if (fill < 1) to = Math.min(1, fill * under);
  else to = Math.max(1, fill * over);
  return clamp(to, CAMERA.fillMin, CAMERA.fillMax);
}

/**
 * The rider's height on screen (share of the frame height) through a pose looking from (x, y, z) at (lx, ly, lz)
 * with a level horizon, `halfTan` the tangent of half the vertical field of view: the box framing.ts measures
 * (riderScreenShare), so the size the camera holds is the size recorded, the view rolled by `roll` (rad, as
 * the camera's rotateZ). Corners behind the eye are skipped.
 * The box's lowest and highest screen heights (-1 bottom edge, 1 top edge) are left in POSE_BOX.
 */
function poseShare(p: Readonly<{ x: number; y: number; z: number; lx: number; ly: number; lz: number }>, b: Readonly<SizedBox>, halfTan: number, roll = 0): number {
  let fx = p.lx - p.x;
  let fy = p.ly - p.y;
  let fz = p.lz - p.z;
  const fl = Math.hypot(fx, fy, fz) || 1;
  fx /= fl;
  fy /= fl;
  fz /= fl;
  // The view's up: world up made square to the line of sight.
  let ux = -fy * fx;
  let uy = 1 - fy * fy;
  let uz = -fy * fz;
  const ul = Math.hypot(ux, uy, uz) || 1;
  ux /= ul;
  uy /= ul;
  uz /= ul;
  // Rolled as the camera is (rotateZ): its up turns towards its left, its right = forward x up.
  const rc = Math.cos(roll);
  const rs = Math.sin(roll);
  const qx = ux * rc - (fy * uz - fz * uy) * rs;
  const qy = uy * rc - (fz * ux - fx * uz) * rs;
  const qz = uz * rc - (fx * uy - fy * ux) * rs;
  const n = b.normal;
  const s = b;
  let bx = n.x * 0.4;
  let by = 0.6 + n.y * 0.4;
  let bz = n.z * 0.4;
  const bl = Math.hypot(bx, by, bz) || 1;
  bx /= bl;
  by /= bl;
  bz /= bl;
  const h = RIDER_BOX.height - RIDER_BOX.crouch * clamp(b.crouch, 0, 1);
  const hx = Math.cos(s.heading);
  const hz = Math.sin(s.heading);
  let lo = Infinity;
  let hi = -Infinity;
  for (let k = 0; k < 8; k++) {
    const a = k & 1 ? RIDER_BOX.length / 2 : -RIDER_BOX.length / 2;
    const b = k & 2 ? RIDER_BOX.width / 2 : -RIDER_BOX.width / 2;
    const c = k & 4 ? h : 0;
    const vx = s.pos.x + hx * a - hz * b + bx * c - p.x;
    const vy = s.pos.y + by * c - p.y;
    const vz = s.pos.z + hz * a + hx * b + bz * c - p.z;
    const depth = vx * fx + vy * fy + vz * fz;
    if (depth < 1e-3) continue;
    const y = (vx * qx + vy * qy + vz * qz) / (depth * halfTan);
    lo = Math.min(lo, y);
    hi = Math.max(hi, y);
  }
  POSE_BOX.lo = lo;
  POSE_BOX.hi = hi;
  return hi > lo ? (hi - lo) / 2 : 0;
}

/** The last poseShare box's screen extent. */
const POSE_BOX = { lo: 0, hi: 0 };

/** The rider's box as the camera sizes it: where it stands, which way it points, its up, its crouch. */
interface SizedBox {
  pos: Readonly<{ x: number; y: number; z: number }>;
  heading: number;
  normal: Readonly<{ x: number; y: number; z: number }>;
  crouch: number;
}

const WORLD_UP = Object.freeze({ x: 0, y: 1, z: 0 });

/**
 * The ground the sight line and the eye keep clear of: the rider's ground, raised to the tops of the registered
 * occluders (rocks) where they stand. One per camera, pointed at this frame's ground; allocates nothing.
 */
class SolidGround implements CameraGround {
  private ground: CameraGround | null = null;

  /** This, over `ground`, or `ground` itself when no occluders are registered. */
  over(ground: CameraGround): CameraGround {
    if (sightOccluders() === null) return ground;
    this.ground = ground;
    return this;
  }

  heightAt(x: number, z: number): number {
    const h = this.ground ? this.ground.heightAt(x, z) : 0;
    const top = sightOccluders()?.topAt(x, z) ?? Number.NEGATIVE_INFINITY;
    return top > h ? top : h;
  }
}

/** Scratch for the speed rattle's roll. */
const SIGHT_AXIS = new Vector3();
const RATTLE_ROLL = new Quaternion();

/** The workings of the camera that drew last (ChaseCamera.debug), for tests and stills; null before the first frame. */
let lastDebug: Readonly<ChaseCamera['debug']> | null = null;

/** The workings of the camera that drew last: its collision lifts, look turn and landing spot. */
export function chaseDebug(): Readonly<ChaseCamera['debug']> | null {
  return lastDebug;
}

/** Sight-line samples between the rider's chest (0) and the eye (1). */
const SIGHT_SAMPLES = [0.12, 0.2, 0.28, 0.36, 0.44, 0.52, 0.6, 0.68, 0.76, 0.84, 0.9, 0.95] as const;

// ---------------------------------------------------------------------------
// The camera.
// ---------------------------------------------------------------------------

/** The chase and first-person camera. One per game; `update` once per rendered frame with the frame view. */
export class ChaseCamera {
  // Free riding needs a sightline past the board to pick a route. Keep race framing
  // tight for gates. Read the filtered pace, held through spins, so neither a
  // takeoff nor a temporary loss of horizontal speed pumps the boom.
  freeride = false;

  private trailReach(speed: number): number {
    return boomLength(speed) * (this.freeride ? 1.38 + 0.35 * smoothstep(5, 28, speed) : 1);
  }

  private get snowShare(): number {
    return this.freeride ? 0.275 : CAMERA.fillSnow;
  }

  // Chase state.
  private readonly ax = spring();
  private readonly ay = spring();
  private readonly az = spring();
  private readonly yaw = spring();
  private readonly slope = spring();
  private readonly crash = spring();
  private readonly pitch = spring();
  private readonly lift = spring();
  /** The speed the boom's length follows (m/s), the crouch it scales with, the jump pull (0..1), the travel line the path is predicted along (its velocity is the turn rate), and the look's turn off the boom (rad). */
  private readonly pace = spring();
  private readonly stance = spring(CAMERA.stanceCrouch);
  /** The boom's share of its length held to keep the rider's size (1: all of it), and the rider's height on screen through last frame's chase pose. */
  private readonly fill = spring(1);
  private chaseShare = 0;
  /** The air's share of the size targets (0..1). */
  private sizeAir = 0;
  private readonly seenCrouch = spring(CAMERA.stanceCrouch);
  private readonly box: SizedBox = { pos: { x: 0, y: 0, z: 0 }, heading: 0, normal: WORLD_UP, crouch: 0 };
  private readonly airPull = spring();
  private readonly travel = spring();
  private readonly lookOff = spring();
  /** The landing spot the air framing keeps in view: sprung towards the latest cast. */
  private readonly sx = spring();
  private readonly sy = spring();
  private readonly sz = spring();
  /** The latest cast of the landing, whether the sprung spot is following one, and how far the air framing fits it (0..1). */
  private readonly spot: LandingSpot = { found: false, t: LAND_HORIZON, x: 0, y: 0, z: 0 };
  private spotLive = false;
  private spotW = 0;
  /** Set by a reset that was not given the ground: the next frame starts the lift where the collision wants it. */
  private clearPending = false;
  /** The look's yaw drawn last frame (rad): rate-limited, so a crash never whips it round. */
  private shownYaw = 0;
  /** The rider's position last frame: unchanged while it is moving means the frame loop is holding it (a hit-stop). */
  private readonly lastPos = { x: 0, y: 0, z: 0 };
  /** Scratch for the predicted path and the look point. */
  private readonly arc = { x: 0, z: 0 };
  private readonly aim = { x: 0, y: 0, z: 0 };
  // First-person state.
  private readonly ex = spring();
  private readonly ey = spring();
  private readonly ez = spring();
  private readonly fpYaw = spring();
  private readonly fpPitch = spring();
  private readonly roll = spring();
  private readonly fov = spring(CAMERA.fovBase);
  // First-person roll and field of view.
  private readonly fpRoll = spring();
  private readonly fpFov = spring(CAMERA.fpFovBase);
  /** The landing dip (m, + down): kicked at touchdown, springing back to 0. Both views. */
  private readonly dip = spring();
  /** Last frame's spring targets, so each spring knows how its target moved over the frame. */
  private readonly last = { x: 0, y: 0, z: 0, yaw: 0, slope: 0, crash: 0, pitch: 0, lift: 0, travel: 0, ex: 0, ey: 0, ez: 0, fpYaw: 0, fpPitch: 0 };
  /** The boom's length this frame (m): eye to chest before collision, the speed's length and the crash and jump pulls included. */
  private reach = boomLength(0);
  /** The travel line at take-off, held through the air and released over airYawRelease after the landing; null when not held. */
  private heldYaw: number | null = null;
  /** Seconds since the last touchdown (Infinity before the first). */
  private sinceTouch = Infinity;
  /** Whether the rider was in the air last frame, and its velocity then (m/s): the impact at touchdown is measured from it. */
  private wasAir = false;
  private readonly airVel = { x: 0, y: 0, z: 0 };
  /** The impact of the last touchdown (m/s into the slope) and the dip it gave (m), for tests and tuning. */
  lastImpact = 0;
  lastDip = 0;
  private air = 0;
  private land = 0;
  private trauma = 0;
  private clock = 0;
  private primed = false;
  private viewDrawn: CameraView = options.view;
  /** Line held through a crash. */
  private crashYaw: number | null = null;
  /** The speed the framing follows: the rider's, held at its take-off value through the air (m/s). */
  private heldSpeed: number | null = null;
  /** The crouch the boom scales with: the rider's, held at its take-off value through the air. */
  private heldCrouch: number | null = null;
  /** The ground the sight line and the eye keep clear of: the snow, and the tops of the occluders when any are registered. */
  private readonly solid = new SolidGround();
  /** First person: how far the view has pulled back to the chase view for a trick (0..1), and whether one is under way. */
  private pull = 0;
  private tricking = false;
  /** This frame's chase and first-person poses: the eye and the point it looks at. */
  private readonly cPose = { x: 0, y: 0, z: 0, lx: 0, ly: 0, lz: 0 };
  private readonly fPose = { x: 0, y: 0, z: 0, lx: 0, ly: 0, lz: 0 };
  private readonly blendPose = { x: 0, y: 0, z: 0, lx: 0, ly: 0, lz: 0 };
  /** Where the view looks this frame. */
  private lookX = 0;
  private lookY = 0;
  private lookZ = 0;
  /** Where the eye is this frame (before shake), for tests and debugging. */
  readonly eye = { x: 0, y: 0, z: 0 };
  /** Where the view looks this frame (before shake and rattle), for tests and the perf probe. */
  readonly look = { x: 0, y: 0, z: 0 };
  /** This frame's impact shake (trauma squared, scaled) and speed rattle (0..1), for the perf probe. */
  shakeLevel = 0;
  rattleLevel = 0;
  /**
   * This frame's workings, for tests, stills and the jitter harness: the hard floor's push on the chase eye and
   * the sprung lift (sight and sphere clearance, m), the look's turn off the boom (rad), the jump pull (0..1),
   * the landing spot the air framing keeps in view (when spot is true), and whether the rider is held (a hit-stop).
   */
  readonly debug = { floor: 0, lift: 0, sightLift: 0, aheadLift: 0, sphereLift: 0, fill: 1, pullIn: 0, edgeTip: 0, poseShare: 0, lagY: 0, lagH: 0, elevation: 0, lookOff: 0, airPull: 0, spot: false, spotX: 0, spotY: 0, spotZ: 0, frozen: false };

  /** Adds camera trauma (0..1); shake is trauma squared, so small knocks barely show. */
  addTrauma(amount: number): void {
    if (Number.isFinite(amount)) this.trauma = Math.min(1, this.trauma + Math.max(0, amount));
  }

  /** The view drawn last frame. */
  get view(): CameraView {
    return this.viewDrawn;
  }

  /** Starts over at rest behind `s` (a new run or a respawn), clear of `ground` when given. */
  reset(s: RiderState, ground?: CameraGround): void {
    const yaw = travelYaw(s) ?? s.heading;
    const speed = speedOf(s);
    // The anchor starts moving with the rider, so a reset at speed (a view cut, a respawn) has no lag to make up.
    settle(this.ax, s.pos.x, s.vel.x);
    settle(this.ay, s.pos.y, s.vel.y);
    settle(this.az, s.pos.z, s.vel.z);
    settle(this.yaw, yaw);
    const slope = normalSlope(s, yaw);
    settle(this.slope, slope);
    settle(this.crash, 0);
    settle(this.lift, 0);
    settle(this.pace, speed);
    settle(this.stance, clamp(s.crouch, 0, 1));
    settle(this.fill, 1);
    this.chaseShare = 0;
    this.sizeAir = s.mode === 'air' ? 1 : 0;
    settle(this.seenCrouch, clamp(s.crouch, 0, 1));
    settle(this.airPull, 0);
    settle(this.travel, yaw);
    settle(this.lookOff, 0);
    this.spotLive = false;
    this.spotW = 0;
    this.spot.found = false;
    this.shownYaw = yaw;
    this.lastPos.x = s.pos.x;
    this.lastPos.y = s.pos.y;
    this.lastPos.z = s.pos.z;
    settle(this.roll, 0);
    settle(this.fpRoll, 0);
    settle(this.fov, CAMERA.fovBase + fovWiden(speed));
    settle(this.fpFov, CAMERA.fpFovBase + fpFovWiden(speed));
    settle(this.dip, 0);
    this.heldSpeed = s.mode === 'air' ? speed : null;
    this.heldCrouch = s.mode === 'air' ? clamp(s.crouch, 0, 1) : null;
    this.heldYaw = s.mode === 'air' ? yaw : null;
    this.sinceTouch = Infinity;
    this.wasAir = s.mode === 'air';
    this.airVel.x = s.vel.x;
    this.airVel.y = s.vel.y;
    this.airVel.z = s.vel.z;
    this.lastImpact = 0;
    this.lastDip = 0;
    this.pull = 0;
    this.tricking = false;
    this.air = s.mode === 'air' ? 1 : 0;
    this.land = 0;
    this.trauma = 0;
    this.crashYaw = null;
    const l = this.last;
    l.x = s.pos.x;
    l.y = s.pos.y;
    l.z = s.pos.z;
    l.yaw = yaw;
    l.slope = slope;
    l.crash = 0;
    l.lift = 0;
    l.travel = yaw;
    // The pitch that frames the rider on the ground, from the resting eye; placed twice, the second time with
    // the boom drawn in or let out to the size the first placement measured, so the first frame is in the band.
    const elevation = this.elevation();
    const fh = this.frameHeight();
    const solid = ground ? this.solid.over(ground) : null;
    const halfTan = Math.tan((this.fov.x * Math.PI) / 360);
    const want = s.mode === 'air' ? CAMERA.fillAir : this.snowShare;
    for (let pass = 0; pass < 2; pass++) {
      this.reach = this.trailReach(speed) * boomScale(this.stance.x) * this.fill.x;
      const back = this.reach * Math.cos(elevation);
      const ex = s.pos.x - Math.cos(yaw) * back;
      const ez = s.pos.z - Math.sin(yaw) * back;
      const ey0 = s.pos.y + fh + this.reach * Math.sin(elevation);
      // Clear of the snow from the first frame: the lift starts where the collision wants it, not risen into.
      const lift = solid ? Math.max(0, Math.max(this.sightNeed(solid, s.pos.x, s.pos.y + fh, s.pos.z, ex, ey0, ez), sphereNeed(solid, ex, ez, CAMERA.clearance, CAMERA.clearanceReach)) - ey0) : 0;
      settle(this.lift, lift);
      l.lift = lift;
      const ey = ey0 + lift;
      const a = this.lookPoint(Math.cos(yaw), Math.sin(yaw), 0);
      const p = Math.atan2(a.y - ey, Math.max(1e-3, Math.hypot(a.x - ex, a.z - ez)));
      settle(this.pitch, p);
      l.pitch = p;
      const cosP = Math.cos(p);
      const pose = { x: ex, y: ey, z: ez, lx: ex + Math.cos(yaw) * cosP, ly: ey + Math.sin(p), lz: ez + Math.sin(yaw) * cosP };
      this.chaseShare = poseShare(pose, this.sizedBox(s), halfTan);
      if (pass === 0) settle(this.fill, fillTarget(1, this.chaseShare, want));
    }
    this.clearPending = !ground;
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

  /**
   * Places `camera` for this frame. `landIn` is the frame loop's seconds to touchdown while in the air (its
   * ballistic sweep, timeToLand: 3 or more for none within 3 s); the camera refines the landing spot from it,
   * and sweeps the arc itself when it is not given.
   */
  update(camera: PerspectiveCamera, s: RiderState, ground: CameraGround, realDt: number, landIn = Number.NaN): void {
    noteRiderMode(s.mode);
    if (!this.primed || Math.hypot(s.pos.x - this.ax.x, s.pos.z - this.az.x) > CAMERA.teleport) this.reset(s, ground);
    const view = options.view;
    if (view !== this.viewDrawn) {
      // A cut to the other view, which starts at rest where it should be.
      this.viewDrawn = view;
      this.reset(s, ground);
    }
    // A hit-stop: the frame loop holds the rider where the impact caught it while its velocity still says it
    // moves. The springs run at a tenth of real time with it (the shake at real time), so the camera neither
    // surges into the held rider nor stops dead, and picks the motion up again where it left it.
    const frozen = s.pos.x === this.lastPos.x && s.pos.y === this.lastPos.y && s.pos.z === this.lastPos.z && speedOf(s) > 0.5;
    this.lastPos.x = s.pos.x;
    this.lastPos.y = s.pos.y;
    this.lastPos.z = s.pos.z;
    this.debug.frozen = frozen;
    const dt = frozen ? realDt * CAMERA.freezeTime : realDt;
    const reduced = options.reducedMotion;
    const speed = speedOf(s);
    // Air and landing weights shared by both views, from the cast of the landing.
    const inAir = s.mode === 'air';
    if (inAir) predictLanding(ground, s.pos, s.vel, landIn, this.spot);
    else this.spot.found = false;
    const landT = this.spot.found ? this.spot.t : LAND_HORIZON;
    this.air = ease(this.air, inAir ? 1 : 0, inAir ? CAMERA.frameIn : CAMERA.frameOut, dt);
    const landWant = inAir && s.airTime >= CAMERA.landMinAir ? smoothstep(CAMERA.landStart, CAMERA.landFull, landT) : 0;
    this.land = ease(this.land, landWant, CAMERA.landRate, dt);
    // The line held through a crash is the one the view had when it began.
    if (s.mode === 'crashed') this.crashYaw ??= view === 'first' ? this.fpYaw.x : this.shownYaw;
    else this.crashYaw = null;
    this.airAndLanding(s, dt);
    // The framing follows the speed of the snow: through the air it holds the take-off speed, so the
    // field of view and the boom stay put while the rider falls, flips or tucks.
    if (inAir) {
      this.heldSpeed ??= speed;
      this.heldCrouch ??= clamp(s.crouch, 0, 1);
    } else {
      this.heldSpeed = null;
      this.heldCrouch = null;
    }
    const frameSpeed = this.heldSpeed ?? speed;

    // First person through a flip or a roll pulls back to the chase view, and comes back after the landing.
    if (s.mode === 'ground') this.tricking = false;
    else if (inAir && (Math.abs(s.flip) > CAMERA.flipSeen || Math.abs(s.roll) > CAMERA.flipSeen || Math.abs(s.flipRate) > CAMERA.flipRateSeen || Math.abs(s.rollRate) > CAMERA.flipRateSeen)) this.tricking = true;
    const pullWant = view === 'first' && !reduced && this.tricking ? 1 : 0;
    this.pull = view === 'first' ? ease(this.pull, pullWant, pullWant > this.pull ? CAMERA.pullIn : CAMERA.pullOut, dt) : 0;
    if (this.pull < 1e-4 && pullWant === 0) this.pull = 0;
    /** The first-person share of the view: 1 in first person, 0 in the chase view or a trick seen from it. */
    const fp = view === 'first' ? 1 - this.pull : 0;

    // Fields of view, first: the chase boom is sized through its own.
    const widen = reduced ? 0.5 : 1;
    const fovTarget = CAMERA.fovBase + fovWiden(frameSpeed) * widen;
    springTo(this.fov, fovTarget, fovTarget, CAMERA.fovRate, 0, dt);
    if (view === 'first') {
      const fpTarget = CAMERA.fpFovBase + fpFovWiden(frameSpeed) * widen;
      springTo(this.fpFov, fpTarget, fpTarget, CAMERA.fovRate, 0, dt);
    }
    const fov = this.fov.x + (this.fpFov.x - this.fov.x) * fp;
    if (Math.abs(camera.fov - fov) > 0.01) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }

    // The chase view always runs (first person blends towards it for tricks); first person when chosen.
    this.chase(s, ground, dt, landT, frameSpeed, reduced);
    if (view === 'first') this.firstPerson(s, ground, dt, landT, reduced);
    const pose = this.compose(fp, ground);
    camera.position.set(pose.x, pose.y, pose.z);
    this.eye.x = pose.x;
    this.eye.y = pose.y;
    this.eye.z = pose.z;
    this.lookX = pose.lx;
    this.lookY = pose.ly;
    this.lookZ = pose.lz;
    this.look.x = pose.lx;
    this.look.y = pose.ly;
    this.look.z = pose.lz;
    const roll = this.roll.x + (this.fpRoll.x - this.roll.x) * fp;

    // Shake, last, so it never moves the springs: trauma from impacts, and the chase view's speed rattle.
    this.clock += realDt;
    this.trauma = Math.max(0, this.trauma - CAMERA.traumaDecay * realDt);
    const shake = reduced ? 0 : this.trauma * this.trauma * options.shake;
    if (shake > 0) {
      const t = this.clock * CAMERA.shakeHz;
      camera.position.x += noise(t, 1) * CAMERA.shakeOffset * shake;
      camera.position.y += noise(t, 2) * CAMERA.shakeOffset * shake;
      camera.position.z += noise(t, 3) * CAMERA.shakeOffset * shake;
    }
    // The speed rattle turns the whole view about the rider's chest: a sway round the plumb line
    // through it and a roll round the line of sight to it. Both leave the chest where it is on screen,
    // so the world buzzes past a steady rider, and the eye only moves across the travel line. It is the
    // snow's chatter, so it fades out in the air: the horizon is still through a flip.
    const rattle = reduced ? 0 : smoothstep(CAMERA.speedShakeFrom, CAMERA.speedShakeFull, speed) * options.shake * (1 - fp) * (1 - this.air);
    this.shakeLevel = shake;
    this.rattleLevel = rattle;
    const cx = s.pos.x;
    const cy = s.pos.y + CAMERA.chest;
    const cz = s.pos.z;
    if (rattle > 0) {
      const u = this.clock * CAMERA.speedShakeHz;
      const sway = noise(u, 5) * CAMERA.speedShakeSway * rattle;
      const c = Math.cos(sway);
      const k = Math.sin(sway);
      const px = camera.position.x - cx;
      const pz = camera.position.z - cz;
      camera.position.x = cx + px * c - pz * k;
      camera.position.z = cz + px * k + pz * c;
      const lx = this.lookX - cx;
      const lz = this.lookZ - cz;
      this.lookX = cx + lx * c - lz * k;
      this.lookZ = cz + lx * k + lz * c;
    }
    // Whatever moved the eye last (shake, rattle, the size's pull-in), it never goes lower than the hard floor
    // over the snow and the rocks.
    camera.position.y = Math.max(camera.position.y, this.solid.over(ground).heightAt(camera.position.x, camera.position.z) + CAMERA.floorHard);
    camera.lookAt(this.lookX, this.lookY, this.lookZ);
    camera.rotateZ(roll + (shake > 0 ? noise(this.clock * CAMERA.shakeHz, 4) * CAMERA.shakeAngle * shake : 0));
    if (rattle > 0) {
      SIGHT_AXIS.set(cx - camera.position.x, cy - camera.position.y, cz - camera.position.z).normalize();
      RATTLE_ROLL.setFromAxisAngle(SIGHT_AXIS, noise(this.clock * CAMERA.speedShakeHz, 8) * CAMERA.speedShakeRoll * rattle);
      camera.quaternion.premultiply(RATTLE_ROLL);
    }
    const d = this.debug;
    d.spot = this.spotW > 0.5;
    d.spotX = this.sx.x;
    d.spotY = this.sy.x;
    d.spotZ = this.sz.x;
    lastDebug = this.debug;
    recordFraming(camera, s, speed, fp >= 0.5 ? 'first' : 'chase', fp === 0 ? this.reach : 0, d.spot ? d : null);
  }

  /** How far first person has pulled back to the chase view for a trick (0..1); 0 in the chase view. */
  get pulledBack(): number {
    return this.pull;
  }

  /**
   * Take-off and touchdown: holds the take-off line through the air and releases it after the landing;
   * at touchdown kicks the landing dip from the impact, and drops the anchor's own vertical overshoot
   * (the dip replaces it, so its size is set by the impact alone). Advances the dip spring.
   */
  private airAndLanding(s: RiderState, dt: number): void {
    const inAir = s.mode === 'air';
    if (inAir) {
      this.heldYaw ??= travelYaw(s) ?? this.last.yaw;
      this.sinceTouch = Infinity;
      this.airVel.x = s.vel.x;
      this.airVel.y = s.vel.y;
      this.airVel.z = s.vel.z;
    } else if (s.mode === 'crashed') {
      this.heldYaw = null;
    } else if (this.wasAir) {
      this.sinceTouch = 0;
      const impact = this.touchdownImpact(s);
      const depth = landDip(impact);
      this.lastImpact = impact;
      this.lastDip = depth;
      // The landing's shake stays small: the dip carries the impact (a crash keeps its own trauma).
      this.trauma = Math.min(this.trauma, CAMERA.landTrauma);
      // A critically damped spring kicked from rest with velocity v reaches v / (rate e) at t = 1 / rate.
      if (depth > 0) this.dip.v += depth * CAMERA.landDipRate * Math.E;
      this.ay.v = s.vel.y;
    } else {
      this.sinceTouch += dt;
      if (this.sinceTouch >= CAMERA.airYawRelease) this.heldYaw = null;
    }
    this.wasAir = inAir;
    springTo(this.dip, 0, 0, CAMERA.landDipRate, 0, dt);
  }

  /**
   * The speed into the slope at this touchdown (m/s): the physics' own landImpact when it was set by this
   * landing, otherwise last frame's air velocity against the snow's normal under the rider.
   */
  private touchdownImpact(s: RiderState): number {
    if (Number.isFinite(s.landImpact) && s.landImpact > 0 && s.sinceLand >= 0 && s.sinceLand < 0.1) return s.landImpact;
    const n = s.normal;
    const len = Math.hypot(n.x, n.y, n.z);
    if (!(len > 1e-6)) return Math.max(0, -this.airVel.y);
    return Math.max(0, -(this.airVel.x * n.x + this.airVel.y * n.y + this.airVel.z * n.z) / len);
  }

  /** The yaw the view follows: the travel line, or the take-off line held through the air and eased out after the landing. */
  private yawWant(s: RiderState, fallback: number): number {
    const travel = travelYaw(s) ?? fallback;
    if (this.heldYaw === null) return travel;
    if (s.mode === 'air') return this.heldYaw;
    return this.heldYaw + wrap(travel - this.heldYaw) * smoothstep(0, CAMERA.airYawRelease, this.sinceTouch);
  }

  /** The landing dip drawn this frame (m, + down): none under reduced motion, scaled by the shake setting. */
  private dipShown(reduced: boolean): number {
    return reduced ? 0 : Math.max(0, this.dip.x) * options.shake;
  }

  /**
   * The pose drawn: the chase pose, the first-person pose, or a blend of the two (`fp` the first-person
   * share): the eyes and the directions of view are blended, and a blended eye keeps clear of the snow.
   */
  private compose(fp: number, ground: CameraGround): { x: number; y: number; z: number; lx: number; ly: number; lz: number } {
    if (fp <= 0) return this.cPose;
    if (fp >= 1) return this.fPose;
    const a = this.cPose;
    const b = this.fPose;
    const out = this.blendPose;
    out.x = a.x + (b.x - a.x) * fp;
    out.y = a.y + (b.y - a.y) * fp;
    out.z = a.z + (b.z - a.z) * fp;
    out.y += CAMERA.pullArc * 4 * fp * (1 - fp);
    out.y = Math.max(out.y, groundAround(ground, out.x, out.z, CAMERA.clearanceReach * 0.6) + CAMERA.fpClearance);
    // Both looks are 10 m along their directions; blend the directions and look 10 m along the result.
    let dx = a.lx - a.x + (b.lx - b.x - (a.lx - a.x)) * fp;
    let dy = a.ly - a.y + (b.ly - b.y - (a.ly - a.y)) * fp;
    let dz = a.lz - a.z + (b.lz - b.z - (a.lz - a.z)) * fp;
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len;
    dy /= len;
    dz /= len;
    out.lx = out.x + dx * 10;
    out.ly = out.y + dy * 10;
    out.lz = out.z + dz * 10;
    return out;
  }

  /**
   * The height over the board the chase view frames and pivots its boom about (m): the chest, scaled with the
   * stance on the snow (a tucked rider is framed as a standing one is), the pivot itself in the air (flips and
   * corks turn about it).
   */
  /**
   * The rider's box as the camera sizes it: on the line the camera follows (not the body's heading, so a
   * wobble, a slide or a spin does not move the boom), with the crouch seen (held through the air), and in the
   * air upright: flips, spins and grabs turn the body, never the camera.
   */
  private sizedBox(s: RiderState): SizedBox {
    const b = this.box;
    b.pos = s.pos;
    b.heading = this.shownYaw;
    b.normal = s.mode === 'air' ? WORLD_UP : s.normal;
    b.crouch = this.seenCrouch.x;
    return b;
  }

  private frameHeight(): number {
    const k = boomScale(this.stance.x);
    return CAMERA.chest * (k + (1 - k) * clamp(this.air, 0, 1));
  }

  /** The boom's angle above level: the slope of the travel line plus the boom's own angle above it. */
  private elevation(): number {
    return clamp(this.slope.x + BOOM_ANGLE, CAMERA.elevationMin, 1.3);
  }

  /**
   * The point the chase view aims at on the snow: chest height over the followed point, a share of the way
   * along the path predicted predictTime ahead from its velocity (the anchor springs') and its turn rate (the
   * travel spring's). At a crawl it is lookAhead down the boom's snow line, blending into the path from 1 to
   * 3 m/s. (bx, bz) is the boom's direction; `turn` the turn rate (rad/s). Into `aim`.
   */
  private lookPoint(bx: number, bz: number, turn: number): { x: number; y: number; z: number } {
    const h = Math.hypot(this.ax.v, this.az.v);
    const t = CAMERA.predictTime;
    predictArc(h, this.travel.x, turn, t, this.arc);
    const py = this.ay.v * t;
    const plen = Math.hypot(this.arc.x, py, this.arc.z);
    // The crawl's direction: down the snow line the boom stands on.
    const cs = Math.cos(this.slope.x);
    let ux = bx * cs;
    let uy = -Math.sin(this.slope.x);
    let uz = bz * cs;
    if (plen > 1e-6) {
      const w = smoothstep(1, 3, h);
      ux += (this.arc.x / plen - ux) * w;
      uy += (py / plen - uy) * w;
      uz += (this.arc.z / plen - uz) * w;
    }
    const ul = Math.hypot(ux, uy, uz) || 1;
    const reach = clamp(CAMERA.lookShare * plen, CAMERA.lookAhead, CAMERA.lookAheadMax);
    const a = this.aim;
    a.x = this.ax.x + (ux / ul) * reach;
    a.y = this.ay.x + this.frameHeight() + (uy / ul) * reach;
    a.z = this.az.x + (uz / ul) * reach;
    return a;
  }

  /** The chase pose for this frame, into cPose (and the chase roll). */
  private chase(s: RiderState, ground: CameraGround, dt: number, landT: number, frameSpeed: number, reduced: boolean): void {
    const l = this.last;
    const crashed = s.mode === 'crashed';
    const inAir = s.mode === 'air';

    // Boom yaw: towards the travel line (the take-off line in the air; held through a crash, with a capped turn rate).
    const want = crashed && this.crashYaw !== null ? this.crashYaw : this.yawWant(s, l.yaw);
    const yawRate = crashed ? CAMERA.yawRateCrash : inAir ? CAMERA.yawRateAir : CAMERA.yawRate;
    springAngle(this.yaw, l.yaw, want, yawRate, crashed ? 0 : CAMERA.yawLead, dt);
    if (crashed) this.yaw.v = clamp(this.yaw.v, -CAMERA.crashTurnMax, CAMERA.crashTurnMax);
    l.yaw = want;
    const dx = Math.cos(this.yaw.x);
    const dz = Math.sin(this.yaw.x);

    // Anchor: the point followed, with the rider's velocity fed in (no lag at speed); slower in a crash.
    const lead = crashed ? 0.4 : 1;
    springTo(this.ax, l.x, s.pos.x, crashed ? CAMERA.anchorRateCrash : CAMERA.anchorRate, lead, dt);
    springTo(this.az, l.z, s.pos.z, crashed ? CAMERA.anchorRateCrash : CAMERA.anchorRate, lead, dt);
    springTo(this.ay, l.y, s.pos.y, crashed ? CAMERA.anchorRateCrash : inAir ? CAMERA.anchorRateYAir : CAMERA.anchorRateY, lead, dt);
    l.x = s.pos.x;
    l.y = s.pos.y;
    l.z = s.pos.z;
    // Keep the anchor within a few metres of the rider vertically, whatever happened.
    if (Math.abs(s.pos.y - this.ay.x) > 6) settle(this.ay, s.pos.y + Math.sign(this.ay.x - s.pos.y) * 6);

    // The travel line of the followed point (its sprung velocity's heading); the spring's own velocity is the turn rate.
    const h = Math.hypot(this.ax.v, this.az.v);
    const travelWant = h > 1.5 ? this.travel.x + wrap(Math.atan2(this.az.v, this.ax.v) - this.travel.x) : l.travel;
    springTo(this.travel, l.travel, travelWant, CAMERA.travelRate, 1, dt);
    l.travel = travelWant;
    const turn = inAir || crashed ? 0 : clamp(this.travel.v, -CAMERA.turnRateMax, CAMERA.turnRateMax);

    // The boom's length follows the speed (sprung: never pumps); a jump pulls it back and up by the jump's size.
    springTo(this.pace, frameSpeed, frameSpeed, CAMERA.paceRate, 0, dt);
    const crouchWant = this.heldCrouch ?? clamp(s.crouch, 0, 1);
    springTo(this.stance, crouchWant, crouchWant, CAMERA.stanceRate, 0, dt);
    // The air's crouch is the take-off's (held): a trick's tuck is the body's, not the camera's.
    const seenWant = inAir ? crouchWant : clamp(s.crouch, 0, 1);
    springTo(this.seenCrouch, seenWant, seenWant, CAMERA.seenRate, 0, dt);
    const jumpWant = inAir ? (this.spot.found ? smoothstep(CAMERA.jumpFrom, CAMERA.jumpFull, s.airTime + this.spot.t) : 1) : 0;
    springTo(this.airPull, jumpWant, jumpWant, inAir ? CAMERA.airPullIn : CAMERA.airPullOut, 0, dt);
    const pull = Math.max(0, this.airPull.x);
    this.debug.airPull = pull;

    // The boom stands on the snow line from under the rider to under the eye (last frame's reach),
    // sprung; its angle above that line is fixed. A crash pulls back and up.
    const slopeWant = snowSlope(ground, s.pos.x, s.pos.z, dx, dz, this.reach * Math.cos(this.elevation()));
    springTo(this.slope, l.slope, slopeWant, CAMERA.slopeRate, 0, dt);
    l.slope = slopeWant;
    const crashWant = crashed ? 1 : 0;
    springTo(this.crash, l.crash, crashWant, CAMERA.offsetRate, 0, dt);
    l.crash = crashWant;
    const elevation = this.elevation();
    // The rider's size, held: last frame's measured height on screen against the target draws the boom in.
    // The air's smaller size holds until the landing nears; back on the snow the snow's size comes back quickly.
    this.sizeAir = ease(this.sizeAir, inAir ? 1 - this.land : 0, inAir ? CAMERA.frameIn : CAMERA.sizeOut, dt);
    const fillWant = crashed ? 0 : this.snowShare + (CAMERA.fillAir - this.snowShare) * clamp(this.sizeAir, 0, 1);
    const fillTo = fillWant > 0 && this.chaseShare > 0 ? fillTarget(this.fill.x, this.chaseShare, fillWant) : 1;
    // Held through the air, so the jump's pull-back is the boom's only move there, until the landing nears:
    // then the size eases to the snow's and the boom draws in before the touchdown rather than after it.
    if (inAir && this.land < 0.01) this.fill.v = 0;
    else springTo(this.fill, fillTo, fillTo, fillTo < this.fill.x ? CAMERA.fillIn : CAMERA.fillOut, 0, dt);
    this.debug.fill = this.fill.x;
    this.reach = (this.trailReach(this.pace.x) * boomScale(this.stance.x) + CAMERA.airBack * pull) * this.fill.x + CAMERA.crashBack * this.crash.x;

    // The eye before collision: behind the chest along the boom, raised for a jump, dropped by the landing dip.
    const back = this.reach * Math.cos(elevation);
    let ex = this.ax.x - dx * back;
    let ez = this.az.x - dz * back;
    this.debug.lagY = s.pos.y - this.ay.x;
    this.debug.lagH = (s.pos.x - this.ax.x) * dx + (s.pos.z - this.az.x) * dz;
    this.debug.elevation = elevation;
    const fh = this.frameHeight();
    const ey0 = this.ay.x + fh + this.reach * Math.sin(elevation) + CAMERA.crashUp * this.crash.x + CAMERA.airUp * pull - this.dipShown(reduced);

    // Collision: one sprung lift (fast up, slow down) keeps the sight line from the eye to the chest clear of
    // the snow and the eye's sphere clear of the snow round it; the snow's facets reach the eye only through
    // the spring. Under it, the hard floor, joined by a smooth maximum.
    const cy = s.pos.y + fh;
    const solid = this.solid.over(ground);
    let need = this.sightNeed(solid, s.pos.x, cy, s.pos.z, ex, ey0, ez);
    this.debug.sightLift = need - ey0;
    this.debug.aheadLift = 0;
    // And to where the rider will be shortly, so the lift starts rising before a ridge hides them.
    if (!crashed) {
      const t = CAMERA.sightAhead;
      const px = s.pos.x + s.vel.x * t;
      const pz = s.pos.z + s.vel.z * t;
      // In the air the arc, but never under the snow: a landing within the look-ahead ends the arc there
      // (a point below the snow would ask for an eye high enough to see through the slope).
      const snow = ground.heightAt(px, pz);
      const py = inAir ? Math.max(s.pos.y + s.vel.y * t - (PHYS.gravity / 2) * t * t, snow) : snow;
      const ahead = this.sightNeed(solid, px, py + fh, pz, ex + s.vel.x * t, ey0, ez + s.vel.z * t);
      this.debug.aheadLift = ahead - ey0;
      need = Math.max(need, ahead);
    }
    const sphere = sphereNeed(solid, ex, ez, CAMERA.clearance, CAMERA.clearanceReach);
    this.debug.sphereLift = sphere - ey0;
    need = Math.max(need, sphere);
    const liftWant = need - ey0;
    if (this.clearPending) {
      settle(this.lift, Math.max(0, liftWant));
      l.lift = liftWant;
      this.clearPending = false;
    }
    // Rising, the lift is given the requirement's own rate (no lag behind a growing ridge); settling, it eases.
    const rising = liftWant > this.lift.x;
    springTo(this.lift, rising ? l.lift : liftWant, liftWant, rising ? CAMERA.liftUp : CAMERA.liftDown, rising ? 1 : 0, dt);
    l.lift = liftWant;
    if (this.lift.x < 0) settle(this.lift, 0);
    // The lift turns the boom up about the point framed rather than raising the eye: the eye keeps its distance,
    // so the rider keeps their size on screen (a short boom lifted a metre straight up would lose a third of it),
    // and a nearer eye sees over less snow. Past liftTiltMax above level what is left is a plain rise.
    if (this.lift.x > 0) {
      const up0 = ey0 - (this.ay.x + fh);
      const dist = Math.hypot(back, up0);
      const cap = dist * Math.sin(CAMERA.liftTiltMax);
      if (up0 < cap) {
        const horiz = Math.sqrt(Math.max(0, dist * dist - Math.min(up0 + this.lift.x, cap) ** 2));
        ex = this.ax.x - dx * horiz;
        ez = this.az.x - dz * horiz;
      }
    }
    const free = ey0 + this.lift.x;
    const ey = softMax(free, solid.heightAt(ex, ez) + CAMERA.floorHard, CAMERA.floorSoft);
    this.debug.floor = ey - free;
    this.debug.lift = this.lift.x;
    const c = this.cPose;
    c.x = ex;
    c.y = ey;
    c.z = ez;

    // Where the view aims. On the snow: a point along the predicted path (anticipation), its bearing turning
    // the look a little into a carve. In a crash: the rider. In the air: straight down the held line.
    const aim = this.lookPoint(dx, dz, turn);
    const riderReach = Math.max(1e-3, Math.hypot(s.pos.x - ex, s.pos.z - ez));
    const sight = Math.atan2(cy - ey, riderReach);
    const halfTan = Math.tan((this.fov.x * Math.PI) / 360);
    const offWant = crashed
      ? softClamp(wrap(Math.atan2(s.pos.z - ez, s.pos.x - ex) - this.yaw.x), CAMERA.crashLookMax)
      : inAir
        ? 0
        : softClamp(wrap(Math.atan2(aim.z - ez, aim.x - ex) - this.yaw.x) * CAMERA.lookTurnShare, CAMERA.lookTurnMax);
    springTo(this.lookOff, offWant, offWant, crashed ? CAMERA.crashLookRate : CAMERA.lookRate, 0, dt);
    this.debug.lookOff = this.lookOff.x;
    const limit = (crashed ? CAMERA.crashTurnMax : CAMERA.lookTurnLimit) * dt;
    this.shownYaw = wrap(this.shownYaw + clamp(wrap(this.yaw.x + this.lookOff.x - this.shownYaw), -limit, limit));

    // Pitch: on the snow, at the aim point; in the air, the rider held at frameAir below the centre with the
    // landing spot kept in frame, turning towards the landing as it nears; in a crash, on the rider.
    const snowPitch = Math.atan2(aim.y - ey, Math.max(1e-3, Math.hypot(aim.x - ex, aim.z - ez)));
    // The pitch that puts the chest `share` of the half height below the centre is elevation + atan(share x halfTan).
    let airPitch = sight + Math.atan(CAMERA.frameAir * halfTan);
    if (inAir && this.spot.found) {
      if (!this.spotLive) {
        settle(this.sx, this.spot.x);
        settle(this.sy, this.spot.y);
        settle(this.sz, this.spot.z);
        this.spotLive = true;
      } else {
        springTo(this.sx, this.spot.x, this.spot.x, CAMERA.landSpotRate, 0, dt);
        springTo(this.sy, this.spot.y, this.spot.y, CAMERA.landSpotRate, 0, dt);
        springTo(this.sz, this.spot.z, this.spot.z, CAMERA.landSpotRate, 0, dt);
      }
    } else if (!inAir) {
      this.spotLive = false;
    }
    this.spotW = ease(this.spotW, inAir && this.spot.found ? 1 : 0, CAMERA.spotIn, dt);
    if (this.spotLive && this.spotW > 1e-3) {
      const reachSpot = Math.max(1, Math.hypot(this.sx.x - ex, this.sz.x - ez));
      // The highest pitch that keeps the spot landFrameMax of the half height below the centre, or higher.
      const fit = Math.atan2(this.sy.x - ey, reachSpot) + Math.atan(CAMERA.landFrameMax * halfTan);
      airPitch += (Math.min(airPitch, fit) - airPitch) * this.spotW;
      if (this.land > 1e-3) {
        const landPitch = Math.atan2(this.sy.x + CAMERA.chest - ey, reachSpot);
        // Over the last moments the touchdown point is under the rider: the look eases back to the rider,
        // so the view lands with them on the snow instead of looking past them into it.
        const settleIn = CAMERA.landSettle + (1 - CAMERA.landSettle) * smoothstep(0, CAMERA.landFull, landT);
        airPitch += (landPitch - airPitch) * this.land * 0.6 * settleIn;
      }
    }
    let pitchWant = snowPitch + (airPitch - snowPitch) * this.air;
    pitchWant += (sight + Math.atan(CAMERA.crashFrame * halfTan) - pitchWant) * clamp(this.crash.x, 0, 1);
    springTo(this.pitch, l.pitch, pitchWant, crashed ? CAMERA.crashPitchRate : CAMERA.pitchRate, 1, dt);
    l.pitch = pitchWant;
    // Hard framing band: the rider never leaves it, whatever the springs are doing. While a landing is kept
    // in frame the rider may rise a little above the centre.
    const frameMin = CAMERA.frameMin + (CAMERA.frameLand - CAMERA.frameMin) * Math.max(this.land, this.spotW) * this.air;
    // Bias the subject down the frame on open snow, freeing the skyline.
    const room = this.freeride && !crashed ? 0.21 * (1 - this.air) : 0;
    const lo = sight + Math.atan((frameMin + room) * halfTan);
    const hi = sight + Math.atan(CAMERA.frameMax * halfTan);
    if (this.pitch.x < lo || this.pitch.x > hi) settle(this.pitch, clamp(this.pitch.x, lo, hi));

    const cosP = Math.cos(this.pitch.x);
    c.lx = ex + Math.cos(this.shownYaw) * cosP * 10;
    c.ly = ey + Math.sin(this.pitch.x) * 10;
    c.lz = ez + Math.sin(this.shownYaw) * cosP * 10;
    // Measured with the crouch lightly smoothed (seenRate): a tuck is followed within a few frames, while a
    // landing's one-step squat, the rider's and gone in a quarter second, does not throw the eye in and out.
    const box = this.sizedBox(s);
    const share = poseShare(c, box, halfTan, this.roll.x);
    this.chaseShare = share;
    this.debug.poseShare = share;
    // The hard floor on the rider's size: in along the line to the point framed, the view's direction kept, so
    // that point stays where it is on screen and the rider grows round it.
    // The air's floor holds until the touchdown (an eye moved in mid-air is a jolt), then the snow's comes back.
    const minSnow = this.freeride ? 0.24 : CAMERA.fillHardSnow;
    const hard = crashed ? 0 : minSnow + (CAMERA.fillHardAir - minSnow) * (s.mode === 'air' ? 1 : clamp(this.sizeAir, 0, 1));
    this.debug.pullIn = 0;
    if (share > 0 && share < hard) {
      const q = 1 - share / hard;
      const mx = (s.pos.x - c.x) * q;
      const my = (cy - c.y) * q;
      const mz = (s.pos.z - c.z) * q;
      c.x += mx;
      c.y += my;
      c.z += mz;
      c.lx += mx;
      c.ly += my;
      c.lz += mz;
      this.debug.pullIn = Math.hypot(mx, my, mz);
    } else if (!crashed && share > CAMERA.fillHardCap) {
      // And a ceiling: out along the same line, so a lift letting go or a squat never fills the frame.
      const q = share / CAMERA.fillHardCap - 1;
      const mx = (c.x - s.pos.x) * q;
      const my = (c.y - cy) * q;
      const mz = (c.z - s.pos.z) * q;
      c.x += mx;
      c.y += my;
      c.z += mz;
      c.lx += mx;
      c.ly += my;
      c.lz += mz;
      this.debug.pullIn = -Math.hypot(mx, my, mz);
    }
    // The edge guard: a rider this big, seen this close, keeps the whole box inside frameEdge of the frame,
    // the view tipped (never moved) by the angle the box's low or high corner is past it.
    this.debug.edgeTip = 0;
    if (!crashed && poseShare(c, box, halfTan, this.roll.x) > 0) {
      const edge = Math.atan(CAMERA.frameEdge * halfTan);
      const tip = Math.min(0, Math.atan(POSE_BOX.lo * halfTan) + edge) + Math.max(0, Math.atan(POSE_BOX.hi * halfTan) - edge);
      if (tip !== 0) {
        const lx = c.lx - c.x;
        const lz = c.lz - c.z;
        const lh = Math.hypot(lx, lz) || 1;
        const pitch = Math.atan2(c.ly - c.y, lh) + tip;
        c.lx = c.x + (lx / lh) * Math.cos(pitch) * 10;
        c.ly = c.y + Math.sin(pitch) * 10;
        c.lz = c.z + (lz / lh) * Math.cos(pitch) * 10;
        this.debug.edgeTip = tip;
      }
    }

    // Roll with the lean so a carve feels banked; none in the air (levelled quickly) or a crash.
    const rollWant = s.mode === 'ground' ? clamp(-s.lean * CAMERA.rollShare, -CAMERA.rollMax, CAMERA.rollMax) * (reduced ? 0.5 : 1) : 0;
    springTo(this.roll, rollWant, rollWant, inAir ? CAMERA.rollRateAir : CAMERA.rollRate, 0, dt);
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

  /** The first-person pose for this frame, into fPose (and the first-person roll). */
  private firstPerson(s: RiderState, ground: CameraGround, dt: number, landIn: number, reduced: boolean): void {
    const l = this.last;
    const crashed = s.mode === 'crashed';
    const want = crashed && this.crashYaw !== null ? this.crashYaw : this.yawWant(s, l.fpYaw);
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
    const floor = groundAround(ground, this.ex.x, this.ez.x, CAMERA.clearanceReach * 0.6) + CAMERA.fpClearance;
    const ey = Math.max(this.ey.x - this.dipShown(reduced), floor);
    const f = this.fPose;
    f.x = this.ex.x;
    f.y = ey;
    f.z = this.ez.x;

    const pitchWant = crashed ? -0.35 : this.fpPitchTarget(s, landIn);
    springTo(this.fpPitch, l.fpPitch, pitchWant, crashed ? 2 : CAMERA.fpPitchRate, 0.5, dt);
    l.fpPitch = pitchWant;
    const cosP = Math.cos(this.fpPitch.x);
    f.lx = this.ex.x + Math.cos(this.fpYaw.x) * cosP * 10;
    f.ly = ey + Math.sin(this.fpPitch.x) * 10;
    f.lz = this.ez.x + Math.sin(this.fpYaw.x) * cosP * 10;

    const rollWant = s.mode === 'ground' ? clamp(-s.lean * CAMERA.fpRollShare, -CAMERA.fpRollMax, CAMERA.fpRollMax) * (reduced ? 0.4 : 1) : 0;
    springTo(this.fpRoll, rollWant, rollWant, s.mode === 'air' ? CAMERA.rollRateAir : CAMERA.rollRate, 0, dt);
  }
}
