// Browser side of the flip-camera frame strip (agent 06). Runs the synthetic trick ride from
// tests/unit/flipRide.ts through the real ChaseCamera, then renders chosen frames with three.js from the
// camera's own pose: a gridded 20 degree slope, a valley and far peaks for the horizon, and a stand-in rider
// (board, legs, body, helmet, a red nose mark) turned by heading * airTilt about the pivot, as the
// character (05) will draw it. Returns one PNG data URL with the frames in a grid, each labelled.

import {
  AmbientLight,
  BoxGeometry,
  CanvasTexture,
  Color,
  ConeGeometry,
  DirectionalLight,
  Fog,
  Group,
  Mesh,
  MeshLambertMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Quaternion,
  RepeatWrapping,
  Scene,
  SphereGeometry,
  Vector3,
  WebGLRenderer,
} from 'three';
import { setCameraOptions } from '../../src/camera/camera.ts';
import { PHYS } from '../../src/physics/physics.ts';
import { rideTrick, SLOPE, type FlipFrame, type Trick } from '../unit/flipRide.ts';

function gridTexture(): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d') as CanvasRenderingContext2D;
  g.fillStyle = '#f3f6fa';
  g.fillRect(0, 0, 256, 256);
  g.strokeStyle = '#9fb0c4';
  g.lineWidth = 4;
  g.strokeRect(0, 0, 256, 256);
  g.strokeStyle = '#c9d4e0';
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(128, 0);
  g.lineTo(128, 256);
  g.moveTo(0, 128);
  g.lineTo(256, 128);
  g.stroke();
  const t = new CanvasTexture(c);
  t.wrapS = t.wrapT = RepeatWrapping;
  return t;
}

function buildScene(): { scene: Scene; rider: Group } {
  const scene = new Scene();
  scene.background = new Color('#8fbbe8');
  scene.fog = new Fog('#a9c9ea', 400, 9000);
  scene.add(new AmbientLight('#ffffff', 1.3));
  const sun = new DirectionalLight('#ffffff', 2.2);
  sun.position.set(-0.4, 1, 0.5);
  scene.add(sun);

  // The slope: 3 km of 10 m grid squares falling towards +x at 20 degrees.
  const tex = gridTexture();
  tex.repeat.set(300, 300);
  const slope = new Mesh(new PlaneGeometry(3000, 3000), new MeshLambertMaterial({ map: tex }));
  slope.rotation.x = -Math.PI / 2;
  const tilt = new Group();
  tilt.rotation.z = -SLOPE;
  tilt.add(slope);
  scene.add(tilt);
  // A valley floor beyond its end and far peaks: the horizon.
  const valleyY = -Math.tan(SLOPE) * 1400;
  const valley = new Mesh(new PlaneGeometry(40000, 40000), new MeshLambertMaterial({ color: '#dfe8f1' }));
  valley.rotation.x = -Math.PI / 2;
  valley.position.set(0, valleyY - 2, 0);
  scene.add(valley);
  const rock = new MeshLambertMaterial({ color: '#7d8ea3' });
  for (let k = 0; k < 9; k++) {
    const h = 900 + ((k * 457) % 700);
    const peak = new Mesh(new ConeGeometry(h * 0.9, h, 5), rock);
    peak.position.set(6000 + ((k * 911) % 1500), valleyY + h / 2, -5000 + k * 1250);
    scene.add(peak);
  }

  // The stand-in rider: everything is placed relative to the pivot, comHeight above the feet.
  const rider = new Group();
  const body = new Group();
  body.position.y = -PHYS.comHeight;
  const lime = new MeshLambertMaterial({ color: '#b6f23a' });
  const cobalt = new MeshLambertMaterial({ color: '#2346d8' });
  const black = new MeshLambertMaterial({ color: '#1b1e24' });
  const white = new MeshLambertMaterial({ color: '#f5f5f5' });
  const red = new MeshLambertMaterial({ color: '#ff3b30' });
  const add = (geo: BoxGeometry | SphereGeometry, mat: MeshLambertMaterial, x: number, y: number, z: number): void => {
    const m = new Mesh(geo, mat);
    m.position.set(x, y, z);
    body.add(m);
  };
  add(new BoxGeometry(1.55, 0.05, 0.3), lime, 0, 0.03, 0);
  add(new BoxGeometry(0.12, 0.06, 0.32), red, 0.72, 0.07, 0);
  add(new BoxGeometry(0.14, 0.8, 0.2), black, 0.2, 0.45, 0);
  add(new BoxGeometry(0.14, 0.8, 0.2), black, -0.2, 0.45, 0);
  add(new BoxGeometry(0.5, 0.62, 0.26), cobalt, 0, 1.15, 0);
  add(new BoxGeometry(0.9, 0.1, 0.1), cobalt, 0, 1.32, 0);
  add(new SphereGeometry(0.14, 16, 12), white, 0, 1.6, 0);
  rider.add(body);
  scene.add(rider);
  return { scene, rider };
}

const UP = new Vector3(0, 1, 0);

/**
 * Renders `count` frames of `trick` seen from the `view` camera, from just before the take-off to just after
 * the landing, `cols` to a row. Each tile is w x h CSS pixels.
 */
export function flipStrip(trick: Trick, view: 'chase' | 'first', count = 10, cols = 5, w = 480, h = 270): string {
  setCameraOptions({ view, shake: 0, reducedMotion: false });
  const frames = rideTrick(trick, 60);
  setCameraOptions({ view: 'chase' });
  const first = frames.findIndex((f) => f.mode === 'air');
  let last = frames.length - 1;
  for (let i = first; i < frames.length; i++) {
    if (frames[i]?.mode !== 'air') {
      last = i;
      break;
    }
  }
  const from = Math.max(0, first - 15);
  const to = Math.min(frames.length - 1, last + 30);
  const picks: FlipFrame[] = [];
  for (let k = 0; k < count; k++) picks.push(frames[Math.round(from + ((to - from) * k) / (count - 1))] as FlipFrame);

  const { scene, rider } = buildScene();
  const canvas = document.createElement('canvas');
  const renderer = new WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(w, h, false);
  const camera = new PerspectiveCamera(60, w / h, 0.5, 30000);
  const rows = Math.ceil(count / cols);
  const out = document.createElement('canvas');
  out.width = cols * w;
  out.height = rows * h;
  const g = out.getContext('2d') as CanvasRenderingContext2D;
  const yaw = new Quaternion();
  const turn = new Quaternion();
  const landT = frames[last]?.t ?? 0;
  const takeT = frames[first]?.t ?? 0;
  picks.forEach((f, k) => {
    yaw.setFromAxisAngle(UP, -f.rider.heading);
    rider.quaternion.multiplyQuaternions(yaw, f.rider.airTilt);
    rider.position.set(f.rider.pos.x, f.rider.pos.y + PHYS.comHeight, f.rider.pos.z);
    camera.position.fromArray(f.position);
    camera.quaternion.fromArray(f.quaternion);
    camera.fov = f.fov;
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
    const x = (k % cols) * w;
    const y = Math.floor(k / cols) * h;
    g.drawImage(canvas, x, y, w, h);
    // Label: time from take-off, how far over the rider is, and the camera's roll.
    turn.copy(f.rider.airTilt);
    const upY = new Vector3(0, 1, 0).applyQuaternion(turn).y;
    const t = f.t - takeT;
    const phase = f.mode === 'air' ? 'air' : f.t < takeT ? 'approach' : `landed +${(f.t - landT).toFixed(2)} s`;
    g.fillStyle = 'rgba(0, 0, 0, 0.55)';
    g.fillRect(x, y, w, 26);
    g.fillStyle = '#ffffff';
    g.font = '15px sans-serif';
    g.fillText(`${t >= 0 ? '+' : ''}${t.toFixed(2)} s  ${phase}  body up ${upY.toFixed(2)}  cam roll ${f.rollDeg.toFixed(2)} deg`, x + 8, y + 18);
    // A level guide through the pivot: the horizon must stay parallel to it.
    g.strokeStyle = 'rgba(255, 59, 48, 0.8)';
    g.lineWidth = 1;
    const py = y + ((1 - f.pivot.y) / 2) * h;
    g.beginPath();
    g.moveTo(x, py);
    g.lineTo(x + w, py);
    g.stroke();
  });
  renderer.dispose();
  return out.toDataURL('image/png');
}
