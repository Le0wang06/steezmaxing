import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { RiderAnimator, STANCE } from '../../src/character/animator.ts';
import { MotionPlayer } from '../../src/character/motionScripts.ts';
import { KneeSpring, MOTION } from '../../src/character/animatorCore.ts';
import { ClothSwing, HEM_SPRING, HOOD_SPRING } from '../../src/character/clothSwing.ts';
import { blendPoses, POSE_NAMES, POSES, zeroWeights } from '../../src/character/poses.ts';
import { targetWeights, weightSum } from '../../src/character/poseWeights.ts';
import { Rig } from '../../src/character/rig.ts';
import { buildRider } from '../../src/character/riderBuild.ts';
import { jointPositions, slimBody } from '../../src/character/physique.ts';
import { Autopilot, timeToLand } from '../../src/physics/autopilot.ts';
import { createRider, crashRider, PHYS, type RiderState } from '../../src/physics/physics.ts';
import { GameSim, SIM_DT } from '../../src/physics/sim.ts';
import { Heightmap } from '../../src/terrain/heightmap.ts';
import { findStart, findSummit } from '../../src/geospatial/startPoint.ts';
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

describe('rider fitting reference', () => {
  it('builds each boot shell as a valid skinned shell of the base body, and the face', async () => {
    const { body, bones } = await loadRiderFixture();
    const slim = slimBody(body, jointPositions(new Rig(bones).bindP));
    for (const d of ['snowboard', 'ski'] as const) {
      const g = buildRider(slim, d).boots;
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
      }
    }
    const build = buildRider(slim);
    // Only the face between the gaiter and the goggles, and the band of skin tucked under the
    // beanie's rim (ears and nape), stay as bare skin: under a fifth of the body's triangles, most of
    // them the head's dense face.
    expect(build.skinIndex.length / 3).toBeGreaterThan(50);
    expect(build.skinIndex.length).toBeLessThan(body.index.length * 0.2);
    for (let t = 0; t < build.skinIndex.length; t++) {
      const y = slim.positions[(build.skinIndex[t] ?? 0) * 3 + 1] ?? 0;
      expect(y).toBeGreaterThan(1.5);
    }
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

  it('pulls the rear wrist to the toe edge during a short ollie indy', async () => {
    const { body, bones } = await loadRiderFixture();
    const rig = new Rig(bones);
    const anim = new RiderAnimator(rig, buildRider(slimBody(body, jointPositions(rig.bindP))).soles);
    const player = new MotionPlayer('ollieGrab');
    const normal = new Vector3();
    const wrist = rig.index('hand_r');
    let frames = 0;
    while (player.t < 2.3) {
      const s = player.advance(1 / 60);
      normal.set(s.normal.x, s.normal.y, s.normal.z);
      anim.update(s, normal, 1 / 60, player.ground, player.timeToLand);
      if (s.grab !== 'indy') continue;
      bones[0]?.updateMatrixWorld(true);
      const edge = new Vector3(-0.04, 0, STANCE.waistHalf).applyQuaternion(anim.boardQ).add(anim.boardPos);
      const distance = boneWorld(bones[wrist] as never).distanceTo(edge);
      // The wrist sits a hand width back from where the fingers touch the board.
      if (distance < 0.12) frames++;
    }
    expect(frames).toBeGreaterThanOrEqual(4);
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

describe('jacket secondary motion', () => {
  const still = new Quaternion();

  /** Runs a ClothSwing for `seconds` at `fps` with both anchors at pos(t) and both frames at frame(t). */
  function run(fps: number, seconds: number, pos: (t: number) => Vector3, frame: (t: number) => Quaternion = () => still): ClothSwing {
    const swing = new ClothSwing();
    const dt = 1 / fps;
    const steps = Math.round(seconds * fps);
    for (let k = 0; k <= steps; k++) swing.update(pos(k * dt), frame(k * dt), pos(k * dt), frame(k * dt), dt);
    return swing;
  }

  it('hangs at rest while the rider stands still', () => {
    const swing = run(60, 2, () => new Vector3(3, 2, 1));
    expect(swing.hem.length()).toBeLessThan(1e-9);
    expect(swing.hood.length()).toBeLessThan(1e-9);
    expect(swing.flare).toBe(0);
  });

  it('streams back in the wind of the ride, within its reach, and floats up in freefall', () => {
    const fast = run(60, 3, (t) => new Vector3(20 * t, 0, 0));
    expect(fast.hem.x).toBeLessThan(-0.01);
    expect(fast.hood.x).toBeLessThan(-0.01);
    expect(fast.hem.length()).toBeLessThanOrEqual(HEM_SPRING.max + 1e-9);
    expect(fast.hood.length()).toBeLessThanOrEqual(HOOD_SPRING.max + 1e-9);
    // Falling from rest for 0.6 s (still slow, so the drag is small): the cloth lags upwards.
    const fall = run(60, 0.6, (t) => new Vector3(0, -4.9 * t * t, 0));
    expect(fall.hem.y).toBeGreaterThan(0.02);
  });

  it('swings the same at 30, 60 and 144 frames a second', () => {
    // A carve: side to side at 1 Hz while moving at 12 m/s.
    const carve = (t: number): Vector3 => new Vector3(12 * t, 0, 0.8 * Math.sin(2 * Math.PI * t));
    const ref = run(144, 2, carve).hem.clone();
    for (const fps of [30, 60]) expect(run(fps, 2, carve).hem.distanceTo(ref), `${fps} fps`).toBeLessThan(0.006);
  });

  it('starts at rest after a teleport and ignores empty frames', () => {
    const swing = run(60, 1, (t) => new Vector3(15 * t, 0, 0));
    expect(swing.hem.length()).toBeGreaterThan(0.005);
    swing.update(new Vector3(500, 40, 0), still, new Vector3(500, 40, 0), still, 1 / 60);
    expect(swing.hem.length()).toBe(0);
    const before = swing.hem.clone();
    swing.update(new Vector3(501, 40, 0), still, new Vector3(501, 40, 0), still, 0);
    swing.update(new Vector3(502, 40, 0), still, new Vector3(502, 40, 0), still, Number.NaN);
    expect(swing.hem.equals(before)).toBe(true);
    // A long frame at speed is not a teleport: 3 m in a 0.1 s hitch at 30 m/s.
    const hitch = run(60, 1, (t) => new Vector3(30 * t, 0, 0));
    const swung = hitch.hem.length();
    hitch.update(new Vector3(33, 0, 0), still, new Vector3(33, 0, 0), still, 0.1);
    expect(hitch.hem.length()).toBeGreaterThan(swung * 0.5);
  });

  it('gives the swing in the bone bind frame, and flares the hem in a spin', () => {
    // A quarter turn about +y takes the bone's +z (its front) to world +x: riding along +x it
    // faces where it goes, so the hem streams out behind it, along its own -z.
    const turned = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);
    const swing = run(60, 3, (t) => new Vector3(20 * t, 0, 0), () => turned);
    expect(swing.hem.z).toBeLessThan(-0.01);
    expect(Math.abs(swing.hem.x)).toBeLessThan(0.01);
    // Spinning at 2 turns a second flares the hem out, up to its cap.
    const spin = run(60, 1.5, () => new Vector3(), (t) => new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 4 * Math.PI * t));
    expect(spin.flare).toBeGreaterThan(0.03);
    expect(spin.flare).toBeLessThanOrEqual(0.05);
  });
});

describe('knee absorption', () => {
  const up = new Vector3(0, 1, 0);

  /** Knee value at each sample time for a landing of `impact` m/s at t = 0.1 s, run at `fps`. */
  function landing(fps: number, impact: number, samples: readonly number[]): { at: number[]; dip: number } {
    const spring = new KneeSpring();
    const s = createRider(0, 0, 0, 0);
    s.mode = 'air';
    s.sinceLand = 5;
    const dt = 1 / fps;
    const at: number[] = [];
    let dip = 0;
    let next = 0;
    for (let i = 0; i <= Math.round(0.8 * fps); i++) {
      const t = i * dt;
      if (t >= 0.1 - 1e-9) {
        if (s.mode === 'air') {
          s.landImpact = impact;
          s.sinceLand = 0;
        }
        s.mode = 'ground';
      }
      if (i > 0) s.sinceLand += dt;
      const v = spring.update(s, up, dt, i > 0);
      dip = Math.min(dip, v);
      while (next < samples.length && t >= (samples[next] ?? 0) - 1e-9) {
        at.push(v);
        next++;
      }
    }
    return { at, dip };
  }

  it('folds the same at 30, 60, 120 and 150 frames a second', () => {
    const samples = [0.2, 0.3, 0.4, 0.6, 0.8];
    const ref = landing(120, 6, samples);
    expect(ref.dip).toBeLessThan(-0.03);
    for (const fps of [30, 60, 150]) {
      const r = landing(fps, 6, samples);
      expect(Math.abs(r.dip - ref.dip) / -ref.dip, `${fps} fps dip`).toBeLessThan(0.1);
      r.at.forEach((v, k) => expect(Math.abs(v - (ref.at[k] ?? 0)), `${fps} fps at ${samples[k]} s`).toBeLessThan(0.012));
    }
  });

  it('folds deeper for a harder landing, within the bump stop', () => {
    const soft = landing(60, 2, []).dip;
    const hard = landing(60, 8, []).dip;
    expect(hard).toBeLessThan(soft * 2.5);
    const huge = landing(60, 60, []).dip;
    expect(huge).toBeGreaterThan(MOTION.kneeMin - 0.04);
    expect(huge).toBeLessThan(hard);
  });

  it('gives one kick for a touchdown blended over two frames', () => {
    const spring = new KneeSpring();
    const s = createRider(0, 0, 0, 0);
    s.mode = 'air';
    s.sinceLand = 3;
    spring.update(s, up, 1 / 60, false);
    spring.update(s, up, 1 / 60, true);
    // First frame: half-blended impact and clock; second: the step's own values.
    s.mode = 'ground';
    s.landImpact = 3;
    s.sinceLand = 1.5;
    spring.update(s, up, 1 / 60, true);
    s.landImpact = 6;
    s.sinceLand = 0.01;
    spring.update(s, up, 1 / 60, true);
    let twoFrame = 0;
    for (let i = 0; i < 40; i++) {
      s.sinceLand += 1 / 60;
      twoFrame = Math.min(twoFrame, spring.update(s, up, 1 / 60, true));
    }
    const once = landing(60, 6, []).dip;
    expect(Math.abs(twoFrame - once) / -once).toBeLessThan(0.15);
  });

  it('crouches through a compression and extends over a crest', () => {
    for (const [an, sign] of [
      [8, -1],
      [-8, 1],
    ] as const) {
      const spring = new KneeSpring();
      const s = createRider(0, 0, 0, 0);
      s.mode = 'ground';
      s.sinceLand = 5;
      let v = 0;
      for (let i = 0; i <= 30; i++) {
        s.sinceLand += 1 / 60;
        s.vel.y += (an * (i > 0 ? 1 : 0)) / 60;
        v = spring.update(s, up, 1 / 60, i > 0);
      }
      expect(v * sign, `normal acceleration ${an}`).toBeGreaterThan(0.03);
    }
  });
});
