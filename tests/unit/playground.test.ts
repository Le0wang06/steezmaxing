// The playable layer (agents 02 and 03): jump design by trajectory, the park's features against the
// ground the rider collides with, trails, the terrain shape, the groomed mask over several runs, and the
// bench course.

import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import {
  AIRTIME_BAND,
  DESIGN_AIRTIME,
  JUMP_SIZES,
  MAX_IMPACT_MPS,
  MIN_TAKEOFF_DEG,
  checkTable,
  designTable,
  flyTable,
  tableFor,
  tableLength,
  type GroundAlong,
  type JumpSize,
} from '../../src/environment/jumpDesign.ts';
import { PARK, clearOf, layParkOn, type ParkRun } from '../../src/environment/park.ts';
import { tableProfile } from '../../src/environment/snowFeatures.ts';
import { BOX, FEATURE_MESH_LIFT_M, NO_PAINT, featureDelta, featureMeshes, type SnowFeature } from '../../src/environment/snowFeatures.ts';
import { yawAlong } from '../../src/environment/trailProps.ts';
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

/** Ground along a jump's axis falling `deg` everywhere. */
function evenSlope(deg: number): GroundAlong {
  const t = Math.tan(deg * DEG);
  return (u) => 2000 - t * u;
}

const KMH = 3.6;

describe('jump design by trajectory', () => {
  // The slope each size is designed on here, and the design speed's airtime it should give (s, from the
  // jump table in docs/BENCH_COURSE.md): a regression guard on the flight model and the landing curves.
  const cases: ReadonlyArray<[JumpSize, number, number]> = [
    ['small', 22, 2.49],
    ['medium', 18, 2.51],
    ['large', 18, 2.51],
  ];

  for (const [size, deg, airtime] of cases) {
    it(`designs an accepted ${size} table on ${deg} degrees: 2.2 to 2.8 s of air, soft landings, at 50 to 65 km/h`, () => {
      const ground = evenSlope(deg);
      const check = designTable(ground, size);
      expect(check, size).not.toBeNull();
      if (!check) return;
      const spec = JUMP_SIZES[size];
      expect(check.ok).toBe(true);
      expect(check.flights.map((f) => f.speed)).toEqual([...spec.speeds]);
      // The director's targets: lips 1.6 to 2.4 m, test speeds 50 to 65 km/h, every flight 2.2 to 2.8 s, impact <= 7 m/s.
      expect(check.design.heightM).toBeGreaterThanOrEqual(1.6);
      expect(check.design.heightM).toBeLessThanOrEqual(2.4);
      for (const f of check.flights) {
        expect(f.speed * KMH).toBeGreaterThanOrEqual(50 - 1e-9);
        expect(f.speed * KMH).toBeLessThanOrEqual(65 + 1e-9);
        expect(f.ok).toBe(true);
        expect(f.airtime).toBeGreaterThanOrEqual(AIRTIME_BAND[0]);
        expect(f.airtime).toBeLessThanOrEqual(AIRTIME_BAND[1]);
        expect(f.impact).toBeLessThanOrEqual(MAX_IMPACT_MPS);
        expect(f.takeoffDeg).toBeGreaterThanOrEqual(MIN_TAKEOFF_DEG);
        expect(f.landU).toBeGreaterThanOrEqual(f.zone[0]);
        expect(f.landU).toBeLessThanOrEqual(f.zone[1]);
      }
      const mid = check.flights[1];
      expect(mid?.airtime ?? 0).toBeGreaterThanOrEqual(DESIGN_AIRTIME[0]);
      expect(mid?.airtime ?? 0).toBeLessThanOrEqual(DESIGN_AIRTIME[1]);
      expect(mid?.airtime ?? 0).toBeCloseTo(airtime, 1);
      // Faster flies longer and further.
      for (let k = 1; k < check.flights.length; k++) {
        expect(check.flights[k]?.airtime ?? 0).toBeGreaterThan(check.flights[k - 1]?.airtime ?? 0);
        expect(check.flights[k]?.landU ?? 0).toBeGreaterThan(check.flights[k - 1]?.landU ?? 0);
      }
      // The soft window covers the test speeds with room either side, and the sweet spot is where the design speed lands.
      expect(check.window[0]).toBeLessThan(spec.speeds[0]);
      expect(check.window[1]).toBeGreaterThanOrEqual(spec.speeds[2]);
      expect(check.design.sweetM).toBeCloseTo(mid?.landU ?? 0, 6);
      // Rechecking the chosen design gives the same answer, and its length is the sum of its parts.
      const { window: _w, ...plain } = check;
      expect(checkTable(check.design, ground, size)).toEqual({ ...plain, design: check.design });
      expect(tableLength(check.design)).toBeCloseTo(check.design.rampM + check.design.deckM + check.design.landM, 6);
    });
  }

  it('the landing is soft across the whole window, not just at the three test speeds', () => {
    const ground = evenSlope(18);
    const check = designTable(ground, 'medium');
    expect(check).not.toBeNull();
    if (!check) return;
    for (let v = check.window[0]; v <= check.window[1] + 1e-9; v += 0.25) {
      const f = flyTable(check.design, ground, v);
      expect(f.impact, `${(v * KMH).toFixed(1)} km/h`).toBeLessThanOrEqual(MAX_IMPACT_MPS);
    }
  });

  it('on mellow ground a table stands on a raised run-in that keeps falling, joined smoothly to its ramp', () => {
    const ground = evenSlope(16);
    const check = designTable(ground, 'small');
    expect(check).not.toBeNull();
    if (!check) return;
    const d = check.design;
    expect(d.inrunM ?? 0).toBeGreaterThan(0);
    const lw = d.inrunLenM ?? 0;
    // The surface never climbs on the run-in, and the profile has no step where the arc starts.
    for (let u = 0; u < lw; u += 0.5) expect(ground(u + 0.5) + tableProfile(d, u + 0.5)).toBeLessThan(ground(u) + tableProfile(d, u));
    expect(Math.abs(tableProfile(d, lw + 1e-6) - tableProfile(d, lw - 1e-6))).toBeLessThan(1e-3);
    expect(tableProfile(d, d.rampM)).toBeCloseTo((d.inrunM ?? 0) + d.heightM, 3);
  });

  it('rejects any table on flat ground: there is no slope for a landing to fall with', () => {
    const flat: GroundAlong = () => 0;
    const check = checkTable(tableFor(3, 28, 10, 16), flat, 'medium');
    expect(check.ok).toBe(false);
    expect(check.flights.some((f) => !f.ok)).toBe(true);
    for (const size of ['small', 'medium', 'large'] as const) expect(designTable(flat, size)).toBeNull();
  });

  it('a slow approach on a long deck comes down on the deck, short of the landing zone', () => {
    const f = flyTable(tableFor(1.5, 18, 25, 10), evenSlope(15), 8);
    expect(f.landU).toBeLessThan(f.zone[0]);
    expect(f.ok).toBe(false);
  });
});

describe('jump lines', { timeout: 60_000 }, () => {
  /** A straight run down a slope of `deg`, points every 4 m. */
  const straightRun = (deg: number, x = 0): { ground: { heightAt(x: number, z: number): number }; run: ParkRun } => {
    const t = Math.tan(deg * DEG);
    return {
      ground: { heightAt: (_x: number, z: number) => 3000 - z * t },
      run: { name: 'test run', park: true, points: Array.from({ length: 800 }, (_, i) => ({ x, z: i * 4 })) },
    };
  };

  it('puts the first lip within 150 m and the next ones 150 to 250 m apart, the park run going small, medium, large', () => {
    const { ground, run } = straightRun(18);
    const park = layParkOn(ground, [run], 4);
    const lips = park.jumps.map((j) => j.lipM);
    expect(lips[0] ?? Infinity).toBeLessThanOrEqual(PARK.firstLipM);
    expect(lips.length).toBeGreaterThanOrEqual(10);
    for (let k = 1; k < lips.length; k++) {
      expect((lips[k] ?? 0) - (lips[k - 1] ?? 0)).toBeGreaterThanOrEqual(PARK.spacingM[0]);
      expect((lips[k] ?? 0) - (lips[k - 1] ?? 0)).toBeLessThanOrEqual(PARK.spacingM[1]);
    }
    expect(park.jumps.slice(0, 3).map((j) => j.size)).toEqual(['small', 'medium', 'large']);
    expect(park.missing).toEqual([]);
    for (const j of park.jumps) expect(j.check.ok, `${j.name} at ${j.lipM.toFixed(0)}`).toBe(true);
    // The box sits after the first jump, before the second.
    expect(park.boxes.length).toBe(1);
  });

  it('runs that share a line never stack features on each other', () => {
    const { ground, run } = straightRun(18);
    const twin: ParkRun = { ...run, name: 'twin', park: false };
    const near: ParkRun = { ...straightRun(18, 12).run, name: 'beside', park: false };
    const park = layParkOn(ground, [run, twin, near], 4);
    for (let a = 0; a < park.features.length; a++) {
      for (let b = a + 1; b < park.features.length; b++) {
        const fa = park.features[a];
        const fb = park.features[b];
        if (fa && fb) expect(clearOf(fa, fb), `${a} vs ${b}`).toBe(true);
      }
    }
  });

  it('leaves out glades and natural lines, and skips a flat stretch but carries on below it', () => {
    const flatTo = 600;
    const t = Math.tan(18 * DEG);
    const ground = { heightAt: (_x: number, z: number) => 3000 - Math.max(0, z - flatTo) * t - Math.min(z, flatTo) * 0.05 };
    const points = Array.from({ length: 600 }, (_, i) => ({ x: 0, z: i * 4 }));
    const park = layParkOn(ground, [{ name: 'flat top', park: true, points }, { name: 'glade', park: false, glade: true, points: points.map((p) => ({ x: p.x + 80, z: p.z })) }], 4);
    expect(park.jumps.length).toBeGreaterThan(0);
    expect(park.jumps.every((j) => j.run === 'flat top')).toBe(true);
    expect(park.jumps[0]?.atM ?? 0).toBeGreaterThan(flatTo - 60);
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

  it('carries the paint distances: lip, knuckle and sweet spot along the table, across from its centre, none on the box', () => {
    const data = featureMeshes([tableF, box], ground, 1, () => 0);
    const n = data.positions.length / 3;
    expect(data.park.length).toBe(n * 4);
    const d = tableF.table ?? tableFor(2, 20, 8, 15);
    const start = tableF.x - tableF.len / 2;
    const lipX = start + d.rampM;
    const knuckleX = lipX + d.deckM;
    let onTable = 0;
    let onBox = 0;
    let worst = 0;
    for (let v = 0; v < n; v++) {
      const x = data.positions[v * 3] ?? 0;
      const z = data.positions[v * 3 + 2] ?? 0;
      const fromLip = data.park[v * 4] ?? 0;
      if (fromLip >= NO_PAINT / 2) {
        onBox++;
        expect(x).toBeLessThan(0);
        continue;
      }
      onTable++;
      // The table runs along +x, so the distances are plain differences of x (and z across).
      worst = Math.max(worst, Math.abs(fromLip - (x - lipX)), Math.abs((data.park[v * 4 + 1] ?? 0) - (x - knuckleX)), Math.abs((data.park[v * 4 + 3] ?? 0) - z));
      expect(data.park[v * 4 + 2] ?? 0).toBeLessThan(data.park[v * 4 + 1] ?? 0);
    }
    expect(onTable).toBeGreaterThan(100);
    expect(onBox).toBeGreaterThan(0);
    expect(worst).toBeLessThan(1e-3);
    // A row lies exactly on the lip, so the lip line has an edge in the mesh, not only in the shader.
    let nearest = Infinity;
    for (let v = 0; v < n; v++) {
      const u = data.park[v * 4] ?? NO_PAINT;
      if (u < NO_PAINT / 2) nearest = Math.min(nearest, Math.abs(u));
    }
    expect(nearest).toBeLessThan(1e-3);
  });

  it('turns a banner to face along the run (local +z onto the run direction) for any heading', () => {
    for (const deg of [0, 30, 90, 135, 180, 225, 300]) {
      const dx = Math.sin(deg * DEG);
      const dz = Math.cos(deg * DEG);
      // The rotation instanced() (resortProps.ts) gives an instance: -yaw about up.
      const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -yawAlong(dx, dz));
      const front = new Vector3(0, 0, 1).applyQuaternion(q);
      expect(front.x).toBeCloseTo(dx, 9);
      expect(front.z).toBeCloseTo(dz, 9);
    }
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
    expect(trailPlansFor(BENCH.id)).toEqual({ plans: benchTrailPlans(), source: 'bench' });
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
