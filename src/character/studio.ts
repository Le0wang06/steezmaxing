// Dev-only studio: the rider posed from a synthetic physics state on a snowy
// slope, for close-up stills (tests/e2e/rider-stills.spec.ts). Not part of the
// production build; open /studio.html?pose=heelside&view=front in `npm run dev`,
// or /studio.html?discipline=ski&pose=carveRight for the skier.
//
// Tricks (trickDriver.ts): /studio.html?trick=backflip&at=0.5 poses the rider
// half way round a backflip (at = share of the rotation done; t = seconds after
// the pop instead, past the air time for the landing), played from the pop at
// 60 frames a second so every spring and blend is where it would be in the
// game. &seq=8 lays eight moments of the whole trick, landing included, out
// on one sheet. &view=chase (the game's chase distance), side or close.
//
// Scripted motions (motionScripts.ts): /studio.html?motion=carve&seq=8 rides
// one of the smoothness checks' motions (carve, ollieGrab, spin360, backflip,
// flipGrab, crash) and lays its eight moments out on one sheet, from a chase
// camera 4.5 m behind the travel line; &t=<s> stops at one moment instead.
//
// &bench=300 renders a still 300 more times and puts the median ms per frame in
// window.__studio.benchMs, to compare the rider's draw cost between builds.

import { Mesh, MeshStandardMaterial, PlaneGeometry, Quaternion, Vector3, type Material } from 'three';
import { parseDiscipline } from '../core/discipline.ts';
import { createRider, PHYS, SKI_PHYS, type RiderState } from '../physics/physics.ts';
import { RiderModel } from './rider.ts';
import { loadRiderAsset } from './riderAsset.ts';
import { SnowSpray } from '../effects/riderEffects.ts';
import { SUN_DIR, World } from '../rendering/world.ts';
import { headingYaw, PIVOT } from './airTilt.ts';
import { slopeHeight, timeAtShare, TRICKS, trickState, trickTimeToLand, type TrickSpec } from './trickDriver.ts';
import { MOTION_NAMES, MOTION_SLOPE, MOTIONS, MotionPlayer, type MotionName } from './motionScripts.ts';

/** Slope of the studio hill (rad); the fall line runs towards +x. */
const SLOPE = 0.3;

type PoseKey = 'ride' | 'heelside' | 'toeside' | 'tuck' | 'charge' | 'grab' | 'method' | 'spin' | 'landing' | 'wipeout' | 'getup' | 'brake';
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
  spin: {
    label: 'Air: spinning',
    state: (s) => {
      moving(s, 0.2, 12);
      s.mode = 'air';
      s.airTime = 0.45;
      s.spinRate = 9.5;
      s.spin = 2.2;
    },
    cam: [0.8, 0.5, 3.4],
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
  const trick = params.get('trick');
  if (trick !== null) return trickMain(params, discipline, trick);
  const motion = params.get('motion');
  if (motion !== null) return motionMain(params, discipline, motion);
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
  // ?gear=1 shows the gear alone (turntables): the face and the clothes are hidden.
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
  (window as unknown as { __studio: { ready: boolean; benchMs: number | undefined } }).__studio = { ready: true, benchMs: bench(world, Number(params.get('bench') ?? 0)) };
}

/**
 * ?bench=<frames>: renders the still that many more times, waiting for the GPU after each (a 1-pixel
 * read), and returns the median milliseconds per frame, for comparing the rider's draw cost between
 * builds. 0 frames skips it.
 */
function bench(world: World, frames: number): number | undefined {
  if (!(frames > 0)) return undefined;
  const gl = world.renderer.getContext();
  const px = new Uint8Array(4);
  const times: number[] = [];
  for (let i = 0; i < frames; i++) {
    const t0 = performance.now();
    world.render();
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  return times[Math.floor(times.length / 2)];
}

/** Camera for a trick shot, from the rider's pivot as drawn. */
function trickCamera(world: World, view: string, pivot: Vector3, focus: Vector3, face: Vector3): void {
  const cam = world.camera;
  if (view === 'side') {
    cam.fov = 42;
    cam.position.set(pivot.x, pivot.y + 0.6, pivot.z + 7.5);
  } else if (view === 'close') {
    // In front of the chest as drawn (`face`, the way the chest faces), a little above and behind, so a tuck shows its knees and hands.
    cam.fov = 32;
    cam.position.copy(focus).addScaledVector(face, 2.6).add(new Vector3(-0.6, 0.5, 0));
    cam.position.y = Math.max(cam.position.y, slopeHeight(SLOPE, cam.position.x) + 0.3);
  } else {
    // The game's chase view: a boom about 5.3 m behind on the travel line, 0.26 rad up, 62 degrees.
    cam.fov = 62;
    const back = 5.3;
    const x = pivot.x - back * Math.cos(0.26);
    cam.position.set(x, Math.max(pivot.y + back * Math.sin(0.26), slopeHeight(SLOPE, x) + 1.2), pivot.z);
  }
  cam.updateProjectionMatrix();
  cam.lookAt(focus);
}

/**
 * A trick played from the pop at 60 frames a second, stopped at one moment
 * (?t= or ?at=), or eight moments laid out on one sheet (?seq=8).
 */
async function trickMain(params: URLSearchParams, discipline: 'snowboard' | 'ski', name: string): Promise<void> {
  const spec: TrickSpec = TRICKS[name] ?? (TRICKS['backflip'] as TrickSpec);
  const view = params.get('view') ?? 'chase';
  const focusName = params.get('focus');
  const canvas = document.getElementById('c') as HTMLCanvasElement;
  const label = document.getElementById('label');
  const seq = Number(params.get('seq') ?? 0);
  const tileW = seq > 0 ? 480 : window.innerWidth;
  const tileH = seq > 0 ? 480 : window.innerHeight;
  const world = new World(canvas);
  world.resize(tileW, tileH);

  const snow = new Mesh(new PlaneGeometry(600, 600, 1, 1), new MeshStandardMaterial({ color: 0xffffff, emissive: 0x6b7a90, roughness: 0.85 }));
  snow.rotation.set(-Math.PI / 2, 0, 0);
  snow.rotateOnWorldAxis(new Vector3(0, 0, 1), -SLOPE);
  snow.receiveShadow = true;
  world.scene.add(snow);

  const asset = await loadRiderAsset();
  const model = new RiderModel(asset, world.renderer, SUN_DIR, discipline);
  world.scene.add(model.root);
  const ground = { heightAt: (x: number) => slopeHeight(SLOPE, x) };
  const s = createRider(0, 0, 0, 0, discipline);
  s.normal = { x: normal.x, y: normal.y, z: normal.z };

  const fps = 60;
  const at = params.get('at');
  const single = at !== null ? timeAtShare(spec, Math.max(0, Math.min(1, Number(at)))) : Number(params.get('t') ?? spec.air / 2);
  const times =
    seq > 0
      ? Array.from({ length: seq }, (_, i) => (i === seq - 1 ? spec.air + 0.1 : spec.air * (0.06 + (0.88 * i) / Math.max(1, seq - 2))))
      : [single];

  // Ride into the lip for a second so the stance and springs settle, then play the air.
  trickState(spec, 0, SLOPE, s);
  s.mode = 'ground';
  for (let i = 0; i < fps; i++) model.update(s, normal, 1 / fps, ground, 3);

  const sheet = document.createElement('canvas');
  const cols = Math.min(4, Math.max(1, seq));
  const rows = Math.max(1, Math.ceil(Math.max(1, seq) / cols));
  sheet.width = tileW * cols;
  sheet.height = tileH * rows;
  const ctx = sheet.getContext('2d');
  if (!ctx) throw new Error('No 2D context for the sheet');
  const pivot = new Vector3();
  const focus = new Vector3();
  let t = 0;
  for (let k = 0; k < times.length; k++) {
    const until = times[k] ?? 0;
    while (t < until - 1e-9) {
      const dt = Math.min(1 / fps, until - t);
      t += dt;
      trickState(spec, t, SLOPE, s);
      model.update(s, normal, dt, ground, trickTimeToLand(spec, t));
    }
    // The pivot as drawn (the physics position plus the centre of mass), and what the camera aims at.
    pivot.set(s.pos.x, s.pos.y, s.pos.z).add(PIVOT);
    focus.copy(pivot);
    const bones = focusName ? FOCUS[focusName] : undefined;
    if (bones) {
      model.root.updateMatrixWorld(true);
      focus.set(0, 0, 0);
      for (const b of bones) {
        const bone = model.root.getObjectByName(b);
        if (bone) focus.add(new Vector3().setFromMatrixPosition(bone.matrixWorld).multiplyScalar(1 / bones.length));
      }
    }
    // The chest's facing as drawn: the toe side on a board, the tips on skis, turned by the heading and the tilt.
    const face = new Vector3(discipline === 'ski' ? 1 : 0, 0, discipline === 'ski' ? 0 : 1).applyQuaternion(headingYaw(s.heading, new Quaternion())).applyQuaternion(model.root.quaternion);
    trickCamera(world, view, pivot, focus, face);
    world.followWithShadow(pivot);
    world.render();
    if (seq > 0) {
      const x = (k % cols) * tileW;
      const y = Math.floor(k / cols) * tileH;
      ctx.drawImage(canvas, x, y, tileW, tileH);
      ctx.fillStyle = 'rgba(16, 32, 48, 0.8)';
      ctx.font = '600 17px system-ui, sans-serif';
      const turn = (r: number): string => `${Math.round((r * 180) / Math.PI)}`;
      const what = t < spec.air ? `t ${t.toFixed(2)} s  spin ${turn(s.spin)}  flip ${turn(s.flip)}  tight ${s.tight.toFixed(2)}` : `landed +${(t - spec.air).toFixed(2)} s`;
      ctx.fillText(what, x + 12, y + tileH - 14);
    }
  }
  if (seq > 0) {
    canvas.style.display = 'none';
    sheet.style.width = `${sheet.width}px`;
    sheet.style.height = `${sheet.height}px`;
    sheet.style.display = 'block';
    document.body.style.overflow = 'auto';
    document.body.appendChild(sheet);
  }
  const title = `${discipline === 'ski' ? 'Ski: ' : ''}${spec.label}`;
  if (seq > 0) {
    ctx.fillStyle = 'rgba(16, 32, 48, 0.85)';
    ctx.font = '700 22px system-ui, sans-serif';
    ctx.fillText(`${title}, ${view} view`, 12, 30);
  }
  if (label) label.textContent = seq > 0 ? '' : `${title} at ${single.toFixed(2)} s`;
  (window as unknown as { __studio: { ready: boolean; width: number; height: number } }).__studio = { ready: true, width: sheet.width, height: sheet.height };
}

/** A scripted motion (motionScripts.ts), ridden at 60 frames a second, as a sheet of its moments or one still. */
async function motionMain(params: URLSearchParams, discipline: 'snowboard' | 'ski', name: string): Promise<void> {
  const motion: MotionName = (MOTION_NAMES as readonly string[]).includes(name) ? (name as MotionName) : 'carve';
  const spec = MOTIONS[motion];
  const canvas = document.getElementById('c') as HTMLCanvasElement;
  const label = document.getElementById('label');
  const seq = Number(params.get('seq') ?? 0) > 0 ? spec.sheet.length : 0;
  const tileW = seq > 0 ? 480 : window.innerWidth;
  const tileH = seq > 0 ? 480 : window.innerHeight;
  const world = new World(canvas);
  world.resize(tileW, tileH);
  // The motions ride round x = -500 (motionScripts.ts) on the same 0.3 rad slope.
  const snow = new Mesh(new PlaneGeometry(2400, 2400, 1, 1), new MeshStandardMaterial({ color: 0xffffff, emissive: 0x6b7a90, roughness: 0.85 }));
  snow.rotation.set(-Math.PI / 2, 0, 0);
  snow.rotateOnWorldAxis(new Vector3(0, 0, 1), -MOTION_SLOPE);
  snow.receiveShadow = true;
  world.scene.add(snow);
  const asset = await loadRiderAsset();
  const model = new RiderModel(asset, world.renderer, SUN_DIR, discipline);
  world.scene.add(model.root);
  const player = new MotionPlayer(motion, discipline);
  const times = seq > 0 ? spec.sheet : [Number(params.get('t') ?? spec.sheet[Math.floor(spec.sheet.length / 2)] ?? 1)];

  const sheet = document.createElement('canvas');
  const cols = Math.min(4, Math.max(1, seq));
  const rows = Math.max(1, Math.ceil(Math.max(1, seq) / cols));
  sheet.width = tileW * cols;
  sheet.height = tileH * rows;
  const ctx = sheet.getContext('2d');
  if (!ctx) throw new Error('No 2D context for the sheet');
  const n = new Vector3();
  const pivot = new Vector3();
  const travel = new Vector3();
  const fps = 60;
  for (let k = 0; k < times.length; k++) {
    const until = times[k] ?? 0;
    while (player.t < until - 1e-9) {
      const st = player.advance(1 / fps);
      n.set(st.normal.x, st.normal.y, st.normal.z);
      model.update(st, n, 1 / fps, player.ground, player.timeToLand);
    }
    const st = player.state;
    pivot.set(st.pos.x, st.pos.y, st.pos.z).add(PIVOT);
    // The chase view: 4.5 m back along the travel line, 0.26 rad up, looking at the pivot.
    travel.set(st.vel.x, 0, st.vel.z);
    if (travel.lengthSq() < 0.25) travel.set(1, 0, 0);
    travel.normalize();
    const cam = world.camera;
    cam.fov = 62;
    const back = 4.5;
    cam.position.copy(pivot).addScaledVector(travel, -back * Math.cos(0.26));
    cam.position.y = Math.max(pivot.y + back * Math.sin(0.26), player.ground.heightAt(cam.position.x, cam.position.z) + 1.2);
    cam.updateProjectionMatrix();
    cam.lookAt(pivot);
    world.followWithShadow(pivot);
    world.render();
    if (seq > 0) {
      const x = (k % cols) * tileW;
      const y = Math.floor(k / cols) * tileH;
      ctx.drawImage(canvas, x, y, tileW, tileH);
      ctx.fillStyle = 'rgba(16, 32, 48, 0.8)';
      ctx.font = '600 17px system-ui, sans-serif';
      ctx.fillText(`t ${player.t.toFixed(2)} s  ${st.mode}${st.grab ? ` ${st.grab}` : ''}`, x + 12, y + tileH - 14);
    }
  }
  const title = `${discipline === 'ski' ? 'Ski: ' : ''}${spec.label}`;
  if (seq > 0) {
    canvas.style.display = 'none';
    sheet.style.width = `${sheet.width}px`;
    sheet.style.height = `${sheet.height}px`;
    sheet.style.display = 'block';
    document.body.style.overflow = 'auto';
    document.body.appendChild(sheet);
    ctx.fillStyle = 'rgba(16, 32, 48, 0.85)';
    ctx.font = '700 22px system-ui, sans-serif';
    ctx.fillText(`${title}, chase view`, 12, 30);
  }
  if (label) label.textContent = seq > 0 ? '' : `${title} at ${player.t.toFixed(2)} s`;
  (window as unknown as { __studio: { ready: boolean; width: number; height: number } }).__studio = { ready: true, width: sheet.width, height: sheet.height };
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
  model.root.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh) return;
    const name = (m.material as Material).name;
    if (name === 'rider-skin' || name === 'rider-fabric') m.visible = false;
  });
}

main().catch((err: unknown) => {
  document.body.textContent = err instanceof Error ? err.message : String(err);
  throw err;
});
