import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { decodePngTile } from '../../tools/mountain-importer/nodeTiles.ts';
import { chooseSun, DEFAULT_SUN_AZIMUTH, fallLineAzimuth, SUN_ELEVATION_DEG, sunDirection, type SunGround } from '../../src/rendering/sunChoice.ts';
import { Heightmap } from '../../src/terrain/heightmap.ts';
import { findStart, findSummit } from '../../src/geospatial/startPoint.ts';

const DEG = Math.PI / 180;

/** A plane falling at `slopeDeg` towards compass direction `fallAz` (radians from +x towards +z), 10 km across. */
function plane(fallAz: number, slopeDeg: number, extra?: (x: number, z: number) => number): SunGround {
  const t = Math.tan(slopeDeg * DEG);
  const fx = Math.cos(fallAz);
  const fz = Math.sin(fallAz);
  return {
    heightAt: (x, z) => 3000 - t * (x * fx + z * fz) + (extra ? extra(x, z) : 0),
    contains: (x, z, margin = 0) => Math.abs(x) <= 5000 - margin && Math.abs(z) <= 5000 - margin,
  };
}

/** A straight fall line from the origin, 10 m steps, over `length` metres. */
function line(g: SunGround, fallAz: number, length = 900): Array<{ x: number; y: number; z: number }> {
  const out: Array<{ x: number; y: number; z: number }> = [];
  for (let s = 0; s <= length; s += 10) {
    const x = Math.cos(fallAz) * s;
    const z = Math.sin(fallAz) * s;
    out.push({ x, y: g.heightAt(x, z), z });
  }
  return out;
}

function angleBetween(a: number, b: number): number {
  const d = Math.abs((((a - b) % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI) - Math.PI);
  return d;
}

/** Cosine of the sun on a plane falling towards fallAz at slopeDeg. */
function lambertOnPlane(fallAz: number, slopeDeg: number, dir: readonly [number, number, number]): number {
  const s = Math.sin(slopeDeg * DEG);
  const c = Math.cos(slopeDeg * DEG);
  return Math.cos(fallAz) * s * dir[0] + c * dir[1] + Math.sin(fallAz) * s * dir[2];
}

describe('per-spawn sun', () => {
  it('stays low and warm: SUN_ELEVATION_DEG up (20), a unit vector', () => {
    const d = sunDirection(1.2);
    expect(Math.hypot(...d)).toBeCloseTo(1, 6);
    expect(Math.asin(d[1]) / DEG).toBeCloseTo(SUN_ELEVATION_DEG, 6);
  });

  it('reads the direction of the first part of the fall line', () => {
    for (const az of [0, 1, 2.5, -2, -0.7]) {
      const g = plane(az, 25);
      expect(angleBetween(fallLineAzimuth(line(g, az)) ?? 99, az)).toBeLessThan(1e-6);
    }
    expect(fallLineAzimuth([{ x: 0, y: 0, z: 0 }])).toBeNull();
  });

  it('puts the sun ahead and to one side of the fall line, whichever way the slope faces', () => {
    // Every compass direction, at a mellow and a steep slope: the old fixed south-west sun left the
    // slopes falling away from it (north and east here) in their own shadow at 25 degrees and steeper.
    for (let k = 0; k < 16; k++) {
      const az = -Math.PI + (k * 2 * Math.PI) / 16;
      for (const slope of [15, 30, 38]) {
        const g = plane(az, slope);
        const pick = chooseSun(line(g, az), g);
        const off = angleBetween(pick.azimuth, az);
        expect(off).toBeGreaterThanOrEqual(40 * DEG - 1e-9);
        expect(off).toBeLessThanOrEqual(80 * DEG + 1e-9);
        // The slope ahead is lit, and lit better than a flat field is by the same low sun.
        expect(lambertOnPlane(az, slope, pick.dir)).toBeGreaterThan(Math.sin(SUN_ELEVATION_DEG * DEG));
        expect(pick.score).toBeGreaterThan(0.3);
        expect(pick.fallLineAzimuth).not.toBeNull();
      }
    }
  });

  it('fixes the dark start: a slope falling away from the old south-west sun is now lit', () => {
    // The old sun's azimuth plus 180 degrees: the run faces straight away from it.
    const az = DEFAULT_SUN_AZIMUTH + Math.PI;
    const slope = 30;
    expect(lambertOnPlane(az, slope, sunDirection(DEFAULT_SUN_AZIMUTH))).toBeLessThan(0);
    const g = plane(az, slope);
    expect(lambertOnPlane(az, slope, chooseSun(line(g, az), g).dir)).toBeGreaterThan(0.45);
  });

  it('picks the side that a ridge does not shade', () => {
    // A slope falling towards +x, with a tall wall 300 m to the +z side of the line: a sun on that
    // side (azimuth +60 degrees) would sit behind the wall, so the choice goes to the -z side.
    const az = 0;
    const wall = (x: number, z: number): number => (z > 250 && z < 600 && x > -800 && x < 2000 ? 900 : 0);
    const g = plane(az, 20, wall);
    const pick = chooseSun(line(g, az), g);
    expect(pick.azimuth).toBeLessThan(0);
    // Without the wall the preferred side wins the tie (deterministic).
    const open = plane(az, 20);
    const a = chooseSun(line(open, az), open);
    const b = chooseSun(line(open, az), open);
    expect(a.azimuth).toBe(b.azimuth);
    expect(a.azimuth).toBeGreaterThan(0);
  });

  it('keeps the default south-west sun where there is no fall line', () => {
    const g = plane(0, 0);
    const pick = chooseSun([{ x: 0, y: 3000, z: 0 }], g);
    expect(pick.azimuth).toBe(DEFAULT_SUN_AZIMUTH);
    expect(pick.fallLineAzimuth).toBeNull();
  });

  it('lights the start of a real mountain (Mount Hood fixture)', () => {
    const file = fileURLToPath(new URL('../fixtures/terrarium-13-1326-2934-mount-hood.png', import.meta.url));
    const heights = decodePngTile(readFileSync(file), 'fixture');
    // A zoom-13 tile at 45.4 degrees north: about 13.4 m between samples.
    const hm = new Heightmap(256, 13.4, Float32Array.from(heights));
    const start = findStart(hm, findSummit(hm, 0, 0, 1500));
    const pick = chooseSun(start.fallLine.points, hm);
    const n = hm.normalAt(start.x + Math.cos(start.heading) * 40, start.z + Math.sin(start.heading) * 40, { x: 0, y: 1, z: 0 });
    expect(n.x * pick.dir[0] + n.y * pick.dir[1] + n.z * pick.dir[2]).toBeGreaterThan(0.2);
    expect(pick.score).toBeGreaterThan(0.25);
  });
});
