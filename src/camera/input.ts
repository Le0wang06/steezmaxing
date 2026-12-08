// Keyboard state. Movement keys are read every physics step; R, C and Escape
// are edge-triggered actions. Steering here is raw (-1, 0 or +1): devices.ts
// ramps it, the same as the d-pad.

import type { RiderInput } from '../physics/physics.ts';
import { toggleCameraView } from './camera.ts';

const GAME_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space', 'KeyA', 'KeyD', 'KeyW', 'KeyS', 'KeyE', 'ShiftLeft', 'ShiftRight']);

export class KeyboardInput {
  private readonly down = new Set<string>();
  private readonly onAction: (action: 'restart' | 'menu') => void;
  private enabled = false;

  constructor(target: Window, onAction: (action: 'restart' | 'menu') => void) {
    this.onAction = onAction;
    target.addEventListener('keydown', (e) => this.handleDown(e));
    target.addEventListener('keyup', (e) => this.down.delete(e.code));
    target.addEventListener('blur', () => this.down.clear());
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    if (!on) this.down.clear();
  }

  private handleDown(e: KeyboardEvent): void {
    if (e.code === 'Escape') {
      this.onAction('menu');
      return;
    }
    if (!this.enabled) return;
    if (GAME_KEYS.has(e.code)) {
      e.preventDefault();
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

  read(): RiderInput {
    const left = this.down.has('KeyA') || this.down.has('ArrowLeft');
    const right = this.down.has('KeyD') || this.down.has('ArrowRight');
    return {
      steer: (right ? 1 : 0) - (left ? 1 : 0),
      tuck: this.down.has('KeyW') || this.down.has('ArrowUp'),
      brake: this.down.has('KeyS') || this.down.has('ArrowDown'),
      jump: this.down.has('Space'),
      // Grab in the air: E or Shift (with W for a method, with S for a melon).
      grab: this.down.has('KeyE') || this.down.has('ShiftLeft') || this.down.has('ShiftRight'),
    };
  }
}
