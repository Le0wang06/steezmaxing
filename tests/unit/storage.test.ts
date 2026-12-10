import { describe, expect, it } from 'vitest';
import { BESTS_KEY, BestsStore, bestsKey, formatTime, mountainKey, type StorageLike } from '../../src/gameplay/records.ts';
import type { RunResult } from '../../src/gameplay/run.ts';
import { buildCourse } from '../../src/gameplay/course.ts';
import { GHOST_KEY_PREFIX, InputTape, loadTape, PHYSICS_VERSION, saveTape, unpack } from '../../src/gameplay/ghost.ts';
import { countGoals, goalMask, goalsFor, PAR_SPEED, parTime } from '../../src/gameplay/goals.ts';
import { announceDiscipline, announceQuality, DEFAULT_SETTINGS, sanitizeSettings, SETTINGS_KEY, SettingsStore } from '../../src/gameplay/settings.ts';

class MemoryStorage implements StorageLike {
  readonly data = new Map<string, string>();
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
}

class BrokenStorage implements StorageLike {
  getItem(): string | null {
    throw new Error('SecurityError');
  }
  setItem(): void {
    throw new Error('QuotaExceededError');
  }
}

function race(time: number, score: number): RunResult {
  return { mode: 'race', rawTime: time, penaltyTime: 0, bonusTime: 0, time, score, gatesPassed: 5, gatesMissed: 0, gateCount: 5, bestChain: 1, tricks: 1, topSpeed: 20, airTime: 1, biggestSpin: 0, bestTrick: null };
}

describe('personal bests', () => {
  it('keys presets by id and spots by rounded coordinates', () => {
    expect(mountainKey({ presetId: 'whistler', lat: 50, lon: -122 })).toBe('whistler');
    expect(mountainKey({ lat: 46.558234, lon: 8.561249 })).toBe('spot:46.5582,8.5612');
    expect(bestsKey('whistler', 'ski')).toBe('whistler/ski');
    expect(bestsKey('whistler', 'ski')).not.toBe(bestsKey('whistler', 'snowboard'));
  });

  it('starts empty, records the first race as a best, keeps the better of each', () => {
    const storage = new MemoryStorage();
    const bests = new BestsStore(storage);
    expect(bests.get('whistler')).toBeNull();

    const first = bests.record('whistler', race(120, 800));
    expect(first).toMatchObject({ previous: null, newBestTime: true, newBestScore: true, current: { time: 120, score: 800, runs: 1, goals: 0 } });

    const slower = bests.record('whistler', race(130, 1200));
    expect(slower.newBestTime).toBe(false);
    expect(slower.newBestScore).toBe(true);
    expect(slower.current).toEqual({ time: 120, score: 1200, runs: 2, goals: 0 });

    const faster = bests.record('whistler', race(99.5, 10));
    expect(faster.newBestTime).toBe(true);
    expect(faster.newBestScore).toBe(false);

    // A fresh store over the same storage sees the saved values; other mountains are separate.
    const again = new BestsStore(storage);
    expect(again.get('whistler')).toEqual({ time: 99.5, score: 1200, runs: 3, goals: 0 });
    expect(again.get('mount-hood')).toBeNull();
  });

  it('does not record free rides', () => {
    const storage = new MemoryStorage();
    const bests = new BestsStore(storage);
    const update = bests.record('whistler', { ...race(50, 900), mode: 'free' });
    expect(update.newBestScore).toBe(false);
    expect(storage.data.has(BESTS_KEY)).toBe(false);
  });

  it('drops corrupt or tampered entries and survives blocked storage', () => {
    const storage = new MemoryStorage();
    storage.setItem(BESTS_KEY, JSON.stringify({ whistler: { time: -5, score: 10, runs: 1 }, hood: { time: 80, score: 5, runs: 2 }, junk: 'x' }));
    const bests = new BestsStore(storage);
    expect(bests.get('whistler')).toBeNull();
    expect(bests.get('hood')).toEqual({ time: 80, score: 5, runs: 2, goals: 0 });
    storage.setItem(BESTS_KEY, '{not json');
    expect(bests.get('hood')).toBeNull();

    const broken = new BestsStore(new BrokenStorage());
    expect(broken.get('whistler')).toBeNull();
    expect(broken.record('whistler', race(60, 1)).newBestTime).toBe(true);
    expect(new BestsStore(null).record('x', race(60, 1)).current.runs).toBe(1);
  });

  it('accumulates goal bits and reports only the new ones', () => {
    const bests = new BestsStore(new MemoryStorage());
    expect(bests.record('x', race(60, 1), 0b001).newGoals).toBe(0b001);
    const second = bests.record('x', race(70, 1), 0b011);
    expect(second.newGoals).toBe(0b010);
    expect(second.current.goals).toBe(0b011);
    expect(bests.record('x', race(70, 1), 0b001).current.goals).toBe(0b011);
  });

  it('rejects an impossible race time', () => {
    expect(() => new BestsStore(new MemoryStorage()).record('x', race(0, 1))).toThrow();
  });

  it('formats times as minutes, seconds and hundredths', () => {
    expect(formatTime(83.456)).toBe('1:23.45');
    expect(formatTime(5)).toBe('0:05.00');
    expect(formatTime(600.999)).toBe('10:00.99');
    expect(formatTime(null)).toBe('--');
  });
});

describe('settings', () => {
  it('defaults, then persists every change', () => {
    const storage = new MemoryStorage();
    const store = new SettingsStore(storage);
    expect(store.current).toEqual(DEFAULT_SETTINGS);
    const seen: string[] = [];
    const stop = store.subscribe((s, prev) => seen.push(`${prev.quality}->${s.quality}`));
    store.update({ quality: 'low', volume: 0.3, invertSteer: true, showFps: true, mode: 'free', muted: true, discipline: 'ski', landingMode: 'manual' });
    stop();
    store.update({ quality: 'high' });
    expect(seen).toEqual(['auto->low']);
    const reloaded = new SettingsStore(storage);
    expect(reloaded.current).toEqual({ quality: 'high', volume: 0.3, muted: true, invertSteer: true, showFps: true, mode: 'free', discipline: 'ski', landingMode: 'manual' });
    expect(JSON.parse(storage.getItem(SETTINGS_KEY) ?? '{}')).toMatchObject({ quality: 'high' });
  });

  it('keeps valid fields of a bad stored value and clamps volume', () => {
    expect(sanitizeSettings({ quality: 'ultra', volume: 7, muted: 'yes', showFps: true, discipline: 'sled' })).toEqual({ ...DEFAULT_SETTINGS, volume: 1, showFps: true });
    expect(DEFAULT_SETTINGS.discipline).toBe('snowboard');
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    const storage = new MemoryStorage();
    storage.setItem(SETTINGS_KEY, '{broken');
    expect(new SettingsStore(storage).current).toEqual(DEFAULT_SETTINGS);
    expect(new SettingsStore(new BrokenStorage()).update({ volume: 0.5 }).volume).toBe(0.5);
  });

  it('announces graphics quality as a steez:quality event', () => {
    const target = new EventTarget();
    const got: unknown[] = [];
    target.addEventListener('steez:quality', (e) => got.push((e as CustomEvent).detail));
    announceQuality('medium', target);
    expect(got).toEqual(['medium']);
  });

  it('announces the discipline as a steez:discipline event', () => {
    const target = new EventTarget();
    const got: unknown[] = [];
    target.addEventListener('steez:discipline', (e) => got.push((e as CustomEvent).detail));
    announceDiscipline('ski', target);
    announceDiscipline('snowboard', target);
    expect(got).toEqual(['ski', 'snowboard']);
  });
});

describe('goals', () => {
  const line = Array.from({ length: 301 }, (_, k) => ({ x: k * 10, z: 0, y: 3000 - k * 4.5 }));
  const course = buildCourse(line);
  if (!course) throw new Error('expected a course');
  const goals = goalsFor(course);

  it('sets a stretch time from the course length, rounded up to 5 s', () => {
    expect(parTime(course)).toBe(Math.ceil(course.length / PAR_SPEED / 5) * 5);
    expect(parTime(course) % 5).toBe(0);
    expect(goals.map((g) => g.id)).toEqual(['finish', 'spin', 'clean-fast']);
  });

  it('scores the goals a run met', () => {
    const par = parTime(course);
    expect(goalMask(goals, race(par + 1, 0))).toBe(0b001);
    expect(goalMask(goals, { ...race(par - 1, 0), biggestSpin: 360 })).toBe(0b111);
    expect(goalMask(goals, { ...race(par - 1, 0), gatesMissed: 1 })).toBe(0b001);
    expect(goalMask(goals, { ...race(par - 1, 0), mode: 'free', biggestSpin: 540 })).toBe(0b010);
    expect([0, 1, 3, 7, 5].map(countGoals)).toEqual([0, 1, 2, 3, 2]);
  });
});

describe('input tapes', () => {
  it('run-length encodes inputs and expands them back exactly', () => {
    const tape = new InputTape();
    const a = { steer: 0, tuck: true, brake: false, jump: false };
    const b = { steer: -0.5, tuck: false, brake: true, jump: true, grab: true };
    for (let k = 0; k < 300; k++) tape.record(a);
    for (let k = 0; k < 5; k++) tape.record(b);
    tape.record(a);
    const stored = tape.toStored();
    expect(stored.runs.length).toBe(6);
    expect(stored.steps).toBe(306);
    const back = InputTape.expand(stored);
    expect(back.length).toBe(306);
    expect(back[0]).toEqual({ ...a, grab: false, pitch: 0 });
    expect(back[300]).toEqual({ ...b, pitch: 0 });
    expect(unpack(stored.runs[2] ?? 0).steer).toBeCloseTo(-0.5, 6);
  });

  it('saves per mountain and refuses tapes from other physics', () => {
    const storage = new MemoryStorage();
    const tape = new InputTape();
    tape.record({ steer: 1, tuck: false, brake: false, jump: false });
    saveTape(storage, 'whistler', tape);
    expect(loadTape(storage, 'whistler')?.steps).toBe(1);
    expect(loadTape(storage, 'hood')).toBeNull();
    storage.setItem(`${GHOST_KEY_PREFIX}whistler`, JSON.stringify({ physics: PHYSICS_VERSION + 1, steps: 1, runs: [200, 1] }));
    expect(loadTape(storage, 'whistler')).toBeNull();
    storage.setItem(`${GHOST_KEY_PREFIX}whistler`, 'nope');
    expect(loadTape(storage, 'whistler')).toBeNull();
  });
});
