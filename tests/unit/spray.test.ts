// Snow spray against the rider's real pose: in a hard carve, on the board and
// on skis, turning either way, the spray must stay low and clear of the body
// (it used to fly up the inside of the turn and cover the skier).

import { Vector3, type Bone } from 'three';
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
import { SnowSpray } from '../../src/effects/riderEffects.ts';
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
}

async function carve(discipline: Discipline, steer: number): Promise<Carve> {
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
  let inside = 0;
  const heights: number[] = [];
  const before = new Vector3();
  for (let k = 0; k < Math.round(1.6 / SIM_DT); k++) {
    before.set(s.vel.x, 0, s.vel.z);
    stepRider(s, { steer, tuck: false, brake: false, jump: false, grab: false }, flat, SIM_DT, events);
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
      if (Math.hypot(p.x - centre.x, p.z - centre.z) < radius - 0.1) inside++;
      heights.push(p.y);
    }
  }
  heights.sort((a, b) => a - b);
  return { live, onBody: onBody / Math.max(1, live), inside: inside / Math.max(1, live), high: heights[Math.floor(heights.length * 0.95)] ?? 0 };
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
