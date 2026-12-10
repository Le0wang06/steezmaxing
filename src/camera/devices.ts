// Every input device feeds one rider input. The keyboard (input.ts), a gamepad
// (standard mapping) and the touch controls are merged each physics step, so
// the game reads a single InputSource whatever the player holds.
//
// Gamepad, standard mapping (https://w3c.github.io/gamepad/#remapping):
//   left stick x or d-pad: carve / spin; held while A charges, the spin wind-up (a half turn per
//     0.125 s at full tilt); in the air, hold on for the next tier, counter to check   A (0): hold to charge, release to ollie
//   left stick y or d-pad up/down: on the snow tuck (up) and brake (down); in the air
//     and while an ollie charges, a front flip (up) or back flip (down; wound past 0.25 s, a double)
// Every input carries the landing mode (Auto, Assisted, Manual: docs/GAMEPLAY.md, "Trick control and
// landing modes"); the full mapping table is docs/GAMEPLAY.md, "Gamepad mapping".
//   RT (7): tuck, LT (6): brake, anywhere      B (1) or X (2): grab (indy; skis safety)
//   LB (4): melon (skis mute)                  RB (5): method (skis tail)
//   Start (9): pause    Back (8) or Y (3): restart    right stick press (11): view
// Outside a run the d-pad and stick move focus, A clicks, B goes back.
//
// Up and down: one control, two jobs (Controls.read, VerticalRole).
// - On the snow W/S (stick, d-pad, the Tuck and Brake buttons) tuck and brake.
// - In the air, and while an ollie charges, they flip: RiderInput.pitch, +1 a front
//   flip and -1 a back flip, with no tuck or brake (docs/INTERFACES.md, "Tricks").
// - What a press does is decided when it goes down, and kept while it is held: a
//   tuck held through the take-off stays a tuck in the air, so riding off a kicker
//   in a tuck never flips anyone by surprise. A fresh press in the air flips. One
//   exception, from the contract: a tuck or brake held when the ollie starts to
//   charge turns into the flip wind-up.
// - A flip held through the landing goes back to a tuck or brake a moment
//   (FLIP.landGrace) after the board is down.
//
// Grabs: each grab has its own key or button, so W/S can flip during a grab
// (keys J/E/Shift, K, L; pad B/X, LB, RB; touch: hold Grab, or slide up or
// down on it). The rider physics picks the grab from tuck and brake at the press
// (grabFor), so in the air the grab's kind is sent that way: method/tail with
// tuck, melon/mute with brake, indy/safety with neither.
//
// Steering feel, per physics step (read() runs once a step):
// - Digital steering (keys, d-pad) ramps: the first step of a press steers at
//   STEER.rampFloor (0.2) and full lock follows over STEER.rampTime (0.25 s). The
//   physics edge chases steer x full edge, so a tap carves gently and a hold
//   rolls the board onto its full edge: the ramp is the analog stick a keyboard
//   does not have. A carve still starts on the very next step.
//   On the snow a release runs down to zero over STEER.releaseTime, and a
//   reversal runs down through zero and starts the other side at the floor. In
//   the air a release is instant, so a spin coasts on its own momentum.
// - The stick has a radial dead zone (both axes together, so pushing up to
//   tuck does not wobble the carve), an outer dead zone so worn sticks still
//   reach full lock, and a response curve for fine carving near the centre.
//   The flip axis uses the same shaping.
// - The touch pad's steer is smoothed over STEER.touchSmoothing seconds; lifting
//   the finger releases at once.
// - Steer and pitch are quantised to the ghost tape's 1/100, so the physics sees
//   exactly what a tape replays (src/gameplay/ghost.ts packs steer to -100..100).

import type { InputSource } from '../core/game.ts';
import type { InputTape } from '../gameplay/ghost.ts';
import { LANDING_EVENT, parseLandingMode, storedLandingMode } from '../gameplay/settings.ts';
import type { LandingMode, RiderInput, RiderMode } from '../physics/physics.ts';
import { SIM_DT } from '../physics/sim.ts';
import { toggleCameraView } from './camera.ts';
import { seenRiderMode } from './riderSeen.ts';

export type Device = 'keyboard' | 'gamepad' | 'touch';
export type Control = 'steer' | 'tuck' | 'brake' | 'jump';
export type PadAction = 'pause' | 'restart' | 'confirm' | 'back' | 'up' | 'down' | 'left' | 'right';

/** Which grab: 0 indy (skis safety), 1 melon (skis mute), 2 method (skis tail). */
export type GrabKind = 0 | 1 | 2;

/** What one device reports: rider input in its raw sense (tuck and brake are up and down), plus the grab's kind. */
export type DeviceInput = RiderInput & { grab?: boolean; grabKind?: GrabKind };

/** A gamepad read: the snow meaning of the stick in tuck and brake, plus what the air and flips need. */
export interface PadRead extends DeviceInput {
  /** Stick or d-pad up (+) and down (-), shaped like the steering: the flip axis. */
  vert: number;
  /** The triggers alone: they tuck and brake in the air too. */
  triggerTuck: boolean;
  triggerBrake: boolean;
}

/** What a touch layer reports; see touch.ts. */
export interface TouchState {
  readonly steer: number;
  readonly tuck: boolean;
  readonly brake: boolean;
  readonly jump: boolean;
  readonly grab: boolean;
  /** Which grab the Grab button started (a slide up or down on it picks); 0 when absent. */
  readonly grabKind?: GrabKind;
  /** The flip wound up by sliding up (+) or down (-) on the held Ollie button; 0 when absent. */
  readonly pitch?: number;
}

export interface TouchSource {
  readonly state: TouchState;
  /** Shows the Tuck and Brake buttons as Front flip and Back flip (in the air) or as themselves. */
  showFlip?(on: boolean): void;
}

export const STEER = {
  /** Digital steering: share of full lock on the first step of a press, seconds to full lock, seconds for a release from full to none (on the snow). */
  rampFloor: 0.2,
  rampTime: 0.25,
  releaseTime: 0.06,
  /** Touch pad: smoothing time constant (s). */
  touchSmoothing: 0.035,
  /** Stick: radial dead zone, outer dead zone (tilt that already counts as full) and response exponent. */
  stickDeadzone: 0.15,
  stickOuter: 0.95,
  stickCurve: 1.6,
} as const;

export const FLIP = {
  /** A flip still held this long (s) after the board is down (not charging) turns back into a tuck or brake. */
  landGrace: 0.15,
} as const;

const STICK_PRESS = 0.55;
const NAV_REPEAT_S = 0.28;
/** Right stick press: switch the camera view. */
const VIEW_BUTTON = 11;
/** Grab buttons: B and X indy, LB melon, RB method. */
const GRAB_BUTTONS: readonly (readonly [number, GrabKind])[] = [
  [5, 2],
  [4, 1],
  [1, 0],
  [2, 0],
];

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** Rescales a stick tilt (0..1) through the dead zones and the response curve. */
function shapeTilt(a: number): number {
  const t = clamp((a - STEER.stickDeadzone) / (STEER.stickOuter - STEER.stickDeadzone), 0, 1);
  return t ** STEER.stickCurve;
}

/** One stick axis on its own: dead zones and response curve, -1..1. */
export function shapeAxis(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.sign(v) * shapeTilt(Math.abs(v));
}

/**
 * The stick's x after a radial dead zone (on the length of (x, y)) and the response curve on that
 * length, so a diagonal keeps its direction and a push up to tuck does not change the carve.
 */
export function shapeStickX(x: number, y: number): number {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return 0;
  const len = Math.hypot(x, y);
  if (len <= STEER.stickDeadzone) return 0;
  return (x / len) * shapeTilt(len);
}

/** The stick's forward push (+ up, the gamepad's -y) with the same radial shaping: the flip axis. */
export function shapeStickUp(x: number, y: number): number {
  const v = -shapeStickX(y, x);
  return v === 0 ? 0 : v;
}

/** Reads one standard-mapping gamepad into rider input. */
export function readPad(pad: Pick<Gamepad, 'axes' | 'buttons'>): PadRead {
  const pressed = (i: number): boolean => pad.buttons[i]?.pressed === true;
  const value = (i: number): number => pad.buttons[i]?.value ?? 0;
  const dpad = (pressed(15) ? 1 : 0) - (pressed(14) ? 1 : 0);
  const dpadUp = (pressed(12) ? 1 : 0) - (pressed(13) ? 1 : 0);
  const ax = pad.axes[0] ?? 0;
  const ay = pad.axes[1] ?? 0;
  const stickY = Number.isFinite(ay) ? ay : 0;
  const triggerTuck = value(7) > 0.4;
  const triggerBrake = value(6) > 0.4;
  let grabKind: GrabKind | null = null;
  for (const [button, kind] of GRAB_BUTTONS) {
    if (pressed(button)) {
      grabKind = kind;
      break;
    }
  }
  const out: PadRead = {
    steer: dpad !== 0 ? dpad : shapeStickX(ax, ay),
    tuck: stickY < -STICK_PRESS || triggerTuck || pressed(12),
    brake: stickY > STICK_PRESS || triggerBrake || pressed(13),
    jump: pressed(0),
    grab: grabKind !== null,
    vert: dpadUp !== 0 ? dpadUp : shapeStickUp(ax, ay),
    triggerTuck,
    triggerBrake,
  };
  if (grabKind !== null) out.grabKind = grabKind;
  return out;
}

const IDLE_PAD: PadRead = { steer: 0, tuck: false, brake: false, jump: false, grab: false, vert: 0, triggerTuck: false, triggerBrake: false };

function idle(input: DeviceInput): boolean {
  return input.steer === 0 && !input.tuck && !input.brake && !input.jump && input.grab !== true;
}

/**
 * Digital steering (-1, 0, +1) to a ramped steer: the floor at once, full lock after rampTime. On the
 * snow a release runs down to zero over releaseTime (and a reversal runs down, then starts the other side
 * at the floor); in the air a release is instant. A fraction is capped, never raised.
 */
export class SteerRamp {
  private value = 0;

  next(raw: number, dt: number, airborne = false): number {
    const target = Number.isFinite(raw) ? clamp(raw, -1, 1) : 0;
    const side = Math.sign(target);
    const v = this.value;
    if (side === 0 || (v !== 0 && Math.sign(v) !== side)) {
      // A release, or the first half of a reversal: back towards zero.
      const fall = airborne ? Infinity : dt / STEER.releaseTime;
      if (Math.abs(v) <= fall) this.value = side === 0 ? 0 : side * Math.min(Math.abs(target), STEER.rampFloor);
      else this.value = v - Math.sign(v) * fall;
      return this.value;
    }
    // A press or a hold: the floor at once, then up at the ramp's rate.
    const rise = Math.abs(v) < STEER.rampFloor ? STEER.rampFloor : Math.abs(v) + ((1 - STEER.rampFloor) / STEER.rampTime) * dt;
    // Summed steps land a hair under full lock in floating point: anything that close is full lock.
    const up = rise > 1 - 1e-9 ? 1 : rise;
    this.value = side * Math.min(Math.abs(target), up);
    return this.value;
  }

  reset(): void {
    this.value = 0;
  }
}

/** Touch pad steer, smoothed; a lifted finger (raw exactly 0) releases at once. */
export class SteerSmoother {
  private value = 0;

  next(raw: number, dt: number): number {
    if (raw === 0 || !Number.isFinite(raw)) {
      this.value = 0;
      return 0;
    }
    this.value = raw + (this.value - raw) * Math.exp(-dt / STEER.touchSmoothing);
    return this.value;
  }

  reset(): void {
    this.value = 0;
  }
}

/** What a held up or down control does this step: ride (tuck or brake) or flip. */
export type VerticalRole = 'ride' | 'flip';

/**
 * Decides, for one device's up/down control, whether it tucks and brakes or flips. A press takes the
 * role of the moment it goes down (flip in the air or while an ollie charges, ride on the snow) and keeps
 * it while held, with two changes: a ride held into an ollie's charge becomes the flip wind-up, and a flip
 * held FLIP.landGrace after the board is down (not charging) goes back to riding. Released, it reports
 * what a press would do now.
 */
export class VerticalRoles {
  private side = 0;
  private role: VerticalRole | null = null;
  private grounded = 0;

  next(v: number, airborne: boolean, charging: boolean, dt: number): VerticalRole {
    const side = Number.isFinite(v) ? Math.sign(v) : 0;
    const flipTime = airborne || charging;
    if (side === 0) {
      this.side = 0;
      this.role = null;
      this.grounded = 0;
      return flipTime ? 'flip' : 'ride';
    }
    if (side !== this.side) {
      // A new press, or up straight to down: a new decision.
      this.side = side;
      this.role = null;
      this.grounded = 0;
    }
    if (this.role === null) this.role = flipTime ? 'flip' : 'ride';
    else if (this.role === 'ride' && charging) this.role = 'flip';
    if (this.role === 'flip') {
      this.grounded = flipTime ? 0 : this.grounded + dt;
      if (this.grounded > FLIP.landGrace) this.role = 'ride';
    }
    return this.role;
  }

  /** True while a press is held. */
  get held(): boolean {
    return this.side !== 0;
  }

  reset(): void {
    this.side = 0;
    this.role = null;
    this.grounded = 0;
  }
}

/** Rounds a -1..1 axis to the tape's resolution, so a replay feeds physics the same number (and never -0). */
export function quantizeSteer(v: number): number {
  // The same arithmetic as the tape: an integer count of hundredths over 100.
  const r = Number.isFinite(v) ? Math.round(clamp(v, -1, 1) * 100) / 100 : 0;
  return r === 0 ? 0 : r;
}

/** The browser's saved settings, or null where storage is missing or blocked. */
function savedSettings(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** The rider fields the controls read: in the air or not. */
export type RiderModeSource = { readonly mode: RiderMode };

export class Controls implements InputSource {
  private readonly keyboard: InputSource;
  private touch: TouchSource | null = null;
  private pad: PadRead = IDLE_PAD;
  /** The pad's steer this frame is the d-pad (digital), not the stick. */
  private padDigital = false;
  private readonly ramp = new SteerRamp();
  private readonly touchSteer = new SteerSmoother();
  private readonly kbVertical = new VerticalRoles();
  private readonly padVertical = new VerticalRoles();
  private readonly touchVertical = new VerticalRoles();
  private touchFlipShown: boolean | null = null;
  private prevButtons: boolean[] = [];
  private navHeld: PadAction | null = null;
  private navTimer = 0;
  private padIndex: number | null = null;
  private device: Device = 'keyboard';
  private readonly deviceListeners = new Set<(d: Device) => void>();
  private readonly actionListeners = new Set<(a: PadAction) => void>();
  /** Controls the player has used at least once this visit (onboarding reads this). */
  readonly used = new Set<Control>();
  /** Negates steering (a setting). */
  invertSteer = false;
  /** After the finish the rider coasts to a stop on a brake, whatever is held. */
  coast = false;
  /** When set, every input read by the game is recorded (one per physics step). */
  tape: InputTape | null = null;
  /**
   * The trick assist every input carries (docs/GAMEPLAY.md, "Landing modes"): the saved setting at start, then each
   * `steez:landing` event the settings store sends.
   */
  landingMode: LandingMode = storedLandingMode(savedSettings());

  constructor(keyboard: InputSource) {
    this.keyboard = keyboard;
    window.addEventListener(LANDING_EVENT, (e) => {
      this.landingMode = parseLandingMode((e as CustomEvent<unknown>).detail) ?? this.landingMode;
    });
    window.addEventListener('gamepadconnected', (e) => {
      this.padIndex ??= e.gamepad.index;
    });
    window.addEventListener('gamepaddisconnected', (e) => {
      if (this.padIndex === e.gamepad.index) this.padIndex = null;
      this.pad = IDLE_PAD;
      this.padDigital = false;
    });
  }

  setTouch(touch: TouchSource | null): void {
    this.touch = touch;
    this.touchFlipShown = null;
  }

  get lastDevice(): Device {
    return this.device;
  }

  get gamepadConnected(): boolean {
    return this.padIndex !== null;
  }

  onDeviceChange(listener: (d: Device) => void): void {
    this.deviceListeners.add(listener);
  }

  /** Edge-triggered gamepad buttons (pause, restart, menu navigation). */
  onPadAction(listener: (a: PadAction) => void): void {
    this.actionListeners.add(listener);
  }

  /** Marks the device the player just used (the HUD shows that device's hints). */
  noteDevice(d: Device): void {
    if (d === this.device) return;
    this.device = d;
    for (const l of this.deviceListeners) l(d);
  }

  /** Reads the gamepad once per rendered frame. `riding` picks riding buttons or menu navigation. */
  poll(dt: number, riding: boolean): void {
    const pads = typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : [];
    let pad: Gamepad | null = null;
    if (this.padIndex !== null) pad = pads[this.padIndex] ?? null;
    if (!pad) pad = pads.find((p): p is Gamepad => p !== null && p.connected) ?? null;
    if (!pad) {
      this.prevButtons = [];
      return;
    }
    this.padIndex = pad.index;
    this.pad = readPad(pad);
    this.padDigital = pad.buttons[14]?.pressed === true || pad.buttons[15]?.pressed === true;
    const now = pad.buttons.map((b) => b.pressed);
    const edge = (i: number): boolean => now[i] === true && this.prevButtons[i] !== true;
    const anyEdge = now.some((p, i) => p && this.prevButtons[i] !== true);
    const stickMoved = Math.abs(pad.axes[0] ?? 0) > STICK_PRESS || Math.abs(pad.axes[1] ?? 0) > STICK_PRESS;
    if (anyEdge || (stickMoved && this.device !== 'gamepad')) this.noteDevice('gamepad');

    if (edge(9)) this.emit('pause');
    if (riding) {
      if (edge(8) || edge(3)) this.emit('restart');
      if (edge(VIEW_BUTTON)) toggleCameraView();
    } else {
      if (edge(0)) this.emit('confirm');
      if (edge(1)) this.emit('back');
      if (edge(8) || edge(3)) this.emit('restart');
      this.navigate(pad, dt);
    }
    this.prevButtons = now;
  }

  /**
   * One physics step of rider input. `rider` is the rider this input will move (its mode decides what up
   * and down do); without it the controls use the mode the camera last drew (riderSeen.ts).
   */
  read(rider?: RiderModeSource): RiderInput {
    const mode: RiderMode = rider?.mode ?? seenRiderMode();
    const airborne = mode === 'air';
    const kb = this.keyboard.read() as DeviceInput;
    const t = this.touch?.state ?? null;
    const p = this.pad;
    if (!idle(kb)) this.noteDevice('keyboard');
    if (t && (t.steer !== 0 || t.tuck || t.brake || t.jump || t.grab)) this.noteDevice('touch');

    // Steer. One source steers, keyboard first: digital sources ramp, the stick is already shaped, touch is smoothed.
    // The ramp and the smoother advance every step, so each releases cleanly when its source lets go.
    const digital = kb.steer !== 0 ? kb.steer : this.padDigital ? p.steer : 0;
    const ramped = this.ramp.next(digital, SIM_DT, airborne);
    const touched = this.touchSteer.next(t?.steer ?? 0, SIM_DT);
    let steer = ramped !== 0 ? ramped : p.steer !== 0 && !this.padDigital ? p.steer : touched;
    steer = clamp(steer, -1, 1);
    if (this.invertSteer) steer = -steer;
    steer = quantizeSteer(steer);

    // Up and down: tuck and brake on the snow, a flip in the air or while an ollie charges.
    const jump = kb.jump || p.jump || (t?.jump ?? false);
    const charging = jump && mode === 'ground';
    const kbV = (kb.tuck ? 1 : 0) - (kb.brake ? 1 : 0);
    const touchV = t ? (t.tuck ? 1 : 0) - (t.brake ? 1 : 0) : 0;
    const kbRole = this.kbVertical.next(kbV, airborne, charging, SIM_DT);
    const padRole = this.padVertical.next(p.vert, airborne, charging, SIM_DT);
    const touchRole = this.touchVertical.next(touchV, airborne, charging, SIM_DT);
    let pitch = 0;
    let tuck = p.triggerTuck;
    let brake = p.triggerBrake;
    if (kbRole === 'flip') pitch += kbV;
    else {
      tuck ||= kb.tuck;
      brake ||= kb.brake;
    }
    if (padRole === 'flip') pitch += p.vert;
    else {
      tuck ||= p.tuck;
      brake ||= p.brake;
    }
    if (touchRole === 'flip') pitch += touchV;
    else {
      tuck ||= t?.tuck ?? false;
      brake ||= t?.brake ?? false;
    }
    // The touch flip wind-up: a slide on the held Ollie button.
    if (charging && t?.pitch) pitch += t.pitch;
    pitch = quantizeSteer(pitch);

    // Grabs. In the air the grab's kind rides on tuck and brake, which is how the physics picks it.
    const grabKind: GrabKind | null = kb.grab === true ? (kb.grabKind ?? 0) : p.grab === true ? (p.grabKind ?? 0) : t?.grab ? (t.grabKind ?? 0) : null;
    if (airborne && grabKind !== null) {
      tuck = grabKind === 2;
      brake = grabKind === 1;
    }

    const out: RiderInput = { steer, tuck, brake, jump, assist: this.landingMode };
    if (grabKind !== null || 'grab' in kb) out.grab = grabKind !== null;
    if (pitch !== 0) out.pitch = pitch;
    if (this.coast) {
      out.steer = 0;
      out.tuck = false;
      out.jump = false;
      out.brake = true;
      if ('grab' in out) out.grab = false;
      delete out.pitch;
    }
    // The touch buttons say what they do: Front flip and Back flip in the air, Tuck and Brake on the snow.
    const flipShown = this.touchVertical.held ? touchRole === 'flip' : airborne;
    if (this.touch?.showFlip && flipShown !== this.touchFlipShown) {
      this.touchFlipShown = flipShown;
      this.touch.showFlip(flipShown);
    }
    if (out.steer !== 0) this.used.add('steer');
    if (out.tuck) this.used.add('tuck');
    if (out.brake && !this.coast) this.used.add('brake');
    if (out.jump) this.used.add('jump');
    this.tape?.record(out);
    return out;
  }

  private emit(a: PadAction): void {
    for (const l of this.actionListeners) l(a);
  }

  /** D-pad and stick move focus, repeating while held. */
  private navigate(pad: Gamepad, dt: number): void {
    const x = pad.axes[0] ?? 0;
    const y = pad.axes[1] ?? 0;
    const pressed = (i: number): boolean => pad.buttons[i]?.pressed === true;
    let dir: PadAction | null = null;
    if (pressed(12) || y < -STICK_PRESS) dir = 'up';
    else if (pressed(13) || y > STICK_PRESS) dir = 'down';
    else if (pressed(14) || x < -STICK_PRESS) dir = 'left';
    else if (pressed(15) || x > STICK_PRESS) dir = 'right';
    if (dir === null) {
      this.navHeld = null;
      return;
    }
    if (dir !== this.navHeld) {
      this.navHeld = dir;
      this.navTimer = NAV_REPEAT_S * 1.6;
      this.emit(dir);
      return;
    }
    this.navTimer -= dt;
    if (this.navTimer <= 0) {
      this.navTimer = NAV_REPEAT_S;
      this.emit(dir);
    }
  }
}
