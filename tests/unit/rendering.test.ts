import { describe, expect, it } from 'vitest';
import { HORIZON_GAIN, LOW_SKY_TINT, LUT_HEIGHT, LUT_WIDTH, buildSkyTable, horizonGain, lutCoord, lutDirection, multipleScatterLook, skyRadiance, sunTransmittance } from '../../src/rendering/atmosphere.ts';
import {
  AUTO_SLOW_MS,
  AUTO_WINDOW,
  QUALITY_PRESETS,
  autoStartLevel,
  autoStep,
  isQualityLevel,
  lowerLevel,
  median,
} from '../../src/rendering/quality.ts';
import { TRAIL_KEEP_PER_S, TRAIL_RES, TRAIL_SIZE_M, stampCorners, trailOriginFor } from '../../src/effects/snowTrails.ts';

const SUN: [number, number, number] = [-0.6486, 0.2588, 0.7157];

describe('sky model', () => {
  it('is bluer overhead than at the horizon, and brighter towards the sun', () => {
    const zenith = skyRadiance([0, 1, 0], SUN, 2500);
    const horizon = skyRadiance([0.6486, 0.02, -0.7157], SUN, 2500);
    expect(zenith[2] / zenith[0]).toBeGreaterThan(horizon[2] / horizon[0]);
    const toSun = skyRadiance([SUN[0], 0.3, SUN[2]], SUN, 2500);
    const away = skyRadiance([-SUN[0], 0.3, -SUN[2]], SUN, 2500);
    expect(toSun[1]).toBeGreaterThan(away[1]);
  });

  it('reddens sunlight as the sun gets lower', () => {
    const high = sunTransmittance([0, 1, 0], 2500);
    const low = sunTransmittance([0.99, 0.12, 0], 2500);
    expect(low[2] / low[0]).toBeLessThan(high[2] / high[0]);
    expect(high[0]).toBeGreaterThan(0.9);
  });

  it('keeps the horizon free of a green cast (ozone)', () => {
    const t = buildSkyTable(SUN, 2500);
    expect(t.horizon[1]).toBeLessThanOrEqual(t.horizon[2] * 1.02);
    expect(t.ambient[2]).toBeGreaterThan(t.ambient[0]);
  });

  it('maps table coordinates to directions and back', () => {
    for (const [u, v] of [
      [0.1, 0.2],
      [0.5, 0.5],
      [0.9, 0.95],
    ] as const) {
      const [u2, v2] = lutCoord(lutDirection(u, v));
      expect(u2).toBeCloseTo(u, 5);
      expect(v2).toBeCloseTo(v, 5);
    }
  });

  it('brightens the low sky for light bounced off the snow, fading out by 20 degrees up', () => {
    expect(horizonGain(0)).toBeCloseTo(HORIZON_GAIN, 9);
    expect(horizonGain(-0.05)).toBeCloseTo(HORIZON_GAIN, 9);
    expect(horizonGain(Math.sin((20 * Math.PI) / 180))).toBe(1);
    expect(horizonGain(1)).toBe(1);
    for (let s = 0; s < 0.4; s += 0.01) expect(horizonGain(s + 0.01)).toBeLessThanOrEqual(horizonGain(s));
  });

  it('gives a pale blue horizon (blue well over red), not the grey that AgX made of the old one', () => {
    const t = buildSkyTable(SUN, 2500);
    expect(t.horizon[2] / t.horizon[0]).toBeGreaterThan(1.5);
    const low = multipleScatterLook([1, 1, 1], 0);
    expect(low[2]).toBeGreaterThan(low[1]);
    expect(low[1]).toBeGreaterThan(low[0]);
    expect(LOW_SKY_TINT[2]).toBeGreaterThan(LOW_SKY_TINT[0]);
  });

  it('keeps the sky light (ambient) free of the horizon gain, so the shade is lit as it was tuned', () => {
    // Recompute the ambient from the radiance before the gain, as buildSkyTable must.
    const t = buildSkyTable(SUN, 2500);
    const ambient = [0, 0, 0];
    let w = 0;
    for (let j = 0; j < LUT_HEIGHT; j++) {
      const v = j / (LUT_HEIGHT - 1);
      for (let i = 0; i < LUT_WIDTH; i++) {
        const dir = lutDirection((i + 0.5) / LUT_WIDTH, v);
        if (dir[1] <= 0) continue;
        const o = (j * LUT_WIDTH + i) * 4;
        const g = horizonGain(dir[1]);
        const wt = dir[1] * Math.cos(Math.asin(dir[1])) * 2 * Math.max(v, 1e-3);
        for (let k = 0; k < 3; k++) ambient[k] = (ambient[k] ?? 0) + ((t.data[o + k] ?? 0) / g) * wt;
        w += wt;
      }
    }
    for (let k = 0; k < 3; k++) expect((ambient[k] ?? 0) / w).toBeCloseTo(t.ambient[k] ?? 0, 6);
  });
});

describe('graphics quality', () => {
  const frames = (ms: number): number[] => Array.from({ length: AUTO_WINDOW }, (_, k) => ms + (k % 3) - 1);

  it('steps auto down a level when frames run long, never below low', () => {
    expect(autoStep('high', frames(AUTO_SLOW_MS + 8))).toBe('medium');
    expect(autoStep('medium', frames(AUTO_SLOW_MS + 8))).toBe('low');
    expect(autoStep('low', frames(60))).toBeNull();
    expect(autoStep('high', frames(9))).toBeNull();
  });

  it('ignores a few long frames (loading hitches) and short windows', () => {
    const f = frames(10);
    for (let k = 0; k < 20; k++) f[k * 4] = 120;
    expect(autoStep('high', f)).toBeNull();
    expect(autoStep('high', frames(40).slice(0, 10))).toBeNull();
  });

  it('steps down when a quarter of the frames are slow even if the median is not (vsync split at 60 Hz)', () => {
    // 35% of frames at 33.3 ms, the rest at 16.7: median 16.7, p95 33.3 (double the 60 FPS budget).
    const split = Array.from({ length: AUTO_WINDOW }, (_, k) => (k % 20 < 7 ? 33.3 : 16.7));
    expect(median(split)).toBeLessThan(AUTO_SLOW_MS);
    expect(autoStep('high', split)).toBe('medium');
    // 15% at 33.3 ms is still within what a busy moment costs: stay.
    const few = Array.from({ length: AUTO_WINDOW }, (_, k) => (k % 20 < 3 ? 33.3 : 16.7));
    expect(autoStep('high', few)).toBeNull();
  });

  it('starts software renderers on low and honours a remembered verdict', () => {
    expect(autoStartLevel('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)', null)).toBe('low');
    expect(autoStartLevel('ANGLE (Apple, ANGLE Metal Renderer: Apple M5 Pro, Unspecified Version)', null)).toBe('high');
    expect(autoStartLevel('anything', 'medium')).toBe('medium');
    expect(autoStartLevel('anything', 'ultra')).toBe('high');
  });

  it('orders presets from cheap to rich', () => {
    expect(lowerLevel('high')).toBe('medium');
    expect(lowerLevel('low')).toBeNull();
    expect(QUALITY_PRESETS.low.renderScale).toBeLessThan(QUALITY_PRESETS.high.renderScale);
    expect(QUALITY_PRESETS.low.shadowMapSize).toBe(0);
    expect(QUALITY_PRESETS.low.post).toBe('none');
    expect(isQualityLevel('auto')).toBe(true);
    expect(isQualityLevel('ultra')).toBe(false);
    expect(median([5, 1, 3])).toBe(3);
  });

  it('streams far enough on every level to cover the physics window', () => {
    // 641 samples at up to ~16 m (Mount Hood is 13.4 m) reach about 5.1 km from the window edge at worst.
    for (const q of Object.values(QUALITY_PRESETS)) expect(q.tileRadiusM).toBeGreaterThanOrEqual(4800);
  });
});

describe('snow trails', () => {
  it('keeps about 70% of a track after a minute', () => {
    expect(Math.pow(TRAIL_KEEP_PER_S, 60)).toBeCloseTo(0.7, 5);
  });

  it('snaps the trail area to whole texels so scrolling keeps tracks in place', () => {
    const texel = TRAIL_SIZE_M / TRAIL_RES;
    const [ox, oz] = trailOriginFor(123.456, -78.9);
    expect(Math.abs(ox / texel - Math.round(ox / texel))).toBeLessThan(1e-6);
    expect(Math.abs(oz / texel - Math.round(oz / texel))).toBeLessThan(1e-6);
    expect(Math.abs(ox + TRAIL_SIZE_M / 2 - 123.456)).toBeLessThan(texel * 8);
  });

  it('lays a stamp along its direction, as wide as the contact', () => {
    const c = stampCorners({ x: 0, z: 0, dirX: 0, dirZ: 1, width: 0.3, depth: 0.1 }, 1);
    const xs = c.map((p) => p[0]);
    const zs = c.map((p) => p[1]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(0.3, 6);
    expect(Math.max(...zs) - Math.min(...zs)).toBeCloseTo(1, 6);
  });
});
