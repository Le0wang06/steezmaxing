// The camera through flips and corks (agent 06, phase 2 tricks contract). The flip, roll and air tilt are
// set by hand on a ballistic arc off a kicker, since the flip physics (agent 04) is built elsewhere: a
// double backflip and a cork 720. The camera must never roll or pitch with the rider, must keep the pivot
// (PHYS.comHeight above pos) in a band of the screen, hold its boom through the air and ease into the
// landing; first person pulls back to the chase view for the trick unless reduced motion is on.

import { PerspectiveCamera, Vector3 } from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { boomScale, CAMERA, ChaseCamera, setCameraOptions } from '../../src/camera/camera.ts';
import { rideTrick, type FlipFrame } from './flipRide.ts';

afterEach(() => {
  setCameraOptions({ view: 'chase', shake: 1, reducedMotion: false });
});

describe('the chase camera through flips and corks', () => {
  for (const trick of ['double-back', 'cork-720'] as const) {
    it(`keeps the horizon level and the pivot in its band through a ${trick}`, () => {
      setCameraOptions({ shake: 1 });
      const frames = rideTrick(trick);
      const air = frames.filter((f) => f.mode === 'air');
      expect(air.length).toBeGreaterThan(100);
      // The trick really turned the rider over: upside down on the way round.
      const ups = air.map((f) => new Vector3(0, 1, 0).applyQuaternion(f.rider.airTilt).y);
      expect(Math.min(...ups)).toBeLessThan(-0.9);
      for (const f of air) {
        // Level: the speed rattle (snow chatter) fades out in the air and nothing rolls with the rider.
        expect(Math.abs(f.rollDeg), `roll at ${f.t.toFixed(2)} s`).toBeLessThan(0.5);
        // The pivot stays in the lower-middle band, never off the frame's centre line.
        expect(f.pivot.y).toBeLessThan(0.15);
        expect(f.pivot.y).toBeGreaterThan(-0.5);
        expect(Math.abs(f.pivot.x)).toBeLessThan(0.05);
      }
      for (const f of frames) {
        expect(f.pivot.y).toBeLessThan(0.15);
        expect(f.pivot.y).toBeGreaterThan(-0.5);
      }
    });
  }

  it('never rolls or pitches with the rider: the same arc with no trick gives the very same camera', () => {
    setCameraOptions({ shake: 0 });
    // The cork turns the heading as well; the camera follows the travel line, so even that changes nothing.
    for (const trick of ['double-back', 'cork-720'] as const) {
      const plain = rideTrick('none');
      const flipped = rideTrick(trick);
      expect(flipped.length).toBe(plain.length);
      for (let i = 0; i < plain.length; i++) {
        const a = plain[i] as FlipFrame;
        const b = flipped[i] as FlipFrame;
        for (let k = 0; k < 4; k++) expect(Math.abs((a.quaternion[k] as number) - (b.quaternion[k] as number))).toBeLessThan(1e-12);
        for (let k = 0; k < 3; k++) expect(Math.abs((a.position[k] as number) - (b.position[k] as number))).toBeLessThan(1e-9);
      }
    }
  });

  it('pulls its boom back smoothly through the air, whatever the body does, and eases into the landing', () => {
    setCameraOptions({ shake: 0 });
    const frames = rideTrick('double-back');
    const air = frames.filter((f) => f.mode === 'air');
    const boom = air.map((f) => f.boom);
    // The jump pulls the boom back (up to 0.5 m for a long air, times the share of its length the boom holds
    // to keep the rider's size, which is held through the air) and holds it; as the landing nears the boom
    // draws in to the snow's size. One rise, then one fall: it never pumps, and moves under 3 cm a frame.
    const top = boom.indexOf(Math.max(...boom));
    for (let i = 1; i < boom.length; i++) {
      const step = (boom[i] as number) - (boom[i - 1] as number);
      if (i <= top) expect(step).toBeGreaterThanOrEqual(-1e-9);
      else expect(step).toBeLessThanOrEqual(1e-9);
      expect(Math.abs(step)).toBeLessThan(0.03);
    }
    expect((boom[top] as number) - (boom[0] as number)).toBeGreaterThan(0.4);
    // The pivot's distance follows the boom and the jump's rise smoothly once the pop has played out (the
    // anchor's spring smooths the pop's jump in vertical speed over the first moments).
    const t0 = (air[0] as FlipFrame).t;
    const reach = air.filter((f) => f.t - t0 > 0.4).map((f) => f.eyeToPivot);
    for (let i = 1; i < reach.length; i++) expect(Math.abs((reach[i] as number) - (reach[i - 1] as number))).toBeLessThan(0.04);
    // After the landing the boom moves smoothly to the snow's length: no step from one frame to the next.
    const landAt = frames.findIndex((f, i) => i > 0 && f.mode === 'ground' && (frames[i - 1] as FlipFrame).mode === 'air');
    expect(landAt).toBeGreaterThan(0);
    const after = frames.slice(landAt - 1, landAt + 120);
    // (It draws in from the air's size to the snow's quickly, at most 4 cm a frame.)
    for (let i = 1; i < after.length; i++) expect(Math.abs((after[i] as FlipFrame).boom - (after[i - 1] as FlipFrame).boom)).toBeLessThan(0.04);
    // Settled a couple of seconds on: on its boom again, from the framed point (the chest lowered with the
    // riding crouch, 0.6).
    const last = frames[frames.length - 1] as FlipFrame;
    const framed = new Vector3(last.rider.pos.x, last.rider.pos.y + CAMERA.chest * boomScale(0.6), last.rider.pos.z);
    expect(Math.abs(new Vector3(...(last.position as [number, number, number])).distanceTo(framed) - last.boom)).toBeLessThan(0.02);
  });

  it('frames the same through a flip at 30, 60 and 144 Hz', () => {
    setCameraOptions({ shake: 0 });
    const ends = [30, 60, 144].map((hz) => {
      const frames = rideTrick('double-back', hz, undefined, undefined, 3);
      return new Vector3(...((frames[frames.length - 1] as FlipFrame).position as [number, number, number]));
    });
    expect((ends[0] as Vector3).distanceTo(ends[2] as Vector3)).toBeLessThan(0.2);
    expect((ends[1] as Vector3).distanceTo(ends[2] as Vector3)).toBeLessThan(0.1);
  });
});

describe('first person through a flip', () => {
  it('pulls back to the chase view for the trick, level all the way, and comes back after the landing', () => {
    setCameraOptions({ view: 'first', shake: 0 });
    const pulls: { mode: string; pull: number }[] = [];
    const sampled = rideTrickSampling(new ChaseCamera(), new PerspectiveCamera(72, 16 / 9, 0.5, 5000), pulls);
    const air = sampled.filter((f) => f.mode === 'air');
    for (const f of air) expect(Math.abs(f.rollDeg)).toBeLessThan(0.5);
    const airPulls = pulls.filter((p) => p.mode === 'air').map((p) => p.pull);
    expect(Math.max(...airPulls)).toBeGreaterThan(0.95);
    // Before the take-off: the eyes. Two seconds after the landing: the eyes again.
    expect((pulls[10] as { pull: number }).pull).toBe(0);
    expect((pulls[pulls.length - 1] as { pull: number }).pull).toBeLessThan(0.01);
    // While pulled back, the rider's pivot is framed like the chase view frames it.
    const deep = sampled.filter((f, i) => f.mode === 'air' && (pulls[i] as { pull: number }).pull > 0.99);
    expect(deep.length).toBeGreaterThan(30);
    for (const f of deep) {
      expect(f.pivot.y).toBeLessThan(0.15);
      expect(f.pivot.y).toBeGreaterThan(-0.5);
    }
  });

  it('keeps the eyes with a level horizon under reduced motion: no pull-back, no roll', () => {
    setCameraOptions({ view: 'first', shake: 1, reducedMotion: true });
    const pulls: { mode: string; pull: number }[] = [];
    const sampled = rideTrickSampling(new ChaseCamera(), new PerspectiveCamera(72, 16 / 9, 0.5, 5000), pulls);
    expect(Math.max(...pulls.map((p) => p.pull))).toBe(0);
    for (const f of sampled.filter((f) => f.mode === 'air')) expect(Math.abs(f.rollDeg)).toBeLessThan(0.5);
  });
});

/** rideTrick('double-back') with the camera's pull-back recorded per frame. */
function rideTrickSampling(chase: ChaseCamera, camera: PerspectiveCamera, pulls: { mode: string; pull: number }[]): FlipFrame[] {
  const update = chase.update.bind(chase);
  chase.update = (cam, s, g, dt, landIn) => {
    update(cam, s, g, dt, landIn);
    pulls.push({ mode: s.mode, pull: chase.pulledBack });
  };
  return rideTrick('double-back', 60, camera, chase);
}
