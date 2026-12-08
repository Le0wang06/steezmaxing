import { describe, expect, it } from 'vitest';
import { SURFACE_TYPES, type TerrainProvider } from '../../src/core/interfaces.ts';
import { mulberry32 } from '../../src/core/rng.ts';
import { Heightmap } from '../../src/terrain/heightmap.ts';
import { ROCK_NORMAL_Y, ROCK_SLOPE_DEG } from '../../src/terrain/surface.ts';
import { HeightmapTerrain, TERRAIN_EDGE_MARGIN_M } from '../../src/terrain/terrainProvider.ts';

/** Rough terrain with gentle and very steep parts: any mismatch with Heightmap shows. */
function roughMap(size: number, spacing: number, seed: number): Heightmap {
  const rand = mulberry32(seed);
  const h = new Float32Array(size * size);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) h[j * size + i] = 2000 + 60 * Math.sin(i * 0.5) * Math.cos(j * 0.3) + i * 9 + 20 * rand();
  }
  return new Heightmap(size, spacing, h);
}

/** A plane rising `rise` metres per metre east. */
function plane(rise: number, size = 33, spacing = 10): Heightmap {
  const h = new Float32Array(size * size);
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) h[j * size + i] = 1000 + i * spacing * rise;
  return new Heightmap(size, spacing, h);
}

describe('HeightmapTerrain', () => {
  const hm = roughMap(65, 13.4, 3);
  const t: TerrainProvider = new HeightmapTerrain(hm);

  it('reads heights and normals exactly as the heightmap does inside the grid', () => {
    const rand = mulberry32(11);
    const a = { x: 0, y: 0, z: 0 };
    const b = { x: 0, y: 0, z: 0 };
    for (let k = 0; k < 2000; k++) {
      const x = hm.originX + rand() * hm.extent;
      const z = hm.originZ + rand() * hm.extent;
      expect(t.getHeight(x, z)).toBe(hm.heightAt(x, z));
      const out = t.getNormal(x, z, a);
      expect(out).toBe(a);
      hm.normalAt(x, z, b);
      expect(a.x).toBe(b.x);
      expect(a.y).toBe(b.y);
      expect(a.z).toBe(b.z);
      expect(Math.hypot(a.x, a.y, a.z)).toBeCloseTo(1, 9);
      expect(t.getSlope(x, z)).toBeCloseTo((Math.acos(b.y) * 180) / Math.PI, 9);
    }
  });

  it('reports slope in degrees from horizontal', () => {
    expect(new HeightmapTerrain(plane(0)).getSlope(0, 0)).toBeCloseTo(0, 9);
    expect(new HeightmapTerrain(plane(1)).getSlope(0, 0)).toBeCloseTo(45, 6);
    expect(new HeightmapTerrain(plane(Math.tan((30 * Math.PI) / 180))).getSlope(3, -7)).toBeCloseTo(30, 3);
  });

  it('marks rock past the threshold the terrain shader draws rock at, packed snow below it', () => {
    expect(ROCK_SLOPE_DEG).toBeCloseTo(45.57, 2);
    const justUnder = Math.tan(((ROCK_SLOPE_DEG - 0.2) * Math.PI) / 180);
    const justOver = Math.tan(((ROCK_SLOPE_DEG + 0.2) * Math.PI) / 180);
    expect(new HeightmapTerrain(plane(justUnder)).getSurfaceType(0, 0)).toBe('packed');
    expect(new HeightmapTerrain(plane(justOver)).getSurfaceType(0, 0)).toBe('rock');
    // On rough ground, rock exactly where the normal's vertical part is under the shared threshold.
    const rand = mulberry32(5);
    const n = { x: 0, y: 0, z: 0 };
    let rock = 0;
    for (let k = 0; k < 2000; k++) {
      const x = hm.originX + rand() * hm.extent;
      const z = hm.originZ + rand() * hm.extent;
      const s = t.getSurfaceType(x, z);
      expect(SURFACE_TYPES).toContain(s);
      expect(s).toBe(hm.normalAt(x, z, n).y < ROCK_NORMAL_Y ? 'rock' : 'packed');
      if (s === 'rock') rock++;
    }
    expect(rock).toBeGreaterThan(50);
    expect(rock).toBeLessThan(1950);
  });

  it('lets a caller mark the race corridor groomed, over rock too, and clear it again', () => {
    const steep = new HeightmapTerrain(plane(3));
    expect(steep.getSurfaceType(0, 0)).toBe('rock');
    const calls: Array<[number, number]> = [];
    steep.setGroomed((x, z) => {
      calls.push([x, z]);
      return Math.abs(x) < 20;
    });
    expect(steep.getSurfaceType(5, 1)).toBe('groomed');
    expect(steep.getSurfaceType(50, 1)).toBe('rock');
    expect(calls).toEqual([
      [5, 1],
      [50, 1],
    ]);
    steep.setGroomed(null);
    expect(steep.getSurfaceType(5, 1)).toBe('rock');
    const gentle = new HeightmapTerrain(plane(0.2), { groomed: () => true });
    expect(gentle.getSurfaceType(0, 0)).toBe('groomed');
  });

  it('keeps a margin from the loaded edge in inBounds', () => {
    const p = plane(0.1, 33, 10); // 320 m square centred on the origin
    const half = p.extent / 2;
    const def = new HeightmapTerrain(p);
    expect(def.margin).toBe(TERRAIN_EDGE_MARGIN_M);
    expect(def.inBounds(0, 0)).toBe(true);
    expect(def.inBounds(half - TERRAIN_EDGE_MARGIN_M + 1, 0)).toBe(false);
    expect(def.inBounds(half - TERRAIN_EDGE_MARGIN_M - 1, 0)).toBe(true);
    expect(def.inBounds(0, -half - 1)).toBe(false);
    const wide = new HeightmapTerrain(p, { margin: 0 });
    expect(wide.inBounds(half, half)).toBe(true);
    expect(() => new HeightmapTerrain(p, { margin: -1 })).toThrow();
  });

  it('returns the nearest edge value outside the loaded grid', () => {
    const p = plane(0.5, 33, 10);
    const t2 = new HeightmapTerrain(p);
    const half = p.extent / 2;
    expect(t2.getHeight(half + 500, 3)).toBe(p.heightAt(half, 3));
    expect(t2.getHeight(-half - 500, 3)).toBe(p.heightAt(-half, 3));
    // The normal of the nearest edge point, not a flat reading from two clamped samples.
    expect(t2.getSlope(half + 500, 3)).toBeCloseTo(t2.getSlope(half, 3), 9);
    expect(t2.getSlope(half + 500, 3)).toBeGreaterThan(10);
    const n = t2.getNormal(half + 500, half + 500, { x: 0, y: 0, z: 0 });
    expect(n.y).toBeLessThan(0.99);
  });

  it('swaps to another window of the same terrain without a step at the rider', () => {
    // Two overlapping windows cut from one big grid, as the streamer stitches them.
    const size = 97;
    const big = roughMap(size, 13.4, 9);
    const cut = (i0: number, j0: number, n: number): Heightmap => {
      const h = new Float32Array(n * n);
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) h[j * n + i] = big.heights[(j0 + j) * size + i0 + i]!;
      return new Heightmap(n, big.spacing, h, big.vertexX(i0), big.vertexZ(j0));
    };
    const a = cut(0, 0, 65);
    const b = cut(32, 16, 65);
    const terrain = new HeightmapTerrain(a);
    const rand = mulberry32(2);
    let worst = 0;
    const before: number[] = [];
    const pts: Array<[number, number]> = [];
    for (let k = 0; k < 500; k++) {
      // Points inside the overlap of both windows.
      const x = b.originX + rand() * (a.originX + a.extent - b.originX);
      const z = b.originZ + rand() * (a.originZ + a.extent - b.originZ);
      pts.push([x, z]);
      before.push(terrain.getHeight(x, z));
    }
    terrain.setHeightmap(b);
    expect(terrain.heightmap).toBe(b);
    pts.forEach(([x, z], k) => (worst = Math.max(worst, Math.abs(terrain.getHeight(x, z) - before[k]!))));
    // Same triangles; only the float rounding of the two windows' origins differs.
    expect(worst).toBeLessThan(1e-9);
    expect(() => terrain.setHeightmap(plane(0, 9, 5))).toThrow(/spacing/);
  });
});
