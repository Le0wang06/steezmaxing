// Chase camera: sits behind the direction of travel and turns with it
// smoothly. The offset is smoothed, not the position, so it never lags behind
// the rider at speed; only its swing and height ease.

import { Vector3, type PerspectiveCamera } from 'three';
import type { Heightmap } from '../terrain/heightmap.ts';
import { speedOf, type RiderState } from './physics.ts';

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
  private primed = false;

  reset(s: RiderState): void {
    this.dir.set(Math.cos(s.heading), 0, Math.sin(s.heading));
    this.smoothY = s.pos.y;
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
    camera.lookAt(this.look);

    const targetFov = 60 + Math.min(1, speed / 27.8) * 12;
    this.fov += (targetFov - this.fov) * ease(2, dt);
    if (Math.abs(camera.fov - this.fov) > 0.01) {
      camera.fov = this.fov;
      camera.updateProjectionMatrix();
    }
  }
}
