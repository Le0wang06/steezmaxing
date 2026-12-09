import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Controls } from '../../src/camera/devices.ts';
import type { InputSource } from '../../src/core/game.ts';
import { InputTape, unpack } from '../../src/gameplay/ghost.ts';
import type { StorageLike } from '../../src/gameplay/records.ts';
import { announceLandingMode, DEFAULT_SETTINGS, LANDING_EVENT, sanitizeSettings, SETTINGS_KEY, SettingsStore, storedLandingMode } from '../../src/gameplay/settings.ts';
import { LANDING_MODES, type RiderInput } from '../../src/physics/physics.ts';

// The landing mode (the trick assist) as a setting: saved, announced to the controls, carried on every input and
// kept on the ghost tape.

class MemoryStorage implements StorageLike {
  private readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

const NONE: RiderInput = { steer: 0, tuck: false, brake: false, jump: false };

class FakeKeyboard implements InputSource {
  read(): RiderInput {
    return NONE;
  }
}

describe('landing mode setting', () => {
  it('defaults to assisted and keeps only the three modes', () => {
    expect(DEFAULT_SETTINGS.landingMode).toBe('assisted');
    for (const m of LANDING_MODES) expect(sanitizeSettings({ landingMode: m }).landingMode).toBe(m);
    expect(sanitizeSettings({ landingMode: 'cheat' }).landingMode).toBe('assisted');
  });

  it('the store announces a change (and only a change) to the controls', () => {
    const events = new EventTarget();
    const seen: unknown[] = [];
    events.addEventListener(LANDING_EVENT, (e) => seen.push((e as CustomEvent<unknown>).detail));
    const storage = new MemoryStorage();
    const store = new SettingsStore(storage, events);
    store.update({ volume: 0.2 });
    store.update({ landingMode: 'manual' });
    store.update({ landingMode: 'manual' });
    store.update({ landingMode: 'auto' });
    expect(seen).toEqual(['manual', 'auto']);
    expect(storedLandingMode(storage)).toBe('auto');
  });

  it('reads the saved mode, falling back to assisted on missing or broken storage', () => {
    expect(storedLandingMode(null)).toBe('assisted');
    const storage = new MemoryStorage();
    storage.setItem(SETTINGS_KEY, '{not json');
    expect(storedLandingMode(storage)).toBe('assisted');
    storage.setItem(SETTINGS_KEY, JSON.stringify({ landingMode: 'manual' }));
    expect(storedLandingMode(storage)).toBe('manual');
  });
});

describe('controls carry the landing mode', () => {
  beforeEach(() => {
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('navigator', { getGamepads: () => [] });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('every input carries the mode, and an announced change applies from the next input', () => {
    const c = new Controls(new FakeKeyboard());
    expect(c.read().assist).toBe('assisted');
    announceLandingMode('manual', window);
    expect(c.read().assist).toBe('manual');
    window.dispatchEvent(new CustomEvent(LANDING_EVENT, { detail: 'bogus' }));
    expect(c.read().assist).toBe('manual');
  });

  it('starts from the saved mode', () => {
    const storage = new MemoryStorage();
    storage.setItem(SETTINGS_KEY, JSON.stringify({ landingMode: 'auto' }));
    vi.stubGlobal('localStorage', storage);
    expect(new Controls(new FakeKeyboard()).read().assist).toBe('auto');
  });
});

describe('ghost tapes keep the landing mode', () => {
  it('round-trips each mode and the raw model (no assist)', () => {
    const tape = new InputTape();
    for (const m of LANDING_MODES) tape.record({ ...NONE, steer: 0.5, assist: m });
    tape.record({ ...NONE, steer: 0.5 });
    const out = InputTape.expand(tape.toStored());
    expect(out.map((i) => i.assist)).toEqual([...LANDING_MODES, undefined]);
    expect('assist' in (out[3] ?? {})).toBe(false);
    // The other fields are untouched by the assist bits.
    for (const i of out) expect(i.steer).toBe(0.5);
    expect(unpack(0).assist).toBeUndefined();
  });
});
