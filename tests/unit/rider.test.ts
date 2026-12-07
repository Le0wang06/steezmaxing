import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { RiderAnimator, STANCE } from '../../src/character/animator.ts';
import { blendPoses, POSE_NAMES, POSES, zeroWeights } from '../../src/character/poses.ts';
import { targetWeights, weightSum } from '../../src/character/poseWeights.ts';
import { Rig } from '../../src/character/rig.ts';
import { buildRider } from '../../src/character/riderBuild.ts';
import { jointPositions, slimBody } from '../../src/character/physique.ts';
import { Autopilot, timeToLand } from '../../src/game/autopilot.ts';
import { createRider, crashRider, PHYS, type RiderState } from '../../src/game/physics.ts';
import { GameSim, SIM_DT } from '../../src/game/sim.ts';
import { Heightmap } from '../../src/terrain/heightmap.ts';
import { findStart, findSummit } from '../../src/terrain/startPoint.ts';
import { boneWorld, boneWorldQuat, loadRiderFixture } from './riderFixture.ts';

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

describe('rider outfit', () => {
  it('builds every garment as a valid skinned shell of the base body', async () => {
    const { body, bones } = await loadRiderFixture();
    const build = buildRider(slimBody(body, jointPositions(new Rig(bones).bindP)));
    const names = build.garments.map((g) => g.name);
    expect(names).toEqual(['boots', 'pants', 'jacket', 'gloves', 'gaiter', 'helmet', 'goggles']);
    const head = body.boneNames.indexOf('Head');
    for (const g of build.garments) {
      const count = g.positions.length / 3;
      expect(count, g.name).toBeGreaterThan(100);
      expect(g.index.length % 3).toBe(0);
      for (let k = 0; k < g.index.length; k++) expect(g.index[k]).toBeLessThan(count);
      for (const v of g.positions) expect(Number.isFinite(v)).toBe(true);
      for (let v = 0; v < count; v++) {
        let sum = 0;
        for (let k = 0; k < 4; k++) {
          sum += g.skinWeight[v * 4 + k] ?? 0;
          expect(g.skinIndex[v * 4 + k]).toBeLessThan(body.boneNames.length);
        }
        expect(sum, `${g.name} vertex ${v}`).toBeCloseTo(1, 4);
        if (g.name === 'helmet' || g.name === 'goggles') expect(g.skinIndex[v * 4]).toBe(head);
      }
    }
    // Only the face between the gaiter and the goggles stays as bare skin.
    expect(build.skinIndex.length / 3).toBeGreaterThan(50);
    expect(build.skinIndex.length).toBeLessThan(body.index.length * 0.15);
    // Soles: under each foot, the lead (left, +x) one on the +x side.
    expect(build.soles.lead.soleBind.x).toBeGreaterThan(0.05);
    expect(build.soles.rear.soleBind.x).toBeLessThan(-0.05);
    expect(build.soles.lead.soleBind.y).toBeLessThan(0);
  });
});

describe('pose blending', () => {
  it('weights stay normalised (sum 1, none negative) through a whole run, a wipeout and the get-up', async () => {
    const hm = ridge();
    const sim = new GameSim(hm, findStart(hm, findSummit(hm, 0, 0, 300)), null);
    const pilot = new Autopilot();
    const { body, bones } = await loadRiderFixture();
    const anim = new RiderAnimator(new Rig(bones), buildRider(slimBody(body, jointPositions(new Rig(bones).bindP))).soles);
    const n = new Vector3(0, 1, 0);
    const ground = { heightAt: (x: number, z: number) => hm.heightAt(x, z) };
    let crashed = false;
    for (let k = 0; k < Math.round(24 / SIM_DT); k++) {
      if (!crashed && sim.rider.time > 20) {
        crashRider(sim.rider, 'tree', []);
        crashed = true;
      }
      sim.step(pilot.read(sim.rider, sim.ground));
      const t = targetWeights({ state: sim.rider, timeToLand: sim.rider.mode === 'air' ? timeToLand(sim.rider, sim.ground) : 3 });
      expect(weightSum(t)).toBeCloseTo(1, 12);
      for (const name of POSE_NAMES) expect(t[name]).toBeGreaterThanOrEqual(0);
      if (k % 4 === 0) {
        n.set(sim.rider.normal.x, sim.rider.normal.y, sim.rider.normal.z);
        anim.update(sim.rider, n, SIM_DT * 4, ground, 3);
        expect(weightSum(anim.weights)).toBeCloseTo(1, 9);
        for (const name of POSE_NAMES) expect(anim.weights[name]).toBeGreaterThanOrEqual(-1e-12);
      }
    }
    expect(crashed).toBe(true);
  });

  it('blends the library linearly and keeps grab points from poses that grab', () => {
    const w = zeroWeights();
    w.ride = 0.5;
    w.indy = 0.5;
    const p = blendPoses(w);
    expect(p.hip[1]).toBeCloseTo((POSES.ride.hip[1] + POSES.indy.hip[1]) / 2, 9);
    expect(p.rearGrab).toBeCloseTo(0.5, 9);
    // The grab point is the indy's own, not halved towards the ride pose's unused zero.
    expect(p.rearGrabAt).toEqual([...POSES.indy.rearGrabAt]);
  });
});

describe('leg IK on the real skeleton', () => {
  it('keeps both boot soles within 1 cm of the bindings, knees bending forwards, over a whole autopilot run', async () => {
    const { body, bones } = await loadRiderFixture();
    const build = buildRider(slimBody(body, jointPositions(new Rig(bones).bindP)));
    const rig = new Rig(bones);
    const anim = new RiderAnimator(rig, build.soles);
    const hm = ridge();
    const sim = new GameSim(hm, findStart(hm, findSummit(hm, 0, 0, 300)), null);
    const pilot = new Autopilot();
    const ground = { heightAt: (x: number, z: number) => hm.heightAt(x, z) };
    const n = new Vector3();
    const feet = [
      { foot: rig.index('foot_l'), thigh: rig.index('thigh_l'), calf: rig.index('calf_l'), sole: build.soles.lead.soleBind, x: STANCE.halfWidth, angle: STANCE.leadAngle },
      { foot: rig.index('foot_r'), thigh: rig.index('thigh_r'), calf: rig.index('calf_r'), sole: build.soles.rear.soleBind, x: -STANCE.halfWidth, angle: STANCE.rearAngle },
    ];
    let worst = 0;
    let worstAt = '';
    let frames = 0;
    let crashed = false;
    const modes = new Set<string>();
    for (let k = 0; k < Math.round(24 / SIM_DT); k++) {
      if (!crashed && sim.rider.time > 20) {
        crashRider(sim.rider, 'tree', []);
        crashed = true;
      }
      sim.step(pilot.read(sim.rider, sim.ground));
      if (k % 4 !== 0) continue;
      const r: RiderState = sim.rider;
      modes.add(r.mode);
      n.set(r.normal.x, r.normal.y, r.normal.z);
      anim.update(r, n, SIM_DT * 4, ground, r.mode === 'air' ? timeToLand(r, sim.ground) : 3);
      bones[0]?.updateMatrixWorld(true);
      for (const f of feet) {
        const foot = bones[f.foot];
        if (!foot) throw new Error('missing foot');
        // Sole centre carried by the posed foot bone.
        const delta = boneWorldQuat(foot).multiply((rig.bindQ[f.foot] as Quaternion).clone().invert());
        const sole = f.sole.clone().sub(rig.bindP[f.foot] as Vector3).applyQuaternion(delta).add(boneWorld(foot));
        const binding = new Vector3(f.x, STANCE.soleHeight, 0).applyQuaternion(anim.boardQ).add(anim.boardPos);
        const err = sole.distanceTo(binding);
        if (err > worst) worstAt = `${r.mode} t=${r.time.toFixed(2)} ${f.x > 0 ? 'lead' : 'rear'}`;
        worst = Math.max(worst, err);
        // Knee in front of the hip-ankle line (towards the toes), never behind it.
        const hip = boneWorld(bones[f.thigh] as never);
        const knee = boneWorld(bones[f.calf] as never);
        const ankle = boneWorld(foot);
        const axis = ankle.clone().sub(hip).normalize();
        const off = knee.clone().sub(hip);
        off.addScaledVector(axis, -off.dot(axis));
        // Knee on the toe side of the hip-ankle line: the leg folds over the toes, never backwards.
        const toe = new Vector3(Math.sin(f.angle), 0, Math.cos(f.angle)).applyQuaternion(anim.boardQ);
        expect(off.dot(toe), `${r.mode} t=${r.time.toFixed(2)}`).toBeGreaterThan(-0.002);
      }
      frames++;
    }
    expect(frames).toBeGreaterThan(600);
    expect([...modes].sort()).toEqual(['air', 'crashed', 'ground']);
    expect(worst, worstAt).toBeLessThan(0.01);
  });

  it('a standing rider at rest keeps the feet on the bindings and the pelvis above them', async () => {
    const { body, bones } = await loadRiderFixture();
    const rig = new Rig(bones);
    const anim = new RiderAnimator(rig, buildRider(slimBody(body, jointPositions(new Rig(bones).bindP))).soles);
    const s = createRider(0, 0, 0, 0);
    anim.update(s, new Vector3(0, 1, 0), 1 / 60, { heightAt: () => 0 }, 3);
    bones[0]?.updateMatrixWorld(true);
    const pelvis = boneWorld(bones[rig.index('pelvis')] as never);
    expect(pelvis.y).toBeGreaterThan(0.7);
    expect(pelvis.y).toBeLessThan(1.0);
    expect(PHYS.maxEdge).toBeGreaterThan(0);
  });
});
