import { describe, expect, it } from 'vitest';
import { SPEED_FX, SpeedFxTracker, fovKick, follow, speedAmount, type SpeedFxTier } from '../../src/rendering/speedFx.ts';
import { QUALITY_PRESETS } from '../../src/rendering/quality.ts';

type V3 = readonly [number, number, number];

const FULL: SpeedFxTier = { blurTaps: 10, vignette: true, fovKick: true };
/** A camera looking down -z: NDC x = x / -z, y = y / -z (90 degree field of view), w = -z. */
const lookDownZ = (p: V3): readonly [number, number, number] => [p[0] / -p[2], p[1] / -p[2], -p[2]];

/** Moves a tracker along (vx, vy, vz) m/s for `seconds` at 60 frames a second; returns the clock. */
function ride(t: SpeedFxTracker, v: V3, seconds: number, start: V3 = [0, 0, 0], t0 = 0): number {
  const frames = Math.round(seconds * 60);
  let clock = t0;
  for (let i = 0; i <= frames; i++) {
    clock = t0 + i / 60;
    t.update([start[0] + v[0] * (i / 60), start[1] + v[1] * (i / 60), start[2] + v[2] * (i / 60)], clock, lookDownZ);
  }
  return clock;
}

describe('speed effect curves', () => {
  it('show nothing below 50 km/h and everything by 130 km/h, rising steadily between', () => {
    expect(speedAmount(0)).toBe(0);
    expect(speedAmount(SPEED_FX.startMps)).toBe(0);
    expect(speedAmount(SPEED_FX.fullMps)).toBe(1);
    expect(speedAmount(80)).toBe(1);
    let last = 0;
    for (let s = SPEED_FX.startMps; s <= SPEED_FX.fullMps; s += 0.5) {
      const a = speedAmount(s);
      expect(a).toBeGreaterThanOrEqual(last);
      last = a;
    }
  });

  it('kick the field of view only past the camera widening, and only for gaining speed', () => {
    // The camera's own widening is full at 36.1 m/s; below 30 m/s the kick adds nothing at a steady speed.
    expect(fovKick(25, 0)).toBe(0);
    expect(fovKick(SPEED_FX.fovFullMps, 0)).toBeCloseTo(SPEED_FX.fovSpeedDeg, 9);
    expect(fovKick(30, -20)).toBe(0);
    expect(fovKick(SPEED_FX.fullMps, 100)).toBeCloseTo(fovKick(SPEED_FX.fullMps, 0) + SPEED_FX.fovAccelDeg, 9);
    // Gentle: never more than five degrees on top of the camera's seven.
    expect(fovKick(200, 1000)).toBeLessThanOrEqual(5 + 1e-9);
  });

  it('smooths with a frame-rate independent factor', () => {
    expect(follow(1 / 60, 0)).toBe(1);
    const a = 1 - follow(1 / 60, 0.2);
    const b = 1 - follow(1 / 120, 0.2);
    expect(a).toBeCloseTo(b * b, 12);
  });
});

describe('SpeedFxTracker', () => {
  it('measures the camera speed from its motion and turns it into blur, vignette and kick', () => {
    const t = new SpeedFxTracker();
    t.setTier(FULL);
    ride(t, [0, 0, -40], 3);
    const s = t.state();
    expect(s.source).toBe('camera');
    expect(s.speed).toBeCloseTo(40, 1);
    expect(s.amount).toBe(1);
    expect(t.blur).toBeCloseTo(SPEED_FX.maxBlur, 9);
    expect(t.vignette).toBeCloseTo(SPEED_FX.vignette, 9);
    expect(t.fovKickDeg).toBeGreaterThan(0);
    // Heading straight down the view: the focus of expansion is the frame centre.
    expect(s.focus[0]).toBeCloseTo(0.5, 3);
    expect(s.focus[1]).toBeCloseTo(0.5, 3);
  });

  it('puts the focus where the camera is heading on screen', () => {
    const t = new SpeedFxTracker();
    t.setTier(FULL);
    // Ahead and to the right, and down a slope: right of centre and below it.
    ride(t, [10, -10, -30], 3);
    const [fx, fy] = t.focus;
    expect(fx).toBeGreaterThan(0.6);
    expect(fy).toBeLessThan(0.4);
  });

  it('falls back to the frame centre when heading off screen (backwards)', () => {
    const t = new SpeedFxTracker();
    t.setTier(FULL);
    ride(t, [0, 0, 30], 3);
    expect(t.focus[0]).toBeCloseTo(0.5, 3);
    expect(t.focus[1]).toBeCloseTo(0.5, 3);
  });

  it('treats a cut (a respawn, a view change) as no motion', () => {
    const t = new SpeedFxTracker();
    t.setTier(FULL);
    let clock = ride(t, [0, 0, -40], 1);
    expect(t.state().speed).toBeGreaterThan(30);
    clock += 1 / 60;
    t.update([5000, 200, -9000], clock, lookDownZ);
    expect(t.state().speed).toBe(0);
    expect(t.blur).toBe(0);
    ride(t, [0, 0, 0], 0.5, [5000, 200, -9000], clock);
    expect(t.state().speed).toBe(0);
  });

  it('stops after a pause rather than freezing the last speed', () => {
    const t = new SpeedFxTracker();
    t.setTier(FULL);
    const clock = ride(t, [0, 0, -40], 2);
    expect(t.state().speed).toBeGreaterThan(30);
    t.update([0, 0, -80], clock + 2, lookDownZ);
    expect(t.state().speed).toBe(0);
  });

  it('prefers the game speed when it is given, and goes back to the camera on null', () => {
    const t = new SpeedFxTracker();
    t.setTier(FULL);
    t.setSpeed(30);
    ride(t, [0, 0, 0], 2);
    expect(t.state().source).toBe('game');
    expect(t.state().speed).toBeCloseTo(30, 1);
    t.setSpeed(null);
    ride(t, [0, 0, 0], 2, [0, 0, 0], 3);
    expect(t.state().speed).toBeLessThan(0.5);
    expect(() => t.setSpeed(Number.NaN)).toThrow();
  });

  it('is switched off by the player, by a preset without effects, and gentled by reduced motion', () => {
    const t = new SpeedFxTracker();
    t.setTier(FULL);
    t.setSpeed(40);
    ride(t, [0, 0, 0], 2);
    expect(t.blur).toBeGreaterThan(0);
    t.setEnabled(false);
    ride(t, [0, 0, 0], 0.1, [0, 0, 0], 3);
    expect(t.blur).toBe(0);
    expect(t.vignette).toBe(0);
    expect(t.fovKickDeg).toBe(0);
    expect(t.enabled).toBe(false);

    t.setEnabled(true);
    t.setReducedMotion(true);
    ride(t, [0, 0, 0], 0.1, [0, 0, 0], 4);
    expect(t.blur).toBe(0);
    expect(t.fovKickDeg).toBe(0);
    expect(t.vignette).toBeCloseTo(SPEED_FX.vignette * 0.5, 9);

    t.setReducedMotion(false);
    t.setTier({ blurTaps: 0, vignette: false, fovKick: false });
    ride(t, [0, 0, 0], 0.1, [0, 0, 0], 5);
    expect(t.enabled).toBe(false);
    expect(t.blur).toBe(0);
    expect(t.vignette).toBe(0);
    expect(t.fovKickDeg).toBe(0);
  });
});

describe('speed effect tiers by preset', () => {
  it('blur and vignette need the grade pass; low has the kick alone; high blurs with more samples than medium', () => {
    for (const q of Object.values(QUALITY_PRESETS)) {
      if (q.post === 'none') {
        expect(q.speedFx.blurTaps).toBe(0);
        expect(q.speedFx.vignette).toBe(false);
      }
    }
    expect(QUALITY_PRESETS.low.speedFx.fovKick).toBe(true);
    expect(QUALITY_PRESETS.high.speedFx.blurTaps).toBeGreaterThan(QUALITY_PRESETS.medium.speedFx.blurTaps);
    expect(QUALITY_PRESETS.medium.speedFx.blurTaps).toBeGreaterThan(1);
  });

  it('bloom: full on high, a quarter-size glow on medium, none on low', () => {
    expect(QUALITY_PRESETS.high.bloom).toBe('full');
    expect(QUALITY_PRESETS.medium.bloom).toBe('lite');
    expect(QUALITY_PRESETS.low.bloom).toBe('off');
  });

  it('pushes the shadow box ahead by less than its half-size, so the rider stays inside it', () => {
    for (const q of Object.values(QUALITY_PRESETS)) {
      expect(q.shadowAhead).toBeGreaterThanOrEqual(0);
      expect(q.shadowAhead).toBeLessThan(0.75);
    }
  });
});
