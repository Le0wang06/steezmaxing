// The frame view (src/core/game.ts, RiderFrame): judder measured with and without the blend.
//
// A GameSim rider runs straight down a long plane at its capped top speed (constant to well under
// 0.1%), and the frame loop of src/core/game.ts is driven with synthetic display intervals. For each
// frame we look at what is drawn:
// - speed CV: the drawn rider's advance per frame over the frame's interval, as a coefficient of
//   variation. Even motion is 0; judder at 144 Hz (0, 1 or 2 physics steps per frame) is large.
// - screen jitter: how far the rider's chest moves on a 1920x1080 frame from one frame to the next
//   behind the chase camera (RMS, pixels). The rider should sit still on screen.
// - camera CV: the camera's advance per frame over the interval, as a CV: the world judders past the
//   camera when this is uneven, even if the rider is steady on screen.

import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { ChaseCamera } from '../../src/camera/camera.ts';
import { RiderFrame } from '../../src/core/game.ts';
import { mulberry32 } from '../../src/core/rng.ts';
import type { StartSpot } from '../../src/geospatial/startPoint.ts';
import { createRider, type RiderInput, type RiderState } from '../../src/physics/physics.ts';
import { GameSim, SIM_DT } from '../../src/physics/sim.ts';
import { Heightmap } from '../../src/terrain/heightmap.ts';

const STRAIGHT: RiderInput = { steer: 0, tuck: true, brake: false, jump: false };

/** A plane falling towards +x at `deg` degrees, 6 km square, centred on the origin. */
function plane(deg: number): Heightmap {
  const size = 601;
  const spacing = 10;
  const h = new Float32Array(size * size);
  const half = ((size - 1) * spacing) / 2;
  const tan = Math.tan((deg * Math.PI) / 180);
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) h[j * size + i] = 3000 - (i * spacing - half) * tan;
  return new Heightmap(size, spacing, h, -half, -half);
}

function simOn(hm: Heightmap): GameSim {
  const x = -2600;
  const start = { x, z: 0, y: hm.heightAt(x, 0), heading: 0, slopeDeg: 22, fallLine: { points: [], drop: 0, length: 0 } } satisfies StartSpot;
  return new GameSim(hm, start, null);
}

interface Judder {
  /** CV of the drawn advance per frame over the frame interval. */
  speedCv: number;
  /** RMS frame-to-frame motion of the rider's chest on a 1920x1080 frame (px). */
  screenPx: number;
  /** CV of the camera's advance per frame over the frame interval. */
  cameraCv: number;
}

function cv(values: readonly number[]): number {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance) / mean;
}

/**
 * Drives the frame loop of src/core/game.ts (fixed steps from an accumulator, `remember` before each,
 * `build` once per frame) for `frames` display intervals and measures what is drawn. `blend` false
 * draws the latest physics step, as the loop did before the frame view.
 */
function measure(interval: (n: number) => number, frames: number, blend: boolean): Judder {
  const hm = plane(24);
  const sim = simOn(hm);
  // Arcade realism holds its speed cap firmly (physics v2 has no hard wall), so after the run-up the
  // measured stretch is at constant speed and any unevenness in the drawn advance is judder.
  sim.realism = 0;
  for (let k = 0; k < 20 / SIM_DT; k++) sim.step(STRAIGHT);
  const view = new RiderFrame(sim.rider);
  const camera = new PerspectiveCamera(60, 16 / 9, 0.5, 5000);
  const chase = new ChaseCamera();
  chase.reset(sim.rider);
  let acc = 0;
  const drawn: Vector3[] = [];
  const eyes: Vector3[] = [];
  const screen: Vector3[] = [];
  const dts: number[] = [];
  for (let n = 0; n < frames; n++) {
    const dt = interval(n);
    acc += dt;
    while (acc >= SIM_DT) {
      view.remember(sim.rider);
      sim.step(STRAIGHT);
      acc -= SIM_DT;
    }
    const r: RiderState = blend ? view.build(sim.rider, acc / SIM_DT, dt).rider : sim.rider;
    chase.update(camera, r, hm, dt);
    camera.updateMatrixWorld();
    const chest = new Vector3(r.pos.x, r.pos.y + 0.9, r.pos.z).project(camera);
    drawn.push(new Vector3(r.pos.x, r.pos.y, r.pos.z));
    eyes.push(camera.position.clone());
    screen.push(new Vector3(((chest.x + 1) / 2) * 1920, ((1 - chest.y) / 2) * 1080, 0));
    dts.push(dt);
  }
  // Skip the first second while the camera settles from its reset.
  const from = dts.findIndex((_, i) => dts.slice(0, i).reduce((a, b) => a + b, 0) > 1) + 1;
  const speeds: number[] = [];
  const camSpeeds: number[] = [];
  let sq = 0;
  for (let n = from; n < frames; n++) {
    const dt = dts[n] as number;
    speeds.push((drawn[n] as Vector3).distanceTo(drawn[n - 1] as Vector3) / dt);
    camSpeeds.push((eyes[n] as Vector3).distanceTo(eyes[n - 1] as Vector3) / dt);
    sq += (screen[n] as Vector3).distanceToSquared(screen[n - 1] as Vector3);
  }
  return { speedCv: cv(speeds), screenPx: Math.sqrt(sq / (frames - from)), cameraCv: cv(camSpeeds) };
}

const RATES: { name: string; interval: (n: number) => number }[] = [
  { name: '60 Hz', interval: () => 1 / 60 },
  { name: '120 Hz', interval: () => 1 / 120 },
  { name: '144 Hz', interval: () => 1 / 144 },
  {
    name: 'jitter 90-150 Hz',
    interval: (() => {
      const rand = mulberry32(7);
      return () => 1 / (90 + rand() * 60);
    })(),
  },
];

describe('frame view judder', () => {
  it('draws the rider advancing evenly at every display rate, where the latest step juddered', () => {
    const rows: string[] = [];
    for (const rate of RATES) {
      const frames = 4 * 144;
      const before = measure(rate.interval, frames, false);
      const after = measure(rate.interval, frames, true);
      rows.push(
        `${rate.name.padEnd(17)} speed CV ${before.speedCv.toFixed(4)} -> ${after.speedCv.toFixed(5)} | ` +
          `screen ${before.screenPx.toFixed(3)} -> ${after.screenPx.toFixed(3)} px | camera CV ${before.cameraCv.toFixed(4)} -> ${after.cameraCv.toFixed(4)}`,
      );
      // The blend: even advance, a still rider on screen and an evenly moving camera at any rate.
      expect(after.speedCv, rate.name).toBeLessThan(0.001);
      expect(after.screenPx, rate.name).toBeLessThan(0.1);
      expect(after.cameraCv, rate.name).toBeLessThan(0.01);
      // The harness sees judder where there is some: 144 Hz and a jittery display without the blend.
      if (rate.name !== '60 Hz' && rate.name !== '120 Hz') {
        expect(before.speedCv, rate.name).toBeGreaterThan(0.2);
        expect(before.screenPx, rate.name).toBeGreaterThan(10 * after.screenPx);
      }
    }
    console.log(`\n${rows.join('\n')}`);
  });
});

describe('RiderFrame', () => {
  it('copies every field when alpha is 1, including ones it has never heard of, into its own objects', () => {
    const r = createRider(1, 2, 3, 0.5) as RiderState & { futureField: number; futureFlag: boolean };
    r.futureField = 4;
    r.futureFlag = true;
    const view = new RiderFrame(r);
    view.build(r, 1, 1 / 60);
    expect(view.rider).toEqual(r);
    expect(view.rider).not.toBe(r);
    expect(view.rider.pos).not.toBe(r.pos);
  });

  it('blends continuous fields by alpha, heading along the short arc, and new number fields too', () => {
    const r = createRider(0, 0, 0, 3.1) as RiderState & { futureField: number };
    r.futureField = 0;
    const view = new RiderFrame(r);
    view.build(r, 1, 0);
    view.remember(r);
    r.pos.x = 1;
    r.vel.z = 4;
    r.edge = 0.4;
    r.heading = -3.1;
    r.futureField = 10;
    view.build(r, 0.25, 1 / 144);
    expect(view.alpha).toBe(0.25);
    expect(view.rider.pos.x).toBeCloseTo(0.25, 12);
    expect(view.rider.vel.z).toBeCloseTo(1, 12);
    expect(view.rider.edge).toBeCloseTo(0.1, 12);
    expect((view.rider as typeof r).futureField).toBeCloseTo(2.5, 12);
    // 3.1 to -3.1 is 0.083 rad the short way round (through pi), not 6.2 rad back through 0.
    const shortWay = 2 * Math.PI - 6.2;
    expect(view.rider.heading).toBeCloseTo(3.1 + 0.25 * shortWay, 12);
  });

  it('blends the air tilt as a rotation: unit length, the short way round, keeping w', () => {
    const r = createRider(0, 0, 0, 0);
    r.mode = 'air';
    const half = (deg: number) => (deg * Math.PI) / 360;
    // 170 degrees of flip about x, then 190 degrees stored as the equivalent -q (w < 0).
    r.airTilt = { x: Math.sin(half(170)), y: 0, z: 0, w: Math.cos(half(170)) };
    const view = new RiderFrame(r);
    view.build(r, 1, 0);
    view.remember(r);
    r.airTilt = { x: -Math.sin(half(190)), y: 0, z: 0, w: -Math.cos(half(190)) };
    view.build(r, 0.5, 1 / 144);
    const q = view.rider.airTilt;
    expect(Math.hypot(q.x, q.y, q.z, q.w)).toBeCloseTo(1, 12);
    // Halfway between 170 and 190 degrees is 180: x = +-1, w = 0, not a swing back through 0 degrees.
    expect(Math.abs(q.x)).toBeCloseTo(1, 6);
    expect(q.w).toBeCloseTo(0, 6);
    view.build(r, 1, 1 / 144);
    expect(view.rider.airTilt.w).toBeCloseTo(r.airTilt.w, 12);
  });

  it('takes signs, sides and reset clocks from the latest step', () => {
    const r = createRider(0, 0, 0, 0);
    r.sinceLand = 2;
    const view = new RiderFrame(r);
    view.build(r, 1, 0);
    view.remember(r);
    r.stance = -1;
    r.turnSide = 1;
    r.sinceLand = 0;
    r.time = 1;
    view.build(r, 0.5, 1 / 144);
    expect(view.rider.stance).toBe(-1);
    expect(view.rider.turnSide).toBe(1);
    expect(view.rider.sinceLand).toBe(0);
    expect(view.rider.time).toBeCloseTo(0.5, 12);
  });

  it('keeps the motion blending across a change of mode but takes everything else from the latest step', () => {
    const r = createRider(0, 0, 0, 0);
    r.mode = 'air';
    r.spin = 6;
    r.airTime = 1.4;
    const view = new RiderFrame(r);
    view.build(r, 1, 0);
    view.remember(r);
    r.mode = 'ground';
    r.spin = 0;
    r.airTime = 0;
    r.pos.x = 0.2;
    r.crouch = 1;
    view.build(r, 0.5, 1 / 144);
    expect(view.rider.mode).toBe('ground');
    expect(view.rider.pos.x).toBeCloseTo(0.1, 12);
    expect(view.rider.spin).toBe(0);
    expect(view.rider.airTime).toBe(0);
    expect(view.rider.crouch).toBe(1);
  });

  it('snaps to the latest step on a teleport, a new rider (restart) or a request', () => {
    const r = createRider(0, 0, 0, 0);
    const view = new RiderFrame(r);
    view.build(r, 1, 0);
    view.remember(r);
    r.pos.x = 50;
    view.build(r, 0.3, 1 / 60);
    expect(view.rider.pos.x).toBe(50);
    expect(view.alpha).toBe(1);

    const fresh = createRider(7, 0, 0, 0);
    view.build(fresh, 0.3, 1 / 60);
    expect(view.rider.pos.x).toBe(7);

    view.remember(fresh);
    fresh.pos.x = 8;
    view.snap();
    view.build(fresh, 0.3, 1 / 60);
    expect(view.rider.pos.x).toBe(8);
    // After a snap the blend carries on from there.
    view.remember(fresh);
    fresh.pos.x = 9;
    view.build(fresh, 0.5, 1 / 60);
    expect(view.rider.pos.x).toBeCloseTo(8.5, 12);
  });

  it('reuses its objects from frame to frame', () => {
    const r = createRider(0, 0, 0, 0);
    const view = new RiderFrame(r);
    const rider = view.build(r, 1, 0).rider;
    const pos = rider.pos;
    for (let k = 0; k < 10; k++) {
      view.remember(r);
      r.pos.x += 0.1;
      view.build(r, 0.5, 1 / 60);
    }
    expect(view.rider).toBe(rider);
    expect(view.rider.pos).toBe(pos);
  });
});
