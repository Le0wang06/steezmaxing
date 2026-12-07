// Personal bests per mountain, kept in localStorage. Every read validates the
// stored shape, so a hand-edited or older value is dropped rather than shown.

import type { RunResult } from './run.ts';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface MountainBest {
  /** Best race time with penalties, seconds; null until a race is finished. */
  readonly time: number | null;
  /** Best trick score in a finished race. */
  readonly score: number;
  /** Finished races. */
  readonly runs: number;
}

export interface BestUpdate {
  readonly previous: MountainBest | null;
  readonly current: MountainBest;
  readonly newBestTime: boolean;
  readonly newBestScore: boolean;
}

export const BESTS_KEY = 'steez:bests:v1';

/** Stable key for a mountain: the preset id, or the spot rounded to about 10 m. */
export function mountainKey(target: { readonly presetId?: string | undefined; readonly lat: number; readonly lon: number }): string {
  if (target.presetId) return target.presetId;
  return `spot:${target.lat.toFixed(4)},${target.lon.toFixed(4)}`;
}

function isBest(v: unknown): v is MountainBest {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  const time = o['time'];
  return (
    (time === null || (typeof time === 'number' && Number.isFinite(time) && time > 0)) &&
    typeof o['score'] === 'number' &&
    Number.isFinite(o['score']) &&
    o['score'] >= 0 &&
    typeof o['runs'] === 'number' &&
    Number.isInteger(o['runs']) &&
    o['runs'] >= 0
  );
}

function readAll(storage: StorageLike | null): Record<string, MountainBest> {
  if (!storage) return {};
  let raw: string | null;
  try {
    raw = storage.getItem(BESTS_KEY);
  } catch {
    return {};
  }
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
  const out: Record<string, MountainBest> = {};
  for (const [key, value] of Object.entries(parsed)) if (isBest(value)) out[key] = value;
  return out;
}

export class BestsStore {
  private readonly storage: StorageLike | null;

  constructor(storage: StorageLike | null) {
    this.storage = storage;
  }

  get(key: string): MountainBest | null {
    return readAll(this.storage)[key] ?? null;
  }

  /** Records a finished race and reports which bests it beat. Free rides are not recorded. */
  record(key: string, result: RunResult): BestUpdate {
    const all = readAll(this.storage);
    const previous = all[key] ?? null;
    if (result.mode !== 'race') {
      const current = previous ?? { time: null, score: 0, runs: 0 };
      return { previous, current, newBestTime: false, newBestScore: false };
    }
    if (!(result.time > 0) || !Number.isFinite(result.time)) throw new Error(`Race time must be positive, got ${result.time}`);
    const newBestTime = previous?.time == null || result.time < previous.time;
    const newBestScore = result.score > (previous?.score ?? 0);
    const current: MountainBest = {
      time: newBestTime ? result.time : (previous?.time ?? null),
      score: newBestScore ? result.score : (previous?.score ?? 0),
      runs: (previous?.runs ?? 0) + 1,
    };
    all[key] = current;
    if (this.storage) {
      try {
        this.storage.setItem(BESTS_KEY, JSON.stringify(all));
      } catch {
        // Storage full or blocked (private mode): the run still shows its result, it just is not kept.
      }
    }
    return { previous, current, newBestTime, newBestScore };
  }
}

/** "1:23.45" for 83.45 s; "--" for null. */
export function formatTime(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '--';
  const total = Math.max(0, seconds);
  const m = Math.floor(total / 60);
  const s = total - m * 60;
  const whole = Math.floor(s);
  const hundredths = Math.floor((s - whole) * 100 + 1e-6);
  return `${m}:${String(whole).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`;
}

/** The browser's localStorage, or null where it is blocked. */
export function browserStorage(): StorageLike | null {
  try {
    const s = window.localStorage;
    const probe = 'steez:probe';
    s.setItem(probe, '1');
    s.removeItem(probe);
    return s;
  } catch {
    return null;
  }
}
