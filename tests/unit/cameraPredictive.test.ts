// The predictive chase camera (agent 06): the landing cast, the path prediction and the smooth floor as
// functions, then the camera's behaviour that rests on them: the landing spot and the rider framed together
// through a big jump, the hit-stop, the landing's capped shake, the crash pan, and the same motion at any
// frame rate.

import { PerspectiveCamera, Vector3 } from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { CAMERA, ChaseCamera, predictArc, predictLanding, setCameraOptions, softMax, type CameraGround, type LandingSpot } from '../../src/camera/camera.ts';
import { cameraFraming } from '../../src/camera/framing.ts';
import { createRider, PHYS } from '../../src/physics/physics.ts';
import { ground as trickSlope, rideTrick, type FlipFrame } from './flipRide.ts';

afterEach(() => {
  setCameraOptions({ view: 'chase', shake: 1, reducedMotion: false });
});

const flat: CameraGround = { heightAt: () => 0 };
const spot = (): LandingSpot => ({ found: false, t: 0, x: 0, y: 0, z: 0 });

describe('predictLanding', () => {
  // 5 m up, 2 m/s up and 10 m/s along over flat snow: 5 + 2t - g/2 t^2 = 0.
  const g = PHYS.gravity;
  const exact = (2 + Math.sqrt(4 + 2 * g * 5)) / g;

  it('finds where a ballistic arc meets the snow, to a tenth of a millisecond, with or without a hint', () => {
    const pos = { x: 0, y: 5, z: 0 };
    const vel = { x: 10, y: 2, z: 3 };
    const cold = predictLanding(flat, pos, vel, Number.NaN, spot());
    expect(cold.found).toBe(true);
    expect(Math.abs(cold.t - exact)).toBeLessThan(1e-4);
    expect(cold.x).toBeCloseTo(10 * exact, 2);
    expect(cold.z).toBeCloseTo(3 * exact, 2);
    expect(cold.y).toBe(0);
    // The frame loop's sweep says the first 0.02 s step at or past the landing: the cast refines inside it.
    const hint = Math.ceil(exact / 0.02) * 0.02;
    const warm = predictLanding(flat, pos, vel, hint, spot());
    expect(warm.found).toBe(true);
    expect(Math.abs(warm.t - exact)).toBeLessThan(1e-4);
    // A hint that brackets nothing (stale) falls back to the sweep.
    expect(Math.abs(predictLanding(flat, pos, vel, 0.5, spot()).t - exact)).toBeLessThan(1e-4);
  });

  it('skips a start at or under the lip, and finds the landing on a slope', () => {
    // On the take-off a hair under the snow, rising: the first crossing from above is the landing.
    const lip = predictLanding(flat, { x: 0, y: -0.01, z: 0 }, { x: 10, y: 4, z: 0 }, Number.NaN, spot());
    expect(lip.found).toBe(true);
    expect(lip.t).toBeGreaterThan(0.7);
    // flipRide's kicker: 6.5 m/s up off a 20 degree slope at 18 m/s.
    const vx = 18 * Math.cos((20 * Math.PI) / 180);
    const at = predictLanding(trickSlope, { x: 40, y: trickSlope.heightAt(40, 0), z: 0 }, { x: vx, y: 6.5, z: 0 }, Number.NaN, spot());
    expect(at.found).toBe(true);
    const yAt = trickSlope.heightAt(40, 0) + 6.5 * at.t - (g / 2) * at.t * at.t;
    expect(Math.abs(yAt - trickSlope.heightAt(40 + vx * at.t, 0))).toBeLessThan(1e-3);
    expect(at.t).toBeGreaterThan(2);
  });

  it('reports no landing within 3 s, and trusts a hint that says so', () => {
    const drop = predictLanding({ heightAt: () => -200 }, { x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, Number.NaN, spot());
    expect(drop.found).toBe(false);
    expect(drop.t).toBe(3);
    expect(predictLanding(flat, { x: 0, y: 5, z: 0 }, { x: 10, y: 2, z: 0 }, 3, spot()).found).toBe(false);
  });
});

describe('predictArc', () => {
  it('runs straight with no turn, round a circle with one, and is continuous between the two', () => {
    const out = { x: 0, z: 0 };
    predictArc(10, 0.3, 0, 0.5, out);
    expect(out.x).toBeCloseTo(5 * Math.cos(0.3), 9);
    expect(out.z).toBeCloseTo(5 * Math.sin(0.3), 9);
    // 10 m/s turning 1 rad/s for 0.5 s: a chord of 2 (h / r) sin(r t / 2) at half the turn.
    predictArc(10, 0, 1, 0.5, out);
    expect(Math.hypot(out.x, out.z)).toBeCloseTo(20 * Math.sin(0.25), 9);
    expect(Math.atan2(out.z, out.x)).toBeCloseTo(0.25, 9);
    const near = { x: 0, z: 0 };
    predictArc(10, 0.3, 2e-4 / 0.5, 0.5, near);
    const below = { x: 0, z: 0 };
    predictArc(10, 0.3, 0.9e-4 / 0.5, 0.5, below);
    expect(Math.hypot(near.x - below.x, near.z - below.z)).toBeLessThan(1e-3);
  });
});

describe('softMax', () => {
  it('is never under either value, at most width ln 2 over the larger, and the larger when far apart', () => {
    for (const [a, b] of [[0, 0], [1, 0], [0, 1], [-3, 2], [5, 5.1]] as const) {
      const m = softMax(a, b, 0.12);
      expect(m).toBeGreaterThanOrEqual(Math.max(a, b));
      expect(m - Math.max(a, b)).toBeLessThanOrEqual(0.12 * Math.LN2 + 1e-12);
    }
    expect(softMax(3, 0, 0.12)).toBeCloseTo(3, 9);
    // Smooth: no kink where the two cross.
    const slope = (x: number): number => (softMax(x + 1e-6, 0, 0.12) - softMax(x - 1e-6, 0, 0.12)) / 2e-6;
    expect(slope(0)).toBeCloseTo(0.5, 6);
    expect(Math.abs(slope(1e-3) - slope(-1e-3))).toBeLessThan(0.01);
  });
});

describe('jump framing', () => {
  it('keeps the rider and the predicted landing spot in the frame together through a big jump', () => {
    setCameraOptions({ shake: 0 });
    const frames = rideTrick('double-back');
    // No spot before the take-off; after the landing it fades from the framing within a fifth of a second.
    const takeOff = frames.findIndex((f) => f.mode === 'air');
    const touch = frames.findIndex((f, i) => i > takeOff && f.mode === 'ground');
    for (const f of frames.slice(0, takeOff)) expect(Number.isNaN(f.land[1])).toBe(true);
    for (const f of frames.slice(touch + 12)) expect(Number.isNaN(f.land[1])).toBe(true);
    const air = frames.filter((f) => f.mode === 'air');
    const t0 = (air[0] as FlipFrame).t;
    const framed = air.filter((f) => f.t - t0 > 0.3);
    expect(framed.length).toBeGreaterThan(100);
    // The spot the camera frames is where the rider lands (the arc is exact here).
    const truth = predictLanding(trickSlope, { x: 40, y: trickSlope.heightAt(40, 0), z: 0 }, { x: 18 * Math.cos((20 * Math.PI) / 180), y: 6.5, z: 0 }, Number.NaN, spot());
    for (const f of framed) {
      const [lx, ly] = f.land;
      // On screen, low and on the centre line (at most landFrameMax of the half height under the centre, a
      // hair more while the springs catch up), and the rider on screen with it (far down a slope the spot can sit
      // above the near rider, towards the slope's vanishing line).
      expect(Number.isFinite(ly), `t ${f.t.toFixed(2)}`).toBe(true);
      expect(ly).toBeGreaterThan(-(CAMERA.landFrameMax + 0.05));
      expect(ly).toBeLessThan(0.2);
      expect(Math.abs(lx)).toBeLessThan(0.05);
      expect(f.pivot.y).toBeGreaterThan(-0.9);
      expect(f.pivot.y).toBeLessThan(0.6);
      expect(Math.abs(f.spotX - truth.x)).toBeLessThan(0.5);
    }
  });

  it('tilts down to keep a landing far below in the frame: off a 25 m cliff the spot stays in the lower band', () => {
    setCameraOptions({ shake: 0 });
    const cliff: CameraGround = { heightAt: (x) => (x < 0 ? -0.1 * x : -25 - 0.1 * x) };
    const chase = new ChaseCamera();
    const camera = new PerspectiveCamera(60, 16 / 9, 0.5, 5000);
    const s = createRider(-40, cliff.heightAt(-40, 0), 0, 0);
    s.vel.x = 15;
    s.vel.y = -1.5;
    chase.reset(s);
    const dt = 1 / 60;
    const lows: number[] = [];
    let airFrames = 0;
    for (let i = 0; i < 6 * 60; i++) {
      if (s.mode === 'ground') {
        s.pos.x += s.vel.x * dt;
        const h = cliff.heightAt(s.pos.x, 0);
        if (s.pos.y - h > 0.5) s.mode = 'air';
        else s.pos.y = h;
      } else {
        s.vel.y -= PHYS.gravity * dt;
        s.pos.x += s.vel.x * dt;
        s.pos.y += s.vel.y * dt;
        s.airTime += dt;
        if (s.pos.y <= cliff.heightAt(s.pos.x, 0)) {
          s.pos.y = cliff.heightAt(s.pos.x, 0);
          s.vel.y = -1.5;
          s.mode = 'ground';
        }
      }
      chase.update(camera, s, cliff, dt);
      if (s.mode === 'air') {
        airFrames++;
        const fr = cameraFraming();
        if (s.airTime > 0.4) {
          lows.push(fr.landY);
          // The rider stays on screen as well.
          expect(Math.abs(fr.bottom)).toBeLessThan(1);
          expect(Math.abs(fr.top)).toBeLessThan(1);
        }
      }
    }
    expect(airFrames).toBeGreaterThan(120);
    for (const y of lows) {
      expect(Number.isFinite(y)).toBe(true);
      expect(y).toBeGreaterThan(-(CAMERA.landFrameMax + 0.05));
    }
  });

  it('pulls back and up only for real air: a little for a hop, fully for a long jump', () => {
    setCameraOptions({ shake: 0 });
    const most = Math.max(...rideTrick('none').map((f) => f.airPull));
    expect(most).toBeGreaterThan(0.95);
    const hop = rideHop(2);
    expect(Math.max(...hop)).toBeLessThan(0.15);
  });
});

/** A straight hop on flat snow at 15 m/s popping `popVy` m/s up; the jump pull per frame. */
function rideHop(popVy: number): number[] {
  const chase = new ChaseCamera();
  const camera = new PerspectiveCamera(60, 16 / 9, 0.5, 5000);
  const s = createRider(0, 0, 0, 0);
  s.vel.x = 15;
  chase.reset(s);
  const dt = 1 / 60;
  const pulls: number[] = [];
  for (let i = 0; i < 180; i++) {
    if (i === 30) {
      s.mode = 'air';
      s.vel.y = popVy;
    }
    if (s.mode === 'air') {
      s.vel.y -= PHYS.gravity * dt;
      s.pos.y += s.vel.y * dt;
      s.airTime += dt;
      if (s.pos.y <= 0) {
        s.pos.y = 0;
        s.vel.y = 0;
        s.mode = 'ground';
      }
    }
    s.pos.x += s.vel.x * dt;
    chase.update(camera, s, flat, dt);
    pulls.push(chase.debug.airPull);
  }
  return pulls;
}

describe('hit-stop', () => {
  it('slows to a tenth while the rider is held, and picks the motion up again with no lurch', () => {
    setCameraOptions({ shake: 0 });
    const chase = new ChaseCamera();
    const camera = new PerspectiveCamera(60, 16 / 9, 0.5, 5000);
    const s = createRider(0, 0, 0, 0);
    s.vel.x = 20;
    chase.reset(s);
    const dt = 1 / 60;
    const steps: number[] = [];
    let last = 0;
    for (let i = 0; i < 180; i++) {
      // The frame loop holds the rider for 6 frames (0.1 s) while its velocity still says 20 m/s.
      const held = i >= 60 && i < 66;
      if (!held) s.pos.x += s.vel.x * dt;
      chase.update(camera, s, flat, dt);
      expect(chase.debug.frozen).toBe(held);
      if (i > 0) steps.push(chase.eye.x - last);
      last = chase.eye.x;
    }
    const run = 20 / 60;
    // Held (steps 59..64 end on frames 60..65): the eye drifts on at about a tenth of the pace.
    for (const d of steps.slice(59, 65)) {
      expect(d).toBeGreaterThan(0);
      expect(d).toBeLessThan(run * 0.15);
    }
    // Against the rider, which stops dead and starts again at full pace, the eye moves smoothly: on every
    // frame round the hold it moves within a few centimetres of the rider's own step (3.9 cm at most here),
    // so the rider stays put on screen, and it closes the gap it gained in a few tenths of a second.
    for (let i = 50; i < steps.length; i++) {
      const rider = i >= 59 && i <= 64 ? 0 : run;
      expect(Math.abs((steps[i] as number) - rider)).toBeLessThan(0.05);
    }
    expect(steps.at(-1) as number).toBeCloseTo(run, 3);
  });
});

describe('landing shake', () => {
  it("caps a landing's trauma so its shake stays small (the dip carries the impact); a crash keeps its own", () => {
    setCameraOptions({ shake: 1 });
    const chase = new ChaseCamera();
    const camera = new PerspectiveCamera(60, 16 / 9, 0.5, 5000);
    const s = createRider(0, 0, 0, 0);
    s.vel.x = 15;
    chase.reset(s);
    const dt = 1 / 60;
    s.mode = 'air';
    for (let i = 0; i < 30; i++) {
      s.pos.x += s.vel.x * dt;
      chase.update(camera, s, flat, dt);
    }
    // The frame loop adds a hard landing's trauma in the step that lands, before the camera's frame.
    s.mode = 'ground';
    s.landImpact = 8;
    s.sinceLand = 0;
    chase.addTrauma(1);
    s.pos.x += s.vel.x * dt;
    chase.update(camera, s, flat, dt);
    expect(chase.shakeLevel).toBeLessThanOrEqual(CAMERA.landTrauma ** 2 + 1e-12);
    expect(chase.shakeLevel).toBeGreaterThan(0.1);
    // A crash's trauma is not capped.
    s.mode = 'crashed';
    chase.addTrauma(1);
    s.pos.x += s.vel.x * dt;
    chase.update(camera, s, flat, dt);
    expect(chase.shakeLevel).toBeGreaterThan(0.85);
  });
});

describe('crash pan', () => {
  it('turns slowly to keep a rider tumbling off the line framed, never faster than the crash limit', () => {
    setCameraOptions({ shake: 0 });
    const chase = new ChaseCamera();
    const camera = new PerspectiveCamera(60, 16 / 9, 0.5, 5000);
    const s = createRider(0, 0, 0, 0);
    s.vel.x = 18;
    chase.reset(s);
    const dt = 1 / 120;
    const yaws: number[] = [];
    let worst = 0;
    for (let i = 0; i < 4 * 120; i++) {
      if (i === 120) {
        // Thrown off to the side at 9 m/s and sliding to a stop.
        s.mode = 'crashed';
        s.vel.x = 6;
        s.vel.z = 9;
      }
      if (s.mode === 'crashed') {
        s.vel.x *= Math.exp(-1.2 * dt);
        s.vel.z *= Math.exp(-1.2 * dt);
        s.heading += 5 * dt;
      }
      s.pos.x += s.vel.x * dt;
      s.pos.z += s.vel.z * dt;
      chase.update(camera, s, flat, dt);
      camera.updateMatrixWorld();
      const fwd = new Vector3();
      camera.getWorldDirection(fwd);
      yaws.push(Math.atan2(fwd.z, fwd.x));
      if (s.mode === 'crashed') worst = Math.max(worst, Math.abs(new Vector3(s.pos.x, s.pos.y + CAMERA.chest, s.pos.z).project(camera).x));
    }
    let fastest = 0;
    for (let i = 121; i < yaws.length; i++) fastest = Math.max(fastest, Math.abs((yaws[i] as number) - (yaws[i - 1] as number)) / dt);
    expect(fastest).toBeLessThan(CAMERA.crashTurnMax + 0.05);
    // The rider never leaves the middle half of the frame across.
    expect(worst).toBeLessThan(0.5);
    // And the view turned towards them.
    expect(yaws.at(-1) as number).toBeGreaterThan(0.1);
  });
});

describe('frame-rate independence', () => {
  it('rides the same jump to within a few centimetres at 30, 60, 120 and 240 Hz', () => {
    setCameraOptions({ shake: 0 });
    const at = (hz: number): Map<number, FlipFrame> => {
      const m = new Map<number, FlipFrame>();
      for (const f of rideTrick('double-back', hz, undefined, undefined, 6)) m.set(Math.round(f.t * 30), f);
      return m;
    };
    const ref = at(240);
    let worst = 0;
    let worstPull = 0;
    for (const hz of [30, 60, 120]) {
      for (const [k, f] of at(hz)) {
        const r = ref.get(k);
        if (!r || Math.abs(r.t - f.t) > 1e-6) continue;
        worst = Math.max(worst, Math.hypot(...f.position.map((v, i) => v - (r.position[i] as number))));
        worstPull = Math.max(worstPull, Math.abs(f.airPull - r.airPull));
      }
    }
    // 4.6 cm and 0.021 measured: the springs are exact, what differs is where each frame samples the ride.
    expect(worstPull).toBeLessThan(0.03);
    expect(worst).toBeLessThan(0.08);
  });
});
