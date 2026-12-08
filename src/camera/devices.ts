// Every input device feeds one rider input. The keyboard (input.ts), a gamepad
// (standard mapping) and the touch controls are merged each physics step, so
// the game reads a single InputSource whatever the player holds.
//
// Gamepad, standard mapping (https://w3c.github.io/gamepad/#remapping):
//   left stick x or d-pad: carve / spin    left stick up or RT: tuck
//   left stick down or LT: brake           A (0): hold to charge, release to ollie
//   B (1) or X (2): grab                   Start (9): pause    Back (8) or Y (3): restart
//   right stick press (11): chase or first-person view
// Outside a run the d-pad and stick move focus, A clicks, B goes back.
//
// Steering feel, per physics step (read() runs once a step):
// - Digital steering (keys, d-pad) ramps: the first step of a press steers at
//   STEER.rampFloor and full lock follows over STEER.rampTime. The physics edge
//   builds at its own rate (edgeRate), slower than the ramp, so a carve starts
//   on the very next step exactly as before; what the ramp softens is what
//   reads steer directly: pivoting at walking pace, the air spin and wind-up.
//   Release and reversal are instant.
// - The stick has a radial dead zone (both axes together, so pushing up to
//   tuck does not wobble the carve), an outer dead zone so worn sticks still
//   reach full lock, and a response curve for fine carving near the centre.
// - The touch pad's steer is smoothed over STEER.touchSmoothing seconds; lifting
//   the finger releases at once.
// - Steer is quantised to the ghost tape's 1/100, so the physics sees exactly
//   what a tape replays (src/gameplay/ghost.ts packs steer to -100..100).

import type { InputSource } from '../core/game.ts';
import type { InputTape } from '../gameplay/ghost.ts';
import type { RiderInput } from '../physics/physics.ts';
import { SIM_DT } from '../physics/sim.ts';
import { toggleCameraView } from './camera.ts';

export type Device = 'keyboard' | 'gamepad' | 'touch';
export type Control = 'steer' | 'tuck' | 'brake' | 'jump';
export type PadAction = 'pause' | 'restart' | 'confirm' | 'back' | 'up' | 'down' | 'left' | 'right';

/** Rider input plus the grab the rider physics may read (added there separately). */
export type DeviceInput = RiderInput & { grab?: boolean };

/** What a touch layer reports; see ui/touch.ts. */
export interface TouchState {
  readonly steer: number;
  readonly tuck: boolean;
  readonly brake: boolean;
  readonly jump: boolean;
  readonly grab: boolean;
}

export interface TouchSource {
  readonly state: TouchState;
}

export const STEER = {
  /** Digital steering: share of full lock on the first step of a press, and seconds to full lock. */
  rampFloor: 0.55,
  rampTime: 0.12,
  /** Touch pad: smoothing time constant (s). */
  touchSmoothing: 0.035,
  /** Stick: radial dead zone, outer dead zone (tilt that already counts as full) and response exponent. */
  stickDeadzone: 0.15,
  stickOuter: 0.95,
  stickCurve: 1.6,
} as const;

const STICK_PRESS = 0.55;
const NAV_REPEAT_S = 0.28;
/** Right stick press: switch the camera view. */
const VIEW_BUTTON = 11;

/** Rescales a stick tilt (0..1) through the dead zones and the response curve. */
function shapeTilt(a: number): number {
  const t = Math.min(1, Math.max(0, (a - STEER.stickDeadzone) / (STEER.stickOuter - STEER.stickDeadzone)));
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

/** Reads one standard-mapping gamepad into rider input. */
export function readPad(pad: Pick<Gamepad, 'axes' | 'buttons'>): DeviceInput {
  const pressed = (i: number): boolean => pad.buttons[i]?.pressed === true;
  const value = (i: number): number => pad.buttons[i]?.value ?? 0;
  const dpad = (pressed(15) ? 1 : 0) - (pressed(14) ? 1 : 0);
  const stickX = shapeStickX(pad.axes[0] ?? 0, pad.axes[1] ?? 0);
  const stickY = pad.axes[1] ?? 0;
  return {
    steer: dpad !== 0 ? dpad : stickX,
    tuck: stickY < -STICK_PRESS || value(7) > 0.4 || pressed(12),
    brake: stickY > STICK_PRESS || value(6) > 0.4 || pressed(13),
    jump: pressed(0),
    grab: pressed(1) || pressed(2),
  };
}

function idle(input: DeviceInput): boolean {
  return input.steer === 0 && !input.tuck && !input.brake && !input.jump && input.grab !== true;
}

/** Digital steering (-1, 0, +1) to a ramped steer: the floor at once, full lock after rampTime. A fraction is capped, never raised. */
export class SteerRamp {
  private side = 0;
  private held = 0;

  next(raw: number, dt: number): number {
    const side = Math.sign(raw);
    if (side === 0 || !Number.isFinite(raw)) {
      this.side = 0;
      this.held = 0;
      return 0;
    }
    if (side !== this.side) {
      // A new press or a reversal starts at the floor on the new side.
      this.side = side;
      this.held = 0;
    } else {
      this.held += dt;
    }
    // A cap that rises from the floor to full lock: a fractional source is never pushed above itself.
    const cap = STEER.rampFloor + (1 - STEER.rampFloor) * Math.min(1, this.held / STEER.rampTime);
    return side * Math.min(Math.abs(raw), cap);
  }

  reset(): void {
    this.side = 0;
    this.held = 0;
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

/** Rounds steer to the tape's resolution, so a replay feeds physics the same number (and never -0). */
export function quantizeSteer(v: number): number {
  // The same arithmetic as the tape: an integer count of hundredths over 100.
  const r = Number.isFinite(v) ? Math.round(Math.max(-1, Math.min(1, v)) * 100) / 100 : 0;
  return r === 0 ? 0 : r;
}

export class Controls implements InputSource {
  private readonly keyboard: InputSource;
  private touch: TouchSource | null = null;
  private pad: DeviceInput = { steer: 0, tuck: false, brake: false, jump: false, grab: false };
  /** The pad's steer this frame is the d-pad (digital), not the stick. */
  private padDigital = false;
  private readonly ramp = new SteerRamp();
  private readonly touchSteer = new SteerSmoother();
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

  constructor(keyboard: InputSource) {
    this.keyboard = keyboard;
    window.addEventListener('gamepadconnected', (e) => {
      this.padIndex ??= e.gamepad.index;
    });
    window.addEventListener('gamepaddisconnected', (e) => {
      if (this.padIndex === e.gamepad.index) this.padIndex = null;
      this.pad = { steer: 0, tuck: false, brake: false, jump: false, grab: false };
      this.padDigital = false;
    });
  }

  setTouch(touch: TouchSource | null): void {
    this.touch = touch;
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

  read(): RiderInput {
    const kb = this.keyboard.read() as DeviceInput;
    const t = this.touch?.state ?? null;
    const p = this.pad;
    if (!idle(kb)) this.noteDevice('keyboard');
    if (t && (t.steer !== 0 || t.tuck || t.brake || t.jump || t.grab)) this.noteDevice('touch');
    // One source steers, keyboard first: digital sources ramp, the stick is already shaped, touch is smoothed.
    // The ramp and the smoother advance every step, so each releases cleanly when its source lets go.
    const digital = kb.steer !== 0 ? kb.steer : this.padDigital ? p.steer : 0;
    const ramped = this.ramp.next(digital, SIM_DT);
    const touched = this.touchSteer.next(t?.steer ?? 0, SIM_DT);
    let steer = digital !== 0 ? ramped : p.steer !== 0 ? p.steer : touched;
    steer = Math.max(-1, Math.min(1, steer));
    if (this.invertSteer) steer = -steer;
    steer = quantizeSteer(steer);
    const out: DeviceInput = {
      ...kb,
      steer,
      tuck: kb.tuck || p.tuck || (t?.tuck ?? false),
      brake: kb.brake || p.brake || (t?.brake ?? false),
      jump: kb.jump || p.jump || (t?.jump ?? false),
    };
    const grab = kb.grab === true || p.grab === true || (t?.grab ?? false);
    if (grab || 'grab' in kb) out.grab = grab;
    if (this.coast) {
      out.steer = 0;
      out.tuck = false;
      out.jump = false;
      out.brake = true;
      if ('grab' in out) out.grab = false;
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
