// Snow spray against the rider's real pose: in a hard carve, on the board and
// on skis, turning either way, the spray must stay low and clear of the body
// (it used to fly up the inside of the turn and cover the skier). Its amount
// follows the lateral slip, and its shape the slip angle: a thin rooster tail in
// a carve, a wide sheet in a skid.

import { Quaternion, Vector3, type Bone } from 'three';
import { describe, expect, it } from 'vitest';
import { RiderAnimator } from '../../src/character/animator.ts';
import type { GearAnimator } from '../../src/character/animatorCore.ts';
import { jointPositions, slimBody } from '../../src/character/physique.ts';
import { Rig } from '../../src/character/rig.ts';
import { buildRider } from '../../src/character/riderBuild.ts';
import { SkiAnimator } from '../../src/character/skiAnimator.ts';
import type { Discipline } from '../../src/core/discipline.ts';
import { createRider, stepRider, type Ground, type RiderEvent } from '../../src/physics/physics.ts';
import { SIM_DT } from '../../src/physics/sim.ts';
import { lateralSlip, sheetShare, SnowSpray, SPRAY, sprayRate } from '../../src/effects/riderEffects.ts';
import type { GearContact } from '../../src/character/animatorCore.ts';
import { boneWorld, loadRiderFixture } from './riderFixture.ts';

const flat: Ground = {
  heightAt: () => 0,
  normalAt: (_x, _z, out) => {
    out.x = 0;
    out.y = 1;
    out.z = 0;
    return out;
  },
  inBounds: () => true,
};

/** Distance from p to the segment a-b. */
function toSegment(p: Vector3, a: Vector3, b: Vector3): number {
  const ab = b.clone().sub(a);
  const t = Math.min(1, Math.max(0, p.clone().sub(a).dot(ab) / ab.lengthSq()));
  return p.distanceTo(a.clone().addScaledVector(ab, t));
}

interface Carve {
  readonly live: number;
  /** Share of visible spray within 25 cm of the body (pelvis to head) or the thighs. */
  readonly onBody: number;
  /** Share of visible spray on the inside of the turn (the side the rider leans to). */
  readonly inside: number;
  /** 95th percentile height of visible spray above the snow (m). */
  readonly high: number;
  /** Share of visible spray within 25 cm of the torso (pelvis to head). */
  readonly onTorso: number;
}

async function carve(discipline: Discipline, steer: number, brake = false): Promise<Carve> {
  const { body, bones } = await loadRiderFixture();
  const rig = new Rig(bones);
  const build = buildRider(slimBody(body, jointPositions(rig.bindP)), discipline);
  const anim: GearAnimator = discipline === 'ski' ? new SkiAnimator(rig, { left: build.soles.lead, right: build.soles.rear }) : new RiderAnimator(rig, build.soles);
  const spray = new SnowSpray();
  const s = createRider(0, 0, 0, 0, discipline);
  s.vel.x = 16;
  const events: RiderEvent[] = [];
  const up = new Vector3(0, 1, 0);
  const named = (n: string): Bone => bones[rig.index(n)] as Bone;
  let live = 0;
  let onBody = 0;
  let onTorso = 0;
  let inside = 0;
  const heights: number[] = [];
  const before = new Vector3();
  for (let k = 0; k < Math.round(1.6 / SIM_DT); k++) {
    before.set(s.vel.x, 0, s.vel.z);
    stepRider(s, { steer, tuck: false, brake, jump: false, grab: false }, flat, SIM_DT, events);
    anim.update(s, up, SIM_DT, { heightAt: () => 0 }, 3);
    spray.update(s, anim.contacts, SIM_DT);
    if (k * SIM_DT < 0.8) continue;
    bones[0]?.updateMatrixWorld(true);
    // Model space: the rider's position is the origin.
    const pelvis = boneWorld(named('pelvis'));
    const head = boneWorld(named('Head'));
    const knees = [boneWorld(named('calf_l')), boneWorld(named('calf_r'))];
    // The turn's centre, from the velocity's change across itself: inside the turn is nearer it.
    const v = new Vector3(s.vel.x, 0, s.vel.z);
    const bend = v.clone().sub(before);
    const speed = v.length();
    v.normalize();
    const across = bend.addScaledVector(v, -bend.dot(v));
    const radius = (speed * speed * SIM_DT) / Math.max(1e-6, across.length());
    const centre = across.normalize().multiplyScalar(radius);
    const pos = spray.points.geometry.getAttribute('position');
    const alpha = spray.points.geometry.getAttribute('aAlpha');
    for (let i = 0; i < pos.count; i++) {
      if (alpha.getX(i) < 0.05) continue;
      const p = new Vector3(pos.getX(i) - s.pos.x, pos.getY(i) - s.pos.y, pos.getZ(i) - s.pos.z);
      live++;
      const near = Math.min(toSegment(p, pelvis, head), ...knees.map((kn) => toSegment(p, pelvis, kn)));
      if (near < 0.25) onBody++;
      if (toSegment(p, pelvis, head) < 0.25) onTorso++;
      if (Math.hypot(p.x - centre.x, p.z - centre.z) < radius - 0.1) inside++;
      heights.push(p.y);
    }
  }
  heights.sort((a, b) => a - b);
  return { live, onBody: onBody / Math.max(1, live), inside: inside / Math.max(1, live), high: heights[Math.floor(heights.length * 0.95)] ?? 0, onTorso: onTorso / Math.max(1, live) };
}

/**
 * A straight run at 14 m/s along +x with the gear turned `slipDeg` off the travel line, the edge and carve load
 * set by hand: the spray's footprint after 1.5 s, in the rider's frame. `thickness` is how wide the spray is
 * across the travel line where it is (the spread across, in 1 m slices along, median over the slices, m);
 * `live` the particles alive.
 */
function footprint(slipDeg: number, carveG: number, edge: number): { live: number; thickness: number } {
  const spray = new SnowSpray();
  const s = createRider(0, 0, 0, 0);
  const slip = (slipDeg * Math.PI) / 180;
  s.vel.x = 14;
  s.heading = -slip;
  s.carveG = carveG;
  s.edge = edge;
  const board: GearContact = { q: new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), slip), pos: new Vector3(), halfWidth: 0.13, front: 0.75, back: 0.75 };
  for (let k = 0; k < Math.round(1.5 / SIM_DT); k++) {
    s.pos.x += s.vel.x * SIM_DT;
    spray.update(s, [board], SIM_DT);
  }
  const pos = spray.points.geometry.getAttribute('position');
  const size = spray.points.geometry.getAttribute('aSize');
  const slices = new Map<number, number[]>();
  let live = 0;
  for (let i = 0; i < pos.count; i++) {
    if (!(size.getX(i) > 0)) continue;
    live++;
    const key = Math.floor(pos.getX(i) - s.pos.x);
    const slice = slices.get(key) ?? [];
    slice.push(pos.getZ(i) - s.pos.z);
    slices.set(key, slice);
  }
  const spreads: number[] = [];
  for (const zs of slices.values()) {
    if (zs.length < 3) continue;
    const m = zs.reduce((a, z) => a + z, 0) / zs.length;
    spreads.push(Math.sqrt(zs.reduce((a, z) => a + (z - m) ** 2, 0) / zs.length));
  }
  spreads.sort((a, b) => a - b);
  return { live, thickness: spreads[Math.floor(spreads.length / 2)] ?? 0 };
}

describe('snow spray', () => {
  for (const discipline of ['ski', 'snowboard'] as const) {
    for (const steer of [1, -1]) {
      it(`${discipline}, hard carve ${steer > 0 ? 'one way' : 'the other'}: low, out of the turn and off the body`, async () => {
        const c = await carve(discipline, steer);
        expect(c.live, 'spray flies in a hard carve').toBeGreaterThan(200);
        expect(c.onBody, 'share on the body').toBeLessThan(0.02);
        expect(c.inside, 'share inside the turn').toBeLessThan(0.1);
        expect(c.high, '95th percentile height').toBeLessThan(0.2);
      });
    }
  }
});

describe('spray from slip', () => {
  it('measures the lateral slip against the heading, either way round and riding switch', () => {
    expect(lateralSlip({ vel: { x: 10, y: 0, z: 0 }, heading: 0 })).toEqual({ speed: 0, angle: 0 });
    const side = lateralSlip({ vel: { x: 10, y: -3, z: 0 }, heading: Math.PI / 2 });
    expect(side.speed).toBeCloseTo(10, 9);
    expect(side.angle).toBeCloseTo(Math.PI / 2, 9);
    const a = lateralSlip({ vel: { x: 8, y: 0, z: 6 }, heading: 0 });
    expect(a.speed).toBeCloseTo(6, 9);
    expect(a.angle).toBeCloseTo(Math.asin(0.6), 9);
    // Switch: the board points the other way down the same line.
    expect(lateralSlip({ vel: { x: 8, y: 0, z: 6 }, heading: Math.PI }).speed).toBeCloseTo(6, 9);
    expect(lateralSlip({ vel: { x: 0, y: -2, z: 0 }, heading: 1 })).toEqual({ speed: 0, angle: 0 });
  });

  it('is a rooster tail under 7 degrees of slip and a sheet past 26', () => {
    expect(sheetShare(0)).toBe(0);
    expect(sheetShare((6.8 * Math.PI) / 180)).toBe(0);
    expect(sheetShare((26 * Math.PI) / 180)).toBe(1);
    expect(sheetShare(1.2)).toBe(1);
  });

  it('throws particles in proportion to the slip speed', () => {
    // A skid at 40 degrees, no carve load: the rate is the slip's alone.
    const at = (speed: number): number => sprayRate({ vel: { x: speed * Math.cos(0.7), y: 0, z: speed * Math.sin(0.7) }, heading: 0, carveG: 0 });
    expect(at(10)).toBeCloseTo(SPRAY.perSlip * 10 * Math.sin(0.7), 9);
    expect(at(20) / at(10)).toBeCloseTo(2, 9);
    expect(at(0)).toBe(0);
    // And the pool really throws them: twice the slip, twice the live spray.
    const live = (speed: number): number => {
      const spray = new SnowSpray();
      const s = createRider(0, 0, 0, 0);
      s.vel.x = speed * Math.cos(0.7);
      s.vel.z = speed * Math.sin(0.7);
      s.edge = 0.5;
      const board: GearContact = { q: new Quaternion(), pos: new Vector3(), halfWidth: 0.13, front: 0.75, back: 0.75 };
      for (let k = 0; k < Math.round(1.5 / SIM_DT); k++) spray.update(s, [board], SIM_DT);
      const size = spray.points.geometry.getAttribute('aSize');
      let n = 0;
      for (let i = 0; i < size.count; i++) if (size.getX(i) > 0) n++;
      return n;
    };
    const slow = live(9);
    const fast = live(18);
    expect(slow).toBeGreaterThan(100);
    expect(fast / slow).toBeGreaterThan(1.9);
    expect(fast / slow).toBeLessThan(2.1);
  });

  it('throws a thin rooster tail in a carve and a wide sheet in a skid', () => {
    // A loaded carve slipping 2 degrees; a skid at 40 degrees with the load the physics gives one (0.9 g).
    const tail = footprint(2, 2, 0.9);
    const sheet = footprint(40, 0.9, -0.45);
    console.log(`SPRAY footprint: rooster tail ${tail.live} live, ${tail.thickness.toFixed(3)} m across; sheet ${sheet.live} live, ${sheet.thickness.toFixed(3)} m across`);
    expect(sheet.live).toBeGreaterThan(1.5 * tail.live);
    expect(sheet.thickness).toBeGreaterThan(2.5 * tail.thickness);
    expect(tail.thickness).toBeLessThan(0.2);
  });

  for (const discipline of ['snowboard', 'ski'] as const) {
    it(`${discipline}: a hockey stop throws more spray than a hard carve, low and off the torso`, async () => {
      const tail = await carve(discipline, 1);
      const sheet = await carve(discipline, 0, true);
      console.log(`SPRAY ${discipline}: carve ${tail.live} live; hockey stop ${sheet.live} live, ${(100 * sheet.onTorso).toFixed(1)}% on the torso, ${(100 * sheet.onBody).toFixed(1)}% within 25 cm of torso or thighs, p95 height ${sheet.high.toFixed(2)} m`);
      // 1.2x: with agent 04's softer edge grip a ski hockey stop sheds sideways speed slower, so its sheet is ~1.29x a carve.
      expect(sheet.live).toBeGreaterThan(1.2 * tail.live);
      expect(sheet.onTorso, 'share on the torso').toBeLessThan(0.03);
      // The sheet rises past the boots but stays below the knees.
      expect(sheet.high).toBeLessThan(0.5);
    });
  }
});
