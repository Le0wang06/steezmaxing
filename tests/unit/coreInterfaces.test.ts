import { describe, expect, it } from 'vitest';
import { SURFACE_TYPES, terrainProviderFrom, type LegacyGround } from '../../src/core/interfaces.ts';

// A plane rising 1 m for every 1 m east: a 45 degree slope.
const plane: LegacyGround = {
  heightAt: (x) => 100 + x,
  normalAt: (_x, _z, out) => {
    const k = 1 / Math.SQRT2;
    out.x = -k;
    out.y = k;
    out.z = 0;
    return out;
  },
  inBounds: (x, z) => Math.abs(x) < 50 && Math.abs(z) < 50,
};

describe('terrainProviderFrom', () => {
  const t = terrainProviderFrom(plane);

  it('passes height, normal and bounds through unchanged', () => {
    expect(t.getHeight(10, 3)).toBe(110);
    const n = t.getNormal(0, 0, { x: 0, y: 0, z: 0 });
    expect(n.y).toBeCloseTo(Math.SQRT1_2, 6);
    expect(t.inBounds(0, 0)).toBe(true);
    expect(t.inBounds(60, 0)).toBe(false);
  });

  it('reports slope in degrees from the normal', () => {
    expect(t.getSlope(0, 0)).toBeCloseTo(45, 6);
  });

  it('defaults every point to packed snow until the terrain classifies it', () => {
    expect(t.getSurfaceType(0, 0)).toBe('packed');
    const rocky = terrainProviderFrom(plane, (x) => (x > 0 ? 'rock' : 'groomed'));
    expect(rocky.getSurfaceType(1, 0)).toBe('rock');
    expect(rocky.getSurfaceType(-1, 0)).toBe('groomed');
    expect(SURFACE_TYPES).toContain(rocky.getSurfaceType(1, 0));
  });
});
