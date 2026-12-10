import { PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { boomBack, boomScale, CAMERA, chaseDebug, ChaseCamera, cameraOptions, fovWiden, landDip, onCameraOptions, setCameraOptions, springAngle, springTo, toggleCameraView, type CameraGround, type SpringState } from '../../src/camera/camera.ts';
import { cameraFraming } from '../../src/camera/framing.ts';
import { createRider, type RiderState } from '../../src/physics/physics.ts';

/** A half crouch, between a riding stance (0.15) and a tuck (1). */
const RIDING_CROUCH = 0.6;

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
  /** The rider's height on screen (share of the frame) and how far the eye was lifted off its boom (m). */
  share: number;
  lifted: number;
  /** The edge guard's tip of the view (rad, 0 when idle) and the rider's box's lowest point on screen (-1 bottom). */
  tip: number;
  bottom: number;
}

/** Rides the cliff jump: 2 s on the snow, a pop at x = 30, then ballistic to the snow below. */
function rideCliff(chase: ChaseCamera, camera: PerspectiveCamera, dt: number): Shot[] {
  const s = createRider(0, cliffY(0), 0, 0);
  // In the half crouch the chase boom is sized for (the crouch only changes what the size measures), standing
  // square to the 0.3 slope as a rider on it does (the reset reads the snow line from the rider's normal).
  s.crouch = RIDING_CROUCH;
  s.normal = { x: 0.3 / Math.hypot(1, 0.3), y: 1 / Math.hypot(1, 0.3), z: 0 };
  s.vel.x = 15;
  s.vel.y = -0.3 * 15;
  chase.reset(s);
  const shots: Shot[] = [];
  for (let i = 0; i < Math.round(6 / dt); i++) {
    if (s.mode === 'ground') {
      const from = s.pos.x;
      s.pos.x += s.vel.x * dt;
      s.pos.y = cliffY(s.pos.x);
      // The pop is at the lip only (once: the landing past it rides on, not a second pop).
      if (from <= 30 && s.pos.x > 30) {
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
      share: cameraFraming().share,
      lifted: cameraFraming().distance - cameraFraming().boom,
      tip: (chaseDebug()?.['edgeTip'] as number | undefined) ?? 0,
      bottom: cameraFraming().bottom,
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
    // On the snow the framed point is the chest lowered with the crouch, so the chest itself sits a hair higher;
    // where the rider is big enough to touch the frame's bottom (the pop at the lip) the edge guard tips the view
    // down to keep the board in, and the box's bottom is what holds then.
    for (const v of shots.filter((v) => v.mode === 'ground')) {
      if (v.tip < 0) expect(v.bottom).toBeGreaterThan(-CAMERA.frameEdge - 0.01);
      else expect(v.chest.y).toBeLessThan(-CAMERA.frameMin + 0.04);
    }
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
    let short = 0;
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
      // Hard: never under the floor, half a metre over the snow under the eye, nor its camera position after shake.
      expect(eye.y - rough.heightAt(eye.x, eye.z)).toBeGreaterThanOrEqual(CAMERA.floorHard);
      expect(camera.position.y - rough.heightAt(camera.position.x, camera.position.z)).toBeGreaterThanOrEqual(CAMERA.floorHard - 1e-9);
      // Sprung: the eye's sphere (it holds the whole near plane) clears the snow under and round it, give or
      // take the lift's spring where the snow's slope turns (under 20 cm on this run).
      const r = CAMERA.clearanceReach;
      for (const [ox, oz] of [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r], [r / 2, r / 2], [-r / 2, -r / 2]] as const) {
        const sphere = Math.sqrt(CAMERA.clearance ** 2 - (ox * ox + oz * oz));
        short = Math.max(short, sphere - (eye.y - rough.heightAt(eye.x + ox, eye.z + oz)));
      }
      // What that is for: the near plane's corners never go into the snow, so the slope is never cut open.
      for (const [cx, cy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
        const corner = new Vector3(cx, cy, -1).unproject(camera);
        expect(corner.y - rough.heightAt(corner.x, corner.z)).toBeGreaterThan(0.1);
      }
      total++;
      if (clearLine(eye, new Vector3(s.pos.x, s.pos.y + CAMERA.chest, s.pos.z), rough, 0)) clear++;
    }
    expect(short).toBeLessThan(0.2);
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
  it('opens the field of view from 55 degrees at rest to 61 at 30 m/s, eased in from 10 m/s', () => {
    expect(CAMERA.fovBase).toBe(55);
    expect(CAMERA.fovBase + CAMERA.fovSpeed).toBe(61);
    expect(fovWiden(0)).toBe(0);
    expect(fovWiden(10)).toBe(0);
    // Smoothstep: half way at 20 m/s, gentle at both ends.
    expect(fovWiden(20)).toBeCloseTo(3, 9);
    expect(fovWiden(12)).toBeLessThan(0.18);
    expect(fovWiden(30)).toBe(6);
    expect(fovWiden(45)).toBe(6);
    // And the camera gets there: settled at a steady speed (cruise's speed is along x; down the 0.3 slope it is 4% more).
    expect(cruise(3).camera.fov).toBeCloseTo(55, 3);
    expect(cruise(20 / Math.hypot(1, 0.3)).camera.fov).toBeCloseTo(58, 1);
    expect(cruise(30).camera.fov).toBeCloseTo(61, 1);
    expect(cruise(45).camera.fov).toBeLessThanOrEqual(CAMERA.fovBase + CAMERA.fovSpeed + 1e-6);
  });

  it('opens the first-person view by the same 20 degrees over the same speeds', () => {
    setCameraOptions({ view: 'first' });
    expect(cruise(3).camera.fov).toBeCloseTo(CAMERA.fpFovBase, 3);
    expect(cruise(30).camera.fov).toBeCloseTo(CAMERA.fpFovBase + 20, 1);
  });

  it('halves the widening under reduced motion and turns the shake off', () => {
    setCameraOptions({ reducedMotion: true });
    expect(cruise(30).camera.fov).toBeCloseTo(CAMERA.fovBase + 0.5 * CAMERA.fovSpeed, 1);
    const calm = cruise(20, 0.1).camera.position.clone();
    const shaken = cruise(20, 0.1, new ChaseCamera(), new PerspectiveCamera(60, 16 / 9, 0.5, 5000), 1).camera.position.clone();
    expect(shaken.distanceTo(calm)).toBeLessThan(1e-9);
  });

  it('scales the shake by the setting, down to none', () => {
    // 12 m/s: below the speed rattle, so only the trauma differs.
    const calm = cruise(12, 0.1).camera.position.clone();
    const shaken = cruise(12, 0.1, new ChaseCamera(), new PerspectiveCamera(60, 16 / 9, 0.5, 5000), 1).camera.position.clone();
    expect(shaken.distanceTo(calm)).toBeGreaterThan(0.01);
    setCameraOptions({ shake: 0 });
    const off = cruise(12, 0.1, new ChaseCamera(), new PerspectiveCamera(60, 16 / 9, 0.5, 5000), 1).camera.position.clone();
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

// ---------------------------------------------------------------------------
// The boom, the rider's size on screen (src/camera/framing.ts measures it: 0.2 is a fifth of the frame), the follow, the bank, the air, the landing and the shake.
// ---------------------------------------------------------------------------

/** A plane falling towards +x at `slope` radians. */
function planeAt(slope: number): CameraGround {
  const tan = Math.tan(slope);
  return { heightAt: (x) => -tan * x };
}

interface Ride {
  chase: ChaseCamera;
  camera: PerspectiveCamera;
  s: RiderState;
  shares: number[];
}

/**
 * Rides straight down a plane of `slope` (rad) at `speed(t)` m/s for `seconds` at 60 frames per second,
 * in `crouch`, and records the rider's size on screen every frame.
 */
function ridePlane(slope: number, speed: (t: number) => number, seconds: number, crouch: number = RIDING_CROUCH, discipline: 'snowboard' | 'ski' = 'snowboard', each?: () => void): Ride {
  const ground = planeAt(slope);
  const s = createRider(0, 0, 0, 0, discipline);
  s.normal = { x: Math.sin(slope), y: Math.cos(slope), z: 0 };
  s.crouch = crouch;
  const set = (v: number): void => {
    s.vel.x = v * Math.cos(slope);
    s.vel.y = -v * Math.sin(slope);
  };
  set(speed(0));
  const chase = new ChaseCamera();
  const camera = new PerspectiveCamera(60, 16 / 9, 0.5, 5000);
  chase.reset(s);
  const dt = 1 / 60;
  const shares: number[] = [];
  for (let i = 0; i < Math.round(seconds / dt); i++) {
    set(speed(i * dt));
    s.pos.x += s.vel.x * dt;
    s.pos.y = ground.heightAt(s.pos.x, 0);
    chase.update(camera, s, ground, dt);
    shares.push(cameraFraming().share);
    each?.();
  }
  return { chase, camera, s, shares };
}

const KMH = 1 / 3.6;

/** The camera's yaw: the heading of its line of sight (rad, from +x towards +z). */
function yawOf(camera: PerspectiveCamera): number {
  const fwd = new Vector3();
  camera.getWorldDirection(fwd);
  return Math.atan2(fwd.z, fwd.x);
}

/** The camera's roll: the angle of its right vector above level (rad). */
function rollOf(camera: PerspectiveCamera): number {
  camera.updateMatrixWorld();
  return Math.asin(new Vector3(1, 0, 0).applyQuaternion(camera.quaternion).y);
}

const flatGround: CameraGround = { heightAt: () => 0 };

describe('the boom', () => {
  it("sits 2.6 m behind the board at a crawl and 2.7 m from 108 km/h, eased in over the field of view's speeds", () => {
    expect(boomBack(0)).toBe(2.6);
    expect(boomBack(10)).toBe(2.6);
    expect(boomBack(20)).toBeCloseTo(2.65, 9);
    expect(boomBack(30)).toBeCloseTo(2.7, 9);
    expect(boomBack(45)).toBeCloseTo(2.7, 9);
    // Smoothstep: gentle at both ends, never back.
    expect(boomBack(12) - 2.6).toBeLessThan(0.003);
    for (let v = 0; v < 40; v += 0.5) expect(boomBack(v + 0.5)).toBeGreaterThanOrEqual(boomBack(v));
  });

  it("pivots about the framed point with the snow line, at one angle, its length set by the speed, the crouch and the rider's size, at every speed, board and skis", () => {
    setCameraOptions({ shake: 0 });
    // The framed point is the chest scaled with the rider's height (a crouch lowers it with the body).
    const frame = CAMERA.chest * boomScale(RIDING_CROUCH);
    for (const discipline of ['snowboard', 'ski'] as const) {
      for (const deg of [0, 5, 20, 35]) {
        const slope = (deg * Math.PI) / 180;
        for (const kmh of [1, 30, 60, 90, 130]) {
          const { chase, s } = ridePlane(slope, () => kmh * KMH, 5, RIDING_CROUCH, discipline);
          const label = `${discipline} ${deg} deg ${kmh} km/h`;
          // Framed point to eye, in the snow line's frame: boomBack back, scaled with the rider's height and by the
          // share of its length the boom holds to keep the rider's size, and up at the boom's angle.
          const fill = chaseDebug()?.['fill'] as number;
          expect(fill, label).toBeGreaterThanOrEqual(CAMERA.fillMin);
          expect(fill, label).toBeLessThanOrEqual(CAMERA.fillMax);
          const want = boomBack(kmh * KMH) * boomScale(RIDING_CROUCH) * fill;
          const dx = chase.eye.x - s.pos.x;
          const dy = chase.eye.y - (s.pos.y + frame);
          const back = -(dx * Math.cos(slope) - dy * Math.sin(slope));
          const up = dx * Math.sin(slope) + dy * Math.cos(slope);
          // The speed and the size it follows are sprung: settled to a few millimetres in 5 s.
          expect(back, label).toBeCloseTo(want, 2);
          expect(up, label).toBeCloseTo(((CAMERA.followUp - CAMERA.chest) * want) / CAMERA.followBack, 2);
          // On a plain slope the eye is not lifted: it is the boom's length from the framed point.
          expect(Math.abs(Math.hypot(back, up) - cameraFraming().boom), label).toBeLessThan(0.03);
          // And the rider's size is in the band the boom holds.
          expect(cameraFraming().share, label).toBeGreaterThan(CAMERA.fillSnow - 0.005);
          expect(cameraFraming().share, label).toBeLessThan(CAMERA.fillCap + 0.005);
        }
      }
    }
  });

  it("never pumps: a carve's rise and fall of speed barely moves it, a real change of pace moves it smoothly", () => {
    setCameraOptions({ shake: 0 });
    // 72 km/h with a 3 m/s swing once a second (a carve's), on a 20 degree slope: the raw boom would swing
    // by about 0.3 m; the sprung one by a few centimetres.
    const booms: number[] = [];
    ridePlane(0.35, (t) => 20 + 3 * Math.sin(2 * Math.PI * t), 8, RIDING_CROUCH, 'snowboard', () => booms.push(cameraFraming().boom));
    const late = booms.slice(-120);
    expect(Math.max(...late) - Math.min(...late)).toBeLessThan(0.06);
    // From 40 to 120 km/h in 6 s: the boom moves smoothly, never a step; the speed lengthens it and the view
    // opening draws it in to hold the rider's size, and the two never fight: past the first second (the reset
    // settling) it turns round at most twice (in when the size reaches the band's floor, out once the pace holds).
    const ramp: number[] = [];
    ridePlane(0.35, (t) => (40 + (80 * Math.min(t, 6)) / 6) * KMH, 8, RIDING_CROUCH, 'snowboard', () => ramp.push(cameraFraming().boom));
    let turns = 0;
    let last = 0;
    for (let i = 1; i < ramp.length; i++) {
      if (i < 60) {
        expect(Math.abs((ramp[i] as number) - (ramp[i - 1] as number))).toBeLessThan(0.01);
        continue;
      }
      const step = (ramp[i] as number) - (ramp[i - 1] as number);
      expect(Math.abs(step)).toBeLessThan(0.01);
      const sign = step > 1e-5 ? 1 : step < -1e-5 ? -1 : 0;
      if (sign !== 0 && last !== 0 && sign !== last) turns++;
      if (sign !== 0) last = sign;
    }
    expect(turns).toBeLessThanOrEqual(2);
  });

  it("looks along the path ahead at the framed point's height: 2 m at a crawl, 30% of half a second's travel at speed (3 m at 72 km/h)", () => {
    setCameraOptions({ shake: 0 });
    const slope = 0.3;
    const frame = CAMERA.chest * boomScale(RIDING_CROUCH);
    for (const [speed, ahead] of [[3, 2], [15, 2.25], [20, 3], [30, 4.5]] as const) {
      const { camera, s } = ridePlane(slope, () => speed, 4);
      const p = new Vector3(s.pos.x + ahead * Math.cos(slope), s.pos.y - ahead * Math.sin(slope) + frame, s.pos.z).project(camera);
      // The band may push the view a hair lower than the look point (frameMin), never more than a few hundredths.
      expect(Math.abs(p.x), `${speed} m/s`).toBeLessThan(1e-6);
      expect(Math.abs(p.y), `${speed} m/s`).toBeLessThan(0.04);
    }
  });

  it('keeps the rider the same size in a tuck and a stand: the boom draws in and down with the body', () => {
    setCameraOptions({ shake: 0 });
    const stand = ridePlane(0.3, () => 25, 3, 0.15);
    const tuck = ridePlane(0.3, () => 25, 3, 1);
    const near = (r: Ride): number => Math.hypot(r.chase.eye.x - r.s.pos.x, r.chase.eye.y - r.s.pos.y);
    expect(near(tuck)).toBeLessThan(near(stand) - 0.4);
    expect(tuck.chase.eye.y - tuck.s.pos.y).toBeLessThan(stand.chase.eye.y - stand.s.pos.y - 0.1);
    expect(Math.abs((tuck.shares.at(-1) as number) - (stand.shares.at(-1) as number))).toBeLessThan(0.03);
  });
});

describe('the rider on screen', () => {
  it('is close to half the frame tall at every speed, the boom holding that size as the view opens to 61 degrees', () => {
    setCameraOptions({ shake: 0 });
    for (const speed of [1 * KMH, 20, 30, 40]) {
      const share = ridePlane(0.3, () => speed, 4).shares.at(-1) as number;
      expect(share, `${speed} m/s`).toBeGreaterThan(CAMERA.fillSnow - 0.005);
      expect(share, `${speed} m/s`).toBeLessThan(CAMERA.fillCap + 0.005);
    }
    // Up from 10 to 130 km/h in 8 s, then hard down to 40 km/h in 2 s: no pumping, no jumps.
    const speed = (t: number): number => (t < 8 ? 10 + (120 * t) / 8 : Math.max(40, 130 - 45 * (t - 8))) * KMH;
    const { shares } = ridePlane(0.4, speed, 11);
    // The size follows the field of view and the boom, which spring: a quarter of a hundredth a frame at most
    // (the close boom sees twice the old far one's change), no step.
    for (let i = 1; i < shares.length; i++) expect(Math.abs((shares[i] as number) - (shares[i - 1] as number))).toBeLessThan(0.0025);
    for (const share of shares.slice(30)) expect(share).toBeGreaterThan(CAMERA.fillHardSnow - 0.005);
  });

  it('shrinks smoothly as a jump pulls the boom back, never under the air size, and never lifts the eye to see through the landing slope', () => {
    setCameraOptions({ shake: 0 });
    const shots = rideCliff(new ChaseCamera(), new PerspectiveCamera(60, 16 / 9, 0.5, 5000), 1 / 60);
    // The field of view holds the take-off speed through the air; the size moves with the jump's pull-back and
    // the follow's spring, smoothly (the close boom sees the pop and the draw-in before the landing: under a
    // fiftieth of the frame a frame).
    for (let i = 1; i < shots.length; i++) expect(Math.abs((shots[i] as Shot).share - (shots[i - 1] as Shot).share), `frame ${i}`).toBeLessThan(0.02);
    const air = shots.filter((v) => v.mode === 'air').map((v) => v.share);
    // (The jump's pull-back takes it from the snow's size towards the air's.)
    expect(Math.max(...air) - Math.min(...air)).toBeLessThan(0.25);
    for (const v of shots) {
      expect(v.share).toBeGreaterThan(CAMERA.fillHardAir);
      expect(v.share).toBeLessThan(0.6);
      // The 6 m step hides the rider for a moment and the eye rises a little over its edge; the eye was
      // once lifted 20 m and more here, sighting through the landing slope.
      expect(v.lifted).toBeLessThan(1);
    }
  });

  it('keeps its size through a spin in the air: the spin changes the rider, never the camera', () => {
    setCameraOptions({ shake: 0 });
    const ride = (spin: boolean): { shares: number[]; eyes: number[][] } => {
      const camera = new PerspectiveCamera(60, 16 / 9, 0.5, 5000);
      const chase = new ChaseCamera();
      const ground = planeAt(0.35);
      const s = createRider(0, 0, 0, 0);
      s.normal = { x: Math.sin(0.35), y: Math.cos(0.35), z: 0 };
      s.crouch = RIDING_CROUCH;
      s.vel.x = 20;
      s.vel.y = -20 * Math.tan(0.35);
      chase.reset(s);
      const dt = 1 / 60;
      const shares: number[] = [];
      const eyes: number[][] = [];
      for (let i = 0; i < 90; i++) {
        // A 720 over 1.5 s on a low arc a metre over the snow (or the same arc straight).
        s.mode = 'air';
        s.airTime = i * dt;
        s.heading = spin ? 2 * Math.PI * 2 * (i / 90) : 0;
        s.pos.x += s.vel.x * dt;
        s.pos.y = ground.heightAt(s.pos.x, 0) + Math.sin((Math.PI * i) / 90);
        chase.update(camera, s, ground, dt, 3);
        shares.push(cameraFraming().share);
        eyes.push([...camera.position.toArray(), ...camera.quaternion.toArray()]);
      }
      return { shares, eyes };
    };
    const spun = ride(true);
    const plain = ride(false);
    for (let i = 0; i < spun.shares.length; i++) {
      // The camera is the same frame for frame; the board turning under the rider changes its outline a
      // little (the footprint is not round).
      const eye = spun.eyes[i] as number[];
      (plain.eyes[i] as number[]).forEach((v, k) => expect(Math.abs(v - (eye[k] as number))).toBeLessThan(1e-9));
      expect(Math.abs((spun.shares[i] as number) - (plain.shares[i] as number))).toBeLessThan(0.04);
      expect(spun.shares[i] as number).toBeGreaterThan(0.1);
    }
  });
});

describe('loose follow', () => {
  it('follows the rider with a 0.15 s position spring: a sudden 2 m/s gain falls behind by 2 t e^(-t / 0.15) and catches up', () => {
    setCameraOptions({ shake: 0 });
    const camera = new PerspectiveCamera(60, 16 / 9, 0.5, 5000);
    const chase = new ChaseCamera();
    const s = createRider(0, 0, 0, 0);
    s.vel.x = 6;
    chase.reset(s);
    const dt = 1 / 120;
    const step = (): void => {
      s.pos.x += s.vel.x * dt;
      chase.update(camera, s, flatGround, dt);
    };
    // On level snow the eye is the boom's length (as the size holds it) behind the anchor along the boom's
    // angle: what the eye lacks of that is the anchor's lag.
    const cosBoom = Math.cos(Math.atan2(CAMERA.followUp - CAMERA.chest, CAMERA.followBack));
    const lag = (): number => s.pos.x - cameraFraming().boom * cosBoom - chase.eye.x;
    for (let i = 0; i < 120; i++) step();
    expect(Math.abs(lag())).toBeLessThan(1e-9);
    // A speed step: the spring fed the rider's velocity has no lag at a steady speed and smooths the change
    // with its time constant T; it trails by du t e^(-t/T), most (du T / e) at t = T.
    s.vel.x = 8;
    const trail = (t: number): number => 2 * t * Math.exp(-t / 0.15);
    const at: number[] = [];
    for (let i = 1; i <= 72; i++) {
      step();
      if (i === 18 || i === 72) at.push(lag());
    }
    expect(at[0] as number).toBeCloseTo(trail(0.15), 2);
    expect(at[1] as number).toBeCloseTo(trail(0.6), 2);
  });

  it('swings the boom round a carve about a fifth of a radian behind the travel line, and turns the look a little into the turn', () => {
    setCameraOptions({ shake: 0 });
    const camera = new PerspectiveCamera(60, 16 / 9, 0.5, 5000);
    const chase = new ChaseCamera();
    const s = createRider(0, 0, 0, 0);
    const speed = 12;
    const rate = 0.6;
    s.vel.x = speed;
    chase.reset(s);
    const dt = 1 / 60;
    let travel = 0;
    for (let i = 0; i < 4 * 60; i++) {
      travel += rate * dt;
      s.vel.x = speed * Math.cos(travel);
      s.vel.z = speed * Math.sin(travel);
      s.heading = travel;
      s.pos.x += s.vel.x * dt;
      s.pos.z += s.vel.z * dt;
      chase.update(camera, s, flatGround, dt);
    }
    // The boom: steady state of a spring at 1/0.3 rad/s fed 0.3 of the turn rate, 2 (1 - 0.3) r / omega behind.
    const boom = Math.atan2(s.pos.z - chase.eye.z, s.pos.x - chase.eye.x);
    const behind = (2 * (1 - CAMERA.yawLead) * rate) / CAMERA.yawRate;
    // The anchor trails the turn's 7.2 m/s^2 by T^2 a = 16 cm, which turns the eye-to-rider line back towards
    // the travel line by atan(0.16 / the boom's reach): with the close boom, about 0.07 rad.
    const reach = Math.hypot(s.pos.x - chase.eye.x, s.pos.z - chase.eye.z);
    expect(travel - boom).toBeCloseTo(behind - Math.atan((0.15 ** 2 * speed * rate) / reach), 1);
    expect(travel - boom).toBeGreaterThan(0.15);
    // The look: towards where the rider will be half a second on, a little into the turn (towards +z).
    const into = yawOf(camera) - boom;
    expect(into).toBeGreaterThan(0.03);
    expect(into).toBeLessThanOrEqual(CAMERA.lookTurnMax + 1e-9);
    // So the rider sits a little to the outside of the turn on screen (left, for a turn to the right), never far.
    const chest = ndc(camera, s.pos.x, s.pos.y + CAMERA.chest, s.pos.z);
    expect(chest.x).toBeLessThan(-0.02);
    expect(chest.x).toBeGreaterThan(-0.2);
  });
});

describe('bank', () => {
  it('rolls with the lean, up to 9 degrees', () => {
    setCameraOptions({ shake: 0 });
    const rollAt = (lean: number): number => {
      const camera = new PerspectiveCamera(60, 16 / 9, 0.5, 5000);
      const chase = new ChaseCamera();
      const s = createRider(0, 0, 0, 0);
      s.vel.x = 12;
      s.lean = lean;
      chase.reset(s);
      for (let i = 0; i < 180; i++) {
        s.pos.x += s.vel.x / 60;
        chase.update(camera, s, flatGround, 1 / 60);
      }
      return (rollOf(camera) * 180) / Math.PI;
    };
    // Measured off the right vector, which the view's small downward pitch shortens by under 1%.
    expect(Math.abs(rollAt(0.5))).toBeCloseTo(0.5 * CAMERA.rollShare * (180 / Math.PI), 0);
    expect(Math.abs(rollAt(1.0))).toBeGreaterThan(8.8);
    expect(Math.abs(rollAt(1.0))).toBeLessThanOrEqual(9.0001);
    expect(Math.abs(rollAt(1.1))).toBeLessThanOrEqual(9.0001);
    // Into the turn: the opposite sign to the lean, and symmetric.
    expect(Math.sign(rollAt(0.8))).toBe(-1);
    expect(rollAt(-0.8)).toBeCloseTo(-rollAt(0.8), 6);
  });
});

interface HopFrame {
  /** Seconds since the touchdown (negative before it). */
  sinceTouch: number;
  mode: string;
  yaw: number;
  travel: number;
  eyeY: number;
  eyeToRider: number;
  /** The boom's reach behind the chest along level snow (m). */
  boomBack: number;
}

interface Hop {
  frames: HopFrame[];
  /** The rider's vertical speed on the last frame in the air the camera saw (m/s, - down). */
  touchVy: number;
  chase: ChaseCamera;
}

/**
 * Rides flat snow at 12 m/s, pops `popVy` m/s up after 1 s, and in the air turns the travel line by
 * `airTurn` rad and spins the rider two turns; touches down (with `landImpact` set as the physics sets it,
 * if given) and rides on for two seconds.
 */
function rideHop(opts: { airTurn?: number; popVy?: number; landImpact?: number } = {}): Hop {
  const dt = 1 / 60;
  const camera = new PerspectiveCamera(60, 16 / 9, 0.5, 5000);
  const chase = new ChaseCamera();
  const s = createRider(0, 0, 0, 0);
  const speed = 12;
  s.vel.x = speed;
  chase.reset(s);
  const popVy = opts.popVy ?? 5;
  // Air time of the pop, so the travel line turns by airTurn over the whole air.
  const airTime = (2 * popVy) / 9.81;
  let travel = 0;
  let touchedAt = Infinity;
  let touchVy = 0;
  const frames: HopFrame[] = [];
  for (let t = dt; t < 1 + airTime + 2; t += dt) {
    if (s.mode === 'ground' && touchedAt === Infinity && t >= 1) {
      s.mode = 'air';
      s.vel.y = popVy;
    } else if (s.mode === 'air') {
      s.vel.y -= 9.81 * dt;
      travel += ((opts.airTurn ?? 0) / airTime) * dt;
      s.heading += ((4 * Math.PI) / airTime) * dt;
      if (s.pos.y + s.vel.y * dt <= 0) {
        s.mode = 'ground';
        s.pos.y = 0;
        s.vel.y = 0;
        s.heading = travel;
        if (opts.landImpact !== undefined) {
          s.landImpact = opts.landImpact;
          s.sinceLand = 0;
        }
        touchedAt = t;
      }
    }
    s.vel.x = speed * Math.cos(travel);
    s.vel.z = speed * Math.sin(travel);
    s.pos.x += s.vel.x * dt;
    s.pos.z += s.vel.z * dt;
    if (s.mode === 'air') s.pos.y += s.vel.y * dt;
    chase.update(camera, s, flatGround, dt);
    if (s.mode === 'air') touchVy = s.vel.y;
    const boomBack = cameraFraming().boom * Math.cos(Math.atan2(CAMERA.followUp - CAMERA.chest, CAMERA.followBack));
    frames.push({ sinceTouch: t - touchedAt, mode: s.mode, yaw: yawOf(camera), travel, eyeY: chase.eye.y, eyeToRider: Math.hypot(chase.eye.x - s.pos.x, chase.eye.z - s.pos.z), boomBack });
  }
  return { frames, touchVy, chase };
}

describe('in the air', () => {
  it('keeps tracking the rider but holds the take-off heading, whatever the rider or the travel line does', () => {
    setCameraOptions({ shake: 0 });
    const air = rideHop({ airTurn: 0.6 }).frames.filter((f) => f.mode === 'air');
    expect(air.length).toBeGreaterThan(55);
    // The travel line turned 0.6 rad and the rider spun two turns: the view held its line.
    expect((air.at(-1) as HopFrame).travel).toBeCloseTo(0.6, 1);
    for (const f of air) expect(Math.abs(f.yaw)).toBeLessThan(0.005);
    // And it kept up with the rider: the eye stays on its boom behind them (pulled back for the jump), give
    // or take the follow's spring.
    for (const f of air) expect(Math.abs(f.eyeToRider - f.boomBack)).toBeLessThan(0.6);
  });

  it('eases back to the travel line over 0.4 s after the landing', () => {
    setCameraOptions({ shake: 0 });
    const after = rideHop({ airTurn: 0.6 }).frames.filter((f) => f.sinceTouch >= 0);
    const yawAt = (t: number): number => (after.find((f) => f.sinceTouch >= t - 1e-9) as HopFrame).yaw;
    // No snap at touchdown: the first frame on the snow still looks down the take-off line.
    expect(Math.abs(yawAt(0))).toBeLessThan(0.01);
    // It turns steadily towards the new line, and has nearly settled on it a second and a half later.
    expect(yawAt(0.1)).toBeLessThan(yawAt(0.3));
    expect(yawAt(0.3)).toBeLessThan(yawAt(0.6));
    expect(yawAt(0.2)).toBeLessThan(0.3);
    expect(Math.abs(yawAt(1.5) - 0.6)).toBeLessThan(0.05);
    // No frame turns faster than about a radian a second: no whip.
    for (let i = 1; i < after.length; i++) expect(Math.abs((after[i] as HopFrame).yaw - (after[i - 1] as HopFrame).yaw) * 60).toBeLessThan(1.2);
  });
});

describe('landing dip', () => {
  it('drops the eye by 4 cm per m/s of impact past 1 m/s, at most 35 cm', () => {
    expect(landDip(0)).toBe(0);
    expect(landDip(1)).toBe(0);
    expect(landDip(6)).toBeCloseTo(0.2, 9);
    expect(landDip(30)).toBe(CAMERA.landDipMax);
    expect(landDip(Number.NaN)).toBe(0);
  });

  it('dips the eye at touchdown by the impact measured from the air velocity, and springs back', () => {
    for (const popVy of [3, 6, 10]) {
      setCameraOptions({ shake: 1 });
      const dipped = rideHop({ popVy });
      setCameraOptions({ shake: 0 });
      const plain = rideHop({ popVy });
      // The impact the camera measured is the speed into the snow (flat here, so straight down).
      expect(dipped.chase.lastImpact).toBeCloseTo(-dipped.touchVy, 9);
      const want = landDip(-dipped.touchVy);
      expect(want).toBeGreaterThan(0.05);
      let deepest = 0;
      let deepestAt = 0;
      for (let i = 0; i < dipped.frames.length; i++) {
        const a = dipped.frames[i] as HopFrame;
        if (a.sinceTouch < 0) continue;
        const d = (plain.frames[i] as HopFrame).eyeY - a.eyeY;
        if (d > deepest) {
          deepest = d;
          deepestAt = a.sinceTouch;
        }
      }
      // A spring kicked at a frame boundary peaks between frames: the frames see within a few percent of it.
      expect(deepest, `pop ${popVy}`).toBeLessThanOrEqual(want + 1e-9);
      expect(deepest, `pop ${popVy}`).toBeGreaterThan(want * 0.95);
      expect(deepestAt).toBeLessThan(0.15);
      // Back within a centimetre half a second after the touchdown.
      const late = dipped.frames.findIndex((f) => f.sinceTouch > 0.5);
      expect(Math.abs((plain.frames[late] as HopFrame).eyeY - (dipped.frames[late] as HopFrame).eyeY)).toBeLessThan(0.01);
    }
  });

  it("takes the physics' own landing impact when it gives one, and none under reduced motion", () => {
    setCameraOptions({ shake: 1 });
    const hop = rideHop({ landImpact: 8 });
    expect(hop.chase.lastImpact).toBe(8);
    expect(hop.chase.lastDip).toBeCloseTo(landDip(8), 9);
    setCameraOptions({ reducedMotion: true });
    const calm = rideHop({ popVy: 10 }).frames;
    setCameraOptions({ reducedMotion: true, shake: 0 });
    const off = rideHop({ popVy: 10 }).frames;
    for (let i = 0; i < calm.length; i++) expect((calm[i] as HopFrame).eyeY).toBeCloseTo((off[i] as HopFrame).eyeY, 9);
  });
});
describe('speed shake', () => {
  it('rattles the view at speed by turning it about the rider: the world moves, the rider stays put', () => {
    const chestAt = (shake: number, kmh: number): { chest: Vector3; q: number[] } => {
      setCameraOptions({ shake });
      const r = ridePlane(0.3, () => kmh * KMH, 1.3);
      return { chest: ndc(r.camera, r.s.pos.x, r.s.pos.y + CAMERA.chest, r.s.pos.z), q: r.camera.quaternion.toArray() };
    };
    const still = chestAt(0, 130);
    const rattled = chestAt(1, 130);
    const turned = Math.max(...still.q.map((v, k) => Math.abs(v - (rattled.q[k] as number))));
    expect(turned).toBeGreaterThan(1e-4);
    expect(turned).toBeLessThan(0.01);
    expect(rattled.chest.distanceTo(still.chest)).toBeLessThan(1e-9);
    // None below 54 km/h, none under reduced motion.
    expect(Math.max(...chestAt(0, 50).q.map((v, k) => Math.abs(v - (chestAt(1, 50).q[k] as number))))).toBeLessThan(1e-12);
    setCameraOptions({ reducedMotion: true, shake: 1 });
    const calm = ridePlane(0.3, () => 130 * KMH, 1.3).camera.quaternion.toArray();
    setCameraOptions({ shake: 0 });
    const off = ridePlane(0.3, () => 130 * KMH, 1.3).camera.quaternion.toArray();
    expect(Math.max(...calm.map((v, k) => Math.abs(v - (off[k] as number))))).toBeLessThan(1e-12);
  });

  it('turns the view by up to about half a degree at top speed, less on the way there', () => {
    const turns = (kmh: number): number => {
      let most = 0;
      setCameraOptions({ shake: 0 });
      const a = ridePlaneFrames(0.3, kmh * KMH, 4);
      setCameraOptions({ shake: 1 });
      const b = ridePlaneFrames(0.3, kmh * KMH, 4);
      for (let i = 0; i < a.length; i++) most = Math.max(most, (a[i] as Quaternion).angleTo(b[i] as Quaternion));
      return (most * 180) / Math.PI;
    };
    const top = turns(130);
    expect(top).toBeGreaterThan(0.3);
    expect(top).toBeLessThanOrEqual(Math.hypot(0.5, 0.35) + 1e-6);
    expect(turns(80)).toBeLessThan(top * 0.6);
  });
});

/** ridePlane at a steady speed, returning the camera's orientation every frame. */
function ridePlaneFrames(slope: number, speed: number, seconds: number): Quaternion[] {
  const ground = planeAt(slope);
  const s = createRider(0, 0, 0, 0);
  s.normal = { x: Math.sin(slope), y: Math.cos(slope), z: 0 };
  s.vel.x = speed * Math.cos(slope);
  s.vel.y = -speed * Math.sin(slope);
  const chase = new ChaseCamera();
  const camera = new PerspectiveCamera(60, 16 / 9, 0.5, 5000);
  chase.reset(s);
  const out: Quaternion[] = [];
  for (let i = 0; i < seconds * 60; i++) {
    s.pos.x += s.vel.x / 60;
    s.pos.y = ground.heightAt(s.pos.x, 0);
    chase.update(camera, s, ground, 1 / 60);
    out.push(camera.quaternion.clone());
  }
  return out;
}
