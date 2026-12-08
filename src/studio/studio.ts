// Dev-only studio: the rider posed from a synthetic physics state on a snowy
// slope, for close-up stills (tests/e2e/rider-stills.spec.ts). Not part of the
// production build; open /studio.html?pose=heelside&view=front in `npm run dev`,
// or /studio.html?discipline=ski&pose=carveRight for the skier.

import { BufferAttribute, Mesh, MeshStandardMaterial, PlaneGeometry, Vector3, type Material } from 'three';
import { parseDiscipline } from '../game/discipline.ts';
import { createRider, PHYS, SKI_PHYS, type RiderState } from '../game/physics.ts';
import { RiderModel } from '../render/rider.ts';
import { loadRiderAsset } from '../render/riderAsset.ts';
import { SnowSpray } from '../render/riderEffects.ts';
import { SUN_DIR, World } from '../render/world.ts';

/** Slope of the studio hill (rad); the fall line runs towards +x. */
const SLOPE = 0.3;

type PoseKey = 'ride' | 'heelside' | 'toeside' | 'tuck' | 'charge' | 'grab' | 'method' | 'landing' | 'wipeout' | 'getup' | 'brake';
type SkiKey =
  | 'neutral'
  | 'carveLeft'
  | 'carveRight'
  | 'tuck'
  | 'plough'
  | 'hockey'
  | 'plant'
  | 'charge'
  | 'pop'
  | 'air'
  | 'safety'
  | 'mute'
  | 'tail'
  | 'landing'
  | 'wipeout'
  | 'getup';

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
  /** Heading of the camera's frame, when it should not follow the gear (a hockey stop). */
  readonly camHeading?: number;
  /** Height of the camera's target above the rider position (m). */
  readonly target?: number;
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

function inAir(s: RiderState, airTime: number): void {
  moving(s, 0, 12);
  s.mode = 'air';
  s.airTime = airTime;
}

function grabbing(s: RiderState, grab: 'safety' | 'mute' | 'tail'): void {
  inAir(s, 0.5);
  s.grab = grab;
  s.grabTime = 0.6;
}

/** Skier shots: the camera mostly in front, where a skier faces. */
const SKI_SHOTS: Record<SkiKey, Shot> = {
  neutral: { label: 'Ski: neutral', state: (s) => moving(s, 0, 9), cam: [3.2, 0.5, 1.5] },
  carveRight: {
    label: 'Ski: carve right',
    state: (s) => {
      moving(s, 0.5, 14);
      s.edge = 0.9;
      s.carveG = 1.4;
    },
    cam: [2.8, 0.4, -2.4],
    turn: 1.1,
  },
  carveLeft: {
    label: 'Ski: carve left',
    state: (s) => {
      moving(s, -0.5, 14);
      s.edge = -0.9;
      s.carveG = -1.4;
    },
    cam: [2.8, 0.4, 2.4],
    turn: -1.1,
  },
  tuck: {
    label: 'Ski: tuck',
    state: (s) => {
      moving(s, 0, 24);
      s.tuck = 1;
      s.crouch = 1;
    },
    cam: [2.4, 0.4, 2.4],
  },
  plough: {
    label: 'Ski: snowplough',
    state: (s) => {
      moving(s, 0, 5);
      s.plough = 1;
    },
    cam: [3.2, 0.7, 1.0],
  },
  hockey: {
    label: 'Ski: hockey stop',
    state: (s) => {
      moving(s, 0, 8);
      s.heading = SKI_PHYS.brakeYaw;
      s.brake = 1;
      s.brakeSide = 1;
      s.edge = SKI_PHYS.brakeEdge;
      s.skid = 0.8;
    },
    cam: [3.2, 0.6, -1.2],
    camHeading: 0,
  },
  plant: {
    label: 'Ski: pole plant',
    state: (s) => {
      moving(s, -0.3, 12);
      s.edge = 0.5;
      s.carveG = 0.6;
      s.turnSide = 1;
      s.poleSide = 1;
      s.poleTime = SKI_PHYS.poleLead + 0.03;
      // Where the physics puts the tip: ahead of the feet, out on the inside of the turn.
      const h = -0.3;
      s.poleX = SKI_PHYS.poleAhead * Math.cos(h) - SKI_PHYS.poleOut * Math.sin(h);
      s.poleZ = SKI_PHYS.poleAhead * Math.sin(h) + SKI_PHYS.poleOut * Math.cos(h);
    },
    cam: [2.8, 0.5, 2.2],
  },
  charge: {
    label: 'Ski: pop charge',
    state: (s) => {
      moving(s, 0, 9);
      s.charge = 1;
      s.crouch = 0.8;
    },
    cam: [2.6, 0.5, 2.2],
  },
  pop: { label: 'Ski: pop', state: (s) => inAir(s, 0.04), cam: [2.6, 0.4, 2.2], timeToLand: 1, lift: 0.3 },
  air: { label: 'Ski: air', state: (s) => inAir(s, 0.6), cam: [2.4, 0.3, 2.6], timeToLand: 1, lift: 1.2 },
  safety: { label: 'Ski: safety grab', state: (s) => grabbing(s, 'safety'), cam: [2.4, 0.3, -2.6], timeToLand: 1, lift: 1.2 },
  mute: { label: 'Ski: mute grab', state: (s) => grabbing(s, 'mute'), cam: [2.6, 0.3, 2.4], timeToLand: 1, lift: 1.2 },
  tail: { label: 'Ski: tail grab', state: (s) => grabbing(s, 'tail'), cam: [1.2, 0.3, -3.2], timeToLand: 1, lift: 1.2 },
  landing: {
    label: 'Ski: landing',
    state: (s) => {
      moving(s, 0, 12);
      s.landImpact = 6;
      s.sinceLand = 0.05;
    },
    cam: [2.6, 0.5, 2.2],
  },
  wipeout: {
    label: 'Ski: wipeout',
    state: (s) => {
      moving(s, 0.3, 4);
      s.mode = 'crashed';
      s.crashTime = 0.6;
    },
    cam: [2.6, 1.0, 2.6],
    target: 0.4,
  },
  getup: {
    label: 'Ski: get-up',
    state: (s) => {
      moving(s, 0.3, 0.3);
      s.mode = 'crashed';
      s.crashTime = PHYS.crashDuration - 0.25;
    },
    cam: [2.6, 0.8, 2.4],
  },
};

async function main(): Promise<void> {
  const params = new URLSearchParams(location.search);
  const discipline = parseDiscipline(params.get('discipline')) ?? 'snowboard';
  const key = params.get('pose') ?? (discipline === 'ski' ? 'neutral' : 'ride');
  const shot = discipline === 'ski' ? (SKI_SHOTS[key as SkiKey] ?? SKI_SHOTS.neutral) : (SHOTS[key as PoseKey] ?? SHOTS.ride);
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
  const model = new RiderModel(asset, world.renderer, SUN_DIR, discipline);
  world.scene.add(model.root);
  const spray = new SnowSpray();
  world.scene.add(spray.points);
  // ?gear=1 shows the gear alone (turntables): the face and the clothes are hidden, and from a
  // merged soft-goods mesh only its boot and glove triangles (aKind 0, 3, 5) are kept.
  if (params.get('gear') === '1') showGearOnly(model);

  const s = createRider(0, 0, 0, 0, discipline);
  shot.state(s);
  // ?yaw=<degrees> turns the whole shot (rider, travel and camera) about the vertical, to
  // see the gear at every angle to the sun.
  const yaw = (Number(params.get('yaw') ?? 0) * Math.PI) / 180;
  if (yaw !== 0 && Number.isFinite(yaw)) {
    const c = Math.cos(yaw);
    const sn = Math.sin(yaw);
    const vx = s.vel.x * c - s.vel.z * sn;
    s.vel.z = s.vel.x * sn + s.vel.z * c;
    s.vel.x = vx;
    s.heading += yaw;
  }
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
    spray.update(s, model.contacts, 1 / 60);
    // Keep the spray in place: the rider stands still in the studio, so move it back.
  }
  spray.setViewport(canvas.height, world.camera.fov);

  // Camera: in the rider's heading frame, looking at the chest.
  const h = shot.camHeading ?? s.heading;
  const fwd = new Vector3(Math.cos(h), 0, Math.sin(h));
  const right = new Vector3(-Math.sin(h), 0, Math.cos(h));
  let [cf, cu, cr] = shot.cam;
  if (view === 'front') [cf, cu, cr] = [0, 0.6, 3.4];
  if (view === 'back') [cf, cu, cr] = [0, 0.8, -3.4];
  if (view === 'nose') [cf, cu, cr] = [3.6, 0.6, 0.3];
  // ?orbit=<degrees>&dist=<m>&ty=<m>&lift=<m>: a turntable camera circling the rider from its
  // right side (0) towards its nose (90), looking at `ty` above the rider position.
  const orbit = params.get('orbit');
  const targetY = Number(params.get('ty') ?? NaN);
  const target = new Vector3(s.pos.x, s.pos.y + (Number.isFinite(targetY) ? targetY : (shot.target ?? (key === 'wipeout' ? 0.4 : 0.85))), s.pos.z);
  // ?focus=head|hands|feet aims at those bones instead (close-ups).
  const focus = FOCUS[params.get('focus') ?? ''];
  if (focus) {
    model.root.updateMatrixWorld(true);
    target.set(0, 0, 0);
    for (const name of focus) {
      const bone = model.root.getObjectByName(name);
      if (!bone) throw new Error(`Rider has no bone ${name}`);
      target.add(new Vector3().setFromMatrixPosition(bone.matrixWorld).multiplyScalar(1 / focus.length));
    }
  }
  if (orbit !== null) {
    const a = (Number(orbit) * Math.PI) / 180;
    const dist = Number(params.get('dist') ?? 2.4);
    [cf, cu, cr] = [Math.sin(a) * dist, Number(params.get('lift') ?? 0.35), Math.cos(a) * dist];
  }
  world.camera.position.copy(target).addScaledVector(fwd, cf).addScaledVector(right, cr);
  world.camera.position.y += cu;
  world.camera.fov = Number(params.get('fov') ?? 40);
  world.camera.updateProjectionMatrix();
  world.camera.lookAt(target);
  world.followWithShadow(target);
  world.render();
  (window as unknown as { __studio: { ready: boolean } }).__studio = { ready: true };
}

/** Bones each close-up aims at (their average). */
const FOCUS: Readonly<Record<string, readonly string[]>> = {
  head: ['Head'],
  hands: ['hand_l', 'hand_r'],
  handL: ['hand_l'],
  feet: ['foot_l', 'foot_r'],
};

/** Hides the face and the clothes, keeping the gear (and any boot and glove shells). */
function showGearOnly(model: RiderModel): void {
  const keep = new Set([0, 3, 5]);
  model.root.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh) return;
    const name = (m.material as Material).name;
    if (name === 'rider-skin') m.visible = false;
    if (name !== 'rider-fabric') return;
    const kind = m.geometry.getAttribute('aKind');
    const index = m.geometry.getIndex();
    if (!kind || !index) return;
    const kept: number[] = [];
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i);
      if (keep.has(Math.round(kind.getX(a)))) kept.push(a, index.getX(i + 1), index.getX(i + 2));
    }
    if (kept.length === 0) m.visible = false;
    else m.geometry.setIndex(new BufferAttribute(Uint32Array.from(kept), 1));
  });
}

main().catch((err: unknown) => {
  document.body.textContent = err instanceof Error ? err.message : String(err);
  throw err;
});
