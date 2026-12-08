import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { CAMERA, ChaseCamera } from '../../src/camera/camera.ts';
import { createRider } from '../../src/physics/physics.ts';
import type { Heightmap } from '../../src/terrain/heightmap.ts';

/** A plain slope falling towards +x, then a 6 m step down at x = 40 (a cliff jump). */
const heightAt = (x: number): number => -0.3 * x - (x > 40 ? 6 : 0);
const ground = { heightAt: (x: number) => heightAt(x) } as unknown as Heightmap;

/** The rider's chest in normalised device coordinates. */
function chestNdc(camera: PerspectiveCamera, x: number, y: number, z: number): Vector3 {
  camera.updateMatrixWorld();
  return new Vector3(x, y + CAMERA.chest, z).project(camera);
}

describe('chase camera framing', () => {
  it('keeps the rider in the lower-middle of the frame through takeoff and the whole air', () => {
    const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 5000);
    const chase = new ChaseCamera();
    const s = createRider(0, heightAt(0), 0, 0);
    s.vel.x = 15;
    s.vel.y = -0.3 * 15;
    chase.reset(s);
    const dt = 1 / 60;
    const ys: { mode: string; y: number }[] = [];
    // 2 s on the snow, a pop at x = 30, then ballistic until the snow (dropped 6 m at x = 40) is reached.
    for (let i = 0; i < 60 * 6; i++) {
      if (s.mode === 'ground') {
        s.pos.x += s.vel.x * dt;
        s.pos.y = heightAt(s.pos.x);
        if (s.pos.x > 30 && i > 0) {
          s.mode = 'air';
          s.vel.y = 5;
        }
      } else {
        s.vel.y -= 9.81 * dt;
        s.pos.x += s.vel.x * dt;
        s.pos.y += s.vel.y * dt;
        if (s.pos.y <= heightAt(s.pos.x)) {
          s.pos.y = heightAt(s.pos.x);
          s.mode = 'ground';
          s.vel.y = -0.3 * s.vel.x;
        }
      }
      chase.update(camera, s, ground, dt);
      ys.push({ mode: s.mode, y: chestNdc(camera, s.pos.x, s.pos.y, s.pos.z).y });
    }
    const air = ys.filter((v) => v.mode === 'air');
    expect(air.length).toBeGreaterThan(40);
    // Lower-middle: below the centre, never in the bottom fifth of the frame.
    for (const v of ys) {
      expect(v.y).toBeLessThan(-CAMERA.frameMin + 0.03);
      expect(v.y).toBeGreaterThan(-CAMERA.frameMax - 0.03);
    }
    // In the air it holds its share closely.
    const late = air.slice(Math.floor(air.length / 3));
    for (const v of late) expect(Math.abs(v.y + CAMERA.frameAir)).toBeLessThan(0.08);
  });
});
