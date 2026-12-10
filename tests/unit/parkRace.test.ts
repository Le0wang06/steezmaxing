// The park keeps off the race course: no table or box stands in the course's cleared corridor, so a racer never
// meets one head on. The measure is the same one tools/terrain/park-race-clearance.ts prints for every curated
// mountain (the footprint edge's distance to the course's centre line, minus the corridor's half width).

import { describe, expect, it } from 'vitest';
import { COURSE, buildCourse } from '../../src/gameplay/course.ts';
import { PARK, RACE_KEEP_OFF_M, clearOfRace, layParkOn, lineGap, type ParkRun } from '../../src/environment/park.ts';
import type { SnowFeature } from '../../src/environment/snowFeatures.ts';

const DEG = Math.PI / 180;
const STEP = 4;

/** Ground falling 18 degrees towards +z. */
const ground = { heightAt: (_x: number, z: number) => 3000 - z * Math.tan(18 * DEG) };

const bar = (x: number, z: number, len: number, halfWidth: number): SnowFeature => ({ kind: 'table', x, z, dirX: 0, dirZ: 1, len, halfWidth, height: 2, seed: 0 });

/** A straight park run down x = `x`, points every STEP metres. */
function run(name: string, x: number, park: boolean, points = 800): ParkRun {
  return { name, park, points: Array.from({ length: points }, (_, i) => ({ x, z: i * STEP })) };
}

/** The race course's centre line as the game lays it, down a fall line that is `line(z)` metres across at z. */
function raceLine(across: (z: number) => number): Array<{ x: number; z: number }> {
  const fall = Array.from({ length: 400 }, (_, i) => ({ x: across(i * 10), z: i * 10, y: ground.heightAt(0, i * 10) }));
  const course = buildCourse(fall);
  if (!course) throw new Error('no course on the test slope');
  return course.line.map((p) => ({ x: p.x, z: p.z }));
}

describe('lineGap', () => {
  it('is 0 where the line runs through the footprint or ends inside it', () => {
    expect(lineGap(bar(0, 100, 40, 5), [{ x: 0, z: 0 }, { x: 0, z: 300 }])).toBe(0);
    expect(lineGap(bar(0, 100, 40, 5), [{ x: -50, z: 100 }, { x: 50, z: 100 }])).toBe(0);
    expect(lineGap(bar(0, 100, 40, 5), [{ x: 2, z: 100 }])).toBe(0);
  });

  it('measures to the footprint edge, not the centre', () => {
    // A 40 m by 10 m footprint: its side is 5 m from its axis, its end 20 m.
    expect(lineGap(bar(0, 100, 40, 5), [{ x: 25, z: 0 }, { x: 25, z: 300 }])).toBeCloseTo(20, 6);
    expect(lineGap(bar(0, 100, 40, 5), [{ x: -60, z: 140 }, { x: 60, z: 140 }])).toBeCloseTo(20, 6);
  });
});

describe('the park against the race course', () => {
  it('shares the corridor width the forest clearing and the headless rides use', () => {
    expect(COURSE.clearHalfWidthM).toBe(22);
    expect(RACE_KEEP_OFF_M).toBe(COURSE.clearHalfWidthM + PARK.raceClearM);
    expect(RACE_KEEP_OFF_M).toBe(25);
  });

  it('puts features on the race line when it is not told (the bug), and none within the corridor plus 3 m when it is', () => {
    // The park run is a groomed run's width off the race line the whole way down: the corridor is on it.
    const race = raceLine(() => 8);
    const runs = [run('park', 0, true), run('other', 30, false)];
    const blind = layParkOn(ground, runs, STEP);
    const aware = layParkOn(ground, runs, STEP, race);
    expect(blind.features.some((f) => !clearOfRace(f, race)), 'the control: unaware, a feature is in the corridor').toBe(true);
    expect(blind.features.some((f) => lineGap(f, race) < COURSE.clearHalfWidthM)).toBe(true);
    for (const f of aware.features) expect(lineGap(f, race), `feature at ${f.z.toFixed(0)} m`).toBeGreaterThanOrEqual(RACE_KEEP_OFF_M);
    for (const f of [...aware.jumps.map((j) => j.feature), ...aware.boxes]) expect(clearOfRace(f, race)).toBe(true);
  });

  it('skips only the sites by the race line: a run that crosses it carries on below the crossing, reports what is missing, and every jump still passes its flights', () => {
    // The race line sweeps across the park run: the park's own line is clear before the crossing and after it.
    const race = raceLine((z) => -150 + z * 0.4);
    const park = layParkOn(ground, [run('park', 0, true)], STEP, race);
    for (const f of park.features) expect(lineGap(f, race)).toBeGreaterThanOrEqual(RACE_KEEP_OFF_M);
    expect(park.jumps.length).toBeGreaterThan(4);
    const crossingZ = race.find((p) => p.x >= 0)?.z ?? Infinity;
    expect(crossingZ).toBeLessThan(1000);
    expect(park.jumps.some((j) => j.feature.z < crossingZ - 100)).toBe(true);
    expect(park.jumps.some((j) => j.feature.z > crossingZ + 100)).toBe(true);
    // Airtime and soft landings: the design's own flights are unchanged by where it stands.
    // The cheap pre-check in the site search relies on this: no table is shorter than PARK.minTableM.
    for (const j of park.jumps) expect(j.feature.len).toBeGreaterThanOrEqual(PARK.minTableM);
    for (const j of park.jumps) {
      expect(j.check.ok, `${j.name} at ${j.lipM.toFixed(0)} m`).toBe(true);
      for (const fl of j.check.flights) expect(fl.ok).toBe(true);
    }
    expect(park.missing).toEqual([]);
  });

  it('is unchanged when the race line is out of reach of the park, or there is none', () => {
    const runs = [run('park', 0, true), run('other', 60, false)];
    const none = layParkOn(ground, runs, STEP);
    const far = layParkOn(ground, runs, STEP, raceLine(() => 500));
    const empty = layParkOn(ground, runs, STEP, []);
    const sites = (p: typeof none): string[] => p.features.map((f) => `${f.kind} ${f.x.toFixed(2)} ${f.z.toFixed(2)} ${f.len.toFixed(2)}`);
    expect(sites(far)).toEqual(sites(none));
    expect(sites(empty)).toEqual(sites(none));
  });

  it('a run that lies along the race line builds nothing there, and the missing sizes say so', () => {
    const race = raceLine(() => 0);
    const park = layParkOn(ground, [run('park', 0, true)], STEP, race);
    expect(park.features).toEqual([]);
    expect(park.missing).toEqual(['small', 'medium', 'large']);
  });
});
