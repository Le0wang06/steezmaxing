// The first-ride trick hints: how to pop, spin, flip and grab, in the words of the device in use. Each one
// is learned the first time the rider does it (a pop, 120 degrees of spin, a quarter flip, a grab held) and
// stays gone on later visits. Pure logic plus a guarded store; trickHud.ts draws it.

import type { Device } from '../camera/devices.ts';
import type { RiderEvent, RiderState } from '../physics/physics.ts';
import type { StorageLike } from './records.ts';

export type TrickHint = 'pop' | 'spin' | 'flip' | 'grab';
export const TRICK_HINTS: readonly TrickHint[] = ['pop', 'spin', 'flip', 'grab'];

export const TRICK_HINTS_KEY = 'steez:trickhints:v1';

/** [key, what it does] for each hint and device. */
export const TRICK_HINT_LABELS: Readonly<Record<Device, Readonly<Record<TrickHint, readonly [string, string]>>>> = {
  keyboard: {
    pop: ['hold Space, let go', 'pop'],
    spin: ['A D in the air', 'spin · hold Space + A/D, let go at the lip for bigger spins'],
    flip: ['W or S while holding Space', 'flip'],
    grab: ['hold J, K or L', 'grab'],
  },
  gamepad: {
    pop: ['hold A, let go', 'pop'],
    spin: ['Stick sideways in the air', 'spin · hold A + stick sideways, let go at the lip for bigger spins'],
    flip: ['Stick up or down while holding A', 'flip'],
    grab: ['hold B, LB or RB', 'grab'],
  },
  touch: {
    pop: ['hold Ollie, let go', 'pop'],
    spin: ['Slide the pad in the air', 'spin · hold Ollie + slide sideways, let go at the lip for bigger spins'],
    flip: ['Hold Ollie, slide up or down', 'flip'],
    grab: ['hold Grab', 'grab'],
  },
};

/** What counts as having done each one. */
export const LEARNED = {
  /** Yaw spin, degrees. */
  spinDeg: 120,
  /** Flip or roll, degrees. */
  flipDeg: 60,
  /** Seconds a grab is held. */
  grabS: 0.25,
} as const;

function read(storage: StorageLike | null): Set<TrickHint> {
  if (!storage) return new Set();
  try {
    const raw = storage.getItem(TRICK_HINTS_KEY);
    const v = raw ? (JSON.parse(raw) as { learned?: unknown }) : {};
    const list = Array.isArray(v.learned) ? v.learned : [];
    return new Set(list.filter((h): h is TrickHint => TRICK_HINTS.includes(h as TrickHint)));
  } catch {
    return new Set();
  }
}

export class TrickHintTracker {
  private readonly storage: StorageLike | null;
  private readonly done: Set<TrickHint>;

  constructor(storage: StorageLike | null) {
    this.storage = storage;
    this.done = read(storage);
  }

  get learned(): ReadonlySet<TrickHint> {
    return this.done;
  }

  /** True while some hint is still to be learned. */
  get active(): boolean {
    return this.done.size < TRICK_HINTS.length;
  }

  /** The hints still to show, in order. */
  pending(): TrickHint[] {
    return TRICK_HINTS.filter((h) => !this.done.has(h));
  }

  /** Looks at one physics step: its events and the rider after it. Returns the hints learned just now. */
  observe(events: readonly RiderEvent[], rider: Pick<RiderState, 'mode' | 'spin' | 'flip' | 'roll' | 'grab' | 'grabTime'>): TrickHint[] {
    const got: TrickHint[] = [];
    const learn = (h: TrickHint): void => {
      if (this.done.has(h)) return;
      this.done.add(h);
      got.push(h);
    };
    for (const e of events) if (e.type === 'takeoff' && e.ollie) learn('pop');
    if (rider.mode === 'air') {
      if (Math.abs(rider.spin) * (180 / Math.PI) >= LEARNED.spinDeg - 1e-6) learn('spin');
      if (Math.max(Math.abs(rider.flip), Math.abs(rider.roll)) * (180 / Math.PI) >= LEARNED.flipDeg - 1e-6) learn('flip');
      if (rider.grab !== null && rider.grabTime >= LEARNED.grabS) learn('grab');
    }
    if (got.length > 0) this.save();
    return got;
  }

  private save(): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(TRICK_HINTS_KEY, JSON.stringify({ learned: [...this.done] }));
    } catch {
      // Blocked storage: the hints come back next visit, nothing worse.
    }
  }
}
