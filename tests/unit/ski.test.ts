import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { jointPositions, slimBody } from '../../src/character/physique.ts';
import { Rig } from '../../src/character/rig.ts';
import { buildRider } from '../../src/character/riderBuild.ts';
import { SKI, SkiAnimator } from '../../src/character/skiAnimator.ts';
import { Autopilot, timeToLand } from '../../src/physics/autopilot.ts';
import { carveRadiusAt, createRider, crashRider, PHYS_BY_DISCIPLINE, SKI_PHYS, speedOf, stepRider, type Ground, type RiderEvent, type RiderInput, type RiderState } from '../../src/physics/physics.ts';
import { GameSim, SIM_DT } from '../../src/physics/sim.ts';
import { trailStamps } from '../../src/effects/trailStamps.ts';
import type { TrailStamp } from '../../src/effects/snowTrailsApi.ts';
import { Heightmap } from '../../src/terrain/heightmap.ts';
import { findStart, findSummit } from '../../src/geospatial/startPoint.ts';
import { boneWorld, boneWorldQuat, loadRiderFixture } from './riderFixture.ts';

/** A broad ridge falling away at ~28 degrees on both sides, 2.6 km across (as in sim.test). */
function ridge(): Heightmap {
  const size = 201;
  const spacing = 13;
  const h = new Float32Array(size * size);
  const c = (size - 1) / 2;
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const dx = (i - c) * spacing;
      const dz = (j - c) * spacing;
      h[j * size + i] = 3000 - Math.hypot(dx * 0.35, dz) * Math.tan((28 * Math.PI) / 180);
    }
  }
  return new Heightmap(size, spacing, h);
}

/** An endless plane falling towards +x at `deg` degrees. */
function plane(deg: number): Ground {
  const a = (deg * Math.PI) / 180;
  return {
    heightAt: (x) => -Math.tan(a) * x,
    normalAt: (_x, _z, out) => {
      out.x = Math.sin(a);
      out.y = Math.cos(a);
      out.z = 0;
      return out;
    },
    inBounds: () => true,
  };
}

function skiSim(): GameSim {
  const hm = ridge();
  const sim = new GameSim(hm, findStart(hm, findSummit(hm, 0, 0, 300)), null);
  sim.discipline = 'ski';
  sim.restart();
  return sim;
}

const idle = (): RiderInput => ({ steer: 0, tuck: false, brake: false, jump: false, grab: false });

describe('skis: physics', () => {
  it('carve: path radius is the 15 m sidecut x cos(edge), or the wider arc the lean balances at speed, within 2%', () => {
    const ground = plane(0);
    for (const steer of [0.35, 0.6, 0.85, 1]) {
      for (const side of [1, -1]) {
        const s = createRider(0, 0, 0, 0, 'ski');
        s.vel.x = 13;
        const events: RiderEvent[] = [];
        const input = { ...idle(), steer: steer * side };
        const radii: number[] = [];
        const want: number[] = [];
        let edges = 0;
        for (let k = 0; k < 240; k++) {
          const before = Math.atan2(s.vel.z, s.vel.x);
          stepRider(s, input, ground, SIM_DT, events);
          // Let the edge build and the slip settle, then measure the travel line's curvature.
          if (k < 90) continue;
          let turn = Math.atan2(s.vel.z, s.vel.x) - before;
          turn = Math.atan2(Math.sin(turn), Math.cos(turn));
          radii.push((Math.hypot(s.vel.x, s.vel.z) * SIM_DT) / Math.abs(turn));
          want.push(carveRadiusAt(s.edge, Math.hypot(s.vel.x, s.vel.z), 1, SKI_PHYS));
          edges += Math.abs(s.edge);
          expect(Math.sign(turn)).toBe(side);
        }
        const edge = edges / radii.length;
        const measured = radii.reduce((a, b) => a + b, 0) / radii.length;
        const expected = want.reduce((a, b) => a + b, 0) / want.length;
        expect(Math.abs(measured / expected - 1), `steer ${steer * side}: R ${measured.toFixed(2)} vs ${expected.toFixed(2)} at edge ${edge.toFixed(3)}`).toBeLessThan(0.02);
        expect(s.skid).toBeLessThan(0.05);
      }
    }
  });

  it('a snowplough slows the skier when slow; at speed the brake is a hockey stop instead', () => {
    const ground = plane(12);
    const run = (brake: boolean, v0: number, seconds: number): RiderState => {
      const s = createRider(0, 0, 0, 0, 'ski');
      s.vel.x = v0 * Math.cos((12 * Math.PI) / 180);
      s.vel.y = -v0 * Math.sin((12 * Math.PI) / 180);
      const events: RiderEvent[] = [];
      for (let k = 0; k < Math.round(seconds / SIM_DT); k++) stepRider(s, { ...idle(), brake }, ground, SIM_DT, events);
      return s;
    };
    const coast = run(false, 6, 3);
    const plough = run(true, 6, 3);
    expect(speedOf(coast)).toBeGreaterThan(8);
    expect(plough.plough).toBeGreaterThan(0.95);
    expect(plough.brakeSide).toBe(0);
    expect(speedOf(plough)).toBeLessThan(6);
    expect(speedOf(plough)).toBeLessThan(speedOf(coast) - 4);
    const fast = run(true, 15, 0.5);
    expect(fast.brakeSide).not.toBe(0);
    expect(fast.plough).toBeLessThan(0.01);
    expect(speedOf(fast)).toBeLessThan(15);
    // A board never ploughs.
    const board = createRider(0, 0, 0, 0, 'snowboard');
    board.vel.x = 5;
    stepRider(board, { ...idle(), brake: true }, ground, SIM_DT, []);
    expect(board.brakeSide).not.toBe(0);
  });

  it('pole plants land at the turn starts, on the inside of each new turn, through a whole autopilot run', () => {
    const sim = skiSim();
    const pilot = new Autopilot();
    const plants: { t: number; side: number }[] = [];
    /** Times the edge committed to a new side (crossed the engage angle). */
    const changes: { t: number; side: number }[] = [];
    let lastSide = 0;
    for (let k = 0; k < Math.round(20 / SIM_DT); k++) {
      const events = sim.step(pilot.read(sim.rider, sim.ground));
      const r = sim.rider;
      for (const e of events) if (e.type === 'polePlant') plants.push({ t: r.time, side: e.side });
      const side = r.mode === 'ground' && Math.abs(r.edge) > SKI_PHYS.edgeEngage ? Math.sign(r.edge) : 0;
      if (side !== 0 && side !== lastSide) changes.push({ t: r.time, side });
      if (side !== 0 || r.mode !== 'ground') lastSide = r.mode === 'ground' ? side : 0;
    }
    expect(pilot.landedGrab).toBe(true);
    expect(plants.length).toBeGreaterThanOrEqual(8);
    expect(new Set(plants.map((p) => p.side)).size).toBe(2);
    for (const p of plants) {
      // The nearest edge change onto the plant's side, before or after it.
      const near = changes.filter((c) => c.side === p.side).reduce((best, c) => Math.min(best, Math.abs(c.t - p.t)), Infinity);
      expect(near, `plant at ${p.t.toFixed(2)} s side ${p.side}`).toBeLessThan(0.3);
    }
  });
});

describe('skis: animation on the real skeleton', () => {
  it('keeps both boot soles within 1 cm of their bindings over a whole autopilot run, a wipeout and the get-up', async () => {
    const { body, bones } = await loadRiderFixture();
    const rig = new Rig(bones);
    const build = buildRider(slimBody(body, jointPositions(rig.bindP)), 'ski');
    const anim = new SkiAnimator(rig, { left: build.soles.lead, right: build.soles.rear });
    const sim = skiSim();
    const pilot = new Autopilot();
    const ground = { heightAt: (x: number, z: number) => sim.ground.heightAt(x, z) };
    const n = new Vector3();
    const feet = [
      { foot: rig.index('foot_l'), sole: build.soles.lead.soleBind, k: 0 },
      { foot: rig.index('foot_r'), sole: build.soles.rear.soleBind, k: 1 },
    ] as const;
    let worst = 0;
    let worstAt = '';
    let frames = 0;
    let crashed = false;
    let planted = 0;
    const modes = new Set<string>();
    const grabs = new Set<string>();
    for (let k = 0; k < Math.round(24 / SIM_DT); k++) {
      if (!crashed && sim.rider.time > 20) {
        crashRider(sim.rider, 'tree', []);
        crashed = true;
      }
      const events = sim.step(pilot.read(sim.rider, sim.ground));
      planted += events.filter((e) => e.type === 'polePlant').length;
      if (k % 2 !== 0) continue;
      const r = sim.rider;
      modes.add(r.mode);
      if (r.grab) grabs.add(r.grab);
      n.set(r.normal.x, r.normal.y, r.normal.z);
      anim.update(r, n, SIM_DT * 2, ground, r.mode === 'air' ? timeToLand(r, sim.ground) : 3);
      bones[0]?.updateMatrixWorld(true);
      for (const f of feet) {
        const foot = bones[f.foot];
        if (!foot) throw new Error('missing foot');
        const delta = boneWorldQuat(foot).multiply((rig.bindQ[f.foot] as Quaternion).clone().invert());
        const sole = f.sole.clone().sub(rig.bindP[f.foot] as Vector3).applyQuaternion(delta).add(boneWorld(foot));
        // The binding, worked out here from the ski as drawn: on the base centre, up by the stack, back by the mount.
        const q = anim.skiQ[f.k];
        const binding = new Vector3(-SKI.mount, SKI.stack, 0).applyQuaternion(q).add(anim.skiPos[f.k]);
        const err = sole.distanceTo(binding);
        if (err > worst) worstAt = `${r.mode} t=${r.time.toFixed(2)} ${f.k === 0 ? 'left' : 'right'}`;
        worst = Math.max(worst, err);
        // The boot points along its ski.
        const toe = new Vector3(0, 0, 1).applyQuaternion(delta);
        const along = new Vector3(1, 0, 0).applyQuaternion(q);
        expect(toe.dot(along)).toBeGreaterThan(0.999);
      }
      frames++;
    }
    expect(frames).toBeGreaterThan(1000);
    expect([...modes].sort()).toEqual(['air', 'crashed', 'ground']);
    expect(grabs.size).toBeGreaterThan(0);
    expect(planted).toBeGreaterThan(5);
    expect(worst, worstAt).toBeLessThan(0.01);
  });

  /** Holds a skier in one state on a 20 degree plane falling towards +x and lets the pose settle. */
  async function settle(setup: (s: RiderState) => void): Promise<{ anim: SkiAnimator; rig: Rig; s: RiderState; g: Ground }> {
    const { body, bones } = await loadRiderFixture();
    const rig = new Rig(bones);
    const build = buildRider(slimBody(body, jointPositions(rig.bindP)), 'ski');
    const anim = new SkiAnimator(rig, { left: build.soles.lead, right: build.soles.rear });
    const g = plane(20);
    const s = createRider(0, 0, 0, 0, 'ski');
    setup(s);
    const n = new Vector3();
    for (let k = 0; k < 90; k++) {
      const nn = g.normalAt(s.pos.x, s.pos.z, { x: 0, y: 1, z: 0 });
      n.set(nn.x, nn.y, nn.z);
      anim.update(s, n, SIM_DT, { heightAt: (x, z) => g.heightAt(x, z) }, 3);
    }
    return { anim, rig, s, g };
  }

  it('tucks with the hands ahead of the face and the poles back under the arms, tips trailing near level', async () => {
    const { anim, rig, s, g } = await settle((r) => {
      r.vel.x = 24;
      r.tuck = 1;
      r.crouch = 1;
    });
    const head = rig.modelP[rig.index('Head')] as Vector3;
    for (let k = 0; k < 2; k++) {
      const grip = anim.grips[k] as Vector3;
      const tip = anim.tips[k] as Vector3;
      // Hands out in front, up near the head (not down at the knees).
      expect(grip.x, `grip ${k} ahead`).toBeGreaterThan(head.x - 0.15);
      expect(head.y - grip.y, `grip ${k} near head height`).toBeLessThan(0.35);
      // The shaft runs back down the skis, within 25 degrees of the snow's slope, tip off the snow.
      const shaft = tip.clone().sub(grip).normalize();
      const back = new Vector3(-Math.cos((20 * Math.PI) / 180), Math.sin((20 * Math.PI) / 180), 0);
      expect(shaft.dot(back), `pole ${k} trails back along the slope`).toBeGreaterThan(Math.cos((25 * Math.PI) / 180));
      expect(tip.y - g.heightAt(s.pos.x + tip.x, s.pos.z + tip.z), `pole ${k} tip off the snow`).toBeGreaterThan(0.1);
    }
  });

  it('a wipeout lies the skier down on the snow with the skis twisted apart', async () => {
    const { anim, rig, s, g } = await settle((r) => {
      r.vel.x = 4;
      crashRider(r, 'tree', []);
      r.crashTime = 0.6;
    });
    const pelvis = rig.modelP[rig.index('pelvis')] as Vector3;
    expect(pelvis.y - g.heightAt(s.pos.x + pelvis.x, s.pos.z + pelvis.z)).toBeLessThan(0.4);
    const a = new Vector3(1, 0, 0).applyQuaternion(anim.skiQ[0]);
    const b = new Vector3(1, 0, 0).applyQuaternion(anim.skiQ[1]);
    expect(Math.acos(Math.min(1, a.dot(b)))).toBeGreaterThan(0.4);
  });
});

describe('discipline switch', () => {
  it('swaps the outfit, the physics and the tracks together', async () => {
    const sim = skiSim();
    expect(sim.rider.discipline).toBe('ski');
    expect(PHYS_BY_DISCIPLINE[sim.rider.discipline]).toBe(SKI_PHYS);
    const stamps: TrailStamp[] = [];
    const ride = (): number => {
      const pilot = new Autopilot();
      for (let k = 0; k < Math.round(3 / SIM_DT); k++) sim.step(pilot.read(sim.rider, sim.ground));
      return trailStamps(sim.rider, sim.rider.discipline, stamps);
    };
    expect(ride()).toBe(2);
    sim.discipline = 'snowboard';
    sim.restart();
    expect(sim.rider.discipline).toBe('snowboard');
    expect(PHYS_BY_DISCIPLINE[sim.rider.discipline].sidecutRadius).not.toBe(SKI_PHYS.sidecutRadius);
    expect(ride()).toBe(1);

    const { body, bones } = await loadRiderFixture();
    const slim = slimBody(body, jointPositions(new Rig(bones).bindP));
    const boots = (d: 'ski' | 'snowboard') => buildRider(slim, d).garments.map((g) => g.name);
    expect(boots('ski')).toContain('skiBoots');
    expect(boots('ski')).not.toContain('boots');
    expect(boots('snowboard')).toContain('boots');
    expect(boots('snowboard')).not.toContain('skiBoots');
  });
});
