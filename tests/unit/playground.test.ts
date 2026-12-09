// The playable layer (agents 02 and 03): jump design by trajectory, the park's features against the
// ground the rider collides with, trails, the terrain shape, the groomed mask over several runs, and the
// bench course.

import { describe, expect, it } from 'vitest';
import { JUMP_SIZES, MAX_LANDING_DEG, MIN_TAKEOFF_DEG, checkTable, designTable, flyTable, tableFor, tableLength, type GroundAlong, type JumpSize } from '../../src/environment/jumpDesign.ts';
import { BOX, FEATURE_MESH_LIFT_M, featureDelta, featureMeshes, type SnowFeature } from '../../src/environment/snowFeatures.ts';
import { TRAIL_CLASSES, TRAIL_POINT_M, layTrail, trailsShape } from '../../src/environment/trails.ts';
import { SHAPE_STRIDE, applyShape, validateShape, type ShapeFrame, type TerrainShape } from '../../src/terrain/shape.ts';
import { GROOM_HALF_WIDTH_M, buildGroomMaskFor, sampleGroomMask } from '../../src/environment/groomed.ts';
import { BENCH, BENCH_MOUNTAIN, BENCH_SECTIONS, benchHeight, benchLineX, benchProfile, benchTile, isBenchLayout, isBenchTile } from '../../src/terrain/benchCourse.ts';
import { layTrailNetwork } from '../../src/environment/trailNetwork.ts';
import { benchTrailPlans, trailPlansFor } from '../../src/environment/trailPlans.ts';
import { Heightmap } from '../../src/terrain/heightmap.ts';
import { layoutFor } from '../../src/geospatial/terrainSpec.ts';
import { TILE_SIZE } from '../../src/geospatial/tileMath.ts';

const DEG = Math.PI / 180;

/** Ground along a jump's axis: `runDeg` down to `breakU`, then `landDeg` (heights in metres, u along the axis). */
function brokenSlope(runDeg: number, breakU: number, landDeg: number): GroundAlong {
  const a = Math.tan(runDeg * DEG);
  const b = Math.tan(landDeg * DEG);
  return (u) => (u <= breakU ? -a * u : -a * breakU - b * (u - breakU));
}

describe('jump design by trajectory', () => {
  const cases: ReadonlyArray<[JumpSize, (s: number) => GroundAlong]> = [
    ['small', () => brokenSlope(15, 0, 15)],
    ['medium', (s) => brokenSlope(15, s, 27)],
    ['large', (s) => brokenSlope(13, s, 34)],
  ];

  for (const [size, shift] of cases) {
    it(`designs an accepted ${size} table: every approach speed lands in the zone within ${MAX_LANDING_DEG} degrees`, () => {
      // As the park's site search does: try the jump a few metres further up or down the slope break.
      let check: ReturnType<typeof designTable> = null;
      let ground: GroundAlong = shift(0);
      for (let s = 0; s <= 60 && !check; s += 2) {
        ground = shift(s);
        check = designTable(ground, size);
      }
      expect(check, size).not.toBeNull();
      if (!check) return;
      const spec = JUMP_SIZES[size];
      expect(check.ok).toBe(true);
      expect(check.flights.map((f) => f.speed)).toEqual([...spec.speeds]);
      for (const f of check.flights) {
        expect(f.ok).toBe(true);
        expect(f.diffDeg).toBeLessThanOrEqual(MAX_LANDING_DEG);
        expect(f.takeoffDeg).toBeGreaterThanOrEqual(MIN_TAKEOFF_DEG);
        expect(f.landU).toBeGreaterThanOrEqual(f.zone[0]);
        expect(f.landU).toBeLessThanOrEqual(f.zone[1]);
      }
      // The middle speed's airtime is in the size's band; faster flies longer and further.
      const mid = check.flights[1];
      expect(mid?.airtime ?? 0).toBeGreaterThanOrEqual(spec.airtime[0]);
      expect(mid?.airtime ?? 0).toBeLessThanOrEqual(spec.airtime[1]);
      for (let k = 1; k < check.flights.length; k++) {
        expect(check.flights[k]?.airtime ?? 0).toBeGreaterThan(check.flights[k - 1]?.airtime ?? 0);
        expect(check.flights[k]?.landU ?? 0).toBeGreaterThan(check.flights[k - 1]?.landU ?? 0);
      }
      // Rechecking the chosen design gives the same answer, and its length is the sum of its parts.
      expect(checkTable(check.design, ground, size)).toEqual(check);
      expect(tableLength(check.design)).toBeCloseTo(check.design.rampM + check.design.deckM + check.design.landM, 6);
    });
  }

  it('rejects a big table on flat ground: the landing is flat, so it lands far steeper than the surface', () => {
    const flat: GroundAlong = () => 0;
    const d = tableFor(3, 28, 10, 16);
    const check = checkTable(d, flat, 'medium');
    expect(check.ok).toBe(false);
    expect(check.flights.some((f) => !f.ok)).toBe(true);
    expect(designTable(flat, 'large')).toBeNull();
  });

  it('a slow approach on a long deck comes down on the deck, short of the landing zone', () => {
    const f = flyTable(tableFor(1.5, 18, 25, 10), brokenSlope(15, 0, 15), 8);
    expect(f.landU).toBeLessThan(f.zone[0]);
    expect(f.ok).toBe(false);
  });
});

describe('park features against the ground the rider collides with', () => {
  const t = Math.tan(17 * DEG);
  const ground = { heightAt: (x: number, _z: number) => 2000 - x * t, contains: () => true };
  const table: SnowFeature = { kind: 'table', x: 20, z: 0, dirX: 1, dirZ: 0, len: 0, halfWidth: 6, height: 2, seed: 0, table: tableFor(2, 20, 8, 15) };
  const tableF: SnowFeature = { ...table, len: tableLength(table.table ?? tableFor(2, 20, 8, 15)) };
  const box: SnowFeature = { kind: 'box', x: -40, z: 0, dirX: 1, dirZ: 0, len: 9, halfWidth: BOX.halfWidth, height: BOX.heightM, seed: 0 };

  it('every drawn vertex of a table and a box sits on ground + featureDelta (what physics adds), plus the fixed draw lift', () => {
    const data = featureMeshes([tableF, box], ground, 1, () => 0);
    let worst = 0;
    for (let v = 0; v < data.positions.length / 3; v++) {
      const x = data.positions[v * 3] ?? 0;
      const y = data.positions[v * 3 + 1] ?? 0;
      const z = data.positions[v * 3 + 2] ?? 0;
      const phys = ground.heightAt(x, z) + featureDelta(tableF, x, z) + featureDelta(box, x, z);
      worst = Math.max(worst, Math.abs(y - FEATURE_MESH_LIFT_M - phys));
    }
    expect(data.positions.length).toBeGreaterThan(300);
    expect(worst).toBeLessThan(2e-3);
    expect(FEATURE_MESH_LIFT_M).toBeLessThan(0.05);
  });

  it('the box deck is flat at its height and the table deck at the table height', () => {
    expect(featureDelta(box, box.x + 1, 0)).toBeCloseTo(BOX.heightM, 6);
    const d = tableF.table ?? tableFor(2, 20, 8, 15);
    const deckMid = tableF.x - tableF.len / 2 + d.rampM + d.deckM / 2;
    expect(featureDelta(tableF, deckMid, 0)).toBeCloseTo(2, 3);
  });
});

/** A slope falling south at `deg` with a gentle roll, as a Heightmap of `size` samples. */
function slopeMap(deg: number, size = 401, sp = 10): Heightmap {
  const h = new Float32Array(size * size);
  const t = Math.tan(deg * DEG);
  const o = (-(size - 1) / 2) * sp;
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const x = o + i * sp;
      const z = o + j * sp;
      h[j * size + i] = 3000 - z * t + 8 * Math.sin(x / 140) * Math.cos(z / 190);
    }
  }
  return new Heightmap(size, sp, h);
}

describe('trails', () => {
  const ground = slopeMap(22);

  it('a green on a 22 degree slope traverses to hold its gradient band, in gentle turns', () => {
    const trail = layTrail(ground, 0, -1500, { name: 'g', cls: 'green' });
    expect(trail).not.toBeNull();
    if (!trail) return;
    const band = TRAIL_CLASSES.green;
    expect(trail.medianDeg).toBeGreaterThanOrEqual(band.minDeg);
    expect(trail.medianDeg).toBeLessThanOrEqual(band.maxDeg + 1);
    expect(trail.lengthM).toBeGreaterThan(800);
    // Points every TRAIL_POINT_M metres, and no kink sharper than a gentle turn between them.
    let worstTurn = 0;
    for (let k = 2; k < trail.points.length; k++) {
      const a = trail.points[k - 2];
      const b = trail.points[k - 1];
      const c = trail.points[k];
      if (!a || !b || !c) continue;
      expect(Math.hypot(c.x - b.x, c.z - b.z)).toBeCloseTo(TRAIL_POINT_M, 0);
      const h0 = Math.atan2(b.z - a.z, b.x - a.x);
      const h1 = Math.atan2(c.z - b.z, c.x - b.x);
      worstTurn = Math.max(worstTurn, Math.abs(Math.atan2(Math.sin(h1 - h0), Math.cos(h1 - h0))));
    }
    expect(worstTurn / DEG).toBeLessThan(12);
  });

  it('a black runs steeper than a green on the same slope, and both are deterministic', () => {
    const g = layTrail(ground, 0, -1500, { name: 'g', cls: 'green' });
    const b = layTrail(ground, 0, -1500, { name: 'b', cls: 'black' });
    const b2 = layTrail(ground, 0, -1500, { name: 'b', cls: 'black' });
    expect(b && g && b.medianDeg > g.medianDeg).toBe(true);
    expect(b2?.points).toEqual(b?.points);
  });

  it('the groomed surface is smooth along the run and within a few metres of the natural ground', () => {
    const trail = layTrail(ground, 0, -1500, { name: 'b', cls: 'blue' });
    if (!trail) throw new Error('no trail');
    let worstCut = 0;
    for (let k = 0; k < trail.points.length; k++) worstCut = Math.max(worstCut, Math.abs((trail.surface[k] ?? 0) - (trail.natural[k] ?? 0)));
    expect(worstCut).toBeLessThan(6);
    expect(trailsShape([trail]).lines.length).toBe(1);
    // Glades and natural lines leave the ground alone.
    const glade = layTrail(ground, 100, -1500, { name: 'gl', cls: 'blue', glade: true });
    expect(glade?.groomed).toBe(false);
    expect(trailsShape(glade ? [glade] : []).lines.length).toBe(0);
  });
});

describe('the terrain shape', () => {
  const pts = new Float32Array(80 * SHAPE_STRIDE);
  for (let k = 0; k < 80; k++) pts.set([3 + 0.2 * k, k * 4, 1000 - k * 4 * 0.25, 0.05, 1], k * SHAPE_STRIDE);
  const shape: TerrainShape = { lines: [{ pts, halfWidth: 10, blendM: 10 }] };
  const frame: ShapeFrame = { originPx: 1000, originPy: 1000, spacing: 3.1 };

  it('validates, and rejects a malformed shape', () => {
    expect(() => validateShape(shape)).not.toThrow();
    expect(() => validateShape({ lines: [{ pts: new Float32Array(7), halfWidth: 10, blendM: 10 }] })).toThrow();
    const bad = Float32Array.from(pts);
    bad[2] = Number.NaN;
    expect(() => validateShape({ lines: [{ pts: bad, halfWidth: 10, blendM: 10 }] })).toThrow();
  });

  it('is per pixel: the same pixel gets the same height in one block or in two (the bake, the window and the main thread agree)', () => {
    const W = 64;
    const H = 120;
    const base = (i: number, j: number): number => 990 - j * 0.7 + Math.sin(i * 0.3) * 2;
    const whole = new Float32Array(W * H);
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) whole[j * W + i] = base(i, j);
    applyShape(whole, 1000, 1000, W, H, frame, shape);
    // The same area as two blocks of 37 and 27 columns.
    for (const [gx0, cols] of [[1000, 37], [1037, 27]] as const) {
      const part = new Float32Array(cols * H);
      for (let j = 0; j < H; j++) for (let i = 0; i < cols; i++) part[j * cols + i] = base(gx0 - 1000 + i, j);
      applyShape(part, gx0, 1000, cols, H, frame, shape);
      for (let j = 0; j < H; j++) for (let i = 0; i < cols; i++) expect(part[j * cols + i]).toBe(whole[j * W + gx0 - 1000 + i]);
    }
    // It does change the ground on the line, and leaves it alone far off it.
    expect(whole[20 * W + 2]).not.toBe(base(2, 20));
    expect(whole[20 * W + 63]).toBe(Math.fround(base(63, 20)));
  });

  it('presses the line to its target height and cross slope', () => {
    const g = new Float32Array(16 * 16).fill(2000);
    applyShape(g, 1000, 1010, 16, 16, frame, shape);
    // Pixel (1001, 1012) is at x 3.1, z 37.2: on the line, which is at y 1000 - 37.2 * 0.25 there.
    expect(g[2 * 16 + 1] ?? 0).toBeCloseTo(1000 - 37.2 * 0.25 + 0.05 * (3.1 - (3 + 0.2 * 9.3)), 0);
  });
});

describe('the groomed mask over several runs', () => {
  it('marks each run to its own half width, with the shader unchanged', () => {
    const lineA = Array.from({ length: 60 }, (_, k) => ({ x: 0, z: k * 5 }));
    const lineB = Array.from({ length: 60 }, (_, k) => ({ x: 200, z: k * 5 }));
    const mask = buildGroomMaskFor([{ points: lineA, halfWidth: 9 }, { points: lineB, halfWidth: GROOM_HALF_WIDTH_M }]);
    expect(mask).not.toBeNull();
    if (!mask) return;
    const groomed = (x: number, z: number): boolean => (sampleGroomMask(mask, x, z)?.dist ?? 99) < GROOM_HALF_WIDTH_M;
    // 12 m off a 9 m run is powder; 12 m off a 17 m run is groomed. Both centres are groomed, between them is not.
    expect(groomed(0, 150)).toBe(true);
    expect(groomed(13, 150)).toBe(false);
    expect(groomed(200, 150)).toBe(true);
    expect(groomed(212, 150)).toBe(true);
    expect(groomed(100, 150)).toBe(false);
    expect(mask.width).toBeLessThanOrEqual(1024);
    expect(mask.height).toBeLessThanOrEqual(1024);
  });
});

describe('the bench course', () => {
  it('is a fixed, offline mountain: same tiles every time, and recognised by its layout', () => {
    const layout = layoutFor(BENCH.lon, BENCH.lat);
    const tx = Math.floor(layout.centerPx / TILE_SIZE);
    const ty = Math.floor(layout.centerPy / TILE_SIZE);
    expect(isBenchTile(13, tx, ty)).toBe(true);
    expect(isBenchTile(10, tx >> 3, ty >> 3)).toBe(true);
    expect(Array.from(benchTile(13, tx, ty))).toEqual(Array.from(benchTile(13, tx, ty)));
    expect(isBenchLayout(BENCH.lon, BENCH.lat)).toBe(true);
    expect(isBenchLayout(-122.95, 50.06)).toBe(false);
    expect(BENCH_MOUNTAIN.id).toBe(BENCH.id);
    expect(trailPlansFor(BENCH.id)).toEqual(benchTrailPlans());
  });

  it('runs each section at its slope, and the line sits in a gentle valley', () => {
    for (let k = 0; k + 1 < BENCH_SECTIONS.length; k++) {
      const s = BENCH_SECTIONS[k];
      const next = BENCH_SECTIONS[k + 1];
      if (!s || !next || next.from - s.from < 60) continue;
      const a = s.from + 30;
      const b = next.from - 30;
      const deg = Math.atan((benchProfile(a) - benchProfile(b)) / (b - a)) / DEG;
      expect(deg, s.name).toBeCloseTo(s.deg, 0);
    }
    for (const z of [100, 1000, 2500]) {
      const x = benchLineX(z);
      expect(benchHeight(x + 30, z)).toBeGreaterThan(benchHeight(x, z));
      expect(benchHeight(x - 30, z)).toBeGreaterThan(benchHeight(x, z));
    }
  });

  it('lays its course and the same accepted features every time', () => {
    const layout = layoutFor(BENCH.lon, BENCH.lat);
    const size = layout.near.count;
    const sp = layout.nearSpacing;
    const build = (): Heightmap => {
      const h = new Float32Array(size * size);
      for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) h[j * size + i] = benchHeight((layout.near.x0 + i - layout.centerPx) * sp, (layout.near.y0 + j - layout.centerPy) * sp);
      return new Heightmap(size, sp, h);
    };
    const frame: ShapeFrame = { originPx: layout.centerPx, originPy: layout.centerPy, spacing: sp };
    const a = layTrailNetwork(build(), layout.near.x0, layout.near.y0, frame, 0, 0, benchTrailPlans(), true);
    const b = layTrailNetwork(build(), layout.near.x0, layout.near.y0, frame, 0, 0, benchTrailPlans(), true);
    expect(a.park.missing).toEqual([]);
    expect(a.park.jumps.map((j) => j.size).sort()).toEqual(['large', 'medium', 'small', 'small']);
    expect(a.park.boxes.length).toBe(1);
    for (const j of a.park.jumps) expect(j.check.ok, j.name).toBe(true);
    expect(b.park.features).toEqual(a.park.features);
    expect(b.trails.map((t) => t.points)).toEqual(a.trails.map((t) => t.points));
  });
});
