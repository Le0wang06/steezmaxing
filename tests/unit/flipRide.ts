// A synthetic trick ride for the camera (agent 06): a kicker pop off a 20 degree slope with a double
// backflip or a cork 720 set by hand in the rider's phase 2 trick fields (flip, roll, air tilt, spin, tight),
// since the flip physics (agent 04) is built elsewhere. Used by tests/unit/cameraFlips.test.ts and by the
// frame-strip proof (tests/e2e/flip-camera-stills.spec.ts), which renders the same frames in a browser.

import { PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { ChaseCamera, type CameraGround } from '../../src/camera/camera.ts';
import { cameraFraming } from '../../src/camera/framing.ts';
import { createRider, PHYS, type RiderState } from '../../src/physics/physics.ts';

/** A half crouch, between a riding stance (0.15) and a tuck (1). */
const RIDING_CROUCH = 0.6;

export const SLOPE = (20 * Math.PI) / 180;
export const ground: CameraGround = { heightAt: (x) => -Math.tan(SLOPE) * x };

export type Trick = 'none' | 'double-back' | 'cork-720';

export interface FlipFrame {
  t: number;
  fov: number;
  mode: string;
  /** The pivot in normalised device coordinates. */
  pivot: Vector3;
  /** The camera's roll: the angle of its right vector above level (deg). */
  rollDeg: number;
  /** Eye to pivot (m), and the boom length the camera reports. */
  eyeToPivot: number;
  boom: number;
  quaternion: number[];
  position: number[];
  rider: { pos: Vector3; heading: number; airTilt: Quaternion };
  /** The landing spot on screen (NaN when none is framed) and the spot the camera springs towards (world x). */
  land: [number, number];
  spotX: number;
  /** The jump's pull on the boom (0..1). */
  airPull: number;
}

const X_AXIS = new Vector3(1, 0, 0);
const Z_AXIS = new Vector3(0, 0, 1);

/**
 * Rides a 20 degree slope at 18 m/s, pops off a kicker at x = 40 (6.5 m/s up, about 2.6 s of air) and lands
 * on the slope; `trick` sets the flip, roll, air tilt, spin and body by hand through the air. Returns one
 * frame record per rendered frame.
 */
export function rideTrick(trick: Trick, hz = 60, camera = new PerspectiveCamera(60, 16 / 9, 0.5, 5000), chase = new ChaseCamera(), seconds = 8): FlipFrame[] {
  const dt = 1 / hz;
  const s: RiderState = createRider(0, 0, 0, 0);
  s.normal = { x: Math.sin(SLOPE), y: Math.cos(SLOPE), z: 0 };
  s.crouch = RIDING_CROUCH;
  const v = 18;
  s.vel.x = v * Math.cos(SLOPE);
  s.vel.y = -v * Math.sin(SLOPE);
  chase.reset(s);
  // The air time of this arc, for the trick's timing.
  const vy0 = 6.5;
  let airTime = 0;
  {
    const x0 = 40;
    const y0 = ground.heightAt(x0, 0);
    for (let t = 0.01; t < 5; t += 0.001) {
      if (y0 + vy0 * t - 4.905 * t * t <= ground.heightAt(x0 + s.vel.x * t, 0)) {
        airTime = t;
        break;
      }
    }
  }
  const frames: FlipFrame[] = [];
  const tilt = new Quaternion();
  const qa = new Quaternion();
  const qb = new Quaternion();
  let t = 0;
  for (let i = 0; i < Math.round(seconds / dt); i++) {
    t += dt;
    if (s.mode === 'ground') {
      s.pos.x += s.vel.x * dt;
      s.pos.y = ground.heightAt(s.pos.x, 0);
      s.vel.y = -s.vel.x * Math.tan(SLOPE);
      if (s.pos.x > 40 && s.airTime === 0) {
        s.mode = 'air';
        s.vel.y = vy0;
      }
    } else {
      s.vel.y -= 9.81 * dt;
      s.pos.x += s.vel.x * dt;
      s.pos.y += s.vel.y * dt;
      s.airTime += dt;
      const u = Math.min(1, s.airTime / airTime);
      // The trick: a whole number of turns by touchdown, faster in the middle where the body is tight.
      const ease = u - Math.sin(2 * Math.PI * u) / (2 * Math.PI);
      const easeRate = (1 - Math.cos(2 * Math.PI * u)) / airTime;
      s.tight = Math.sin(Math.PI * u);
      s.crouch = 0.55 + 0.45 * s.tight;
      if (trick === 'double-back') {
        s.flip = -4 * Math.PI * ease;
        s.flipRate = -4 * Math.PI * easeRate;
        tilt.setFromAxisAngle(Z_AXIS, s.flip);
      } else if (trick === 'cork-720') {
        // Two spins with one off-axis flip through the middle.
        s.heading = 4 * Math.PI * ease;
        s.spin = s.heading;
        s.spinRate = 4 * Math.PI * easeRate;
        s.flip = -2 * Math.PI * ease;
        s.flipRate = -2 * Math.PI * easeRate;
        s.roll = 0.6 * Math.sin(2 * Math.PI * ease);
        s.rollRate = 0.6 * 2 * Math.PI * Math.cos(2 * Math.PI * ease) * easeRate;
        qa.setFromAxisAngle(Z_AXIS, s.flip);
        qb.setFromAxisAngle(X_AXIS, s.roll);
        tilt.multiplyQuaternions(qb, qa);
      }
      s.airTilt = { x: tilt.x, y: tilt.y, z: tilt.z, w: tilt.w };
      if (s.pos.y <= ground.heightAt(s.pos.x, 0)) {
        s.pos.y = ground.heightAt(s.pos.x, 0);
        s.mode = 'ground';
        s.vel.y = -s.vel.x * Math.tan(SLOPE);
        s.flip = s.roll = s.flipRate = s.rollRate = s.tight = 0;
        s.airTilt = { x: 0, y: 0, z: 0, w: 1 };
        s.crouch = RIDING_CROUCH;
      }
    }
    // Seconds to touchdown, by the same ballistic sweep the frame loop uses.
    let landIn = 3;
    if (s.mode === 'air') {
      for (let k = 0.02; k <= 3; k += 0.02) {
        if (s.pos.y + s.vel.y * k - 4.905 * k * k <= ground.heightAt(s.pos.x + s.vel.x * k, 0)) {
          landIn = k;
          break;
        }
      }
    }
    chase.update(camera, s, ground, dt, landIn);
    camera.updateMatrixWorld();
    const pivotWorld = new Vector3(s.pos.x, s.pos.y + PHYS.comHeight, s.pos.z);
    const right = new Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
    frames.push({
      t,
      fov: camera.fov,
      mode: s.mode,
      pivot: pivotWorld.clone().project(camera),
      rollDeg: (Math.asin(Math.max(-1, Math.min(1, right.y))) * 180) / Math.PI,
      eyeToPivot: camera.position.distanceTo(pivotWorld),
      boom: cameraFraming().boom,
      quaternion: camera.quaternion.toArray(),
      position: camera.position.toArray(),
      rider: { pos: new Vector3(s.pos.x, s.pos.y, s.pos.z), heading: s.heading, airTilt: new Quaternion(s.airTilt.x, s.airTilt.y, s.airTilt.z, s.airTilt.w) },
      land: [cameraFraming().landX, cameraFraming().landY],
      spotX: chase.debug.spotX,
      airPull: chase.debug.airPull,
    });
  }
  return frames;
}

