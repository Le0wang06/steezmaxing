// Live earning in the air, as pure rules: turns the frame-by-frame air readout (src/gameplay/airReadout.ts)
// into discrete "pills": one per completed half turn of spin, one per inversion, and a grab pill whose
// value counts up while the grab is held, ticking at each GRAB_STEP_S. The HUD (src/ui/hud.ts) draws them.
//
// The pill values are the scorer's own base points (src/gameplay/tricks.ts spinPoints, inversionPoints,
// grabPoints): what each half turn, flip or held grab adds to the trick before the landing factors, so the
// numbers ticking up are the numbers the landing pays from, not decoration.

import { grabPoints, inversionPoints, spinPoints } from '../gameplay/tricks.ts';
import type { AirReadout } from '../gameplay/airReadout.ts';

/** A grab pill ticks (pulse and sound) every this many seconds held. */
export const GRAB_STEP_S = 0.2;

export type AirTickKind = 'spin' | 'flip' | 'grab';

export interface AirTick {
  readonly kind: AirTickKind;
  /** "360", "BACKFLIP", "DOUBLE", "INDY". */
  readonly label: string;
  /** Points this tick adds (spin and flip), or the grab's points so far (grab). */
  readonly points: number;
  /** 1-based count of this kind in the air: half turns, inversions or grab steps. */
  readonly count: number;
}

const FLIP_WORDS = ['', 'FLIP', 'DOUBLE', 'TRIPLE', 'QUAD'] as const;

/** Completed half turns: `spinDone` from the rider when the physics gives it, else the readout's degrees. */
export function halfTurns(spinDeg: number, spinDone?: unknown): number {
  if (typeof spinDone === 'number' && Number.isFinite(spinDone) && spinDone >= 0) return Math.floor(spinDone);
  return Number.isFinite(spinDeg) ? Math.floor(Math.abs(spinDeg) / 180) : 0;
}

export class AirTicker {
  private halves = 0;
  private flips = 0;
  private grabSteps = 0;
  private grabName: string | null = null;
  private wasActive = false;
  private readonly out: AirTick[] = [];

  /**
   * Reads one frame of the readout and returns the ticks it completed (a reused array, valid until the
   * next call). `spinDone` is the rider's completed half-turn count when the physics provides it.
   */
  observe(r: AirReadout, spinDone?: unknown): readonly AirTick[] {
    this.out.length = 0;
    if (!r.active) {
      if (this.wasActive) this.reset();
      return this.out;
    }
    this.wasActive = true;
    const halves = halfTurns(r.spinDeg, spinDone);
    while (this.halves < halves) {
      this.halves++;
      this.out.push({ kind: 'spin', label: String(this.halves * 180), points: spinPoints(this.halves * 180) - spinPoints((this.halves - 1) * 180), count: this.halves });
    }
    const inv = Math.max(0, Math.floor(r.inversions));
    while (this.flips < inv) {
      this.flips++;
      this.out.push({ kind: 'flip', label: FLIP_WORDS[this.flips] ?? `${this.flips}×`, points: inversionPoints(this.flips) - inversionPoints(this.flips - 1), count: this.flips });
    }
    if (r.grab !== null) {
      const name = r.grab.toUpperCase();
      if (name !== this.grabName) {
        this.grabName = name;
        this.grabSteps = 0;
      }
      const steps = 1 + Math.floor(Math.max(0, r.grabTime) / GRAB_STEP_S);
      if (steps > this.grabSteps) {
        this.grabSteps = steps;
        this.out.push({ kind: 'grab', label: name, points: grabPoints(r.grabTime), count: steps });
      }
    }
    return this.out;
  }

  /** The grab held now and its points so far, or null (for the pill's live count-up). */
  liveGrab(r: AirReadout): { label: string; points: number } | null {
    if (!r.active || r.grab === null) return null;
    return { label: r.grab.toUpperCase(), points: grabPoints(r.grabTime) };
  }

  reset(): void {
    this.halves = 0;
    this.flips = 0;
    this.grabSteps = 0;
    this.grabName = null;
    this.wasActive = false;
  }
}
