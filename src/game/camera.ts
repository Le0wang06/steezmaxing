// Chase camera: sits behind the direction of travel and turns with it
// smoothly. The offset is smoothed, not the position, so it never lags behind
// the rider at speed; only its swing and height ease. Field of view widens
// with speed, the view rolls a little with the rider's lean, and hard
// landings and crashes add trauma: shake of size trauma squared that decays.

import { Vector3, type PerspectiveCamera } from 'three';
import type { Heightmap } from '../terrain/heightmap.ts';
import { speedOf, type RiderState } from './physics.ts';

export const CAMERA = {
  /** Field of view at rest and its widening at about 100 km/h (degrees). */
  fovBase: 60,
  fovSpeed: 12,
  /** Roll per radian of the rider's lean, and its cap (rad). */
  rollShare: 0.08,
  rollMax: 0.07,
  /** Trauma decay (1/s); shake at full trauma: offset (m) and angle (rad); noise frequency (Hz). */
  traumaDecay: 4,
  shakeOffset: 0.22,
  shakeAngle: 0.035,
  shakeHz: 19,
} as const;

/** Smooth pseudo-noise in [-1, 1] from a time and a channel. */
function noise(t: number, channel: number): number {
  return Math.sin(t * 1.0 + channel * 1.7) * 0.5 + Math.sin(t * 2.31 + channel * 3.1) * 0.3 + Math.sin(t * 4.17 + channel * 5.3) * 0.2;
}

function ease(rate: number, dt: number): number {
  return 1 - Math.exp(-rate * dt);
}

export class ChaseCamera {
  private readonly dir = new Vector3(1, 0, 0);
  private readonly look = new Vector3();
  private readonly travel = new Vector3();
  private smoothY = 0;
  private distance = 7;
  private height = 2.6;
  private fov = 62;
  private roll = 0;
  private trauma = 0;
  private clock = 0;
  private primed = false;

  /** Adds camera trauma (0..1); shake is trauma squared, so small knocks barely show. */
  addTrauma(amount: number): void {
    this.trauma = Math.min(1, this.trauma + Math.max(0, amount));
  }

  reset(s: RiderState): void {
    this.dir.set(Math.cos(s.heading), 0, Math.sin(s.heading));
    this.smoothY = s.pos.y;
    this.trauma = 0;
    this.roll = 0;
    this.primed = true;
  }

  update(camera: PerspectiveCamera, s: RiderState, ground: Heightmap, dt: number): void {
    if (!this.primed) this.reset(s);
    const speed = speedOf(s);
    const horiz = Math.hypot(s.vel.x, s.vel.z);
    if (horiz > 1.5) this.travel.set(s.vel.x / horiz, 0, s.vel.z / horiz);
    else this.travel.set(Math.cos(s.heading), 0, Math.sin(s.heading));
    // Swing towards the travel direction; slower in the air so spins read.
    const swing = s.mode === 'air' ? 2.2 : s.mode === 'crashed' ? 1.2 : 3.2;
    this.dir.lerp(this.travel, ease(swing, dt)).normalize();

    this.distance += (6.2 + speed * 0.08 - this.distance) * ease(2.5, dt);
    this.height += (2.3 + speed * 0.025 - this.height) * ease(2.5, dt);
    // Vertical follow is smoothed a little so facet edges and landings do not jolt the view.
    this.smoothY += (s.pos.y - this.smoothY) * ease(s.mode === 'air' ? 5 : 12, dt);
    if (Math.abs(s.pos.y - this.smoothY) > 6) this.smoothY = s.pos.y + Math.sign(this.smoothY - s.pos.y) * 6;

    const cx = s.pos.x - this.dir.x * this.distance;
    const cz = s.pos.z - this.dir.z * this.distance;
    // Lift the camera when the slope behind rises, keeping a view down onto the rider.
    const groundBehind = ground.heightAt(cx, cz);
    const groundMid = ground.heightAt(s.pos.x - this.dir.x * this.distance * 0.5, s.pos.z - this.dir.z * this.distance * 0.5);
    let cy = this.smoothY + this.height;
    cy = Math.max(cy, groundBehind + 1.8, groundMid + 1.4);
    camera.position.set(cx, cy, cz);

    this.look.set(s.pos.x + this.dir.x * 4, this.smoothY + 0.9, s.pos.z + this.dir.z * 4);
    this.clock += dt;
    this.trauma = Math.max(0, this.trauma - CAMERA.traumaDecay * dt);
    const shake = this.trauma * this.trauma;
    if (shake > 0) {
      const t = this.clock * CAMERA.shakeHz;
      camera.position.x += noise(t, 1) * CAMERA.shakeOffset * shake;
      camera.position.y += noise(t, 2) * CAMERA.shakeOffset * shake;
      camera.position.z += noise(t, 3) * CAMERA.shakeOffset * shake;
    }
    camera.lookAt(this.look);
    // Roll with the lean, so a carve feels banked; none in the air or a crash.
    const targetRoll = s.mode === 'ground' ? Math.max(-CAMERA.rollMax, Math.min(CAMERA.rollMax, -s.lean * CAMERA.rollShare)) : 0;
    this.roll += (targetRoll - this.roll) * ease(3, dt);
    camera.rotateZ(this.roll + noise(this.clock * CAMERA.shakeHz, 4) * CAMERA.shakeAngle * shake);

    const targetFov = CAMERA.fovBase + Math.min(1, speed / 27.8) * CAMERA.fovSpeed;
    this.fov += (targetFov - this.fov) * ease(2, dt);
    if (Math.abs(camera.fov - this.fov) > 0.01) {
      camera.fov = this.fov;
      camera.updateProjectionMatrix();
    }
  }
}
