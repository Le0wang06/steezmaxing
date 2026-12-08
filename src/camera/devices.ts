// Every input device feeds one rider input. The keyboard (input.ts), a gamepad
// (standard mapping) and the touch controls are merged each physics step, so
// the game reads a single InputSource whatever the player holds.
//
// Gamepad, standard mapping (https://w3c.github.io/gamepad/#remapping):
//   left stick x or d-pad: carve / spin    left stick up or RT: tuck
//   left stick down or LT: brake           A (0): hold to charge, release to ollie
//   B (1) or X (2): grab                   Start (9): pause    Back (8) or Y (3): restart
// Outside a run the d-pad and stick move focus, A clicks, B goes back.

import type { InputSource } from '../core/game.ts';
import type { InputTape } from '../gameplay/ghost.ts';
import type { RiderInput } from '../physics/physics.ts';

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

const STICK_DEADZONE = 0.18;
const STICK_PRESS = 0.55;
const NAV_REPEAT_S = 0.28;

/** Rescales a stick axis so the deadzone maps to 0 and full tilt to ±1. */
export function shapeAxis(v: number, deadzone = STICK_DEADZONE): number {
  const a = Math.abs(v);
  if (!Number.isFinite(v) || a <= deadzone) return 0;
  return Math.sign(v) * Math.min(1, (a - deadzone) / (1 - deadzone));
}

/** Reads one standard-mapping gamepad into rider input. */
export function readPad(pad: Pick<Gamepad, 'axes' | 'buttons'>): DeviceInput {
  const pressed = (i: number): boolean => pad.buttons[i]?.pressed === true;
  const value = (i: number): number => pad.buttons[i]?.value ?? 0;
  const dpad = (pressed(15) ? 1 : 0) - (pressed(14) ? 1 : 0);
  const stickX = shapeAxis(pad.axes[0] ?? 0);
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

export class Controls implements InputSource {
  private readonly keyboard: InputSource;
  private touch: TouchSource | null = null;
  private pad: DeviceInput = { steer: 0, tuck: false, brake: false, jump: false, grab: false };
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
    const now = pad.buttons.map((b) => b.pressed);
    const edge = (i: number): boolean => now[i] === true && this.prevButtons[i] !== true;
    const anyEdge = now.some((p, i) => p && this.prevButtons[i] !== true);
    const stickMoved = Math.abs(pad.axes[0] ?? 0) > STICK_PRESS || Math.abs(pad.axes[1] ?? 0) > STICK_PRESS;
    if (anyEdge || (stickMoved && this.device !== 'gamepad')) this.noteDevice('gamepad');

    if (edge(9)) this.emit('pause');
    if (riding) {
      if (edge(8) || edge(3)) this.emit('restart');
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
    let steer = kb.steer !== 0 ? kb.steer : p.steer !== 0 ? p.steer : (t?.steer ?? 0);
    steer = Math.max(-1, Math.min(1, steer));
    if (this.invertSteer) steer = -steer;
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
