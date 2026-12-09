// Player settings, kept in localStorage: graphics quality, volume, mute,
// invert steering, the FPS readout, the last chosen mode, the discipline
// (snowboard or ski) and the landing mode (the trick assist: auto, assisted or
// manual). Three of them are announced as window events for other parts of the
// game to pick up:
//   window.dispatchEvent(new CustomEvent('steez:quality', { detail: level }))       (renderer)
//   window.dispatchEvent(new CustomEvent('steez:discipline', { detail: 'ski' }))    (rider)
//   window.dispatchEvent(new CustomEvent('steez:landing', { detail: 'manual' }))    (controls; the store sends it)

import { LANDING_MODES, type LandingMode } from '../physics/physics.ts';
import type { StorageLike } from './records.ts';
import type { RunMode } from './run.ts';

export type Discipline = 'snowboard' | 'ski';
export const DISCIPLINES: readonly Discipline[] = ['snowboard', 'ski'];

export type QualityLevel = 'auto' | 'low' | 'medium' | 'high';
export const QUALITY_LEVELS: readonly QualityLevel[] = ['auto', 'low', 'medium', 'high'];

export interface Settings {
  readonly quality: QualityLevel;
  /** Master volume, 0..1. */
  readonly volume: number;
  readonly muted: boolean;
  readonly invertSteer: boolean;
  readonly showFps: boolean;
  readonly mode: RunMode;
  readonly discipline: Discipline;
  /** The trick assist (docs/GAMEPLAY.md, "Landing modes"); Manual scores TRICK_SCORE.manualBonus more. */
  readonly landingMode: LandingMode;
}

export const SETTINGS_KEY = 'steez:settings:v1';
export const QUALITY_EVENT = 'steez:quality';
export const DISCIPLINE_EVENT = 'steez:discipline';
export const LANDING_EVENT = 'steez:landing';

export const DEFAULT_SETTINGS: Settings = {
  quality: 'auto',
  volume: 0.8,
  muted: false,
  invertSteer: false,
  showFps: false,
  mode: 'race',
  discipline: 'snowboard',
  landingMode: 'assisted',
};

/** Keeps every valid field of a stored value and falls back to the default for the rest. */
export function sanitizeSettings(raw: unknown): Settings {
  if (typeof raw !== 'object' || raw === null) return DEFAULT_SETTINGS;
  const o = raw as Record<string, unknown>;
  const quality = QUALITY_LEVELS.find((q) => q === o['quality']) ?? DEFAULT_SETTINGS.quality;
  const vol = o['volume'];
  const volume = typeof vol === 'number' && Number.isFinite(vol) ? Math.min(1, Math.max(0, vol)) : DEFAULT_SETTINGS.volume;
  const bool = (key: 'muted' | 'invertSteer' | 'showFps'): boolean => {
    const v = o[key];
    return typeof v === 'boolean' ? v : DEFAULT_SETTINGS[key];
  };
  const mode: RunMode = o['mode'] === 'free' ? 'free' : o['mode'] === 'race' ? 'race' : DEFAULT_SETTINGS.mode;
  const discipline = DISCIPLINES.find((d) => d === o['discipline']) ?? DEFAULT_SETTINGS.discipline;
  const landingMode = parseLandingMode(o['landingMode']) ?? DEFAULT_SETTINGS.landingMode;
  return { quality, volume, muted: bool('muted'), invertSteer: bool('invertSteer'), showFps: bool('showFps'), mode, discipline, landingMode };
}

/** The landing mode a value names, or null. */
export function parseLandingMode(v: unknown): LandingMode | null {
  return LANDING_MODES.find((m) => m === v) ?? null;
}

export class SettingsStore {
  private readonly storage: StorageLike | null;
  private value: Settings;
  private readonly listeners = new Set<(s: Settings, previous: Settings) => void>();

  /** Where the landing-mode event goes (the window in the game; none where there is no window). */
  private readonly events: Pick<Window, 'dispatchEvent'> | null;

  constructor(storage: StorageLike | null, events: Pick<Window, 'dispatchEvent'> | null = typeof window === 'undefined' ? null : window) {
    this.storage = storage;
    this.events = events;
    this.value = this.read();
  }

  get current(): Settings {
    return this.value;
  }

  /** Applies a change, saves it and tells every listener. */
  update(patch: Partial<Settings>): Settings {
    const previous = this.value;
    this.value = sanitizeSettings({ ...this.value, ...patch });
    if (this.storage) {
      try {
        this.storage.setItem(SETTINGS_KEY, JSON.stringify(this.value));
      } catch {
        // Blocked storage: the change still applies for this visit.
      }
    }
    if (this.events && this.value.landingMode !== previous.landingMode) announceLandingMode(this.value.landingMode, this.events);
    for (const l of this.listeners) l(this.value, previous);
    return this.value;
  }

  /** Calls `listener` on every change. Returns a function that stops it. */
  subscribe(listener: (s: Settings, previous: Settings) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private read(): Settings {
    if (!this.storage) return DEFAULT_SETTINGS;
    try {
      const raw = this.storage.getItem(SETTINGS_KEY);
      return raw ? sanitizeSettings(JSON.parse(raw)) : DEFAULT_SETTINGS;
    } catch {
      return DEFAULT_SETTINGS;
    }
  }
}

/** Tells the rider which discipline to ride (on every change and before each ride). */
export function announceDiscipline(d: Discipline, target: Pick<Window, 'dispatchEvent'> = window): void {
  target.dispatchEvent(new CustomEvent(DISCIPLINE_EVENT, { detail: d }));
}

/** Tells the controls which landing mode to ride with (the store sends it on every change). */
export function announceLandingMode(mode: LandingMode, target: Pick<Window, 'dispatchEvent'> = window): void {
  target.dispatchEvent(new CustomEvent(LANDING_EVENT, { detail: mode }));
}

/** The landing mode saved in `storage` (the default when there is none or it cannot be read). */
export function storedLandingMode(storage: StorageLike | null): LandingMode {
  if (!storage) return DEFAULT_SETTINGS.landingMode;
  try {
    const raw = storage.getItem(SETTINGS_KEY);
    return raw ? sanitizeSettings(JSON.parse(raw)).landingMode : DEFAULT_SETTINGS.landingMode;
  } catch {
    return DEFAULT_SETTINGS.landingMode;
  }
}

/** Tells the renderer which graphics quality to use. */
export function announceQuality(level: QualityLevel, target: Pick<Window, 'dispatchEvent'> = window): void {
  target.dispatchEvent(new CustomEvent(QUALITY_EVENT, { detail: level }));
}
