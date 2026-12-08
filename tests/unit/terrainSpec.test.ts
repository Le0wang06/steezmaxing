import { describe, expect, it } from 'vitest';
import { findStart, findSummit, MAX_START_SLOPE_DEG, traceFallLine } from '../../src/geospatial/startPoint.ts';
import { Heightmap } from '../../src/terrain/heightmap.ts';
import { buildTerrain, layoutFor, stitchWindow, tilesForLayout, validateLonLat } from '../../src/geospatial/terrainSpec.ts';

describe('stitching', () => {
  it('copies each sample from the right tile and pixel', () => {
    // Synthetic tiles whose value encodes the global pixel position.
    const cache = new Map<string, Float32Array>();
    const lookup = (_zoom: number, x: number, y: number): Float32Array => {
      const key = `${x}/${y}`;
      let t = cache.get(key);
      if (!t) {
        t = new Float32Array(256 * 256);
        for (let py = 0; py < 256; py++) for (let px = 0; px < 256; px++) t[py * 256 + px] = (x * 256 + px) * 1e-3 + (y * 256 + py);
        cache.set(key, t);
      }
      return t;
    };
    const spec = { zoom: 13, x0: 250, y0: 1020, count: 12, stride: 1 };
    const out = stitchWindow(spec, lookup);
    for (let j = 0; j < 12; j++) {
      for (let i = 0; i < 12; i++) {
        expect(out[j * 12 + i]).toBeCloseTo((250 + i) * 1e-3 + (1020 + j), 3);
      }
    }
    const strided = stitchWindow({ ...spec, stride: 3 }, lookup);
    expect(strided[1]).toBeCloseTo(253 * 1e-3 + 1020, 3);
  });

  it('throws when a tile is missing', () => {
    expect(() => stitchWindow({ zoom: 13, x0: 0, y0: 0, count: 4, stride: 1 }, () => undefined)).toThrow(/Missing tile/);
  });

  it('lays the near and far windows out in one world frame', () => {
    const layout = layoutFor(-121.6959, 45.3735);
    expect(Math.abs(layout.spotX)).toBeLessThan(layout.nearSpacing);
    expect(Math.abs(layout.spotZ)).toBeLessThan(layout.nearSpacing);
    const tiles = tilesForLayout(layout);
    expect(tiles.length).toBeGreaterThanOrEqual(9 + 4);
    expect(tiles.length).toBeLessThanOrEqual(16 + 9);
    // A flat world built from constant tiles: far grid must centre on the near grid.
    const flat = new Map([13, 10].map((z) => [z, new Float32Array(256 * 256).fill(z)]));
    const terrain = buildTerrain(layout, (zoom) => flat.get(zoom));
    const farCentre = terrain.far.originX + terrain.far.extent / 2;
    expect(Math.abs(farCentre)).toBeLessThan(terrain.far.spacing);
    expect(terrain.near.heightAt(0, 0)).toBe(13);
    expect(terrain.far.heightAt(0, 0)).toBe(10);
  });

  it('validates coordinates', () => {
    expect(validateLonLat(7, 46)).toBeNull();
    expect(validateLonLat(7, 89)).toMatch(/Latitude/);
    expect(validateLonLat(200, 10)).toMatch(/Longitude/);
    expect(validateLonLat(Number.NaN, 10)).toMatch(/numbers/);
  });
});

describe('start spot', () => {
  // A cone 1500 m tall with 40 degree upper flanks easing to 20 degrees lower down.
  function cone(): Heightmap {
    const size = 301;
    const spacing = 15;
    const h = new Float32Array(size * size);
    const c = (size - 1) / 2;
    for (let j = 0; j < size; j++) {
      for (let i = 0; i < size; i++) {
        const r = Math.hypot(i - c, j - c) * spacing;
        const upper = Math.min(r, 400) * Math.tan((40 * Math.PI) / 180);
        const lower = Math.max(0, r - 400) * Math.tan((20 * Math.PI) / 180);
        h[j * size + i] = Math.max(500, 2000 - upper - lower);
      }
    }
    return new Heightmap(size, spacing, h);
  }

  it('finds the summit, then a ridable start below it facing downhill', () => {
    const hm = cone();
    const summit = findSummit(hm, 30, -20, 300);
    expect(summit.height).toBeCloseTo(2000, 0);
    expect(Math.hypot(summit.x, summit.z)).toBeLessThan(1);
    const start = findStart(hm, summit);
    expect(start.slopeDeg).toBeLessThanOrEqual(MAX_START_SLOPE_DEG);
    expect(start.y).toBeLessThan(summit.height);
    // Facing away from the summit = downhill on a cone.
    const away = Math.atan2(start.z - summit.z, start.x - summit.x);
    const diff = Math.atan2(Math.sin(start.heading - away), Math.cos(start.heading - away));
    expect(Math.abs(diff)).toBeLessThan(0.15);
    expect(start.fallLine.drop).toBeGreaterThan(800);
  });

  it('traces a fall line that only goes down', () => {
    const hm = cone();
    const line = traceFallLine(hm, 600, 0);
    for (let k = 1; k < line.points.length; k++) {
      expect(line.points[k]!.y).toBeLessThanOrEqual(line.points[k - 1]!.y + 0.5);
    }
    expect(line.drop).toBeGreaterThan(300);
  });
});
