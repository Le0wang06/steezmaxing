import { describe, expect, it } from 'vitest';
import { coastSpeed, kickerLanding, kickerTargetSpeed } from '../../src/physics/autopilot.ts';
import { BOARD_PHYS, DEFAULT_TUNING, createRider, speedOf, stepRider, type Ground, type RiderEvent } from '../../src/physics/physics.ts';
import type { Kicker } from '../../src/environment/kickers.ts';

// The autopilot's predictions: how fast a straight run gets somewhere, and how fast to leave a kicker's lip.

const DEG = Math.PI / 180;
const DT = 1 / 120;

/** An endless plane falling towards +x at `deg` degrees, 5000 m up at x = 0. */
function plane(deg: number): Ground {
  const t = Math.tan(deg * DEG);
  const len = Math.hypot(t, 1);
  return {
    heightAt: (x) => 5000 - x * t,
    normalAt: (_x, _z, out) => {
      out.x = t / len;
      out.y = 1 / len;
      out.z = 0;
      return out;
    },
    inBounds: () => true,
  };
}

/**
 * Flat snow up to a lip at x = 0, then a 30 degree landing for 15 m, then a cliff. A flight off the lip at v
 * lands on the slope while v < 11.3 m/s, and comes down into it at exactly v sin 30 (= v / 2); faster, it
 * clears the slope and does not come down within the 4 s the prediction looks.
 */
const LANDING = 30 * DEG;
const cliffLanding: Ground = {
  heightAt: (x) => (x <= 0 ? 0 : x <= 15 ? -x * Math.tan(LANDING) : -1000),
  normalAt: (x, _z, out) => {
    out.x = x <= 0 ? 0 : Math.sin(LANDING);
    out.y = x <= 0 ? 1 : Math.cos(LANDING);
    out.z = 0;
    return out;
  },
  inBounds: () => true,
};

const KICKER: Kicker = {
  index: 0,
  x: 0,
  z: 0,
  y: 0,
  dirX: 1,
  dirZ: 0,
  s: 0,
  rampLen: 3,
  height: 0,
  tailLen: 1,
  halfWidth: 2,
  approachDeg: 0,
  landingDeg: 30,
  tier: 0,
};

describe('autopilot predictions', () => {
  it('coastSpeed matches the physics for a straight run down a slope, within 2%', () => {
    const ground = plane(20);
    const s = createRider(0, ground.heightAt(0, 0), 0, 0);
    s.vel.x = 10 * Math.cos(20 * DEG);
    s.vel.y = -10 * Math.sin(20 * DEG);
    const events: RiderEvent[] = [];
    while (s.pos.x < 120) stepRider(s, { steer: 0, tuck: false, brake: false, jump: false }, ground, DT, events);
    const predicted = coastSpeed(ground, BOARD_PHYS, DEFAULT_TUNING, 0, 0, s.pos.x, s.pos.z, 10);
    expect(predicted / speedOf(s)).toBeGreaterThan(0.98);
    expect(predicted / speedOf(s)).toBeLessThan(1.02);
  });

  it('coastSpeed returns 0 for a run that stops on the way (uphill)', () => {
    expect(coastSpeed(plane(20), BOARD_PHYS, DEFAULT_TUNING, 0, 0, -100, 0, 5)).toBe(0);
  });

  it('kickerLanding comes down into the landing at v sin(landing) off a flat lip', () => {
    const f = kickerLanding(cliffLanding, KICKER, 8);
    expect(f.impact).toBeGreaterThan(4 - 0.05);
    // Sampled every 1/60 s: the landing is found up to one sample late.
    expect(f.impact).toBeLessThan(4 + 0.2);
    expect(f.air).toBeCloseTo((2 * 8 * Math.tan(LANDING)) / 9.81, 1);
  });

  it('kickerTargetSpeed: the fastest soft landing, from the slowest speed up (a flight clean over the landing is not soft)', () => {
    // Soft is 4.2 m/s into the slope: about 8.4 m/s off the lip, less the 1.5 m/s margin kept under it. The flights
    // that clear the 15 m slope never come down in the lookup (impact 0), and must not count.
    const v = kickerTargetSpeed(cliffLanding, KICKER, 4.2, 9.4, 0.5, 26);
    expect(v).toBeGreaterThanOrEqual(6);
    expect(v).toBeLessThanOrEqual(7);
  });

  it('kickerTargetSpeed holds the race pace when any speed lands soft, and never goes past the safe limit', () => {
    expect(kickerTargetSpeed(cliffLanding, KICKER, 100, 100, 0.5, 20)).toBe(20);
    // Safe only to 3 m/s into the slope: 6 m/s off the lip at most, whatever the soft limit and the pace.
    expect(kickerTargetSpeed(cliffLanding, KICKER, 100, 3.05, 0.5, 20)).toBe(6);
  });
});
