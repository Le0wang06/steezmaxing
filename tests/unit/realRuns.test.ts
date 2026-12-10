// The real-runs pipeline: an Overpass answer baked into a runs file, the file's pieces chained into named runs,
// the runs a rider reaches laid on their mapped centre lines, carved smooth, and the park put on them.
// Synthetic ground throughout, so the numbers are exact; the last block checks the real Whistler file on its
// real elevation tiles when a tile cache is named (STEEZ_TILE_CACHE).

import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { layParkOn } from '../../src/environment/park.ts';
import { runSigns } from '../../src/environment/trailProps.ts';
import { trailPlansFor } from '../../src/environment/trailPlans.ts';
import { groomTrail, layTrail, surfaceRoughness, TRAIL_CUT_M, TRAIL_POINT_M, type TrailGround, type TrailPlan } from '../../src/environment/trails.ts';
import { layoutFor, worldToLonLat } from '../../src/geospatial/terrainSpec.ts';
import { PISTE_ATTRIBUTION, runsInLayout, validatePisteFile, type PisteRun } from '../../src/terrain/pisteData.ts';
import { baseName, centreline, displayName, distanceToLine, groomableStretches, REAL_RUNS, realRunsFrom, realTrailPlans, type XZ } from '../../src/terrain/realRuns.ts';
import { SHAPE_STRIDE } from '../../src/terrain/shape.ts';
import { bakeElements, pisteFile } from '../../tools/terrain/pisteBake.ts';
import type { OverpassElement } from '../../tools/mountain-importer/overpass.ts';

/** A slope falling toward +z at `grade` (rise over run), plus an optional extra height. */
function slope(grade: number, extra: (x: number, z: number) => number = () => 0, half = 6000): TrailGround {
  return {
    heightAt: (x, z) => 3000 - grade * z + extra(x, z),
    contains: (x, z, m) => Math.abs(x) <= half - m && Math.abs(z) <= half - m,
  };
}

/** Deterministic rough ground: a few incommensurate waves a few metres high, the kind of noise elevation tiles carry. */
const rough = (x: number, z: number): number =>
  2.5 * Math.sin(z / 9.7 + x / 31) + 1.8 * Math.sin(z / 23.3 - x / 13) + 1.2 * Math.sin((x + z) / 6.1) + 3 * Math.sin(z / 61);

/** A flat x, z list (as a runs file stores it) from points. */
const flat = (pts: readonly XZ[]): number[] => pts.flatMap((p) => [p.x, p.z]);

/** A mapped run down the slope: a gentle S through points every 40 m, from z0 to z1. */
function sLine(x0: number, z0: number, z1: number, swing = 60): XZ[] {
  const out: XZ[] = [];
  for (let z = z0; z <= z1; z += 40) out.push({ x: Math.round(x0 + swing * Math.sin((z - z0) / 300)), z });
  return out;
}

const piece = (osm: number, pts: readonly XZ[], more: Partial<PisteRun> = {}): PisteRun => ({ osm, xz: flat(pts), ...more });

describe('baking an Overpass answer', () => {
  const layout = layoutFor(-122.95, 50.06);
  const node = (x: number, z: number): { lat: number; lon: number } => {
    const ll = worldToLonLat(layout, x, z);
    return { lat: ll.lat, lon: ll.lon };
  };
  const ground = slope(0.3);
  const bounds = { minX: -3000, maxX: 3000, minZ: -3000, maxZ: 3000 };

  it('keeps pistes, parks and lifts with their tags, turned the right way, clipped and in whole metres', () => {
    const elements: OverpassElement[] = [
      // Drawn uphill (z falling is uphill here): baked downhill.
      { type: 'way', id: 11, tags: { 'piste:type': 'downhill', 'piste:difficulty': 'intermediate', name: 'Upper Ridge (closed 2026)', 'piste:grooming': 'classic', width: '30' }, geometry: [node(0, 900), node(20, 500), node(0, 100)] },
      // Runs off the window's edge: clipped there.
      { type: 'way', id: 12, tags: { 'piste:type': 'downhill', 'piste:difficulty': 'advanced', name: 'Long Gully' }, geometry: [node(500, 2000), node(500, 4000)] },
      // A stub under 30 m: dropped.
      { type: 'way', id: 13, tags: { 'piste:type': 'downhill', name: 'Stub' }, geometry: [node(0, 0), node(0, 20)] },
      // Neither a piste nor a lift: ignored.
      { type: 'way', id: 14, tags: { highway: 'track', name: 'Service road' }, geometry: [node(0, 0), node(0, 600)] },
      // A lift drawn top to bottom: baked bottom to top.
      { type: 'way', id: 15, tags: { aerialway: 'chair_lift', name: 'Ridge Express' }, geometry: [node(300, 100), node(300, 1200)] },
      // A park mapped as an area.
      { type: 'way', id: 16, tags: { leisure: 'snow_park', name: 'Terrain Park' }, geometry: [node(-400, 0), node(-300, 0), node(-300, 400), node(-400, 400), node(-400, 0)] },
    ];
    const { runs, lifts } = bakeElements(elements, layout, bounds, ground);
    const ridge = runs.find((r) => r.osm === 11);
    expect(ridge).toMatchObject({ name: 'Upper Ridge (closed 2026)', diff: 'intermediate', groom: 'classic', width: 30 });
    expect(ridge!.xz.every(Number.isInteger)).toBe(true);
    // Downhill: first point at the top (z 100), last at the bottom (z 900), within a metre of the drawn ends.
    expect(ridge!.xz[1]).toBeCloseTo(100, -0.5);
    expect(ridge!.xz[ridge!.xz.length - 1]).toBeCloseTo(900, -0.5);
    const gully = runs.find((r) => r.osm === 12);
    expect(Math.max(...gully!.xz.filter((_, i) => i % 2 === 1))).toBeLessThanOrEqual(3000);
    expect(runs.some((r) => r.osm === 13 || r.osm === 14)).toBe(false);
    const park = runs.find((r) => r.osm === 16);
    expect(park).toMatchObject({ park: true, area: true, name: 'Terrain Park' });
    expect(lifts).toHaveLength(1);
    expect(lifts[0]).toMatchObject({ osm: 15, type: 'chair_lift', name: 'Ridge Express' });
    expect(lifts[0]!.xz[1]).toBeGreaterThan(lifts[0]!.xz[lifts[0]!.xz.length - 1]!); // starts low (z large), ends high

    const file = pisteFile({ id: 'test', frame: { lat: 50.06, lon: -122.95 }, generated: '2026-12-09', query: 'q', queried: '2026-12-09', dataTimestamp: '2026-12-01', runs, lifts });
    expect(validatePisteFile(file)).toEqual([]);
    expect(file.attribution).toBe(PISTE_ATTRIBUTION);
    expect(file.source.licence).toBe('ODbL 1.0');
    // Same frame as the layout: the points come back unchanged.
    expect(runsInLayout(file, layout)).toEqual(runs);
  });

  it('rejects a file that is not a runs file', () => {
    expect(validatePisteFile({ schema: 1, id: 'x' }).length).toBeGreaterThan(0);
    expect(validatePisteFile(null).length).toBeGreaterThan(0);
  });
});

describe('named runs from the mapped pieces', () => {
  it('chains the parts of one run, strips closure notes, settles class, grooming and width', () => {
    const upper = sLine(0, 0, 800);
    const lower = sLine(upper[upper.length - 1]!.x + 10, 810, 1600);
    const runs = realRunsFrom([
      piece(1, upper, { name: 'Dave Murray - Upper', diff: 'advanced', groom: 'classic', width: 40 }),
      piece(2, lower, { name: 'Dave Murray - Lower (closed for 2027)', diff: 'advanced', groom: 'classic', width: 40 }),
      piece(3, sLine(800, 0, 900), { name: 'Bumps', diff: 'expert', groom: 'mogul' }),
      piece(4, sLine(-800, 0, 900), { name: 'Easy Street', diff: 'easy' }),
    ]);
    const dave = runs.find((r) => r.name === 'Dave Murray');
    expect(dave).toBeDefined();
    expect(dave!.osm).toEqual([1, 2]);
    expect(dave!.cls).toBe('black');
    expect(dave!.groomed).toBe(true);
    expect(dave!.halfWidth).toBe(20);
    expect(dave!.lengthM).toBeGreaterThan(1550);
    expect(runs.find((r) => r.name === 'Bumps')).toMatchObject({ cls: 'expert', groomed: false });
    expect(runs.find((r) => r.name === 'Easy Street')).toMatchObject({ cls: 'green', groomed: true });
  });

  it('reads names the way they are shown', () => {
    expect(displayName('Peak to Creek (CLOSED FOR SEASON)')).toBe('Peak to Creek');
    expect(displayName(undefined)).toBe('');
    expect(baseName('Franz’s Run - Lower')).toBe('Franz’s Run');
    expect(baseName('Highway 86')).toBe('Highway 86');
  });
});

describe('laying a mapped run', () => {
  it('the centre line stays within 3 m of the mapped line', () => {
    const mapped = sLine(0, 0, 2400, 120);
    const c = centreline(mapped);
    let worst = 0;
    for (const p of c) worst = Math.max(worst, distanceToLine(mapped, p.x, p.z));
    expect(worst).toBeLessThan(3);
    // Points TRAIL_POINT_M apart, ends kept.
    expect(c[0]).toEqual(mapped[0]);
    expect(Math.hypot(c[1]!.x - c[0]!.x, c[1]!.z - c[0]!.z)).toBeCloseTo(TRAIL_POINT_M, 0);
  });

  it('the laid trail follows the mapped run within 4 m after its lead-in', () => {
    const g = slope(0.3);
    const mapped = sLine(0, 60, 3600, 120); // longer than REAL_RUNS.minGroomedM
    const plans = realTrailPlans(g, 0, 0, [piece(7, mapped, { name: 'Peak to Creek', diff: 'intermediate', groom: 'classic' })]);
    expect(plans).not.toBeNull();
    const first = plans![0]!;
    expect(first.name).toBe('Peak to Creek');
    const t = layTrail(g, 0, 0, first);
    expect(t).not.toBeNull();
    // The lead-in starts at the rider's start.
    expect(Math.hypot(t!.points[0]!.x, t!.points[0]!.z)).toBeLessThan(1);
    let worst = 0;
    let along = 0;
    for (let i = 1; i < t!.points.length; i++) {
      along += Math.hypot(t!.points[i]!.x - t!.points[i - 1]!.x, t!.points[i]!.z - t!.points[i - 1]!.z);
      if (along > t!.leadInM + 40) worst = Math.max(worst, distanceToLine(mapped, t!.points[i]!.x, t!.points[i]!.z));
    }
    expect(worst).toBeLessThan(4);
    expect(t!.osm).toEqual([7]);
  });

  it('carves a mapped run smooth on rough ground, where the plain groomer leaves bumps', () => {
    const g = slope(0.3, rough);
    const line = centreline(sLine(0, 60, 1800, 80));
    const fixed = line.map((p): [number, number] => [p.x, p.z]);
    const base: TrailPlan = { name: 'Rough Run', cls: 'blue', fixed, halfWidth: 16 };
    const plain = groomTrail(g, line, base);
    const mapped = groomTrail(g, line, { ...base, cutM: REAL_RUNS.cutM });
    // Under half a metre off the chord anywhere at full strength, and the groomer stays within its cut.
    expect(surfaceRoughness(mapped)).toBeLessThan(0.5);
    expect(surfaceRoughness(plain)).toBeGreaterThan(surfaceRoughness(mapped));
    for (let i = 0; i < mapped.points.length; i++) {
      expect(Math.abs(mapped.surface[i]! - mapped.natural[i]!)).toBeLessThanOrEqual(REAL_RUNS.cutM + 0.5);
      expect(Math.abs(plain.surface[i]! - plain.natural[i]!)).toBeLessThanOrEqual(TRAIL_CUT_M + 0.5);
    }
    // Its deepest cut or fill meets the natural ground at a side slope of 22 degrees or less (smoothstep: 1.5 x depth / blend).
    let deepest = 0;
    for (let i = 0; i < mapped.points.length; i++) deepest = Math.max(deepest, Math.abs(mapped.surface[i]! - mapped.natural[i]!));
    expect(deepest).toBeGreaterThan(TRAIL_CUT_M);
    expect((1.5 * deepest) / mapped.shape.blendM).toBeLessThanOrEqual(Math.tan((22 * Math.PI) / 180) + 1e-6);
    // The plain groomer keeps its class's blend.
    expect(plain.shape.blendM).toBe(16);
  });

  it('cuts a groomed run where the ground under it is a cliff', () => {
    // A 40 m step across the line at z 1000: steeper than any groomer holds.
    const g = slope(0.3, (_x, z) => (z > 1000 ? -40 : 0));
    const line = centreline(sLine(0, 60, 2000, 0));
    const parts = groomableStretches(line, g);
    expect(parts).toHaveLength(2);
    expect(parts[0]![parts[0]!.length - 1]!.z).toBeLessThan(1000);
    expect(parts[1]![0]!.z).toBeGreaterThan(1000);
    // A smooth slope is one stretch.
    expect(groomableStretches(line, slope(0.3))).toHaveLength(1);
  });

  it('leaves the rider\'s start untouched by a run that passes it', () => {
    const g = slope(0.3);
    const line = centreline(sLine(0, -400, 1200, 0));
    const fixed = line.map((p): [number, number] => [p.x, p.z]);
    const plan: TrailPlan = { name: 'Passing', cls: 'blue', fixed, halfWidth: 16, cutM: REAL_RUNS.cutM, keepClear: { x: 0, z: 0, m: REAL_RUNS.startClearM } };
    const t = groomTrail(g, line, plan);
    const strength = (i: number): number => t.shape.pts[i * SHAPE_STRIDE + 4] ?? 0;
    const near = t.points.map((p, i) => ({ d: Math.hypot(p.x, p.z), s: strength(i) }));
    for (const { d, s } of near) if (d < 16) expect(s).toBe(0);
    // Away from the start the run is fully shaped.
    expect(Math.max(...near.filter((n) => n.d > 300).map((n) => n.s))).toBeCloseTo(1, 3);
  });
});

describe('which runs a mountain gets', () => {
  const g = slope(0.3);
  const network = (): PisteRun[] => [
    piece(1, sLine(0, 40, 2400, 90), { name: 'Main Line', diff: 'intermediate', groom: 'classic' }),
    piece(2, sLine(400, 1000, 2800, 60), { name: 'Side Cut', diff: 'easy', groom: 'classic' }),
    piece(4, sLine(-500, 200, 1500, 30), { name: 'Snow Park', diff: 'intermediate', groom: 'classic', park: true }),
  ];

  it('rides the mapped runs when there are enough of them', () => {
    const { plans, source } = trailPlansFor('whistler', g, 0, 0, network());
    expect(source).toBe('osm');
    expect(plans[0]!.name).toBe('Main Line');
    expect(plans[0]!.leadInM).toBeGreaterThanOrEqual(0);
    expect(plans.some((p) => p.park && p.name === 'Snow Park')).toBe(true);
    // Every run but the one leaving the start keeps clear of it.
    for (const p of plans.slice(1)) expect(p.keepClear).toBeDefined();
  });

  it('keeps the generated lines without mapped runs, or with too few', () => {
    expect(trailPlansFor('everest', g, 0, 0, null).source).toBe('generated');
    expect(trailPlansFor('everest', g, 0, 0, []).source).toBe('generated');
    expect(trailPlansFor('whistler').source).toBe('generated');
    // One short run: less groomed snow than REAL_RUNS.minGroomedM.
    const short = [piece(1, sLine(0, 40, 600), { name: 'Short', diff: 'easy', groom: 'classic' })];
    expect(trailPlansFor('somewhere', g, 0, 0, short).source).toBe('generated');
    // Runs only far away, out of reach of the start.
    const far = [piece(1, sLine(5000, -5000, -2000), { name: 'Far', diff: 'easy', groom: 'classic' })];
    expect(trailPlansFor('somewhere', g, 0, 0, far).source).toBe('generated');
  });

  it('puts the park jumps on the mapped park first, every size, each with a soft landing', () => {
    const { plans } = trailPlansFor('whistler', g, 0, 0, network());
    const trails = plans.map((p) => layTrail(g, 0, 0, p)).filter((t) => t !== null);
    const park = layParkOn(g, trails, TRAIL_POINT_M);
    expect(park.missing).toEqual([]);
    expect(park.jumps[0]!.run).toBe('Snow Park');
    // Every table passed its flight check: 2.2 to 2.8 s of air and under 7 m/s into the landing (jumpDesign.ts).
    for (const j of park.jumps) expect(j.check.ok, `${j.run} ${j.size}`).toBe(true);
  });
});

describe('run names at the start', () => {
  it('puts one sign per named run where the mapped run begins, beside it, facing up the run', () => {
    const g = slope(0.3);
    const { plans } = trailPlansFor('whistler', g, 0, 0, [
      piece(1, sLine(0, 300, 3600, 90), { name: 'Main Line', diff: 'intermediate', groom: 'classic' }),
      piece(2, sLine(600, 200, 2000, 30), { name: 'Snow Park', diff: 'intermediate', park: true }),
    ]);
    const trails = plans.map((p) => layTrail(g, 0, 0, p)).filter((t) => t !== null);
    const signs = runSigns([...trails, ...trails], g, 'CA');
    expect(signs.map((s) => s.name).sort()).toEqual(['Main Line', 'Snow Park']);
    const main = trails.find((t) => t.name === 'Main Line')!;
    const sign = signs.find((s) => s.name === 'Main Line')!;
    // Past the lead-in, just off the run's edge, on the snow.
    let atLead = main.points[0]!;
    let along = 0;
    for (let i = 1; i < main.points.length && along < main.leadInM; i++) {
      along += TRAIL_POINT_M;
      atLead = main.points[i]!;
    }
    expect(Math.hypot(sign.x - atLead.x, sign.z - atLead.z)).toBeLessThan(main.shape.halfWidth + 30);
    expect(distanceToLine(main.points, sign.x, sign.z)).toBeGreaterThan(main.shape.halfWidth);
    expect(sign.y).toBeCloseTo(g.heightAt(sign.x, sign.z), 6);
    // Facing up the run: its face direction (-sin yaw, cos yaw) points uphill (-z here).
    expect(Math.cos(sign.yaw)).toBeLessThan(-0.5);
    // Blue run in North America: blue paint.
    expect(sign.paint).toBe(0x1c5fd1);
  });
});

const tiles = process.env['STEEZ_TILE_CACHE'];
describe.skipIf(!tiles || !existsSync(tiles))('Whistler on its real tiles', () => {
  it('lays Peak to Creek and Dave Murray Downhill on their mapped lines, smooth', { timeout: 120_000 }, async () => {
    const { findMountain, startForMountain } = await import('../../src/geospatial/mountains.ts');
    const { loadGameTerrain } = await import('../../tools/terrain/tiles.ts');
    const m = findMountain('whistler')!;
    const terrain = await loadGameTerrain(m.center.lon, m.center.lat);
    const file = JSON.parse(readFileSync(new URL('../../public/trails/whistler.json', import.meta.url), 'utf8'));
    expect(validatePisteFile(file)).toEqual([]);
    const runs = runsInLayout(file, layoutFor(m.center.lon, m.center.lat));
    const s = startForMountain(terrain, m);
    const { plans, source } = trailPlansFor('whistler', terrain.near, s.x, s.z, runs);
    expect(source).toBe('osm');
    const names = plans.map((p) => p.name);
    expect(names).toContain('Peak to Creek');
    expect(names).toContain('Dave Murray Downhill');
    const mapped = realRunsFrom(runs);
    for (const name of ['Peak to Creek', 'Dave Murray Downhill']) {
      const plan = plans.find((p) => p.name === name)!;
      const t = layTrail(terrain.near, s.x, s.z, plan)!;
      const run = mapped.find((r) => r.name === name)!;
      let worst = 0;
      let along = 0;
      for (let i = 1; i < t.points.length; i++) {
        along += TRAIL_POINT_M;
        if (along > t.leadInM + 40) worst = Math.max(worst, distanceToLine(run.line, t.points[i]!.x, t.points[i]!.z));
      }
      expect(worst, name).toBeLessThan(4);
      expect(surfaceRoughness(t), name).toBeLessThan(0.5);
    }
  });
});
