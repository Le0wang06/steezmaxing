// Graphics quality levels and the 'auto' controller.
//
//   setGraphicsQuality('auto' | 'low' | 'medium' | 'high')
//   window.dispatchEvent(new CustomEvent('steez:quality', { detail: 'medium' }))
//
// 'auto' starts at 'high' (or 'low' on a software renderer), watches frame
// times while riding and steps down one level whenever a quarter of the frames
// run long, then stops judging. It only ever steps down, so it cannot
// oscillate. The only thing stored is auto's own verdict, under its own
// localStorage key, so the next visit starts where this one settled.
// The player's explicit choice is the settings panel's to persist, not ours.

import { percentile } from '../performance/stats.ts';
import type { SpeedFxTier } from './speedFx.ts';

export type QualityLevel = 'auto' | 'low' | 'medium' | 'high';
export type FixedLevel = Exclude<QualityLevel, 'auto'>;

export interface QualitySettings {
  readonly name: FixedLevel;
  /** Upper bound on device pixels per CSS pixel. */
  readonly maxPixelRatio: number;
  /** Fraction of that resolution actually rendered (the canvas is scaled up by CSS). */
  readonly renderScale: number;
  /** Shadow map edge in texels; 0 turns the real-time shadow off (baked terrain shadows stay). */
  readonly shadowMapSize: number;
  /** Half-size of the shadow box around the rider, metres. */
  readonly shadowHalfM: number;
  readonly post: 'none' | 'fxaa' | 'full';
  /** MSAA samples on the scene render target ('full' post only). */
  readonly msaa: number;
  /** Glow on the sun and the brightest snow: three's full glow, a quarter-size one, or none. */
  readonly bloom: 'off' | 'lite' | 'full';
  /** Speed effects (speedFx.ts): radial-blur samples, vignette, field-of-view kick. */
  readonly speedFx: SpeedFxTier;
  /** How far the shadow box is pushed ahead of the rider along the view, as a share of its half-size. */
  readonly shadowAhead: number;
  readonly tileRadiusM: number;
  readonly l1M: number;
  readonly l0M: number;
  readonly treeNearM: number;
  readonly treeFarM: number;
  /** Cheaper terrain shader: no near-camera noise, ripples or sparkle. */
  readonly terrainLow: boolean;
  /** Pressed tracks in the snow. */
  readonly trails: boolean;
}

export const QUALITY_PRESETS: Readonly<Record<FixedLevel, QualitySettings>> = {
  high: {
    name: 'high',
    maxPixelRatio: 2,
    renderScale: 1,
    shadowMapSize: 2048,
    shadowHalfM: 40,
    post: 'full',
    msaa: 4,
    bloom: 'full',
    speedFx: { blurTaps: 10, vignette: true, fovKick: true },
    shadowAhead: 0.55,
    tileRadiusM: 8000,
    l1M: 3000,
    l0M: 1200,
    treeNearM: 280,
    treeFarM: 4000,
    terrainLow: false,
    trails: true,
  },
  medium: {
    name: 'medium',
    maxPixelRatio: 1.25,
    renderScale: 1,
    shadowMapSize: 1024,
    shadowHalfM: 30,
    post: 'fxaa',
    msaa: 0,
    bloom: 'lite',
    speedFx: { blurTaps: 6, vignette: true, fovKick: true },
    shadowAhead: 0.55,
    tileRadiusM: 6200,
    l1M: 2000,
    l0M: 900,
    treeNearM: 170,
    treeFarM: 2500,
    terrainLow: false,
    trails: true,
  },
  low: {
    name: 'low',
    maxPixelRatio: 1,
    renderScale: 0.5,
    shadowMapSize: 0,
    shadowHalfM: 30,
    post: 'none',
    msaa: 0,
    bloom: 'off',
    // No grade pass to blur or vignette in: the field-of-view kick alone.
    speedFx: { blurTaps: 0, vignette: false, fovKick: true },
    shadowAhead: 0,
    // Must cover the 641-sample physics window (about 4.3 km each way) around the rider.
    tileRadiusM: 4900,
    // Full resolution only around the rider (it must stay under them for exact contact).
    l1M: 1000,
    l0M: 320,
    // Trees are a fifth of a software renderer's frame: the detailed ones stop at 60 m, the forest at 750 m.
    treeNearM: 60,
    treeFarM: 750,
    terrainLow: true,
    trails: false,
  },
};

const ORDER: readonly FixedLevel[] = ['low', 'medium', 'high'];
/** When this percentile of a window's frames is slower than AUTO_SLOW_MS, 'auto' steps down a level. */
export const AUTO_PERCENTILE = 75;
/**
 * Under ~45 fps. Judged at the 75th percentile, not the median: on a 60 Hz screen a GPU a little over
 * budget shows as frames of 16.7 and 33.3 ms, and with up to half of them at 33.3 ms the median stays
 * 16.7 while p95 is double the 60 FPS budget. A quarter of the window still has to be slow, so a burst
 * of loading hitches (a fifth of a window) does not cost a level.
 */
export const AUTO_SLOW_MS = 22;
/** Frames gathered per judgement. */
export const AUTO_WINDOW = 90;
/** Judging stops after this many seconds of riding. */
export const AUTO_JUDGE_S = 14;
export const AUTO_STORAGE_KEY = 'steez.autoQuality.v1';

export function isQualityLevel(v: unknown): v is QualityLevel {
  return v === 'auto' || v === 'low' || v === 'medium' || v === 'high';
}

export function lowerLevel(level: FixedLevel): FixedLevel | null {
  const i = ORDER.indexOf(level);
  return i > 0 ? (ORDER[i - 1] ?? null) : null;
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] ?? 0) : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2;
}

/** The level 'auto' should move to after a window of frame times, or null to stay. */
export function autoStep(level: FixedLevel, frameMs: readonly number[]): FixedLevel | null {
  if (frameMs.length < AUTO_WINDOW) return null;
  return slowShare(frameMs) > AUTO_SLOW_MS ? lowerLevel(level) : null;
}

/** The window's AUTO_PERCENTILE frame time, ms. */
export function slowShare(frameMs: readonly number[]): number {
  return percentile([...frameMs].sort((a, b) => a - b), AUTO_PERCENTILE);
}

/** Where 'auto' starts: a remembered verdict, else low on a software renderer, else high. */
export function autoStartLevel(rendererName: string, remembered: string | null): FixedLevel {
  if (remembered === 'low' || remembered === 'medium' || remembered === 'high') return remembered;
  return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(rendererName) ? 'low' : 'high';
}

export interface QualityTarget {
  applyQuality(q: QualitySettings): void;
  /** True while a ride is loaded (frames during loading are not judged). */
  isRiding(): boolean;
  rendererName(): string;
}

function storageGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Private windows and blocked storage: auto simply judges again next time.
  }
}

class QualityController {
  private target: QualityTarget | null = null;
  private requested: QualityLevel = 'auto';
  private current: FixedLevel = 'high';
  private judging = false;
  private samples: number[] = [];
  private warmupUntil = 0;
  private ridingSince = -1;
  private lastFrame = -1;
  readonly history: Array<{ level: FixedLevel; medianMs: number; p75Ms: number }> = [];

  bind(target: QualityTarget, initial: QualityLevel): void {
    this.target = target;
    this.set(initial);
  }

  set(level: QualityLevel): void {
    this.requested = level;
    if (level === 'auto') {
      const start = autoStartLevel(this.target?.rendererName() ?? '', storageGet(AUTO_STORAGE_KEY));
      this.judging = true;
      this.ridingSince = -1;
      this.apply(start);
    } else {
      this.judging = false;
      this.apply(level);
    }
  }

  private apply(level: FixedLevel): void {
    this.current = level;
    this.samples = [];
    this.warmupUntil = performance.now() + 1500;
    this.target?.applyQuality(QUALITY_PRESETS[level]);
  }

  /** Called once per rendered frame with the frame's timestamp (ms). */
  frame(now: number): void {
    const dt = this.lastFrame < 0 ? 0 : now - this.lastFrame;
    this.lastFrame = now;
    if (!this.judging || !this.target?.isRiding()) return;
    if (this.ridingSince < 0) {
      this.ridingSince = now;
      this.warmupUntil = now + 1500;
    }
    // Hidden tabs and debugger pauses are not frame times.
    if (now < this.warmupUntil || dt <= 0 || dt > 400) return;
    this.samples.push(dt);
    if (this.samples.length < AUTO_WINDOW) return;
    const next = autoStep(this.current, this.samples);
    this.history.push({ level: this.current, medianMs: median(this.samples), p75Ms: slowShare(this.samples) });
    if (next) {
      this.apply(next);
    } else {
      this.samples = [];
    }
    if (now - this.ridingSince > AUTO_JUDGE_S * 1000 || (next === null && this.current === 'low')) {
      this.judging = false;
      storageSet(AUTO_STORAGE_KEY, this.current);
    }
  }

  describe(): { requested: QualityLevel; level: FixedLevel; judging: boolean; history: Array<{ level: FixedLevel; medianMs: number; p75Ms: number }> } {
    return { requested: this.requested, level: this.current, judging: this.judging, history: [...this.history] };
  }
}

export const qualityController = new QualityController();

/** Sets the graphics quality level ('auto' measures and steps down by itself). */
export function setGraphicsQuality(level: QualityLevel): void {
  if (!isQualityLevel(level)) throw new Error(`Unknown graphics quality ${String(level)}`);
  qualityController.set(level);
}

/**
 * Binds the controller to the world, listens for `steez:quality` events, and
 * takes the start level from `?quality=` (for tests) or 'auto'.
 */
export function bindQuality(target: QualityTarget): void {
  const param = new URLSearchParams(window.location.search).get('quality');
  qualityController.bind(target, isQualityLevel(param) ? param : 'auto');
  window.addEventListener('steez:quality', (e) => {
    const detail = (e as CustomEvent<unknown>).detail;
    if (isQualityLevel(detail)) setGraphicsQuality(detail);
  });
}
