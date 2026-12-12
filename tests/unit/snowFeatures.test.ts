import { describe, expect, it } from 'vitest';
import {
  FEATURE,
  FEATURE_KINDS,
  FeatureField,
  STARTER_KICKERS,
  TERRAIN_FEATURES,
  clearOfCorridors,
  compactFeatureMeshes,
  fallLineFrom,
  featureDelta,
  featureMeshes,
  nearAnyFeature,
  overlapsAny,
  packFeatures,
  placeFeatures,
  placeStarterFeatures,
  starterFlightClear,
  profileAlong,
  unpackFeatures,
  type SnowFeature,
  type StarterGround,
} from '../../src/environment/snowFeatures.ts';
import { KickerSet } from '../../src/environment/kickers.ts';
import { placeRocks, rockInstances, ROCK, ROCK_SPLIT, ROCK_STRIDE } from '../../src/environment/rockPlacement.ts';

/** Ground falling towards +x at `deg` degrees, with a gentle roll so placement has something to read. */
function slope(deg: number, roll = 0): StarterGround {
  const t = Math.tan((deg * Math.PI) / 180);
  return {
    heightAt: (x, z) => 2500 - x * t + roll * Math.sin(x / 70) * Math.cos(z / 110),
    contains: (x, z, margin) => Math.abs(x) < 4000 - margin && Math.abs(z) < 4000 - margin,
  };
}

function feature(kind: SnowFeature['kind'], over: Partial<SnowFeature> = {}): SnowFeature {
  return { kind, x: 0, z: 0, dirX: 1, dirZ: 0, len: 20, halfWidth: 8, height: 1.5, seed: 0.3, ...over };
}

describe('snow feature shapes', () => {
  it('only ever adds snow, and nothing outside the footprint', () => {
    for (const kind of FEATURE_KINDS) {
      const f = feature(kind, { dirX: Math.SQRT1_2, dirZ: Math.SQRT1_2, len: kind === 'moguls' ? 30 : 20 });
      let peak = 0;
      for (let z = -25; z <= 25; z += 0.5) {
        for (let x = -25; x <= 25; x += 0.5) {
          const d = featureDelta(f, x, z);
          expect(d, `${kind} at ${x},${z}`).toBeGreaterThanOrEqual(0);
          peak = Math.max(peak, d);
          // Outside the bounding circle there is nothing.
          if (Math.hypot(x, z) > Math.hypot(f.len / 2, f.halfWidth) + 0.01) expect(d).toBe(0);
        }
      }
      expect(peak, kind).toBeGreaterThan(0.5 * f.height);
      // Moguls vary about their height (0.78 to 1.22 of it); every other kind peaks at it.
      expect(peak, kind).toBeLessThanOrEqual(f.height * (kind === 'moguls' ? 1.22 : 1) + 1e-4);
    }
  });

  it('a kicker ramps up to a lip at 62 % of its length, then drops off a short face', () => {
    const f = feature('kicker', { len: 16, height: 1.3, halfWidth: 5 });
    const at = (u: number): number => featureDelta(f, u - f.len / 2, 0);
    const lip = FEATURE.kickerLipAt * f.len;
    expect(at(lip - 0.01)).toBeCloseTo(f.height, 1);
    // The ramp rises the whole way to the lip and gets steeper (constant curvature).
    let last = 0;
    let lastRise = 0;
    for (let u = 0.5; u < lip; u += 0.5) {
      const h = at(u);
      expect(h).toBeGreaterThan(last);
      expect(h - last).toBeGreaterThanOrEqual(lastRise - 1e-6);
      lastRise = h - last;
      last = h;
    }
    // Past the face it is lower by kickerDrop of the height, and it is back to 0 at the end.
    expect(at(lip + FEATURE.kickerFaceM + 0.05)).toBeLessThan(f.height * (1 - FEATURE.kickerDrop) + 0.05);
    expect(at(f.len - 0.01)).toBeLessThan(0.01);
    // The lip is straight across the full-height share of the width.
    const across = (v: number): number => featureDelta(f, lip - 0.01 - f.len / 2, v);
    expect(across(f.halfWidth * FEATURE.topShare.kicker * 0.95)).toBeCloseTo(across(0), 3);
  });

  it('roller, lip and cornice profiles are 0 at both ends and positive inside', () => {
    for (const kind of ['roller', 'lip', 'cornice', 'kicker'] as const) {
      expect(profileAlong(kind, 0, 20, 1)).toBe(0);
      expect(profileAlong(kind, 20, 20, 1)).toBe(0);
      expect(profileAlong(kind, 7, 20, 1)).toBeGreaterThan(0);
    }
  });
});

describe('packing and the feature field', () => {
  const list: SnowFeature[] = [
    feature('roller', { x: 100, z: -40, seed: 0.125 }),
    feature('lip', { x: -300.5, z: 77.25, dirX: 0.6, dirZ: -0.8, height: 0.75 }),
    feature('kicker', { x: 5000, z: 5000, len: 9.5, halfWidth: 6.5, height: 2 }),
  ];

  it('round-trips through a packed array', () => {
    const back = unpackFeatures(packFeatures(list));
    expect(back).toHaveLength(list.length);
    back.forEach((f, k) => {
      const o = list[k] as SnowFeature;
      expect(f.kind).toBe(o.kind);
      for (const key of ['x', 'z', 'dirX', 'dirZ', 'len', 'halfWidth', 'height', 'seed'] as const) expect(f[key]).toBeCloseTo(o[key], 4);
    });
  });

  it('sums deltas, tilts normals and forgets a removed tile', () => {
    const field = new FeatureField();
    field.setTile(1, list.slice(0, 2));
    field.setTile(2, list.slice(2));
    expect(field.count).toBe(3);
    const r = list[0] as SnowFeature;
    expect(field.deltaAt(r.x, r.z)).toBeCloseTo(featureDelta(r, r.x, r.z), 6);
    expect(field.covers(r.x, r.z)).toBe(true);
    expect(field.covers(r.x + 200, r.z)).toBe(false);
    // On the roller's uphill side the surface faces uphill (-x here): the normal tilts towards -x.
    const n = { x: 0, y: 1, z: 0 };
    field.tiltNormal(r.x - r.len / 4, r.z, n);
    expect(n.x).toBeLessThan(-0.05);
    expect(Math.hypot(n.x, n.y, n.z)).toBeCloseTo(1, 6);
    const v = field.version;
    field.removeTile(1);
    expect(field.count).toBe(1);
    expect(field.version).toBeGreaterThan(v);
    expect(field.deltaAt(r.x, r.z)).toBe(0);
    field.clear();
    expect(field.count).toBe(0);
  });

  it('every kicker set rides the terrain features; a kicker mesh set does not', () => {
    const r = list[0] as SnowFeature;
    TERRAIN_FEATURES.setTile(99, [r]);
    try {
      expect(new KickerSet([]).deltaAt(r.x, r.z)).toBeCloseTo(featureDelta(r, r.x, r.z), 6);
      expect(new KickerSet([], null).deltaAt(r.x, r.z)).toBe(0);
    } finally {
      TERRAIN_FEATURES.removeTile(99);
    }
  });

  it('finds what lies near a feature, and overlaps by bounding circles', () => {
    const k = list[2] as SnowFeature;
    expect(nearAnyFeature(list, k.x, k.z, 0)).toBe(true);
    expect(nearAnyFeature(list, k.x, k.z + k.halfWidth + 3, 2)).toBe(false);
    expect(nearAnyFeature(list, k.x, k.z + k.halfWidth + 3, 4)).toBe(true);
    expect(overlapsAny(feature('roller', { x: k.x + 5, z: k.z }), [k], 6)).toBe(true);
    expect(overlapsAny(feature('roller', { x: k.x + 200, z: k.z }), [k], 6)).toBe(false);
  });
});

describe('placing features on a tile', () => {
  const ground = slope(30, 25);
  const box = { x0: -1700, z0: -1700, size: 3390 };
  const open = { cover: () => 0, corridors: [] };

  it('is deterministic, stays inside the tile and keeps its gaps', () => {
    const a = placeFeatures(ground, box, 1234, open);
    const b = placeFeatures(ground, box, 1234, open);
    expect(a.length).toBeGreaterThan(20);
    expect(a.length).toBeLessThanOrEqual(FEATURE.maxPerTile);
    expect(packFeatures(b)).toEqual(packFeatures(a));
    expect(packFeatures(placeFeatures(ground, box, 99, open))).not.toEqual(packFeatures(a));
    for (const f of a) {
      const r = Math.hypot(f.len / 2, f.halfWidth);
      expect(f.x - r).toBeGreaterThanOrEqual(box.x0);
      expect(f.z - r).toBeGreaterThanOrEqual(box.z0);
      expect(f.x + r).toBeLessThanOrEqual(box.x0 + box.size);
      expect(f.z + r).toBeLessThanOrEqual(box.z0 + box.size);
      // Built kickers only come from the starter line.
      expect(f.kind).not.toBe('kicker');
    }
    for (let i = 0; i < a.length; i++) {
      for (let j = i + 1; j < a.length; j++) expect(overlapsAny(a[i] as SnowFeature, [a[j] as SnowFeature], 0)).toBe(false);
    }
  });

  it('keeps out of dense forest and clear of race corridors', () => {
    expect(placeFeatures(ground, box, 1234, { cover: () => 1, corridors: [] })).toHaveLength(0);
    const corridor = { points: [{ x: -1700, z: 0 }, { x: 1700, z: 0 }], halfWidth: 20 };
    const placed = placeFeatures(ground, box, 1234, { cover: () => 0, corridors: [corridor] });
    expect(placed.length).toBeGreaterThan(0);
    for (const f of placed) expect(clearOfCorridors(f, [corridor])).toBe(true);
    expect(placed.some((f) => Math.abs(f.z) < 60)).toBe(false);
  });
});

describe('feature meshes', () => {
  it('stand on the ground and are never below it, with one group per cell', () => {
    const ground = slope(20);
    const list = [feature('kicker', { x: 0, len: 15, halfWidth: 5.5, height: 1.3 }), feature('roller', { x: 60 })];
    const data = featureMeshes(list, ground, 2, (f) => (f.kind === 'kicker' ? 0 : 1));
    expect(data.vOffsets[2]).toBe(data.positions.length / 3);
    expect(data.iOffsets[2]).toBe(data.index.length);
    for (let v = 0; v < data.positions.length / 3; v++) {
      const x = data.positions[v * 3] ?? 0;
      const y = data.positions[v * 3 + 1] ?? 0;
      const z = data.positions[v * 3 + 2] ?? 0;
      expect(y).toBeGreaterThanOrEqual(ground.heightAt(x, z) - 1e-3);
    }
    for (const i of data.index) expect(i).toBeLessThan(data.positions.length / 3);
    // The kicker's lip carries the dye line; the roller has none.
    const kickerMarks = data.marks.subarray(data.vOffsets[0] ?? 0, data.vOffsets[1] ?? 0);
    const rollerMarks = data.marks.subarray(data.vOffsets[1] ?? 0, data.vOffsets[2] ?? 0);
    expect(kickerMarks.some((m) => m > 0)).toBe(true);
    expect(rollerMarks.every((m) => m === 0)).toBe(true);
    // Dropping a group keeps the other intact.
    const only = compactFeatureMeshes(data, Int32Array.from([-1, 0]));
    expect(only.positions.length).toBe(data.positions.length - (data.vOffsets[1] ?? 0) * 3);
    for (const i of only.index) expect(i).toBeLessThan(only.positions.length / 3);
  });
});

describe('the free-ride starter line', () => {
  const ground = slope(24, 6);
  const noTrees = { treeAt: () => false };

  it('checks the flight beyond the lip, including the fast run-out', () => {
    const f = feature('kicker', { len: 7 / FEATURE.kickerLipAt, height: 1.3 });
    expect(starterFlightClear(ground, noTrees, f)).toBe(true);
    expect(starterFlightClear(ground, { treeAt: (x) => x > 45 }, f)).toBe(false);
    expect(starterFlightClear({ ...ground, contains: x => x < 30 }, noTrees, f)).toBe(false);
    const wall = { ...ground, heightAt: (x: number, z: number) => ground.heightAt(x, z) + Math.max(0, x - 10) };
    expect(starterFlightClear(wall, noTrees, f)).toBe(false);
  });

  it('follows the fall line', () => {
    const line = fallLineFrom(ground, -1000, 0, 0.3, 600);
    expect(line.length).toBeGreaterThan(100);
    const last = line[line.length - 1];
    expect(last?.s).toBeGreaterThanOrEqual(595);
    // Starting off the fall line by 0.3 rad, the line swings down the slope (towards +x) and stays near z=0.
    expect(Math.abs(last?.dirZ ?? 1)).toBeLessThan(0.2);
    expect(last?.dirX).toBeGreaterThan(0.95);
    expect(Math.abs(last?.z ?? 999)).toBeLessThan(150);
  });

  it('puts kickers of every size, a roller and a lip within the first 600 m, deterministically', () => {
    const a = placeStarterFeatures(ground, noTrees, -1000, 0, 0);
    const b = placeStarterFeatures(ground, noTrees, -1000, 0, 0);
    expect(packFeatures(b)).toEqual(packFeatures(a));
    const heights = new Set(a.filter((f) => f.kind === 'kicker').map((f) => f.height));
    for (const k of STARTER_KICKERS) expect(heights.has(k.height)).toBe(true);
    expect(a.some((f) => f.kind === 'roller')).toBe(true);
    expect(a.some((f) => f.kind === 'lip')).toBe(true);
    // The first kicker comes up within 120 m of the start, and every feature is within 650 m.
    const dist = (f: SnowFeature): number => Math.hypot(f.x + 1000, f.z);
    expect(Math.min(...a.filter((f) => f.kind === 'kicker').map(dist))).toBeLessThan(120);
    for (const f of a) expect(dist(f)).toBeLessThan(650);
    // Built kickers face down the line.
    for (const f of a.filter((g) => g.kind === 'kicker')) expect(f.dirX).toBeGreaterThan(0.9);
  });

  it('stays off trees, and out of ground that is too steep or flat', () => {
    expect(placeStarterFeatures(ground, { treeAt: () => true }, -1000, 0, 0)).toHaveLength(0);
    expect(placeStarterFeatures(slope(2), noTrees, -1000, 0, 0)).toHaveLength(0);
    expect(placeStarterFeatures(slope(60), noTrees, -1000, 0, 0)).toHaveLength(0);
  });
});

describe('rock placement', () => {
  // A cliff band: steep (50 degrees) between x = -200 and 200, gentle elsewhere.
  const ground = {
    heightAt: (x: number): number => 3000 - (x < -200 ? -200 * 1.19 + (x + 200) * 0.2 : x > 200 ? 200 * 1.19 + (x - 200) * 0.2 : x * 1.19),
  };
  const site = { cover: () => 0, cleared: () => false };

  it('is deterministic, dense on the cliff and sparse on the gentle ground', () => {
    const a = placeRocks(ground, -1600, -1600, 3200, 7, site);
    const b = placeRocks(ground, -1600, -1600, 3200, 7, site);
    expect(a.count).toBeGreaterThan(0);
    expect(a.count).toBeLessThanOrEqual(ROCK.maxPerTile);
    expect(Array.from(b.rocks.subarray(0, b.count * ROCK_STRIDE))).toEqual(Array.from(a.rocks.subarray(0, a.count * ROCK_STRIDE)));
    let cliff = 0;
    let gentle = 0;
    for (let k = 0; k < a.count; k++) {
      const x = a.rocks[k * ROCK_STRIDE] ?? 0;
      if (Math.abs(x) < 190) cliff++;
      else if (Math.abs(x) > 260) gentle++;
    }
    // Per square metre the cliff band holds far more rocks.
    expect(cliff / 380).toBeGreaterThan((10 * gentle) / (3200 - 520));
  });

  it('keeps out of cleared corridors', () => {
    const none = placeRocks(ground, -1600, -1600, 3200, 7, { cover: () => 0, cleared: () => true });
    expect(none.count).toBe(0);
  });

  it('groups instances by quarter, biggest first, with the far counts at the front', () => {
    const { rocks, count } = placeRocks(ground, -1600, -1600, 3200, 7, site);
    const draw = rockInstances(rocks, count, -1600, -1600, 3200);
    expect(draw.offsets[ROCK_SPLIT * ROCK_SPLIT]).toBe(count);
    expect(draw.farCounts.reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
    for (let q = 0; q < ROCK_SPLIT * ROCK_SPLIT; q++) {
      const from = draw.offsets[q] ?? 0;
      const to = draw.offsets[q + 1] ?? 0;
      const far = draw.farCounts[q] ?? 0;
      expect(far).toBeLessThanOrEqual(to - from);
      for (let k = from; k < to; k++) {
        const x = draw.matrices[k * 16 + 12] ?? 0;
        const z = draw.matrices[k * 16 + 14] ?? 0;
        // The drawn centre is lifted along the rock's up axis, so skip rocks hugging the quarter line.
        if (Math.abs(x) < 10 || Math.abs(z) < 10) continue;
        expect(Math.min(ROCK_SPLIT - 1, Math.floor(((x + 1600) / 3200) * ROCK_SPLIT)) + Math.min(ROCK_SPLIT - 1, Math.floor(((z + 1600) / 3200) * ROCK_SPLIT)) * ROCK_SPLIT).toBe(q);
      }
      // Biggest first: the far rocks are a prefix. A rock's x axis is its size (1.25 times it for a slab).
      const xAxis = (k: number): number => Math.hypot(draw.matrices[k * 16] ?? 0, draw.matrices[k * 16 + 1] ?? 0, draw.matrices[k * 16 + 2] ?? 0);
      for (let k = from; k < from + far; k++) expect(xAxis(k)).toBeGreaterThanOrEqual(ROCK.farMinSizeM - 1e-4);
      for (let k = from + far; k < to; k++) expect(xAxis(k)).toBeLessThan(ROCK.farMinSizeM * 1.25);
    }
  });
});
