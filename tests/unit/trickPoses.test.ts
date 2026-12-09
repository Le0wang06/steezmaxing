// Flips, corks and air control on the drawn rider (src/character/airTilt.ts, trickMotion.ts and the
// two animators), driven by the scripted tricks in src/character/trickDriver.ts on the real skeleton.

import { Bone, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { AIR_TILT, DrawnTilt, headingYaw, PIVOT, tiltFrom, worldTilt } from '../../src/character/airTilt.ts';
import { RiderAnimator, STANCE } from '../../src/character/animator.ts';
import type { GearAnimator } from '../../src/character/animatorCore.ts';
import { jointPositions, slimBody } from '../../src/character/physique.ts';
import { Rig } from '../../src/character/rig.ts';
import { buildRider } from '../../src/character/riderBuild.ts';
import { SKI, SkiAnimator } from '../../src/character/skiAnimator.ts';
import { hemTuck } from '../../src/character/clothSwing.ts';
import { slopeHeight, timeAtShare, TRICKS, trickState, trickTimeToLand, type TrickSpec } from '../../src/character/trickDriver.ts';
import { createRider, type RiderState } from '../../src/physics/physics.ts';
import type { Discipline } from '../../src/core/discipline.ts';
import { loadRiderFixture } from './riderFixture.ts';

const SLOPE = 0.3;
const ground = { heightAt: (x: number) => slopeHeight(SLOPE, x) };
const normal = new Vector3(Math.sin(SLOPE), Math.cos(SLOPE), 0);

interface Rider {
  readonly rig: Rig;
  readonly anim: GearAnimator;
  readonly board: RiderAnimator | null;
  readonly ski: SkiAnimator | null;
  readonly soles: readonly { readonly foot: number; readonly sole: Vector3 }[];
  readonly bone: (name: string) => Vector3;
}

/**
 * A fresh copy of the fixture skeleton. The fixture is cached and a Rig takes its bind pose from the
 * bones as they stand, so a skeleton an earlier test posed would give the next rig a bent bind pose.
 */
function freshBones(bones: readonly Bone[]): Bone[] {
  const byName = new Map<string, Bone>();
  for (const b of bones) {
    if (b.parent && (b.parent as Bone).isBone) continue;
    b.clone(true).traverse((o) => {
      if ((o as Bone).isBone) byName.set(o.name, o as Bone);
    });
  }
  return bones.map((b) => {
    const c = byName.get(b.name);
    if (!c) throw new Error(`missing bone ${b.name}`);
    return c;
  });
}

async function rider(discipline: Discipline): Promise<Rider> {
  const fixture = await loadRiderFixture();
  const body = fixture.body;
  const bones = freshBones(fixture.bones);
  const rig = new Rig(bones);
  const build = buildRider(slimBody(body, jointPositions(rig.bindP)), discipline);
  const board = discipline === 'snowboard' ? new RiderAnimator(rig, build.soles) : null;
  const ski = discipline === 'ski' ? new SkiAnimator(rig, { left: build.soles.lead, right: build.soles.rear }) : null;
  const anim = (board ?? ski) as GearAnimator;
  const soles = [
    { foot: rig.index('foot_l'), sole: build.soles.lead.soleBind },
    { foot: rig.index('foot_r'), sole: build.soles.rear.soleBind },
  ];
  // Model space after the animator's last FK pass: the heading frame, before the air tilt.
  const bone = (name: string): Vector3 => (rig.modelP[rig.index(name)] as Vector3).clone();
  return { rig, anim, board, ski, soles, bone };
}

/** Plays `spec` from a settled run-in at `fps`, calling `frame` after every update with the time since the pop. */
function play(r: Rider, spec: TrickSpec, discipline: Discipline, fps: number, until: number, frame: (s: RiderState, t: number) => void): void {
  const s = createRider(0, 0, 0, 0, discipline);
  s.normal = { x: normal.x, y: normal.y, z: normal.z };
  r.anim.reset();
  r.anim.tilt.reset();
  trickState(spec, 0, SLOPE, s);
  s.mode = 'ground';
  for (let i = 0; i < 60; i++) {
    r.anim.tilt.update(s, 1 / 60);
    r.anim.update(s, normal, 1 / 60, ground, 3);
  }
  const steps = Math.round(until * fps);
  for (let i = 1; i <= steps; i++) {
    const t = i / fps;
    trickState(spec, t, SLOPE, s);
    r.anim.tilt.update(s, 1 / fps);
    r.anim.update(s, normal, 1 / fps, ground, trickTimeToLand(spec, t));
    frame(s, t);
  }
}

/** A joint as drawn, relative to the pivot (the centre of mass): what the eye follows through a flip. */
function drawn(r: Rider, name: string): Vector3 {
  return r.anim.tilt.toWorld(r.bone(name), new Vector3()).sub(PIVOT);
}

/** Worst distance from each boot sole to where its binding (or ski) holds it, this frame (m). */
function soleError(r: Rider): number {
  let worst = 0;
  r.soles.forEach((f, k) => {
    const delta = (r.rig.modelQ[f.foot] as Quaternion).clone().multiply((r.rig.bindQ[f.foot] as Quaternion).clone().invert());
    const sole = f.sole.clone().sub(r.rig.bindP[f.foot] as Vector3).applyQuaternion(delta).add(r.rig.modelP[f.foot] as Vector3);
    let target: Vector3;
    if (r.board) {
      const x = k === 0 ? STANCE.halfWidth : -STANCE.halfWidth;
      target = new Vector3(x, STANCE.soleHeight, 0).applyQuaternion(r.board.boardQ).add(r.board.boardPos);
    } else if (r.ski) {
      const q = r.ski.skiQ[k] as Quaternion;
      const along = new Vector3(1, 0, 0).applyQuaternion(q);
      const up = new Vector3(0, 1, 0).applyQuaternion(q);
      target = (r.ski.skiPos[k] as Vector3).clone().addScaledVector(up, SKI.stack).addScaledVector(along, -SKI.mount);
    } else throw new Error('no animator');
    worst = Math.max(worst, sole.distanceTo(target));
  });
  return worst;
}

const FLIPS = ['backflip', 'frontflip', 'layout', 'cork720', 'doublecork', 'rodeo', 'misty'] as const;

describe('air tilt', () => {
  it('is identity on the snow, so a riding rider is drawn exactly as before', () => {
    const s = createRider(0, 0, 0, 0.7);
    const tilt = new DrawnTilt();
    tilt.update(s, 1 / 60);
    expect(tilt.upright).toBe(true);
    expect([tilt.q.x, tilt.q.y, tilt.q.z, tilt.q.w]).toEqual([0, 0, 0, 1]);
    expect(tilt.offset.length()).toBe(0);
    expect(worldTilt(1.3, { x: 0, y: 0, z: 0, w: 1 }, new Quaternion()).angleTo(new Quaternion())).toBeLessThan(1e-9);
  });

  it('draws yaw(heading) * airTilt, turning about the pivot', () => {
    const q = new Quaternion();
    for (const [h, flip, roll] of [
      [0, 1, 0],
      [0.8, -2.2, 0.4],
      [-2.5, 3.1, -1.2],
      [4, 0, 2],
    ] as const) {
      const air = tiltFrom(flip, roll, 'snowboard', new Quaternion());
      const w = worldTilt(h, air, q);
      const lhs = w.clone().multiply(headingYaw(h, new Quaternion()));
      const rhs = headingYaw(h, new Quaternion()).multiply(air);
      expect(Math.abs(lhs.dot(rhs))).toBeCloseTo(1, 12);
      const s = createRider(0, 0, 0, h);
      s.mode = 'air';
      s.airTilt = { x: air.x, y: air.y, z: air.z, w: air.w };
      const tilt = new DrawnTilt();
      tilt.update(s, 1 / 60);
      // The pivot does not move: offset + W * pivot = pivot.
      expect(PIVOT.clone().applyQuaternion(tilt.q).add(tilt.offset).distanceTo(PIVOT)).toBeLessThan(1e-12);
    }
  });

  it('follows the contract signs on the body axes, for board and skis', () => {
    const turned = (v: Vector3, flip: number, roll: number, d: 'snowboard' | 'ski', stance = 1): Vector3 => v.clone().applyQuaternion(tiltFrom(flip, roll, d, new Quaternion(), stance));
    const head = new Vector3(0, 1, 0);
    // Snowboard, facing the toe edge (+z): a front flip turns about the board's length, the head going
    // to the toe side and the nose staying level; +roll (a tamedog) puts the nose down.
    expect(turned(head, 0.5, 0, 'snowboard').z).toBeCloseTo(Math.sin(0.5), 12);
    expect(turned(new Vector3(1, 0, 0), 0.5, 0, 'snowboard').y).toBeCloseTo(0, 12);
    expect(turned(new Vector3(1, 0, 0), 0, 0.5, 'snowboard').y).toBeCloseTo(-Math.sin(0.5), 12);
    // Skis, facing the tips (+x): a front flip puts the head towards the tips, +roll towards the right (+z).
    expect(turned(head, 0.5, 0, 'ski').x).toBeCloseTo(Math.sin(0.5), 12);
    expect(turned(head, 0, 0.5, 'ski').z).toBeCloseTo(Math.sin(0.5), 12);
    // Riding switch the skier faces -x: a front flip goes that way.
    expect(turned(head, 0.5, 0, 'ski', -1).x).toBeCloseTo(-Math.sin(0.5), 12);
    // At heading 0.9 the skis' tips point along (cos h, 0, sin h): a ski front flip dips them there.
    const s = createRider(0, 0, 0, 0.9, 'ski');
    s.mode = 'air';
    const air = tiltFrom(0.6, 0, 'ski', new Quaternion());
    s.airTilt = { x: air.x, y: air.y, z: air.z, w: air.w };
    const tilt = new DrawnTilt();
    tilt.update(s, 1 / 60);
    const drawnNose = new Vector3(Math.cos(0.9), 0, Math.sin(0.9)).applyQuaternion(tilt.q);
    expect(drawnNose.y).toBeCloseTo(-Math.sin(0.6), 9);
  });

  it('settles a tilt left at touchdown upright, the same at 60 and 144 frames a second', () => {
    const angleAfter = (fps: number, seconds: number): number => {
      const s = createRider(0, 0, 0, 0);
      s.mode = 'air';
      const air = tiltFrom(-0.35, 0.1, 'snowboard', new Quaternion());
      s.airTilt = { x: air.x, y: air.y, z: air.z, w: air.w };
      const tilt = new DrawnTilt();
      tilt.update(s, 1 / fps);
      s.mode = 'ground';
      s.airTilt = { x: 0, y: 0, z: 0, w: 1 };
      let last = Infinity;
      for (let i = 0; i < Math.round(seconds * fps); i++) {
        tilt.update(s, 1 / fps);
        const a = 2 * Math.acos(Math.min(1, Math.abs(tilt.q.w)));
        expect(a).toBeLessThanOrEqual(last + 1e-12);
        last = a;
      }
      return last;
    };
    const start = 2 * Math.acos(Math.abs(tiltFrom(-0.35, 0.1, 'snowboard', new Quaternion()).w));
    // An exact exponential: a twelfth of a second on, the angle is start x exp(-settle / 12), whatever the frame rate.
    expect(angleAfter(60, 1 / 12)).toBeCloseTo(start * Math.exp(-AIR_TILT.settleLand / 12), 9);
    expect(angleAfter(144, 1 / 12)).toBeCloseTo(start * Math.exp(-AIR_TILT.settleLand / 12), 9);
    expect(angleAfter(60, 1)).toBe(0);
  });
});

describe('flips on the real skeleton', () => {
  for (const discipline of ['snowboard', 'ski'] as const) {
    it(`${discipline}: keeps the boots on the bindings through every trick and its landing`, async () => {
      const r = await rider(discipline);
      for (const name of FLIPS) {
        const spec = TRICKS[name] as TrickSpec;
        let worst = 0;
        let at = 0;
        play(r, spec, discipline, 60, spec.air + 0.6, (_s, t) => {
          const e = soleError(r);
          if (e > worst) at = t;
          worst = Math.max(worst, e);
        });
        expect(worst, `${name} at ${at.toFixed(2)} s`).toBeLessThan(0.01);
      }
    });

    it(`${discipline}: moves the same at 60, 120 and 144 frames a second, with no pops`, async () => {
      const r = await rider(discipline);
      const joints = ['Head', 'hand_l', 'hand_r', 'pelvis', 'calf_l', 'calf_r', 'spine_03'];
      for (const name of ['backflip', 'cork720'] as const) {
        // Touchdown on a twelfth of a second, so it falls on a frame at all three rates.
        const base = TRICKS[name] as TrickSpec;
        const spec: TrickSpec = { ...base, air: Math.round(base.air * 12) / 12 };
        const until = spec.air + 0.5;
        // Joints as drawn round the pivot at every twelfth of a second (a frame at all three rates).
        const sample = (fps: number): Vector3[][] => {
          const out: Vector3[][] = [];
          const every = fps / 12;
          let n = 0;
          let prev: Vector3[] | null = null;
          let worstJump = 0;
          let jumpAt = '';
          play(r, spec, discipline, fps, until, (_s, t) => {
            const now = joints.map((j) => drawn(r, j));
            if (prev) {
              // A pop is a joint jumping round the pivot faster than any rotation here carries it.
              for (let k = 0; k < joints.length; k++) {
                const speed = (now[k] as Vector3).distanceTo(prev[k] as Vector3) * fps;
                if (speed > worstJump) jumpAt = `${joints[k]} t=${t.toFixed(3)}`;
                worstJump = Math.max(worstJump, speed);
              }
            }
            prev = now;
            if (++n % every === 0) out.push(now);
          });
          // A 1 m reach turning at the fastest rate the tucked body reaches (about 13 rad/s) moves at 13 m/s.
          expect(worstJump, `${name} ${fps} fps ${jumpAt}`).toBeLessThan(16);
          return out;
        };
        const a = sample(60);
        const b = sample(120);
        const c = sample(144);
        expect(a.length).toBe(b.length);
        let worst = 0;
        for (let i = 0; i < a.length; i++) {
          // The frame that lands shows how far the knees and blends moved in that frame's own length: one
          // frame later every rate agrees again. Compare everywhere else.
          if (Math.abs((i + 1) / 12 - spec.air) < 1e-6) continue;
          for (let k = 0; k < joints.length; k++) {
            worst = Math.max(worst, (a[i]?.[k] as Vector3).distanceTo(b[i]?.[k] as Vector3), (a[i]?.[k] as Vector3).distanceTo(c[i]?.[k] as Vector3));
          }
        }
        expect(worst, name).toBeLessThan(0.04);
      }
    });

    it(`${discipline}: the jacket hem rides up in a tuck only, never riding or landing`, async () => {
      const r = await rider(discipline);
      const tuck = (): number =>
        hemTuck(r.rig.deltaOf(r.rig.index('pelvis'), new Quaternion()), r.rig.deltaOf(r.rig.index('thigh_l'), new Quaternion()), r.rig.deltaOf(r.rig.index('thigh_r'), new Quaternion()));
      const spec = TRICKS['backflip'] as TrickSpec;
      let onSnow = 0;
      let mid = 0;
      play(r, spec, discipline, 60, spec.air + 0.6, (s, t) => {
        if (s.mode !== 'air') onSnow = Math.max(onSnow, tuck());
        if (Math.abs(t - timeAtShare(spec, 0.5)) < 1 / 120) mid = tuck();
      });
      expect(onSnow).toBe(0);
      expect(mid).toBeGreaterThan(0.5);
    });

    it(`${discipline}: tucks knees to the chest when tight, opens long and wide when laid out`, async () => {
      const r = await rider(discipline);
      const measure = (name: string): { knees: number; legs: number; hands: number } => {
        const spec = TRICKS[name] as TrickSpec;
        let out = { knees: 0, legs: 0, hands: 0 };
        play(r, spec, discipline, 60, timeAtShare(spec, 0.5), () => {
          const chest = r.bone('spine_03');
          const knees = (r.bone('calf_l').distanceTo(chest) + r.bone('calf_r').distanceTo(chest)) / 2;
          const legs = (r.bone('thigh_l').distanceTo(r.bone('foot_l')) + r.bone('thigh_r').distanceTo(r.bone('foot_r'))) / 2;
          out = { knees, legs, hands: r.bone('hand_l').distanceTo(r.bone('hand_r')) };
        });
        return out;
      };
      const tuck = measure('backflip');
      const layout = measure('layout');
      expect(tuck.knees).toBeLessThan(0.42);
      expect(layout.knees - tuck.knees).toBeGreaterThan(0.12);
      expect(layout.legs - tuck.legs).toBeGreaterThan(0.2);
      expect(layout.hands).toBeGreaterThan(1.0);
      expect(layout.hands - tuck.hands).toBeGreaterThan(0.3);
    });

    it(`${discipline}: turns the head to spot the landing late in a back flip`, async () => {
      const r = await rider(discipline);
      const spec = TRICKS['backflip'] as TrickSpec;
      const t = timeAtShare(spec, 0.86);
      let headErr = 0;
      let chestErr = 0;
      play(r, spec, discipline, 60, t, (s, now) => {
        const ttl = spec.air - now;
        const land = new Vector3(s.vel.x * ttl, s.vel.y * ttl - 0.5 * 9.81 * ttl * ttl, 0);
        const fwdOf = (bone: string): Vector3 => {
          const i = r.rig.index(bone);
          const q = (r.rig.modelQ[i] as Quaternion).clone().multiply((r.rig.bindQ[i] as Quaternion).clone().invert());
          return new Vector3(0, 0, 1).applyQuaternion(q).applyQuaternion(r.anim.tilt.q);
        };
        const head = r.anim.tilt.toWorld(r.bone('Head'), new Vector3());
        const to = land.sub(head).normalize();
        headErr = fwdOf('Head').angleTo(to);
        chestErr = fwdOf('spine_03').angleTo(to);
      });
      expect(headErr).toBeLessThan(chestErr - 0.25);
      expect(headErr).toBeLessThan(0.9);
    });

    it(`${discipline}: drops the leading shoulder in a cork`, async () => {
      const r = await rider(discipline);
      // How far the shoulder on the spin's side sits below the other, mid-trick, in model space (before
      // the tilt). Spinning + (nose towards the toe side) that is the right shoulder: the board rider's
      // rear one in a backside spin, the skier's right in a right-hand spin.
      const drop = (spec: TrickSpec): number => {
        let d = 0;
        play(r, spec, discipline, 60, timeAtShare(spec, 0.5), (s) => {
          const lower = r.bone('upperarm_l').y - r.bone('upperarm_r').y;
          d = s.spinRate > 0 ? lower : -lower;
        });
        return d;
      };
      const cork = TRICKS['cork720'] as TrickSpec;
      const flat: TrickSpec = { ...cork, label: 'flat 720', flip: 0 };
      expect(drop(cork)).toBeGreaterThan(0.08);
      expect(drop(cork) - drop(flat)).toBeGreaterThan(0.06);
    });

    it(`${discipline}: folds deeper landing a flip than a straight air of the same impact`, async () => {
      const r = await rider(discipline);
      const lowest = (spec: TrickSpec): number => {
        let low = Infinity;
        play(r, spec, discipline, 60, spec.air + 0.5, (s) => {
          if (s.mode === 'ground') low = Math.min(low, r.bone('pelvis').y);
        });
        return low;
      };
      const flip = TRICKS['backflip'] as TrickSpec;
      const straight: TrickSpec = { ...flip, label: 'straight', flip: 0, tight: 0 };
      expect(lowest(straight) - lowest(flip)).toBeGreaterThan(0.04);
    });
  }

  it('skis stay parallel and the poles tucked back through a tucked flip', async () => {
    const r = await rider('ski');
    const ski = r.ski as SkiAnimator;
    for (const name of ['backflip', 'frontflip', 'misty', 'cork720'] as const) {
      const spec = TRICKS[name] as TrickSpec;
      let worst = 0;
      play(r, spec, 'ski', 60, spec.air - 0.2, (s) => {
        if (s.mode !== 'air' || s.airTime < 0.3) return;
        const a = new Vector3(1, 0, 0).applyQuaternion(ski.skiQ[0] as Quaternion);
        const b = new Vector3(1, 0, 0).applyQuaternion(ski.skiQ[1] as Quaternion);
        worst = Math.max(worst, a.angleTo(b));
      });
      expect(worst, name).toBeLessThan(0.06);
    }
    const spec = TRICKS['backflip'] as TrickSpec;
    play(r, spec, 'ski', 60, timeAtShare(spec, 0.5), () => undefined);
    const fwd = new Vector3(0, 0, 1).applyQuaternion(ski.bodyQ);
    for (let k = 0; k < 2; k++) {
      const shaft = (ski.tips[k] as Vector3).clone().sub(ski.grips[k] as Vector3).normalize();
      // Tip trailing behind the grip, not pointing out ahead or straight down.
      expect(shaft.dot(fwd)).toBeLessThan(-0.6);
    }
  });

  it('snowboard: the rear hand reaches the toe edge in a tucked backflip', async () => {
    const r = await rider('snowboard');
    const board = r.board as RiderAnimator;
    const spec = TRICKS['backflip'] as TrickSpec;
    play(r, spec, 'snowboard', 60, timeAtShare(spec, 0.5), () => undefined);
    // The toe edge beside the rear binding, and the rear wrist (the fist sits a hand's width past it).
    const edge = new Vector3(-0.06, 0, STANCE.waistHalf).applyQuaternion(board.boardQ).add(board.boardPos);
    expect(r.bone('hand_r').distanceTo(edge)).toBeLessThan(0.12);
  });
});
