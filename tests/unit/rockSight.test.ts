// The rocks as sight occluders (src/rendering/rockSight.ts): read out of the near-rock instanced mesh into a
// grid round the camera, each a dome on its footprint; the chase camera keeps its sight line to the rider and
// its eye clear of them, so a boulder between the eye and the rider never hides the rider.

import { BoxGeometry, Group, InstancedMesh, Matrix4, MeshBasicMaterial, PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { CAMERA, ChaseCamera, setCameraOptions, type CameraGround } from '../../src/camera/camera.ts';
import { setSightOccluders } from '../../src/camera/occluders.ts';
import { createRider } from '../../src/physics/physics.ts';
import { GRID_HALF_M, NEAR_ROCKS_NAME, RockSight } from '../../src/rendering/rockSight.ts';

afterEach(() => {
  setSightOccluders(null);
  setCameraOptions({ view: 'chase', shake: 1, reducedMotion: false });
});

/** A scene holding a near-rock mesh of unit boxes, one per [x, z, width, height, depth] (standing on y = 0). */
function rockScene(rocks: readonly (readonly [number, number, number, number, number])[]): { scene: Group; mesh: InstancedMesh } {
  const scene = new Group();
  const tiles = new Group();
  const mesh = new InstancedMesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial(), rocks.length);
  mesh.name = NEAR_ROCKS_NAME;
  const m = new Matrix4();
  rocks.forEach(([x, z, w, h, d], k) => {
    m.compose(new Vector3(x, h / 2, z), new Quaternion(), new Vector3(w, h, d));
    mesh.setMatrixAt(k, m);
  });
  mesh.instanceMatrix.needsUpdate = true;
  tiles.add(mesh);
  scene.add(tiles);
  scene.updateMatrixWorld(true);
  return { scene, mesh };
}

const flat: CameraGround = { heightAt: () => 0 };

describe('rock sight occluders', () => {
  it('stands each rock as a dome on its footprint, nothing outside it, and only round the camera', () => {
    const { scene } = rockScene([
      [10, 0, 4, 3, 2],
      [-20, 5, 2, 1, 2],
      [GRID_HALF_M + 30, 0, 2, 5, 2],
    ]);
    const sight = new RockSight();
    sight.refresh(scene, 0, 0, 0);
    expect(sight.size).toBe(2);
    // The middle is the box's top; the rim the bottom; outside, nothing.
    expect(sight.topAt(10, 0)).toBeCloseTo(3, 6);
    expect(sight.topAt(11, 0)).toBeCloseTo(3 * Math.sqrt(1 - 0.25), 6);
    expect(sight.topAt(10, 0.9)).toBeGreaterThan(0);
    expect(sight.topAt(12.1, 0)).toBe(Number.NEGATIVE_INFINITY);
    expect(sight.topAt(10, 1.1)).toBe(Number.NEGATIVE_INFINITY);
    expect(sight.topAt(-20, 5)).toBeCloseTo(1, 6);
    expect(sight.topAt(0, 0)).toBe(Number.NEGATIVE_INFINITY);
    // The far rock is past the grid round the camera: not read until the camera comes near it.
    expect(sight.topAt(GRID_HALF_M + 30, 0)).toBe(Number.NEGATIVE_INFINITY);
    sight.refresh(scene, GRID_HALF_M + 20, 0, 1);
    expect(sight.topAt(GRID_HALF_M + 30, 0)).toBeCloseTo(5, 6);
  });

  it('reads the rocks again when the mesh changes, and forgets a mesh taken out of the scene', () => {
    const { scene, mesh } = rockScene([[5, 0, 2, 2, 2]]);
    const sight = new RockSight();
    sight.refresh(scene, 0, 0, 0);
    expect(sight.topAt(5, 0)).toBeCloseTo(2, 6);
    mesh.setMatrixAt(0, new Matrix4().compose(new Vector3(-5, 2, 0), new Quaternion(), new Vector3(2, 4, 2)));
    mesh.instanceMatrix.needsUpdate = true;
    sight.refresh(scene, 0, 0, 0.1);
    expect(sight.topAt(5, 0)).toBe(Number.NEGATIVE_INFINITY);
    expect(sight.topAt(-5, 0)).toBeCloseTo(4, 6);
    (mesh.parent as Group).remove(mesh);
    sight.refresh(scene, 0, 0, 0.2);
    expect(sight.size).toBe(0);
    expect(sight.topAt(-5, 0)).toBe(Number.NEGATIVE_INFINITY);
  });

  it('keeps the rider in sight past a boulder between the eye and the rider, and the eye out of it', () => {
    setCameraOptions({ shake: 0 });
    // Riding +x on flat snow at 40 km/h through a line of 1.6 m boulders (rocks are drawn, not ridden: the
    // rider goes through them). Once the rider is past one, it stands between the eye and the rider. The line
    // is judged from the eye to 1.5 m short of the chest, so a rock the rider is still inside does not count.
    const ride = (withRocks: boolean): { blocked: number; inside: number; frames: number } => {
      const camera = new PerspectiveCamera(60, 16 / 9, 0.5, 5000);
      const chase = new ChaseCamera();
      const s = createRider(0, 0, 0, 0);
      s.vel.x = 40 / 3.6;
      s.crouch = 0.15;
      const rocks: [number, number, number, number, number][] = [];
      for (let x = 12; x < 80; x += 9) rocks.push([x, 0, 2.2, 1.6, 2.2]);
      const { scene } = rockScene(rocks);
      const sight = new RockSight();
      setSightOccluders(withRocks ? sight : null);
      chase.reset(s, flat);
      const dt = 1 / 60;
      let blocked = 0;
      let inside = 0;
      let frames = 0;
      for (let i = 0; i < 6 * 60; i++) {
        s.pos.x += s.vel.x * dt;
        if (withRocks) sight.refresh(scene, chase.eye.x, chase.eye.z, i * dt);
        chase.update(camera, s, flat, dt);
        // The test reads the rocks itself (a fresh grid round the rider), so it does not trust what it tests.
        const truth = new RockSight();
        truth.refresh(scene, s.pos.x, s.pos.z, 0);
        const eye = new Vector3(chase.eye.x, chase.eye.y, chase.eye.z);
        const chest = new Vector3(s.pos.x, s.pos.y + CAMERA.chest, s.pos.z);
        let clear = true;
        const upTo = 1 - 1.5 / eye.distanceTo(chest);
        for (let k = 1; k < 40; k++) {
          const p = eye.clone().lerp(chest, (upTo * k) / 40);
          if (p.y < truth.topAt(p.x, p.z)) clear = false;
        }
        if (!clear) blocked++;
        // The eye's hard floor is half a metre over the rocks as over the snow.
        const at = camera.position;
        if (at.y < truth.topAt(at.x, at.z) + CAMERA.floorHard - 1e-6) inside++;
        frames++;
      }
      return { blocked, inside, frames };
    };
    const blind = ride(false);
    const seeing = ride(true);
    // Without the rocks registered the camera looks through them now and then; with them, almost never (the
    // lift is sprung, so the very first frames of a rock rising into the line can graze it).
    expect(blind.blocked).toBeGreaterThan(20);
    expect(seeing.blocked / seeing.frames).toBeLessThan(0.02);
    expect(seeing.inside).toBe(0);
  });
});
