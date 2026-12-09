import { describe, expect, it } from 'vitest';
import { BIG_AIR, bigAirCurve, curveAt, designLanding, dragAtAltitude, flightOver, profileAt, rampFor } from '../../src/environment/bigAir.ts';
import { KickerSet, kickerDelta, kickerFrame, kickerKind, placeKickers, type Kicker } from '../../src/environment/kickers.ts';
import { buildCourse } from '../../src/gameplay/course.ts';
import { GameSim } from '../../src/physics/sim.ts';
import { DEFAULT_TUNING } from '../../src/physics/physics.ts';
import { Heightmap } from '../../src/terrain/heightmap.ts';
import { startAt } from '../../src/geospatial/startSearch.ts';

const DEG = Math.PI / 180;

/** A long hillside falling towards +x at `deg` degrees with a gentle roll along it. */
function hillside(deg: number): Heightmap {
  const size = 641;
  const spacing = 13;
  const h = new Float32Array(size * size);
  const c = (size - 1) / 2;
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const x = (i - c) * spacing;
      h[j * size + i] = 2800 - x * Math.tan(deg * DEG) + 2 * Math.sin(x / 90);
    }
  }
  return new Heightmap(size, spacing, h);
}

function bigAirOn(deg: number): { hm: Heightmap; k: Kicker; set: KickerSet; start: ReturnType<typeof startAt> } {
  const hm = hillside(deg);
  const start = startAt(hm, -3600, 0);
  const course = buildCourse(start.fallLine.points);
  if (!course) throw new Error('no course');
  const set = placeKickers(course, hm);
  const k = set.bigAir;
  if (!k) throw new Error('expected a big air');
  return { hm, k, set, start };
}

describe('the big-air landing curve (constant equivalent fall height)', () => {
  const c = bigAirCurve();

  it('is a deck, a knuckle and a landing that only ever steepens, from flat to 38 degrees', () => {
    expect(curveAt(c, 0).y).toBeCloseTo(-BIG_AIR.deckDropM, 6);
    expect(curveAt(c, 1).m).toBeCloseTo(0, 6);
    expect(c.knuckleX).toBeGreaterThan(3);
    expect(c.capX).toBeGreaterThan(c.knuckleX + 30);
    let last = 0;
    for (let x = 0; x <= c.capX + 10; x += 0.5) {
      const deg = Math.atan(-curveAt(c, x).m) / DEG;
      expect(deg).toBeGreaterThanOrEqual(last - 1e-6);
      expect(deg).toBeLessThanOrEqual(BIG_AIR.landingMaxDeg + 1e-6);
      last = deg;
    }
    expect(last).toBeCloseTo(BIG_AIR.landingMaxDeg, 6);
  });

  it('lands every lip speed up to the steepest part at the design impact, give or take the drag', () => {
    const surface = (x: number): { y: number; m: number } => curveAt(c, x);
    let longest = 0;
    for (let v = 6; v <= 30; v += 0.5) {
      const f = flightOver(v, BIG_AIR.takeoffDeg, surface, BIG_AIR.designDragPerM);
      if (!f || f.x > c.capX) break;
      expect(f.impact, `${v} m/s`).toBeLessThan(BIG_AIR.designImpactMps + 0.15);
      longest = f.air;
    }
    // The design reaches 2.5 s of air before the landing stops steepening.
    expect(longest).toBeGreaterThan(2.5);
  });

  it('stays soft for a flatter-flying rider (thinner air, or a tuck): the curve is designed for the most drag', () => {
    const surface = (x: number): { y: number; m: number } => curveAt(c, x);
    for (let v = 8; v <= 22; v += 1) {
      const f = flightOver(v, BIG_AIR.takeoffDeg, surface, dragAtAltitude(3500) * 0.6);
      expect(f && f.impact, `${v} m/s`).toBeLessThan(BIG_AIR.designImpactMps + 0.2);
    }
  });

  it('without drag reproduces the published rule: a steeper take-off steepens the landing sooner', () => {
    const low = designLanding(10, 0.5, 4.5, 0, 38);
    const high = designLanding(20, 0.5, 4.5, 0, 38);
    expect(high.capX).toBeLessThan(low.capX);
  });

  it('pitches the lip at the take-off angle on any approach from 15 to 32 degrees, with a 2.5 to 3.5 m lip', () => {
    for (const deg of [15, 20, 25, 32]) {
      const r = rampFor(-Math.tan(deg * DEG));
      expect(r, `${deg}`).not.toBeNull();
      if (!r) continue;
      expect(r.height).toBeGreaterThanOrEqual(BIG_AIR.minLipHeightM);
      expect(r.height).toBeLessThanOrEqual(BIG_AIR.maxLipHeightM);
      // The parabola adds 2h / L of slope at the lip.
      expect(Math.atan(-Math.tan(deg * DEG) + (2 * r.height) / r.length) / DEG).toBeCloseTo(BIG_AIR.takeoffDeg, 6);
    }
  });
});

describe('a big air on the course', () => {
  it('is placed once, marked as a big air, and its snow only ever stands on the terrain', () => {
    const { k, set } = bigAirOn(20);
    expect(set.list.filter((q) => kickerKind(q) === 'bigAir')).toHaveLength(1);
    expect(kickerKind(k)).toBe('bigAir');
    expect(k.height).toBeGreaterThanOrEqual(2.5);
    expect(k.height).toBeLessThanOrEqual(3.5);
    const p = k.bigAir;
    if (!p) throw new Error('no profile');
    expect(p.designAir).toBeGreaterThanOrEqual(BIG_AIR.minAirS);
    expect(p.designImpact).toBeLessThanOrEqual(BIG_AIR.softCheckMps);
    expect(p.maxBuild).toBeLessThanOrEqual(BIG_AIR.maxBuildM);
    for (let u = -k.rampLen - 5; u <= k.tailLen + 5; u += 0.7) {
      for (const v of [-k.halfWidth, -3, 0, 4, k.halfWidth - 0.5]) {
        const x = k.x + k.dirX * u - k.dirZ * v;
        const z = k.z + k.dirZ * u + k.dirX * v;
        expect(kickerDelta(k, x, z)).toBeGreaterThanOrEqual(0);
      }
    }
    // It ends where it meets the ground.
    expect(profileAt(p, k.tailLen + 1).build).toBe(0);
  });

  it('makes the physics ground the designed surface: the deck at the lip less the step, the landing at its designed slope', () => {
    const { hm, k, set, start } = bigAirOn(20);
    const p = k.bigAir;
    if (!p) throw new Error('no profile');
    const sim = new GameSim(hm, start, null);
    sim.setKickers(set);
    const c = bigAirCurve();
    for (const u of [2, c.knuckleX + 5, 30, c.capX - 3]) {
      const x = k.x + k.dirX * u;
      const z = k.z + k.dirZ * u;
      const want = curveAt(c, u);
      expect(sim.ground.heightAt(x, z) - p.lipY, `height ${u} m past the lip`).toBeCloseTo(want.y, 1);
      const n = sim.ground.normalAt(x, z, { x: 0, y: 1, z: 0 });
      const slope = -(n.x * k.dirX + n.z * k.dirZ) / n.y;
      expect(Math.atan(slope) / DEG, `slope ${u} m past the lip`).toBeCloseTo(Math.atan(want.m) / DEG, 0);
    }
  });

  it('launches a rider at the design speed off the lip into 2 s or more of air and lands them soft and clean', () => {
    for (const discipline of ['snowboard', 'ski'] as const) {
      const { hm, k, set, start } = bigAirOn(20);
      const p = k.bigAir;
      if (!p) throw new Error('no profile');
      const sim = new GameSim(hm, start, null);
      sim.discipline = discipline;
      sim.setKickers(set);
      sim.restart();
      // Start at the foot of the ramp with the speed that is left at the lip after the climb, plus a little for friction.
      const r = sim.rider;
      r.pos.x = k.x - k.dirX * (k.rampLen + 2);
      r.pos.z = k.z - k.dirZ * (k.rampLen + 2);
      r.pos.y = sim.ground.heightAt(r.pos.x, r.pos.z);
      r.heading = Math.atan2(k.dirZ, k.dirX);
      const v0 = Math.sqrt((p.designSpeed - 1) ** 2 + 2 * 9.81 * (k.height + 2 * Math.tan(k.approachDeg * DEG))) + 0.4;
      const slope = Math.tan(k.approachDeg * DEG);
      r.vel.x = (k.dirX * v0) / Math.hypot(1, slope);
      r.vel.z = (k.dirZ * v0) / Math.hypot(1, slope);
      r.vel.y = (-slope * v0) / Math.hypot(1, slope);
      let tookOff: { u: number; speed: number } | null = null;
      let landed: { air: number; impact: number; clean: boolean; hard: boolean } | null = null;
      for (let n = 0; n < 120 * 8 && !landed; n++) {
        for (const e of sim.step({ steer: 0, tuck: false, brake: false, jump: false, grab: false })) {
          if (e.type === 'takeoff' && !tookOff) tookOff = { u: kickerFrame(k, sim.rider.pos.x, sim.rider.pos.z).u - k.rampLen, speed: e.speed };
          if (e.type === 'land' && tookOff) landed = { air: e.airTime, impact: e.impact, clean: e.clean, hard: e.hard ?? false };
          if (e.type === 'crash') throw new Error(`${discipline} crashed: ${e.reason}`);
        }
      }
      expect(tookOff, discipline).not.toBeNull();
      expect(Math.abs(tookOff?.u ?? 99), `${discipline} left at the lip`).toBeLessThan(1.5);
      expect(landed?.air ?? 0, `${discipline} air`).toBeGreaterThan(2);
      expect(landed?.impact ?? 99, `${discipline} impact, take-off ${tookOff?.speed} design ${p.designSpeed} air ${landed?.air}`).toBeLessThan(DEFAULT_TUNING.softImpact);
      expect(landed?.hard, discipline).toBe(false);
      expect(landed?.clean, discipline).toBe(true);
    }
  });
});
