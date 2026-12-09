import { describe, expect, it } from 'vitest';
import { buildCourse, COURSE, crossLine, directionAt, measureLine, pointAt, type Course, type LinePoint } from '../../src/gameplay/course.ts';
import { comboMultiplier, RaceRun, RULES } from '../../src/gameplay/run.ts';

/** A straight fall line heading +x, dropping `grade` metres per metre, sampled every 10 m. */
function straightLine(lengthM: number, grade = 0.45, startY = 3000): LinePoint[] {
  const pts: LinePoint[] = [];
  for (let s = 0; s <= lengthM; s += 10) pts.push({ x: s, z: 0, y: startY - s * grade });
  return pts;
}

function course(lengthM = 2000): Course {
  const c = buildCourse(straightLine(lengthM));
  if (!c) throw new Error('expected a course');
  return c;
}

/** Rides a run in straight 0.5 m moves along z = lateral(x), stepping 1/120 s each move. */
function ride(run: RaceRun, fromX: number, toX: number, lateral: (x: number) => number): void {
  const step = 0.5;
  for (let x = fromX; x < toX; x += step) run.step(1 / 120, x, lateral(x), x + step, lateral(x + step));
}

describe('course building', () => {
  it('measures distance along the line and interpolates on it', () => {
    const line = measureLine(straightLine(100));
    expect(line[line.length - 1]?.s).toBeCloseTo(100, 6);
    const p = pointAt(line, 55);
    expect(p.x).toBeCloseTo(55, 6);
    expect(p.y).toBeCloseTo(3000 - 55 * 0.45, 6);
    const d = directionAt(line, 50);
    expect(d.dx).toBeCloseTo(1, 6);
    expect(d.dz).toBeCloseTo(0, 6);
  });

  it('ends at the target drop and places alternating gates with a welcome gate on the line', () => {
    const c = course(6000);
    expect(c.drop).toBeCloseTo(COURSE.targetDropM, -1);
    expect(c.drop).toBeGreaterThanOrEqual(COURSE.targetDropM);
    expect(c.length).toBeLessThan(6000);
    const [g0, g1, g2] = c.gates;
    expect(g0?.s).toBe(COURSE.firstGateM);
    expect(g0?.offset).toBe(0);
    // Travel is +x, so "right of travel" is +z.
    expect(g1?.offset).toBe(COURSE.gateStaggerM);
    expect(g1?.z).toBeCloseTo(COURSE.gateStaggerM, 6);
    expect(g2?.offset).toBe(-COURSE.gateStaggerM);
    for (const g of c.gates) expect(g.s).toBeLessThanOrEqual(c.length - COURSE.finishClearM);
    expect(c.finish.x).toBeCloseTo(c.length, 6);
  });

  it('uses the whole line when the mountain has less than the target drop', () => {
    const c = course(1200);
    expect(c.length).toBeCloseTo(1200, 6);
    expect(c.drop).toBeCloseTo(1200 * 0.45, 6);
  });

  it('refuses lines too short or too flat to race', () => {
    expect(buildCourse(straightLine(200))).toBeNull();
    expect(buildCourse(straightLine(2000, 0.02))).toBeNull();
    expect(buildCourse([])).toBeNull();
  });

  it('slides a gate sideways to stand clear of a tree', () => {
    const line = straightLine(2000);
    const clear = buildCourse(line);
    const g1 = clear?.gates[1];
    if (!g1) throw new Error('expected gate 1');
    // A tree right in the middle of gate 1's opening.
    const tree = { x: g1.x, z: g1.z };
    const shifted = buildCourse(line, { blocked: (x, z, r) => Math.hypot(x - tree.x, z - tree.z) < r + 1 });
    const moved = shifted?.gates[1];
    expect(moved).toBeDefined();
    expect(moved?.offset).not.toBe(g1.offset);
    expect(Math.abs((moved?.offset ?? 0) - g1.offset)).toBeLessThanOrEqual(COURSE.maxTreeShiftM);
    expect(Math.hypot((moved?.x ?? 0) - tree.x, (moved?.z ?? 0) - tree.z)).toBeGreaterThan(COURSE.gateHalfWidthM);
  });

  it('only counts downhill crossings near the opening', () => {
    const gate = { x: 100, z: 0, y: 0, s: 100, dirX: 1, dirZ: 0, halfWidth: 8 };
    expect(crossLine(gate, 99, 3, 101, 3, 50)?.lateral).toBeCloseTo(3, 6);
    expect(crossLine(gate, 101, 3, 99, 3, 50)).toBeNull(); // uphill
    expect(crossLine(gate, 90, 0, 95, 0, 50)).toBeNull(); // not there yet
    expect(crossLine(gate, 99, 80, 101, 80, 50)).toBeNull(); // far away along the line's extension
  });
});

describe('race rules', () => {
  it('passes a gate ridden through and misses one ridden past', () => {
    const c = course();
    const run = new RaceRun('race', c);
    const g0 = c.gates[0];
    const g1 = c.gates[1];
    if (!g0 || !g1) throw new Error('expected gates');
    // Through gate 0 on the line, then 30 m wide of gate 1 (its opening is at +12 m).
    ride(run, 0, g0.s + 5, () => 0);
    expect(run.gates[0]).toBe('passed');
    ride(run, g0.s + 5, g1.s + 5, () => -18);
    expect(run.gates[1]).toBe('missed');
    expect(run.nextGate).toBe(2);
    expect(run.penaltyTime).toBe(RULES.missPenaltyS);
  });

  it('counts the flags as the edge of the opening', () => {
    const c = course();
    const g1 = c.gates[1];
    if (!g1) throw new Error('expected gate 1');
    const inside = new RaceRun('race', c);
    ride(inside, g1.s - 2, g1.s + 2, () => g1.z + g1.halfWidth - 0.1);
    expect(inside.gates[1]).toBe('passed');
    const outside = new RaceRun('race', c);
    ride(outside, g1.s - 2, g1.s + 2, () => g1.z + g1.halfWidth + 0.1);
    expect(outside.gates[1]).toBe('missed');
  });

  it('marks skipped gates missed when a later gate is crossed first', () => {
    const c = course();
    const g3 = c.gates[3];
    if (!g3) throw new Error('expected gate 3');
    const run = new RaceRun('race', c);
    // Teleport-like move straight to just above gate 3, then through it.
    run.step(1 / 120, g3.s - 1, g3.z, g3.s + 1, g3.z);
    expect(run.gates.slice(0, 4)).toEqual(['missed', 'missed', 'missed', 'passed']);
    expect(run.nextGate).toBe(4);
  });

  it('runs the clock, adds penalties and stops at the finish', () => {
    const c = course(1200);
    const run = new RaceRun('race', c);
    ride(run, 0, c.length + 10, (x) => {
      // Ride every gate's opening.
      const gate = c.gates.find((g) => Math.abs(g.s - x) < 15);
      return gate ? gate.z : 0;
    });
    expect(run.finished).toBe(true);
    expect(run.gatesMissed).toBe(0);
    expect(run.gatesPassed).toBe(c.gates.length);
    const steps = Math.ceil(c.length / 0.5);
    expect(run.time).toBeCloseTo(steps / 120, 1);
    const frozen = run.time;
    run.step(1, c.length + 10, 0, c.length + 20, 0);
    expect(run.time).toBe(frozen);
    const r = run.result();
    expect(r.time).toBeCloseTo(r.rawTime, 6);
    expect(r.gateCount).toBe(c.gates.length);
  });

  it('misses every remaining gate when the finish is crossed early, and a forced finish does the same', () => {
    const c = course(1200);
    const run = new RaceRun('race', c);
    run.step(1 / 120, c.length - 1, 0, c.length + 1, 0);
    expect(run.finished).toBe(true);
    expect(run.gatesMissed).toBe(c.gates.length);
    expect(run.result().time).toBeCloseTo(1 / 120 + c.gates.length * RULES.missPenaltyS, 6);

    const forced = new RaceRun('race', c);
    ride(forced, 0, c.gates[0]?.s ?? 0 + 5, () => 0);
    forced.forceFinish();
    expect(forced.finished).toBe(true);
    expect(forced.gatesMissed).toBe(c.gates.length - forced.gatesPassed);
  });

  it('reports progress and an off-course warning', () => {
    const c = course(1200);
    const run = new RaceRun('race', c);
    ride(run, 0, 600, () => 0);
    expect(run.progress).toBeGreaterThan(0.45);
    expect(run.progress).toBeLessThan(0.55);
    expect(run.offCourse).toBe(false);
    run.step(1 / 120, 600, 0, 600, RULES.offCourseM + 20);
    expect(run.offCourse).toBe(true);
  });

  it('needs a course to race; free ride has none', () => {
    expect(() => new RaceRun('race', null)).toThrow();
    const free = new RaceRun('free', course());
    expect(free.course).toBeNull();
    expect(free.gates).toEqual([]);
    free.step(1, 0, 0, 500, 0);
    expect(free.finished).toBe(false);
  });

  it('resets to a fresh run', () => {
    const c = course();
    const run = new RaceRun('race', c);
    ride(run, 0, 400, () => 0);
    run.trick(100);
    run.reset();
    expect(run.time).toBe(0);
    expect(run.score).toBe(0);
    expect(run.gates.every((g) => g === 'pending')).toBe(true);
    expect(run.nextGate).toBe(0);
    expect(run.progress).toBe(0);
  });
});

describe('run stats', () => {
  it('keeps top speed, air time from every landing, the biggest spin and the best trick', () => {
    const run = new RaceRun('free', null);
    run.observeSpeed(12);
    run.observeSpeed(21.5);
    run.observeSpeed(18);
    run.landed(0.4, 0);
    run.landed(1.1, -540);
    run.landed(Number.NaN, Number.NaN);
    run.trick(100, 'Ollie');
    run.trick(300, 'Backside 360');
    run.trick(50, 'Shifty');
    const r = run.result();
    expect(r.topSpeed).toBe(21.5);
    expect(r.airTime).toBeCloseTo(1.5);
    expect(r.biggestSpin).toBe(540);
    // 300 x1.5 = 450 beats 100 and 50 x2 = 100.
    expect(r.bestTrick).toEqual({ name: 'Backside 360', points: 450 });
  });

  it('stops counting stats once the run is finished and clears them on reset', () => {
    const run = new RaceRun('race', course(400));
    run.observeSpeed(10);
    run.forceFinish();
    run.observeSpeed(40);
    run.landed(2, 720);
    expect(run.result()).toMatchObject({ topSpeed: 10, airTime: 0, biggestSpin: 0, bestTrick: null });
    run.reset();
    expect(run.topSpeed).toBe(0);
    expect(run.bestTrick).toBeNull();
  });
});

describe('combo rules', () => {
  it('raises the multiplier by half a step per chained trick, capped', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 20].map(comboMultiplier)).toEqual([1, 1.5, 2, 2.5, 3, 3.5, 4, 4]);
  });

  it('multiplies chained tricks and resets on a crash', () => {
    const run = new RaceRun('free', null);
    expect(run.trick(100).points).toBe(100);
    expect(run.trick(100).points).toBe(150);
    expect(run.trick(250)).toMatchObject({ multiplier: 2, points: 500, chain: 3 });
    expect(run.score).toBe(750);
    run.crash();
    expect(run.chain).toBe(0);
    expect(run.multiplier).toBe(1);
    expect(run.trick(100).points).toBe(100);
    expect(run.bestChain).toBe(3);
    expect(run.tricks).toBe(4);
  });

  it('ends a chain after the combo window, and a clean gate keeps it alive', () => {
    const run = new RaceRun('free', null);
    run.trick(100);
    run.trick(100);
    for (let t = 0; t < RULES.comboWindowS - 0.5; t += 0.5) run.step(0.5, 0, 0, 0, 0);
    expect(run.chain).toBe(2);
    const events = [...run.step(1, 0, 0, 0, 0)];
    expect(run.chain).toBe(0);
    expect(events).toContainEqual({ type: 'combo-lost', chain: 2, points: 100 + 150 });

    const c = course();
    const race = new RaceRun('race', c);
    race.trick(100);
    // Ride through the welcome gate 7 s later: the clean gate renews the window, so the chain outlives it.
    const g0 = c.gates[0];
    if (!g0) throw new Error('expected gate 0');
    for (let k = 0; k < 14; k++) race.step(0.5, 0, 0, 1, 0);
    race.step(0.01, g0.s - 1, 0, g0.s + 1, 0);
    for (let k = 0; k < 14; k++) race.step(0.5, g0.s + 1, 0, g0.s + 2, 0);
    expect(race.chain).toBe(1);
  });

  it('ignores zero-point landings and anything after the finish', () => {
    const c = course(1200);
    const run = new RaceRun('race', c);
    expect(run.trick(0).points).toBe(0);
    expect(run.chain).toBe(0);
    run.forceFinish();
    expect(run.trick(500).points).toBe(0);
    expect(run.score).toBe(0);
  });
});
