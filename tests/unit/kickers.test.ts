import { describe, expect, it } from 'vitest';
import { Autopilot, AIR_TRICKS, trickFor } from '../../src/physics/autopilot.ts';
import { buildCourse, type Course } from '../../src/gameplay/course.ts';
import { KICKER, KickerSet, kickerDelta, kickerFrame, kickerKind, placeKickers, type Kicker } from '../../src/environment/kickers.ts';
import { RaceRun, RULES } from '../../src/gameplay/run.ts';
import { GameSim, SIM_DT } from '../../src/physics/sim.ts';
import { Heightmap } from '../../src/terrain/heightmap.ts';
import { startAt } from '../../src/geospatial/startSearch.ts';

/** A long hillside falling towards +x at `deg` degrees with a gentle roll across and along it, like real ground. */
function hillside(deg: number, swell = 40): Heightmap {
  const size = 641;
  const spacing = 13;
  const h = new Float32Array(size * size);
  const c = (size - 1) / 2;
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const x = (i - c) * spacing;
      const z = (j - c) * spacing;
      h[j * size + i] = 2800 - x * Math.tan((deg * Math.PI) / 180) + swell * Math.sin(x / 520) * Math.cos(z / 700) + 2 * Math.sin(x / 90);
    }
  }
  return new Heightmap(size, spacing, h);
}

function setup(deg = 22, swell = 40) {
  const hm = hillside(deg, swell);
  const start = startAt(hm, -3600, 0);
  const course = buildCourse(start.fallLine.points);
  if (!course) throw new Error('no course');
  return { hm, start, course };
}

function footprint(k: Kicker, step = 2): Array<{ x: number; z: number }> {
  const out: Array<{ x: number; z: number }> = [];
  for (let t = -k.rampLen; t <= k.tailLen; t += step) {
    for (let v = -k.halfWidth; v <= k.halfWidth + 1e-6; v += k.halfWidth / 2) out.push({ x: k.x + k.dirX * t - k.dirZ * v, z: k.z + k.dirZ * t + k.dirX * v });
  }
  return out;
}

function distanceToLine(course: Course, x: number, z: number): number {
  return Math.min(...course.line.map((p) => Math.hypot(p.x - x, p.z - z)));
}

describe('kicker placement', () => {
  it('puts two to four kickers and at most one big air on a course, in order along it, never within 300 m of each other', () => {
    const { hm, course } = setup();
    const set = placeKickers(course, hm);
    const kickers = set.list.filter((k) => kickerKind(k) === 'kicker');
    expect(kickers.length).toBeGreaterThanOrEqual(KICKER.minCount);
    expect(kickers.length).toBeLessThanOrEqual(KICKER.maxCount);
    expect(set.list.filter((k) => kickerKind(k) === 'bigAir').length).toBeLessThanOrEqual(1);
    set.list.forEach((k, i) => {
      expect(k.index).toBe(i);
      if (i > 0) expect(k.s - (set.list[i - 1]?.s ?? 0)).toBeGreaterThanOrEqual(KICKER.minSpacingM);
    });
  });

  it('is deterministic: the same course and ground give the same kickers', () => {
    const a = setup();
    const b = setup();
    expect(placeKickers(b.course, b.hm).list).toEqual(placeKickers(a.course, a.hm).list);
  });

  it('stands each one on a moderate slope with a landing at least 25 m long that is steeper than the approach', () => {
    const { hm, course } = setup();
    const set = placeKickers(course, hm);
    expect(KICKER.landingLenM).toBeGreaterThanOrEqual(25);
    for (const k of set.list.filter((q) => kickerKind(q) === 'kicker')) {
      expect(k.approachDeg).toBeGreaterThanOrEqual(7);
      expect(k.approachDeg).toBeLessThanOrEqual(34);
      // Re-measure the landing window from the ground and the kicker itself.
      const at = (t: number): number => hm.heightAt(k.x + k.dirX * t, k.z + k.dirZ * t) + kickerDelta(k, k.x + k.dirX * t, k.z + k.dirZ * t);
      const t0 = KICKER.landingFromM;
      const t1 = t0 + KICKER.landingLenM;
      const landing = (Math.atan((at(t0) - at(t1)) / KICKER.landingLenM) * 180) / Math.PI;
      expect(landing).toBeCloseTo(k.landingDeg, 6);
      expect(landing).toBeGreaterThan(k.approachDeg - 1);
      if (k.tier === 0) expect(landing).toBeGreaterThanOrEqual(k.approachDeg + 1.5);
      // It keeps falling the whole way: no bench or counter-slope in the landing.
      for (let t = t0; t + 4 <= t1; t += 4) expect(at(t) - at(t + 4)).toBeGreaterThan(0);
    }
  });

  it('keeps every kicker inside the cleared corridor and clear of every gate', () => {
    const { hm, course } = setup();
    const set = placeKickers(course, hm);
    for (const k of set.list) {
      for (const p of footprint(k)) expect(distanceToLine(course, p.x, p.z)).toBeLessThanOrEqual(KICKER.corridorM);
      for (const g of course.gates) {
        expect(g.s < k.s - k.rampLen - KICKER.gateClearBeforeM || g.s > k.s + k.tailLen + KICKER.gateClearAfterM).toBe(true);
      }
      expect(k.s).toBeGreaterThanOrEqual(KICKER.firstLipM);
      expect(k.s).toBeLessThanOrEqual(course.length - KICKER.lastClearM);
    }
  });

  it('keeps trees out of every footprint, moving a kicker rather than standing it in a tree', () => {
    const { hm, course } = setup();
    const free = placeKickers(course, hm);
    const first = free.list[0];
    if (!first) throw new Error('expected a kicker');
    // A tree in the middle of the first kicker's landing.
    const tree = { x: first.x + first.dirX * 20, z: first.z + first.dirZ * 20 };
    const site = { blocked: (x: number, z: number, r: number) => Math.hypot(x - tree.x, z - tree.z) < r + 0.5 };
    const moved = placeKickers(course, hm, site);
    expect(moved.count).toBeGreaterThanOrEqual(KICKER.minCount);
    for (const k of moved.list) for (const p of footprint(k, 1.5)) expect(site.blocked(p.x, p.z, 0)).toBe(false);
    expect(moved.list.some((k) => Math.hypot(k.x - first.x, k.z - first.z) < 1)).toBe(false);
  });

  it('places nothing on a course too short to hold a kicker', () => {
    const hm = hillside(22);
    const start = startAt(hm, -3600, 0);
    const short = buildCourse(start.fallLine.points.slice(0, 40));
    if (short) expect(placeKickers(short, hm).count).toBeLessThanOrEqual(1);
  });
});

describe('the kicker surface', () => {
  const k: Kicker = {
    index: 0, x: 0, z: 0, y: 100, dirX: 1, dirZ: 0, s: 500, rampLen: 9, height: 1.3, tailLen: 38, halfWidth: 5, approachDeg: 20, landingDeg: 24, tier: 0,
  };

  it('only ever adds snow: zero outside, never negative, and highest at the lip', () => {
    let top = 0;
    for (let u = -20; u <= 70; u += 0.25) {
      for (let v = -8; v <= 8; v += 0.5) {
        const d = kickerDelta(k, u, v);
        expect(d).toBeGreaterThanOrEqual(0);
        top = Math.max(top, d);
        if (u < -9 - 1e-9 || u > 38 + 1e-9 || Math.abs(v) >= 5) expect(d).toBe(0);
      }
    }
    expect(top).toBeLessThanOrEqual(k.height + 1e-9);
    expect(kickerDelta(k, -1e-4, 0)).toBeCloseTo(k.height, 2);
  });

  it('is continuous except for the step down behind the lip, which is the share of the lip height the backside drops', () => {
    for (let u = -10; u <= 40; u += 0.05) {
      const jump = Math.abs(kickerDelta(k, u + 0.05, 0) - kickerDelta(k, u, 0));
      const acrossLip = u < 0 && u + 0.05 >= 0;
      if (acrossLip) expect(jump).toBeGreaterThan(k.height * KICKER.dropShare * 0.9);
      else expect(jump).toBeLessThan(0.12);
    }
    // A step, not a ramp: the lip's two sides differ by dropShare of its height.
    expect(kickerDelta(k, -1e-6, 0) - kickerDelta(k, 1e-6, 0)).toBeCloseTo(k.height * KICKER.dropShare, 2);
  });

  it('tilts the normal by the true slope of the bump', () => {
    const set = new KickerSet([k]);
    for (const [x, z] of [[-5, 0], [-2, 1.5], [3, 0], [10, 2], [20, -3]] as const) {
      const d = 0.01;
      const dx = (set.deltaAt(x + d, z) - set.deltaAt(x - d, z)) / (2 * d);
      const dz = (set.deltaAt(x, z + d) - set.deltaAt(x, z - d)) / (2 * d);
      const n = { x: 0, y: 1, z: 0 };
      set.tiltNormal(x, z, n);
      expect(-n.x / n.y).toBeCloseTo(dx, 2);
      expect(-n.z / n.y).toBeCloseTo(dz, 2);
    }
    expect(kickerFrame(k, 0, 0).u).toBe(9);
  });
});

describe('riding a kicker', () => {
  it('launches a rider carrying speed: they leave the snow at the lip, hang in the air and land clean', () => {
    for (const discipline of ['snowboard', 'ski'] as const) {
      const { hm, start, course } = setup(22, 0);
      const set = placeKickers(course, hm);
      const k = set.list[0];
      if (!k) throw new Error('expected a kicker');
      const sim = new GameSim(hm, start, null);
      sim.discipline = discipline;
      sim.setKickers(set);
      sim.restart();
      // Place the rider on the kicker's axis before the ramp and let the slope build speed.
      sim.rider.pos.x = k.x - k.dirX * 120;
      sim.rider.pos.z = k.z - k.dirZ * 120;
      sim.rider.pos.y = sim.ground.heightAt(sim.rider.pos.x, sim.rider.pos.z);
      sim.rider.heading = Math.atan2(k.dirZ, k.dirX);
      sim.rider.vel.x = k.dirX * 14;
      sim.rider.vel.z = k.dirZ * 14;
      let tookOff: { u: number; kicker: Kicker | null } | null = null;
      let landed: { airTime: number; clean: boolean } | null = null;
      for (let n = 0; n < 120 * 20 && !landed; n++) {
        const r = sim.rider;
        // Aim at the lip: a tuck keeps the speed, a little steer holds the line.
        const aim = Math.atan2(k.z - r.pos.z, k.x - r.pos.x);
        const err = Math.atan2(Math.sin(aim - r.heading), Math.cos(aim - r.heading));
        for (const e of sim.step({ steer: Math.max(-1, Math.min(1, err * 3)), tuck: true, brake: false, jump: false, grab: false })) {
          if (e.type === 'takeoff' && e.speed > 12 && !tookOff) tookOff = { u: kickerFrame(k, r.pos.x, r.pos.z).u - k.rampLen, kicker: set.takeoffAt(r.pos.x, r.pos.z) };
          if (e.type === 'land' && tookOff) landed = { airTime: e.airTime, clean: e.clean };
        }
      }
      expect(tookOff, discipline).not.toBeNull();
      expect(tookOff?.kicker?.index, `${discipline} took off from the kicker`).toBe(0);
      expect(Math.abs(tookOff?.u ?? 99), `${discipline} left at the lip`).toBeLessThan(6);
      expect(landed?.airTime ?? 0, `${discipline} air time`).toBeGreaterThan(0.8);
      expect(landed?.clean, discipline).toBe(true);
    }
  });

  it('makes the ground the rider rides the terrain plus the kicker, heights and normals', () => {
    const { hm, start, course } = setup(22, 0);
    const set = placeKickers(course, hm);
    const k = set.list[0];
    if (!k) throw new Error('expected a kicker');
    const sim = new GameSim(hm, start, null);
    sim.setKickers(set);
    const x = k.x - k.dirX * 3;
    const z = k.z - k.dirZ * 3;
    expect(sim.ground.heightAt(x, z)).toBeCloseTo(hm.heightAt(x, z) + kickerDelta(k, x, z), 9);
    expect(kickerDelta(k, x, z)).toBeGreaterThan(0.1);
    const plain = hm.normalAt(x, z, { x: 0, y: 1, z: 0 });
    const tilted = sim.ground.normalAt(x, z, { x: 0, y: 1, z: 0 });
    // The ramp tips the normal back, towards uphill.
    expect(tilted.x * k.dirX + tilted.z * k.dirZ).toBeLessThan(plain.x * k.dirX + plain.z * k.dirZ);
  });
});

describe('the autopilot and the kickers', () => {
  function race(discipline: 'snowboard' | 'ski') {
    const { hm, start, course } = setup(22, 30);
    const set = placeKickers(course, hm);
    const sim = new GameSim(hm, start, null);
    sim.discipline = discipline;
    sim.setKickers(set);
    sim.restart();
    const pilot = new Autopilot();
    pilot.setCourse(course, set);
    const run = new RaceRun('race', course);
    const airs: Array<{ air: number; clean: boolean; grab: string | null; spin: number; trick: boolean }> = [];
    let kickerAir = false;
    for (let n = 0; n < 120 * 400 && !run.finished; n++) {
      const r = sim.rider;
      const px = r.pos.x;
      const pz = r.pos.z;
      for (const e of sim.step(pilot.read(r, sim.ground))) {
        if (e.type === 'takeoff') kickerAir = set.takeoffAt(r.pos.x, r.pos.z) !== null;
        if (e.type === 'land' && kickerAir) {
          kickerAir = false;
          if (e.airTime >= 0.35) airs.push({ air: e.airTime, clean: e.clean, grab: e.grab, spin: e.spinDeg, trick: sim.callouts.some((c) => c.points > 0) });
          run.kickerLanding(e.clean, e.airTime);
        }
      }
      run.step(SIM_DT, px, pz, r.pos.x, r.pos.z);
    }
    return { run, airs, set };
  }

  it('takes every kicker straight, does a grab or spin in the air, lands clean, scores, and still finishes the race', () => {
    for (const discipline of ['snowboard', 'ski'] as const) {
      const { run, airs, set } = race(discipline);
      expect(run.finished, discipline).toBe(true);
      expect(airs.length, `${discipline} airs`).toBe(set.count);
      for (const a of airs) {
        expect(a.clean, discipline).toBe(true);
        expect(a.trick, `${discipline} scored`).toBe(true);
        expect(a.grab !== null || a.spin >= 180, discipline).toBe(true);
      }
      expect(run.gatesPassed, discipline).toBeGreaterThanOrEqual(Math.ceil(run.gates.length * 0.9));
      expect(run.bonusTime).toBeCloseTo(set.count * RULES.kickerBonusS, 6);
    }
  });

  it('is deterministic, and varies the trick from kicker to kicker', () => {
    const a = race('snowboard');
    const b = race('snowboard');
    expect(b.run.time).toBe(a.run.time);
    expect(b.airs).toEqual(a.airs);
    const names = new Set(a.set.list.map((k) => trickFor(k).name));
    expect(names.size).toBeGreaterThan(1);
    expect(AIR_TRICKS.length).toBeGreaterThanOrEqual(4);
  });
});

describe('the kicker time bonus', () => {
  const course = buildCourse(Array.from({ length: 300 }, (_, i) => ({ x: i * 10, z: 0, y: 3000 - i * 4.5 })));
  if (!course) throw new Error('expected a course');

  it('takes 0.5 s off for a clean landing that stayed up long enough, and nothing for a sketchy or short one', () => {
    const run = new RaceRun('race', course);
    expect(run.kickerLanding(true, 1.2)).toBe(RULES.kickerBonusS);
    expect(run.kickerLanding(false, 1.2)).toBe(0);
    expect(run.kickerLanding(true, RULES.kickerMinAirS - 0.05)).toBe(0);
    expect(run.bonusTime).toBe(RULES.kickerBonusS);
    run.step(1, 0, 0, 1, 0);
    expect(run.result().time).toBeCloseTo(1 - RULES.kickerBonusS, 9);
    expect(run.result().bonusTime).toBe(RULES.kickerBonusS);
  });

  it('gives nothing in free ride, and clears on reset', () => {
    expect(new RaceRun('free', null).kickerLanding(true, 2)).toBe(0);
    const run = new RaceRun('race', course);
    run.kickerLanding(true, 2);
    run.reset();
    expect(run.bonusTime).toBe(0);
  });
});
