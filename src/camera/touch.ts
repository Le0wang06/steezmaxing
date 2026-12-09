// Touch controls for phones and tablets: a steering pad under the left thumb
// (slide left or right; how far sets how hard you carve) and hold buttons
// under the right thumb (ollie, tuck, brake, grab), plus a pause button.
// Pointer events with capture, so several fingers work at once and a finger
// sliding off a button still releases it.
//
// Tricks, all under the right thumb:
// - In the air the Tuck and Brake buttons become Front flip and Back flip (they
//   change label and colour the moment the board leaves the snow; devices.ts
//   decides, the same rule as W and S). Hold to keep turning.
// - Hold Ollie and slide the thumb up (front flip) or down (back flip) before
//   letting go: the flip winds up while the ollie charges, like W or S with Space.
// - Grab: hold it for an indy (skis: a safety), or slide up on it for a method
//   (tail), down for a melon (mute). The grab starts as soon as the slide or a
//   short hold (GRAB_PICK_MS) says which.

import { toggleCameraView } from './camera.ts';
import type { GrabKind, TouchSource, TouchState } from './devices.ts';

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
/** A thumb moved this far (CSS px) up or down on Ollie or Grab is a slide. */
export const SLIDE_PX = 18;
/** A Grab held this long (ms) without a slide is the plain grab. */
export const GRAB_PICK_MS = 70;

type HoldKey = 'tuck' | 'brake' | 'jump';

/** A circular arrow: the flip mark on the Front flip and Back flip buttons (mirrored for back). */
const FLIP_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 13a7 7 0 1 0 2-6.2" /><path d="M5 3v4.5h4.5" /></svg>';

/** The flip state's look, kept with the code that sets it. */
const FLIP_STYLE = `
.touch-btn[data-flip] { display: grid; place-content: center; gap: 1px; color: #0b1a33; background: rgba(111, 155, 255, 0.92); border-color: transparent; font-size: 12.5px; line-height: 1.05; }
.touch-btn[data-flip] svg { justify-self: center; width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 2.6; stroke-linecap: round; stroke-linejoin: round; }
#touch-brake[data-flip] svg { transform: scaleY(-1); }
.touch-btn[data-flip][data-held] { background: #c9d8ff; }
.touch-ollie[data-slide] span { opacity: 1; }
`;

/** True on devices whose main pointer is a finger. */
export function isTouchDevice(): boolean {
  return window.matchMedia('(hover: none) and (pointer: coarse)').matches || window.matchMedia('(any-pointer: coarse) and (any-hover: none)').matches;
}

export class TouchControls implements TouchSource {
  private readonly root = el<HTMLElement>('touch');
  private readonly pad = el<HTMLElement>('touch-steer');
  private readonly knob = el<HTMLElement>('touch-steer-knob');
  private readonly tuckButton = el<HTMLElement>('touch-tuck');
  private readonly brakeButton = el<HTMLElement>('touch-brake');
  private readonly grabButton = el<HTMLElement>('touch-grab');
  private readonly ollieButton = el<HTMLElement>('touch-ollie');
  /** The buttons' own markup, put back when the flip labels go. */
  private readonly labels: { tuck: string; brake: string; ollie: string };
  private readonly holds: Record<HoldKey, boolean> = { tuck: false, brake: false, jump: false };
  private steer = 0;
  private steerPointer: number | null = null;
  /** The finger on Grab: where and when it went down, and the grab once picked. */
  private grabPointer: number | null = null;
  private grabY = 0;
  private grabAt = 0;
  private grabKind: GrabKind | null = null;
  /** The finger on Ollie, where it went down, and the flip its slide winds up. */
  private olliePointer: number | null = null;
  private ollieY = 0;
  private olliePitch = 0;
  private flipShown = false;

  constructor(onPause: () => void) {
    this.labels = { tuck: this.tuckButton.innerHTML, brake: this.brakeButton.innerHTML, ollie: this.ollieButton.querySelector('span')?.textContent ?? '' };
    if (!document.getElementById('touch-flip-style')) {
      const style = document.createElement('style');
      style.id = 'touch-flip-style';
      style.textContent = FLIP_STYLE;
      document.head.append(style);
    }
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

    this.bindHold(this.ollieButton, 'jump');
    this.bindHold(this.tuckButton, 'tuck');
    this.bindHold(this.brakeButton, 'brake');
    this.bindOllieSlide();
    this.bindGrab();
    el<HTMLButtonElement>('touch-pause').addEventListener('click', () => onPause());
    // The view button is optional markup (#touch-view): bound when the page has it.
    document.getElementById('touch-view')?.addEventListener('click', () => toggleCameraView());
    // No long-press menus or text selection on the controls.
    this.root.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  get state(): TouchState {
    // A Grab held still long enough is the plain grab.
    if (this.grabPointer !== null && this.grabKind === null && performance.now() - this.grabAt >= GRAB_PICK_MS) this.pickGrab(0);
    const state: { -readonly [K in keyof TouchState]: TouchState[K] } = { steer: this.steer, ...this.holds, grab: this.grabKind !== null };
    if (this.grabKind !== null) state.grabKind = this.grabKind;
    if (this.olliePitch !== 0 && this.holds.jump) state.pitch = this.olliePitch;
    return state;
  }

  show(on: boolean): void {
    this.root.hidden = !on;
    if (!on) this.releaseAll();
  }

  /** Shows the Tuck and Brake buttons as Front flip and Back flip, or as themselves. */
  showFlip(on: boolean): void {
    if (on === this.flipShown) return;
    this.flipShown = on;
    const set = (button: HTMLElement, flip: string, plain: string): void => {
      if (on) {
        button.innerHTML = `${FLIP_ICON}<span>${flip}</span>`;
        button.setAttribute('data-flip', '');
        button.setAttribute('aria-label', flip.replace('<br>', ' '));
      } else {
        button.innerHTML = plain;
        button.removeAttribute('data-flip');
        button.removeAttribute('aria-label');
      }
    };
    set(this.tuckButton, 'Front<br>flip', this.labels.tuck);
    set(this.brakeButton, 'Back<br>flip', this.labels.brake);
  }

  releaseAll(): void {
    this.setSteer(0);
    this.steerPointer = null;
    for (const k of Object.keys(this.holds) as HoldKey[]) this.holds[k] = false;
    this.endGrab();
    this.endOllieSlide();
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

  private bindHold(button: HTMLElement, key: HoldKey): void {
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

  /** Ollie: a slide up or down while it is held winds up a front or back flip. */
  private bindOllieSlide(): void {
    const b = this.ollieButton;
    b.addEventListener('pointerdown', (e) => {
      if (this.olliePointer !== null) return;
      this.olliePointer = e.pointerId;
      this.ollieY = e.clientY;
      this.setOlliePitch(0);
    });
    b.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.olliePointer) return;
      const dy = e.clientY - this.ollieY;
      this.setOlliePitch(dy < -SLIDE_PX ? 1 : dy > SLIDE_PX ? -1 : 0);
    });
    const up = (e: PointerEvent): void => {
      if (e.pointerId === this.olliePointer) this.endOllieSlide();
    };
    b.addEventListener('pointerup', up);
    b.addEventListener('pointercancel', up);
    b.addEventListener('lostpointercapture', up);
  }

  private setOlliePitch(p: number): void {
    if (p === this.olliePitch) return;
    this.olliePitch = p;
    const hint = this.ollieButton.querySelector('span');
    if (p === 0) {
      this.ollieButton.removeAttribute('data-slide');
      if (hint) hint.textContent = this.labels.ollie;
    } else {
      this.ollieButton.setAttribute('data-slide', p > 0 ? 'up' : 'down');
      if (hint) hint.textContent = p > 0 ? 'front flip' : 'back flip';
    }
  }

  private endOllieSlide(): void {
    this.olliePointer = null;
    this.setOlliePitch(0);
  }

  /** Grab: a hold is the plain grab; a slide up or down picks the other two. */
  private bindGrab(): void {
    const b = this.grabButton;
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (this.grabPointer !== null) return;
      capture(b, e.pointerId);
      this.grabPointer = e.pointerId;
      this.grabY = e.clientY;
      this.grabAt = performance.now();
      this.grabKind = null;
    });
    b.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.grabPointer) return;
      const dy = e.clientY - this.grabY;
      if (dy < -SLIDE_PX) this.pickGrab(2);
      else if (dy > SLIDE_PX) this.pickGrab(1);
    });
    const up = (e: PointerEvent): void => {
      if (e.pointerId === this.grabPointer) this.endGrab();
    };
    b.addEventListener('pointerup', up);
    b.addEventListener('pointercancel', up);
    b.addEventListener('lostpointercapture', up);
  }

  private pickGrab(kind: GrabKind): void {
    this.grabKind = kind;
    this.grabButton.setAttribute('data-held', '');
    this.grabButton.dataset['grab'] = kind === 2 ? 'up' : kind === 1 ? 'down' : 'hold';
  }

  private endGrab(): void {
    this.grabPointer = null;
    this.grabKind = null;
    this.grabButton.removeAttribute('data-held');
    delete this.grabButton.dataset['grab'];
  }
}
