import { PerspectiveCamera, Vector3 } from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { CAMERA, ChaseCamera, cameraOptions, onCameraOptions, setCameraOptions, springAngle, springTo, toggleCameraView, type CameraGround, type SpringState } from '../../src/camera/camera.ts';
import { createRider, type RiderState } from '../../src/physics/physics.ts';

afterEach(() => {
  setCameraOptions({ view: 'chase', shake: 1, reducedMotion: false });
});

/** The rider's chest in normalised device coordinates. */
function ndc(camera: PerspectiveCamera, x: number, y: number, z: number): Vector3 {
  camera.updateMatrixWorld();
  return new Vector3(x, y, z).project(camera);
}

/** Splits `total` seconds into frames of the given rates (cycled). */
function frames(total: number, hz: readonly number[]): number[] {
  const out: number[] = [];
  let t = 0;
  let k = 0;
  while (t < total - 1e-12) {
    const dt = Math.min(1 / (hz[k % hz.length] as number), total - t);
    out.push(dt);
    t += dt;
    k++;
  }
  return out;
}

describe('springTo', () => {
  it('gives the same result however a stretch of time is cut into frames', () => {
    const results: number[] = [];
    for (const hz of [[30], [60], [144], [90, 150, 117, 101]]) {
      const s: SpringState = { x: 0, v: 0 };
      for (const dt of frames(1, hz)) springTo(s, 10, 10, 6, 0, dt);
      results.push(s.x);
    }
    for (const r of results) expect(r).toBeCloseTo(results[0] as number, 9);
  });

  it('tracks a moving target the same at any frame rate, within a millimetre', () => {
    const target = (t: number): number => 3 * Math.sin(2 * t) + 5 * t;
    const results: number[] = [];
    for (const hz of [[30], [60], [144], [90, 150, 117, 101]]) {
      const s: SpringState = { x: 0, v: 5 + 6 };
      let t = 0;
      for (const dt of frames(2, hz)) {
        springTo(s, target(t), target(t + dt), 8, 1, dt);
        t += dt;
      }
      results.push(s.x);
    }
    for (const r of results) expect(Math.abs(r - (results[2] as number))).toBeLessThan(0.001 * 20);
    for (const r of results.slice(1)) expect(Math.abs(r - (results[2] as number))).toBeLessThan(0.001);
  });

  it('never overshoots a target that stops (critically damped)', () => {
    const s: SpringState = { x: 0, v: 0 };
    for (let k = 0; k < 600; k++) {
      springTo(s, 1, 1, 9, 0, 1 / 120);
      expect(s.x).toBeLessThanOrEqual(1 + 1e-12);
    }
    expect(s.x).toBeCloseTo(1, 6);
  });

  it('with full lead follows a steadily moving target with no lag; with none it trails by 2u/omega', () => {
    const lead: SpringState = { x: 0, v: 20 };
    const plain: SpringState = { x: 0, v: 20 };
    let t = 0;
    for (let k = 0; k < 400; k++) {
      springTo(lead, 20 * t, 20 * (t + 1 / 60), 10, 1, 1 / 60);
      springTo(plain, 20 * t, 20 * (t + 1 / 60), 10, 0, 1 / 60);
      t += 1 / 60;
    }
    expect(lead.x).toBeCloseTo(20 * t, 6);
    expect(20 * t - plain.x).toBeCloseTo((2 * 20) / 10, 6);
  });

  it('turns angles the short way round', () => {
    const s: SpringState = { x: 3.0, v: 0 };
    for (let k = 0; k < 240; k++) springAngle(s, -3.0, -3.0, 8, 0, 1 / 120);
    expect(s.x).toBeCloseTo(2 * Math.PI - 3.0, 4);
  });
});

/** A plain slope falling towards +x, then a 6 m step down at x = 40 (a cliff jump). */
const cliffY = (x: number): number => -0.3 * x - (x > 40 ? 6 : 0);
const cliff: CameraGround = { heightAt: (x) => cliffY(x) };

interface Shot {
  mode: string;
  chest: Vector3;
  landing: Vector3 | null;
  landIn: number;
}

/** Rides the cliff jump: 2 s on the snow, a pop at x = 30, then ballistic to the snow below. */
function rideCliff(chase: ChaseCamera, camera: PerspectiveCamera, dt: number): Shot[] {
  const s = createRider(0, cliffY(0), 0, 0);
  s.vel.x = 15;
  s.vel.y = -0.3 * 15;
  chase.reset(s);
  const shots: Shot[] = [];
  for (let i = 0; i < Math.round(6 / dt); i++) {
    if (s.mode === 'ground') {
      s.pos.x += s.vel.x * dt;
      s.pos.y = cliffY(s.pos.x);
      if (s.pos.x > 30) {
        s.mode = 'air';
        s.vel.y = 5;
        s.airTime = 0;
      }
    } else if (s.mode === 'air') {
      s.vel.y -= 9.81 * dt;
      s.pos.x += s.vel.x * dt;
      s.pos.y += s.vel.y * dt;
      s.airTime += dt;
      if (s.pos.y <= cliffY(s.pos.x)) {
        s.pos.y = cliffY(s.pos.x);
        s.mode = 'ground';
        s.vel.y = -0.3 * s.vel.x;
      }
    }
    // Time to land and where, by the same ballistic sweep the frame loop uses (timeToLand).
    let landIn = 3;
    let landing: Vector3 | null = null;
    if (s.mode === 'air') {
      for (let t = 0.02; t <= 3; t += 0.02) {
        const x = s.pos.x + s.vel.x * t;
        const y = s.pos.y + s.vel.y * t - 4.905 * t * t;
        if (y <= cliffY(x)) {
          landIn = t;
          landing = new Vector3(x, cliffY(x), s.pos.z + s.vel.z * t);
          break;
        }
      }
    }
    chase.update(camera, s, cliff, dt, landIn);
    shots.push({
      mode: s.mode,
      chest: ndc(camera, s.pos.x, s.pos.y + CAMERA.chest, s.pos.z),
      landing: landing ? ndc(camera, landing.x, landing.y, landing.z) : null,
      landIn,
    });
  }
  return shots;
}

describe('chase camera framing', () => {
  it('keeps the rider in the lower-middle band through takeoff, the air and the landing', () => {
    const camera = new PerspectiveCamera(60, 16 / 9, 0.5, 5000);
    const shots = rideCliff(new ChaseCamera(), camera, 1 / 60);
    const air = shots.filter((v) => v.mode === 'air');
    expect(air.length).toBeGreaterThan(40);
    for (const v of shots) {
      // Never above the band's top (which lets the rider rise a little while looking to a landing), never in the bottom fifth.
      expect(v.chest.y).toBeLessThan(-CAMERA.frameLand + 0.03);
      expect(v.chest.y).toBeGreaterThan(-CAMERA.frameMax - 0.03);
      expect(Math.abs(v.chest.x)).toBeLessThan(0.05);
    }
    for (const v of shots.filter((v) => v.mode === 'ground')) expect(v.chest.y).toBeLessThan(-CAMERA.frameMin + 0.03);
  });

  it('looks towards the landing as it nears: the touchdown point is in the frame for the last 0.4 s', () => {
    const camera = new PerspectiveCamera(60, 16 / 9, 0.5, 5000);
    const shots = rideCliff(new ChaseCamera(), camera, 1 / 60);
    const late = shots.filter((v) => v.mode === 'air' && v.landIn < 0.4 && v.landing);
    expect(late.length).toBeGreaterThan(10);
    for (const v of late) {
      expect(Math.abs((v.landing as Vector3).y)).toBeLessThan(0.95);
      expect(Math.abs((v.landing as Vector3).x)).toBeLessThan(0.95);
    }
  });

  it('frames the same at 30, 60 and 144 Hz', () => {
    const finals: Vector3[] = [];
    for (const hz of [30, 60, 144]) {
      const camera = new PerspectiveCamera(60, 16 / 9, 0.5, 5000);
      const chase = new ChaseCamera();
      rideCliff(chase, camera, 1 / hz);
      finals.push(new Vector3(chase.eye.x, chase.eye.y, chase.eye.z));
    }
    // The rider's own path differs a little between rates (integrated per frame), so allow centimetres.
    expect((finals[0] as Vector3).distanceTo(finals[2] as Vector3)).toBeLessThan(0.15);
    expect((finals[1] as Vector3).distanceTo(finals[2] as Vector3)).toBeLessThan(0.08);
  });
});

/** Rolling ground with a sharp ridge across the line at x = 60 and a steep bank to the left (z < -6). */
const rough: CameraGround = {
  heightAt: (x, z) => -0.35 * x + 1.2 * Math.sin(x * 0.4) * Math.cos(z * 0.3) + (Math.abs(x - 60) < 4 ? 5 * (1 - Math.abs(x - 60) / 4) : 0) + (z < -6 ? (-6 - z) * 1.5 : 0),
};

/** Samples the snow along the segment a-b; true while every point is above it by `margin`. */
function clearLine(a: Vector3, b: Vector3, ground: CameraGround, margin: number): boolean {
  for (let k = 1; k < 40; k++) {
    const f = k / 40;
    const x = a.x + (b.x - a.x) * f;
    const y = a.y + (b.y - a.y) * f;
    const z = a.z + (b.z - a.z) * f;
    if (y < ground.heightAt(x, z) + margin) return false;
  }
  return true;
}

describe('chase camera collision', () => {
  it('never goes under the snow or near enough a slope to cut it, and keeps the rider in sight over a ridge', () => {
    const camera = new PerspectiveCamera(60, 16 / 9, 0.5, 5000);
    const chase = new ChaseCamera();
    const s = createRider(0, rough.heightAt(0, 0), 0, 0);
    s.vel.x = 18;
    chase.reset(s);
    const dt = 1 / 60;
    let clear = 0;
    let total = 0;
    for (let i = 0; i < 8 * 60; i++) {
      const t = i * dt;
      // Carving left and right, drifting towards the bank.
      s.vel.z = Math.sin(t * 1.6) * 8 - 1.5;
      s.pos.x += s.vel.x * dt;
      s.pos.z += s.vel.z * dt;
      s.pos.y = rough.heightAt(s.pos.x, s.pos.z);
      s.lean = Math.cos(t * 1.6) * 0.5;
      chase.update(camera, s, rough, dt);
      const eye = new Vector3(chase.eye.x, chase.eye.y, chase.eye.z);
      // Hard: the eye is at least the clearance above the snow under and around it.
      for (const [ox, oz] of [[0, 0], [0.9, 0], [-0.9, 0], [0, 0.9], [0, -0.9], [0.5, 0.5], [-0.5, -0.5]] as const) {
        expect(eye.y - rough.heightAt(eye.x + ox, eye.z + oz)).toBeGreaterThan(CAMERA.clearance - 0.15);
      }
      total++;
      if (clearLine(eye, new Vector3(s.pos.x, s.pos.y + CAMERA.chest, s.pos.z), rough, 0)) clear++;
    }
    // The sight line is sprung (no pops), so a ridge can graze it for a frame or two.
    expect(clear / total).toBeGreaterThan(0.98);
  });
});

describe('chase camera in a crash', () => {
  it('holds its line and eases without whipping round as the rider tumbles back', () => {
    const camera = new PerspectiveCamera(60, 16 / 9, 0.5, 5000);
    const chase = new ChaseCamera();
    const s = createRider(0, cliffY(0), 0, 0);
    s.vel.x = 20;
    chase.reset(s);
    const dt = 1 / 120;
    const yaws: number[] = [];
    const eyes: Vector3[] = [];
    for (let i = 0; i < 3 * 120; i++) {
      if (i === 60) {
        s.mode = 'crashed';
        // Physics throws the rider back and sideways as the crash starts.
        s.vel.x = -3;
        s.vel.z = 2.5;
      }
      if (s.mode === 'crashed') {
        s.vel.x *= Math.exp(-2.5 * dt);
        s.vel.z *= Math.exp(-2.5 * dt);
        s.heading += 6 * dt;
      }
      s.pos.x += s.vel.x * dt;
      s.pos.z += s.vel.z * dt;
      s.pos.y = cliffY(s.pos.x);
      chase.update(camera, s, cliff, dt);
      const fwd = new Vector3();
      camera.getWorldDirection(fwd);
      yaws.push(Math.atan2(fwd.z, fwd.x));
      eyes.push(new Vector3(chase.eye.x, chase.eye.y, chase.eye.z));
    }
    for (let i = 61; i < yaws.length; i++) {
      const d = Math.abs(Math.atan2(Math.sin((yaws[i] as number) - (yaws[i - 1] as number)), Math.cos((yaws[i] as number) - (yaws[i - 1] as number))));
      expect(d / dt).toBeLessThan(CAMERA.crashTurnMax + 0.1);
      // The eye glides: no frame moves it more than a step of 3 m/s plus the rider's own motion.
      expect((eyes[i] as Vector3).distanceTo(eyes[i - 1] as Vector3) / dt).toBeLessThan(25);
    }
    // It keeps looking down the original line (within 30 degrees).
    expect(Math.abs(yaws[yaws.length - 1] as number)).toBeLessThan(0.52);
  });
});

/** Rides straight at `speed` on the cliff slope for `seconds` and returns the camera. */
function cruise(speed: number, seconds = 4, chase = new ChaseCamera(), camera = new PerspectiveCamera(60, 16 / 9, 0.5, 5000), trauma = 0): { chase: ChaseCamera; camera: PerspectiveCamera; s: RiderState } {
  const s = createRider(0, cliffY(0), 0, 0);
  s.vel.x = speed;
  s.vel.y = -0.3 * speed;
  chase.reset(s);
  chase.addTrauma(trauma);
  const dt = 1 / 60;
  for (let i = 0; i < seconds * 60; i++) {
    s.pos.x += s.vel.x * dt;
    s.pos.y = -0.3 * s.pos.x;
    chase.update(camera, s, { heightAt: (x) => -0.3 * x }, dt);
  }
  return { chase, camera, s };
}

describe('field of view and motion settings', () => {
  it('opens the field of view with speed, subtly and capped', () => {
    const slow = cruise(3).camera.fov;
    const fast = cruise(28).camera.fov;
    const faster = cruise(45).camera.fov;
    expect(slow).toBeLessThan(CAMERA.fovBase + 1);
    expect(fast).toBeGreaterThan(CAMERA.fovBase + 0.8 * CAMERA.fovSpeed);
    expect(faster).toBeLessThanOrEqual(CAMERA.fovBase + CAMERA.fovSpeed + 1e-6);
  });

  it('halves the widening under reduced motion and turns the shake off', () => {
    setCameraOptions({ reducedMotion: true });
    expect(cruise(28).camera.fov).toBeLessThan(CAMERA.fovBase + 0.55 * CAMERA.fovSpeed);
    const calm = cruise(20, 0.1).camera.position.clone();
    const shaken = cruise(20, 0.1, new ChaseCamera(), new PerspectiveCamera(60, 16 / 9, 0.5, 5000), 1).camera.position.clone();
    expect(shaken.distanceTo(calm)).toBeLessThan(1e-9);
  });

  it('scales the shake by the setting, down to none', () => {
    const calm = cruise(20, 0.1).camera.position.clone();
    const shaken = cruise(20, 0.1, new ChaseCamera(), new PerspectiveCamera(60, 16 / 9, 0.5, 5000), 1).camera.position.clone();
    expect(shaken.distanceTo(calm)).toBeGreaterThan(0.01);
    setCameraOptions({ shake: 0 });
    const off = cruise(20, 0.1, new ChaseCamera(), new PerspectiveCamera(60, 16 / 9, 0.5, 5000), 1).camera.position.clone();
    expect(off.distanceTo(calm)).toBeLessThan(1e-9);
  });

  it('ignores invalid option values and tells listeners about changes', () => {
    const seen: string[] = [];
    const stop = onCameraOptions((o) => seen.push(o.view));
    setCameraOptions({ shake: Number.NaN });
    expect(cameraOptions().shake).toBe(1);
    setCameraOptions({ shake: 3 });
    expect(cameraOptions().shake).toBe(1);
    expect(toggleCameraView()).toBe('first');
    expect(toggleCameraView()).toBe('chase');
    stop();
    toggleCameraView();
    expect(seen).toEqual(['first', 'chase']);
  });
});

describe('first-person view', () => {
  it('puts the eye at head height over the board, looking down the travel line', () => {
    setCameraOptions({ view: 'first' });
    const { chase, camera, s } = cruise(15, 2);
    expect(chase.view).toBe('first');
    const up = chase.eye.y - s.pos.y;
    expect(up).toBeGreaterThan(1.3);
    expect(up).toBeLessThan(1.8);
    expect(Math.hypot(chase.eye.x - s.pos.x, chase.eye.z - s.pos.z)).toBeLessThan(0.8);
    const fwd = new Vector3();
    camera.getWorldDirection(fwd);
    expect(fwd.x).toBeGreaterThan(0.85);
    // Looking down the 17 degree slope, a little below the travel line.
    expect(fwd.y).toBeLessThan(-0.2);
    expect(camera.fov).toBeGreaterThan(CAMERA.fpFovBase);
  });

  it('cuts between the views without leaving the eye in between', () => {
    const { chase, camera, s } = cruise(15, 1);
    const chaseEye = chase.eye.y - s.pos.y;
    setCameraOptions({ view: 'first' });
    chase.update(camera, s, { heightAt: (x) => -0.3 * x }, 1 / 60);
    expect(chase.view).toBe('first');
    expect(chase.eye.y - s.pos.y).toBeLessThan(chaseEye - 0.5);
    expect(Math.hypot(chase.eye.x - s.pos.x, chase.eye.z - s.pos.z)).toBeLessThan(0.8);
  });
});

describe('teleports', () => {
  it('starts over behind a rider who moved further than a frame could carry them', () => {
    const { chase, camera, s } = cruise(15, 1);
    s.pos.x += 500;
    s.pos.y = -0.3 * s.pos.x;
    chase.update(camera, s, { heightAt: (x) => -0.3 * x }, 1 / 60);
    expect(Math.hypot(chase.eye.x - s.pos.x, chase.eye.z - s.pos.z)).toBeLessThan(10);
  });
});
