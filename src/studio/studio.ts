// Dev-only studio: the rider posed from a synthetic physics state on a snowy
// slope, for close-up stills (tests/e2e/rider-stills.spec.ts). Not part of the
// production build; open /studio.html?pose=heelside&view=front in `npm run dev`.

import { Mesh, MeshStandardMaterial, PlaneGeometry, Vector3 } from 'three';
import { createRider, PHYS, type RiderState } from '../game/physics.ts';
import { RiderModel } from '../render/rider.ts';
import { loadRiderAsset } from '../render/riderAsset.ts';
import { SnowSpray } from '../render/riderEffects.ts';
import { SUN_DIR, World } from '../render/world.ts';

/** Slope of the studio hill (rad); the fall line runs towards +x. */
const SLOPE = 0.3;

type PoseKey = 'ride' | 'heelside' | 'toeside' | 'tuck' | 'charge' | 'grab' | 'method' | 'landing' | 'wipeout' | 'getup' | 'brake';

interface Shot {
  readonly label: string;
  /** Rider state for this pose (time in the pose is simulated by repeated updates). */
  readonly state: (s: RiderState) => void;
  /** Camera offset from the rider in the rider's heading frame: forward, up, right. */
  readonly cam: readonly [number, number, number];
  readonly timeToLand?: number;
  /** Height of the board above the snow (air shots). */
  readonly lift?: number;
  /** Turn rate of the travel line (rad/s, + to the right), so the rider banks as in a real carve. */
  readonly turn?: number;
}

const heightAt = (x: number): number => -Math.tan(SLOPE) * x;
const normal = new Vector3(Math.sin(SLOPE), Math.cos(SLOPE), 0);

function moving(s: RiderState, heading: number, speed: number): void {
  s.heading = heading;
  s.vel.x = Math.cos(heading) * speed;
  s.vel.z = Math.sin(heading) * speed;
  s.vel.y = -Math.tan(SLOPE) * s.vel.x;
}

const SHOTS: Record<PoseKey, Shot> = {
  ride: { label: 'Ride', state: (s) => moving(s, 0.35, 8), cam: [0.4, 0.7, 3.6] },
  heelside: {
    label: 'Heelside carve',
    state: (s) => {
      moving(s, -0.6, 13);
      s.edge = -0.95;
      s.carveG = -1.3;
      s.lean = Math.atan(-1.3);
    },
    cam: [1.6, 0.6, -3.2],
    turn: -1.1,
  },
  toeside: {
    label: 'Toeside carve',
    state: (s) => {
      moving(s, 0.6, 13);
      s.edge = 0.95;
      s.carveG = 1.3;
      s.lean = Math.atan(1.3);
    },
    cam: [1.4, 0.7, 3.4],
    turn: 1.1,
  },
  tuck: {
    label: 'Tuck',
    state: (s) => {
      moving(s, 0.05, 24);
      s.tuck = 1;
      s.crouch = 1;
    },
    cam: [2.4, 0.6, 2.6],
  },
  brake: {
    label: 'Brake',
    state: (s) => {
      moving(s, 0.2, 6);
      s.heading = 1.4;
      s.brake = 1;
      s.edge = -PHYS.brakeEdge;
      s.skid = 0.8;
    },
    cam: [-1.5, 0.7, -3.2],
  },
  charge: {
    label: 'Ollie charge',
    state: (s) => {
      moving(s, 0.2, 9);
      s.charge = 1;
      s.crouch = 0.8;
      s.windup = 0.7;
    },
    cam: [0.6, 0.6, 3.4],
  },
  grab: {
    label: 'Air: indy grab',
    state: (s) => {
      moving(s, 0.2, 12);
      s.mode = 'air';
      s.airTime = 0.5;
      s.grab = 'indy';
      s.grabTime = 0.6;
    },
    cam: [0.8, 0.5, 3.4],
    timeToLand: 1,
    lift: 1.2,
  },
  method: {
    label: 'Air: method',
    state: (s) => {
      moving(s, 0.2, 12);
      s.mode = 'air';
      s.airTime = 0.5;
      s.grab = 'method';
      s.grabTime = 0.6;
    },
    cam: [0.8, 0.4, 3.6],
    timeToLand: 1,
    lift: 1.2,
  },
  landing: {
    label: 'Landing',
    state: (s) => {
      moving(s, 0.2, 12);
      s.landImpact = 6;
      s.sinceLand = 0.05;
    },
    cam: [0.8, 0.6, 3.4],
  },
  wipeout: {
    label: 'Wipeout',
    state: (s) => {
      moving(s, 0.3, 4);
      s.mode = 'crashed';
      s.crashTime = 0.6;
    },
    cam: [0.6, 1.0, 3.6],
  },
  getup: {
    label: 'Get-up',
    state: (s) => {
      moving(s, 0.3, 0.3);
      s.mode = 'crashed';
      s.crashTime = PHYS.crashDuration - 0.25;
    },
    cam: [0.6, 0.8, 3.6],
  },
};

async function main(): Promise<void> {
  const params = new URLSearchParams(location.search);
  const key = (params.get('pose') ?? 'ride') as PoseKey;
  const shot = SHOTS[key] ?? SHOTS.ride;
  const view = params.get('view') ?? 'default';
  const canvas = document.getElementById('c') as HTMLCanvasElement;
  const label = document.getElementById('label');
  if (label) label.textContent = shot.label;
  const world = new World(canvas);
  world.resize(window.innerWidth, window.innerHeight);

  const snow = new Mesh(new PlaneGeometry(400, 400, 1, 1), new MeshStandardMaterial({ color: 0xffffff, emissive: 0x6b7a90, roughness: 0.85 }));
  snow.rotation.x = -Math.PI / 2;
  snow.rotation.order = 'YXZ';
  snow.rotation.set(-Math.PI / 2, 0, 0);
  snow.rotateOnWorldAxis(new Vector3(0, 0, 1), -SLOPE);
  snow.receiveShadow = true;
  world.scene.add(snow);

  const asset = await loadRiderAsset();
  const model = new RiderModel(asset, world.renderer, SUN_DIR);
  world.scene.add(model.root);
  const spray = new SnowSpray();
  world.scene.add(spray.points);

  const s = createRider(0, 0, 0, 0);
  shot.state(s);
  if (shot.turn) {
    // Start the turn earlier so it arrives at the shot's heading on the last frame.
    const back = -shot.turn * 1.5;
    const c = Math.cos(back);
    const sn = Math.sin(back);
    const vx = s.vel.x * c - s.vel.z * sn;
    s.vel.z = s.vel.x * sn + s.vel.z * c;
    s.vel.x = vx;
    s.heading += back;
  }
  s.normal = { x: normal.x, y: normal.y, z: normal.z };
  const lift = shot.lift ?? 0;
  s.pos.y = heightAt(0) + lift;
  const ground = { heightAt: (x: number) => heightAt(x) };
  // Let springs and blends settle: 1.5 s at 60 fps, the last frames with spray running.
  for (let i = 0; i < 90; i++) {
    if (shot.turn) {
      // Turn the travel line and the board together, keeping the rider in place.
      const d = shot.turn / 60;
      const c = Math.cos(d);
      const sn = Math.sin(d);
      const vx = s.vel.x * c - s.vel.z * sn;
      s.vel.z = s.vel.x * sn + s.vel.z * c;
      s.vel.x = vx;
      s.heading += d;
    }
    model.update(s, normal, 1 / 60, ground, shot.timeToLand ?? 3);
    spray.update(s, model.animator.boardQ, model.animator.boardPos, 1 / 60);
    // Keep the spray in place: the rider stands still in the studio, so move it back.
  }
  spray.setViewport(canvas.height, world.camera.fov);

  // Camera: in the rider's heading frame, looking at the chest.
  const h = s.heading;
  const fwd = new Vector3(Math.cos(h), 0, Math.sin(h));
  const right = new Vector3(-Math.sin(h), 0, Math.cos(h));
  let [cf, cu, cr] = shot.cam;
  if (view === 'front') [cf, cu, cr] = [0, 0.6, 3.4];
  if (view === 'back') [cf, cu, cr] = [0, 0.8, -3.4];
  if (view === 'nose') [cf, cu, cr] = [3.6, 0.6, 0.3];
  const target = new Vector3(s.pos.x, s.pos.y + (key === 'wipeout' ? 0.4 : 0.85), s.pos.z);
  world.camera.position.copy(target).addScaledVector(fwd, cf).addScaledVector(right, cr);
  world.camera.position.y += cu;
  world.camera.fov = 40;
  world.camera.updateProjectionMatrix();
  world.camera.lookAt(target);
  world.followWithShadow(target);
  world.render();
  (window as unknown as { __studio: { ready: boolean } }).__studio = { ready: true };
}

main().catch((err: unknown) => {
  document.body.textContent = err instanceof Error ? err.message : String(err);
  throw err;
});
