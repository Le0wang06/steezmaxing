// Touch controls for phones and tablets: a steering pad under the left thumb
// (slide left or right; how far sets how hard you carve) and hold buttons
// under the right thumb (ollie, tuck, brake, grab), plus a pause button.
// Pointer events with capture, so several fingers work at once and a finger
// sliding off a button still releases it.

import { toggleCameraView } from './camera.ts';
import type { TouchSource, TouchState } from './devices.ts';

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

/**
 * Captures a pointer so a finger sliding off still releases the control.
 * Best effort: the browser throws if the pointer already lifted (a very quick
 * tap), and the plain pointerup still releases it then.
 */
function capture(node: HTMLElement, pointerId: number): void {
  try {
    node.setPointerCapture(pointerId);
  } catch {
    // Pointer no longer active; nothing to capture.
  }
}

/** Share of the pad's half-width that counts as a full carve. */
const FULL_STEER = 0.7;
/** Share of full steer around the centre that counts as none; beyond it steer starts from 0, not with a jump. */
const STEER_DEADZONE = 0.08;

type HoldKey = 'tuck' | 'brake' | 'jump' | 'grab';

/** True on devices whose main pointer is a finger. */
export function isTouchDevice(): boolean {
  return window.matchMedia('(hover: none) and (pointer: coarse)').matches || window.matchMedia('(any-pointer: coarse) and (any-hover: none)').matches;
}

export class TouchControls implements TouchSource {
  private readonly root = el<HTMLElement>('touch');
  private readonly pad = el<HTMLElement>('touch-steer');
  private readonly knob = el<HTMLElement>('touch-steer-knob');
  private readonly holds: Record<HoldKey, boolean> = { tuck: false, brake: false, jump: false, grab: false };
  private steer = 0;
  private steerPointer: number | null = null;

  constructor(onPause: () => void) {
    this.pad.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.steerPointer = e.pointerId;
      capture(this.pad, e.pointerId);
      this.steerFrom(e.clientX);
    });
    this.pad.addEventListener('pointermove', (e) => {
      if (e.pointerId === this.steerPointer) this.steerFrom(e.clientX);
    });
    const release = (e: PointerEvent): void => {
      if (e.pointerId !== this.steerPointer) return;
      this.steerPointer = null;
      this.setSteer(0);
    };
    this.pad.addEventListener('pointerup', release);
    this.pad.addEventListener('pointercancel', release);
    this.pad.addEventListener('lostpointercapture', release);

    this.bindHold('touch-ollie', 'jump');
    this.bindHold('touch-tuck', 'tuck');
    this.bindHold('touch-brake', 'brake');
    this.bindHold('touch-grab', 'grab');
    el<HTMLButtonElement>('touch-pause').addEventListener('click', () => onPause());
    // The view button is optional markup (#touch-view): bound when the page has it.
    document.getElementById('touch-view')?.addEventListener('click', () => toggleCameraView());
    // No long-press menus or text selection on the controls.
    this.root.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  get state(): TouchState {
    return { steer: this.steer, ...this.holds };
  }

  show(on: boolean): void {
    this.root.hidden = !on;
    if (!on) this.releaseAll();
  }

  releaseAll(): void {
    this.setSteer(0);
    this.steerPointer = null;
    for (const k of Object.keys(this.holds) as HoldKey[]) this.holds[k] = false;
    for (const b of this.root.querySelectorAll('[data-held]')) b.removeAttribute('data-held');
  }

  private steerFrom(clientX: number): void {
    const r = this.pad.getBoundingClientRect();
    const half = r.width / 2;
    if (half <= 0) return;
    const t = (clientX - (r.left + half)) / (half * FULL_STEER);
    this.setSteer(Math.max(-1, Math.min(1, t)));
  }

  private setSteer(v: number): void {
    const a = Math.abs(v);
    this.steer = a <= STEER_DEADZONE ? 0 : (Math.sign(v) * (a - STEER_DEADZONE)) / (1 - STEER_DEADZONE);
    const travel = this.pad.clientWidth * 0.5 * FULL_STEER;
    this.knob.style.transform = `translateX(${(this.steer * travel).toFixed(1)}px)`;
    this.pad.dataset['dir'] = this.steer < 0 ? 'left' : this.steer > 0 ? 'right' : '';
  }

  private bindHold(id: string, key: HoldKey): void {
    const button = el<HTMLElement>(id);
    const pointers = new Set<number>();
    const sync = (): void => {
      this.holds[key] = pointers.size > 0;
      if (pointers.size > 0) button.setAttribute('data-held', '');
      else button.removeAttribute('data-held');
    };
    button.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      capture(button, e.pointerId);
      pointers.add(e.pointerId);
      sync();
    });
    const up = (e: PointerEvent): void => {
      pointers.delete(e.pointerId);
      sync();
    };
    button.addEventListener('pointerup', up);
    button.addEventListener('pointercancel', up);
    button.addEventListener('lostpointercapture', up);
  }
}
