// Input tapes: every physics step's input for one run, run-length encoded.
// The physics is deterministic at a fixed step, so replaying a best run's tape
// through the same simulation rebuilds that run exactly. Nothing plays ghosts
// yet; the best race per mountain keeps its tape so a ghost can come later.
//
// A tape records the physics version it was made with. If the rider physics
// changes, old tapes stop matching and must be discarded, not replayed.

import { LANDING_MODES, type RiderInput } from '../physics/physics.ts';
import type { StorageLike } from './records.ts';

export const GHOST_KEY_PREFIX = 'steez:ghost:v1:';
/** Bump when the rider physics changes in a way that alters a replayed run. */
export const PHYSICS_VERSION = 7;
/** Longest run kept, in steps (10 minutes at 120 Hz). */
const MAX_STEPS = 72_000;

/**
 * A tape's input: grab and pitch always present, so a replay feeds the physics exactly what was recorded; the trick
 * assist present exactly when it was recorded (absent is the raw momentum model).
 */
export type TapeInput = RiderInput & { grab: boolean; pitch: number };

/** -1..1 to 0..200 in hundredths (the resolution the controls round to); missing or not a number is 0. */
function axis(v: number | undefined): number {
  const x = typeof v === 'number' && Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0;
  return Math.round(x * 100) + 100;
}

/**
 * One packed input: steer in bits 0-7 (0..200), tuck, brake, jump and grab in bits 8-11,
 * pitch in bits 12-19 (0..200), the trick assist in bits 20-21 (0 none, then LANDING_MODES' order plus one).
 * Tapes from before the trick assist (physics version 5) are refused on load.
 */
function pack(input: RiderInput): number {
  return (
    axis(input.steer) |
    (input.tuck ? 256 : 0) |
    (input.brake ? 512 : 0) |
    (input.jump ? 1024 : 0) |
    (input.grab === true ? 2048 : 0) |
    (axis(input.pitch) << 12) |
    ((input.assist === undefined ? 0 : LANDING_MODES.indexOf(input.assist) + 1) << 20)
  );
}

export function unpack(code: number): TapeInput {
  const assist = LANDING_MODES[((code >> 20) & 3) - 1];
  const input: TapeInput = {
    steer: ((code & 255) - 100) / 100,
    tuck: (code & 256) !== 0,
    brake: (code & 512) !== 0,
    jump: (code & 1024) !== 0,
    grab: (code & 2048) !== 0,
    pitch: (((code >> 12) & 255) - 100) / 100,
  };
  if (assist !== undefined) input.assist = assist;
  return input;
}

export interface StoredTape {
  readonly physics: number;
  readonly steps: number;
  /** Alternating [packed input, repeat count, ...]. */
  readonly runs: readonly number[];
}

export class InputTape {
  private readonly runs: number[] = [];
  private steps = 0;

  clear(): void {
    this.runs.length = 0;
    this.steps = 0;
  }

  get length(): number {
    return this.steps;
  }

  record(input: RiderInput): void {
    if (this.steps >= MAX_STEPS) return;
    const code = pack(input);
    const n = this.runs.length;
    if (n >= 2 && this.runs[n - 2] === code) this.runs[n - 1] = (this.runs[n - 1] ?? 0) + 1;
    else this.runs.push(code, 1);
    this.steps++;
  }

  toStored(): StoredTape {
    return { physics: PHYSICS_VERSION, steps: this.steps, runs: [...this.runs] };
  }

  /** The input for every step, in order. */
  static expand(tape: StoredTape): TapeInput[] {
    const out: TapeInput[] = [];
    for (let k = 0; k + 1 < tape.runs.length; k += 2) {
      const input = unpack(tape.runs[k] ?? 0);
      for (let r = 0; r < (tape.runs[k + 1] ?? 0); r++) out.push(input);
    }
    return out;
  }
}

export function saveTape(storage: StorageLike | null, mountain: string, tape: InputTape): void {
  if (!storage || tape.length === 0) return;
  try {
    storage.setItem(GHOST_KEY_PREFIX + mountain, JSON.stringify(tape.toStored()));
  } catch {
    // Storage full or blocked: the tape is a nice-to-have.
  }
}

/** The stored tape for a mountain, or null if missing, corrupt or made with other physics. */
export function loadTape(storage: StorageLike | null, mountain: string): StoredTape | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(GHOST_KEY_PREFIX + mountain);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<StoredTape>;
    if (v.physics !== PHYSICS_VERSION || !Array.isArray(v.runs) || typeof v.steps !== 'number') return null;
    if (!v.runs.every((n) => Number.isInteger(n) && n >= 0)) return null;
    return { physics: v.physics, steps: v.steps, runs: v.runs };
  } catch {
    return null;
  }
}
