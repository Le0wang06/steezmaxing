// Keyboard state. Movement keys are read every physics step; R, C and Escape
// are edge-triggered actions. Everything here is raw: steering is -1, 0 or +1
// (devices.ts ramps it, the same as the d-pad), and W and S come out as tuck
// and brake. devices.ts decides what W and S mean this step: a tuck or brake on
// the snow, a flip in the air or while an ollie is charging.
//
// Grabs have keys of their own, so W and S stay free to flip during a grab:
//   J, E or Shift: indy (skis: safety)    K: melon (skis: mute)    L: method (skis: tail)
// The right hand rests on J K L while the left rides WASD and Space; E and Shift
// keep the one-key grab within the left hand's reach.

import type { RiderInput } from '../physics/physics.ts';
import { toggleCameraView } from './camera.ts';
import type { DeviceInput, GrabKind } from './devices.ts';

/** The grab each grab key starts. */
const GRAB_KEYS: Readonly<Record<string, GrabKind>> = {
  KeyJ: 0,
  KeyE: 0,
  ShiftLeft: 0,
  ShiftRight: 0,
  KeyK: 1,
  KeyL: 2,
};

const GAME_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space', 'KeyA', 'KeyD', 'KeyW', 'KeyS', ...Object.keys(GRAB_KEYS)]);

export class KeyboardInput {
  private readonly down = new Set<string>();
  private readonly onAction: (action: 'restart' | 'menu') => void;
  private enabled = false;
  /** The grab key pressed last, while any is held: the grab a press starts follows the newest key. */
  private grabKey: string | null = null;

  constructor(target: Window, onAction: (action: 'restart' | 'menu') => void) {
    this.onAction = onAction;
    target.addEventListener('keydown', (e) => this.handleDown(e));
    target.addEventListener('keyup', (e) => this.handleUp(e));
    target.addEventListener('blur', () => this.clear());
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    if (!on) this.clear();
  }

  private clear(): void {
    this.down.clear();
    this.grabKey = null;
  }

  private handleDown(e: KeyboardEvent): void {
    if (e.code === 'Escape') {
      this.onAction('menu');
      return;
    }
    if (!this.enabled) return;
    if (GAME_KEYS.has(e.code)) {
      e.preventDefault();
      if (e.code in GRAB_KEYS && !this.down.has(e.code)) this.grabKey = e.code;
      this.down.add(e.code);
    } else if (e.code === 'KeyR' && !e.repeat && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      this.onAction('restart');
    } else if (e.code === 'KeyC' && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) {
      // Chase or first-person view.
      e.preventDefault();
      toggleCameraView();
    }
  }

  private handleUp(e: KeyboardEvent): void {
    this.down.delete(e.code);
    if (e.code !== this.grabKey) return;
    // The newest grab key still held takes over (Set keeps press order).
    this.grabKey = null;
    for (const code of this.down) if (code in GRAB_KEYS) this.grabKey = code;
  }

  read(): RiderInput {
    const left = this.down.has('KeyA') || this.down.has('ArrowLeft');
    const right = this.down.has('KeyD') || this.down.has('ArrowRight');
    const out: DeviceInput = {
      steer: (right ? 1 : 0) - (left ? 1 : 0),
      tuck: this.down.has('KeyW') || this.down.has('ArrowUp'),
      brake: this.down.has('KeyS') || this.down.has('ArrowDown'),
      jump: this.down.has('Space'),
      grab: this.grabKey !== null,
    };
    if (this.grabKey !== null) out.grabKind = GRAB_KEYS[this.grabKey] ?? 0;
    return out;
  }
}
