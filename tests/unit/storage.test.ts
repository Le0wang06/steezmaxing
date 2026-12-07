import { describe, expect, it } from 'vitest';
import { BESTS_KEY, BestsStore, formatTime, mountainKey, type StorageLike } from '../../src/game/records.ts';
import type { RunResult } from '../../src/game/run.ts';
import { announceQuality, DEFAULT_SETTINGS, sanitizeSettings, SETTINGS_KEY, SettingsStore } from '../../src/game/settings.ts';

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
  return { mode: 'race', rawTime: time, penaltyTime: 0, time, score, gatesPassed: 5, gatesMissed: 0, gateCount: 5, bestChain: 1, tricks: 1 };
}

describe('personal bests', () => {
  it('keys presets by id and spots by rounded coordinates', () => {
    expect(mountainKey({ presetId: 'whistler', lat: 50, lon: -122 })).toBe('whistler');
    expect(mountainKey({ lat: 46.558234, lon: 8.561249 })).toBe('spot:46.5582,8.5612');
  });

  it('starts empty, records the first race as a best, keeps the better of each', () => {
    const storage = new MemoryStorage();
    const bests = new BestsStore(storage);
    expect(bests.get('whistler')).toBeNull();

    const first = bests.record('whistler', race(120, 800));
    expect(first).toMatchObject({ previous: null, newBestTime: true, newBestScore: true, current: { time: 120, score: 800, runs: 1 } });

    const slower = bests.record('whistler', race(130, 1200));
    expect(slower.newBestTime).toBe(false);
    expect(slower.newBestScore).toBe(true);
    expect(slower.current).toEqual({ time: 120, score: 1200, runs: 2 });

    const faster = bests.record('whistler', race(99.5, 10));
    expect(faster.newBestTime).toBe(true);
    expect(faster.newBestScore).toBe(false);

    // A fresh store over the same storage sees the saved values; other mountains are separate.
    const again = new BestsStore(storage);
    expect(again.get('whistler')).toEqual({ time: 99.5, score: 1200, runs: 3 });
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
    expect(bests.get('hood')).toEqual({ time: 80, score: 5, runs: 2 });
    storage.setItem(BESTS_KEY, '{not json');
    expect(bests.get('hood')).toBeNull();

    const broken = new BestsStore(new BrokenStorage());
    expect(broken.get('whistler')).toBeNull();
    expect(broken.record('whistler', race(60, 1)).newBestTime).toBe(true);
    expect(new BestsStore(null).record('x', race(60, 1)).current.runs).toBe(1);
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
    store.update({ quality: 'low', volume: 0.3, invertSteer: true, showFps: true, mode: 'free', muted: true });
    stop();
    store.update({ quality: 'high' });
    expect(seen).toEqual(['auto->low']);
    const reloaded = new SettingsStore(storage);
    expect(reloaded.current).toEqual({ quality: 'high', volume: 0.3, muted: true, invertSteer: true, showFps: true, mode: 'free' });
    expect(JSON.parse(storage.getItem(SETTINGS_KEY) ?? '{}')).toMatchObject({ quality: 'high' });
  });

  it('keeps valid fields of a bad stored value and clamps volume', () => {
    expect(sanitizeSettings({ quality: 'ultra', volume: 7, muted: 'yes', showFps: true })).toEqual({ ...DEFAULT_SETTINGS, volume: 1, showFps: true });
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
});
