// Free ride has no gates and no finish, so its goal is the session score: tricks made since the run started,
// medals to reach, and the best session on this mountain to beat. Pure rules plus a small guarded store.

import type { StorageLike } from './records.ts';

export interface SessionTier {
  readonly name: string;
  readonly score: number;
}

/** Score to reach each medal in one free-ride session. About 25 clean spins for Bronze, a big session for Legend. */
export const SESSION_TIERS: readonly SessionTier[] = [
  { name: 'Bronze', score: 2_000 },
  { name: 'Silver', score: 6_000 },
  { name: 'Gold', score: 15_000 },
  { name: 'Legend', score: 40_000 },
];

/** The medal a score has earned, or null below the first. */
export function tierFor(score: number): SessionTier | null {
  let got: SessionTier | null = null;
  for (const t of SESSION_TIERS) if (score >= t.score) got = t;
  return got;
}

/** The next medal to reach, or null once Legend is earned. */
export function nextTier(score: number): SessionTier | null {
  return SESSION_TIERS.find((t) => score < t.score) ?? null;
}

export interface SessionBest {
  readonly score: number;
  readonly bestChain: number;
  readonly bestTrick: string | null;
}

export const SESSION_KEY = 'steez:session:v1';

function asBest(v: unknown): SessionBest | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  const score = o['score'];
  const chain = o['bestChain'];
  if (typeof score !== 'number' || !Number.isFinite(score) || score < 0) return null;
  if (typeof chain !== 'number' || !Number.isInteger(chain) || chain < 0) return null;
  const trick = o['bestTrick'];
  return { score, bestChain: chain, bestTrick: typeof trick === 'string' ? trick.slice(0, 80) : null };
}

/** Best free-ride session per mountain and discipline, in localStorage. A blocked or full store never throws. */
export class SessionBests {
  private readonly storage: StorageLike | null;

  constructor(storage: StorageLike | null) {
    this.storage = storage;
  }

  private all(): Record<string, unknown> {
    if (!this.storage) return {};
    try {
      const raw = this.storage.getItem(SESSION_KEY);
      const v: unknown = raw ? JSON.parse(raw) : {};
      return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }

  get(key: string): SessionBest | null {
    return asBest(this.all()[key]);
  }

  /** Keeps the session if its score beats the stored best. Returns true when it did. */
  record(key: string, session: SessionBest): boolean {
    if (!this.storage || session.score <= 0) return false;
    const all = this.all();
    const previous = asBest(all[key]);
    if (previous && previous.score >= session.score) return false;
    all[key] = session;
    try {
      this.storage.setItem(SESSION_KEY, JSON.stringify(all));
      return true;
    } catch {
      return false;
    }
  }
}
