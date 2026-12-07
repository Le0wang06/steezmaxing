// The rider: simple meshes, posed procedurally every frame. Legs use two-bone
// IK from the bindings to the hips, so crouching bends the knees instead of
// stretching anything.

import {
  CanvasTexture,
  CapsuleGeometry,
  Color,
  ExtrudeGeometry,
  Group,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  SRGBColorSpace,
  Shape,
  SphereGeometry,
  Vector3,
  type Object3D,
} from 'three';
import { PHYS, type RiderState } from '../game/physics.ts';

const JACKET = new Color('#d9572c');
const PANTS = new Color('#1d2a3a');
const HELMET = new Color('#eef0f2');
const GLOVES = new Color('#262626');

const SHIN = 0.47;
const THIGH = 0.47;
const TORSO = 0.42;
const UPPER_ARM = 0.3;
const FOREARM = 0.29;
const BOARD_LENGTH = 1.56;
const BOARD_WIDTH = 0.28;

function boardTexture(): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 96;
  const g = c.getContext('2d');
  if (!g) throw new Error('2D canvas unavailable');
  const grad = g.createLinearGradient(0, 0, 512, 0);
  grad.addColorStop(0, '#1b1f24');
  grad.addColorStop(0.5, '#2a3038');
  grad.addColorStop(1, '#1b1f24');
  g.fillStyle = grad;
  g.fillRect(0, 0, 512, 96);
  g.fillStyle = '#e8e2d6';
  g.fillRect(0, 40, 512, 16);
  g.fillStyle = '#d9572c';
  g.fillRect(150, 0, 22, 96);
  g.fillRect(340, 0, 22, 96);
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

function boardGeometry(): ExtrudeGeometry {
  const L = BOARD_LENGTH / 2;
  const W = BOARD_WIDTH / 2;
  const r = 0.13;
  const s = new Shape();
  s.moveTo(-L + r, -W);
  s.lineTo(L - r, -W);
  s.quadraticCurveTo(L, -W, L, -W + r);
  s.lineTo(L, W - r);
  s.quadraticCurveTo(L, W, L - r, W);
  s.lineTo(-L + r, W);
  s.quadraticCurveTo(-L, W, -L, W - r);
  s.lineTo(-L, -W + r);
  s.quadraticCurveTo(-L, -W, -L + r, -W);
  const geo = new ExtrudeGeometry(s, { depth: 0.022, bevelEnabled: true, bevelSize: 0.006, bevelThickness: 0.006, bevelSegments: 2, curveSegments: 6 });
  // Shape is in XY; lay it flat in XZ with the top facing +Y.
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, 0.012, 0);
  // Planar UVs over the top for the graphic.
  const pos = geo.getAttribute('position');
  const uv = geo.getAttribute('uv');
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, (pos.getX(i) + L) / BOARD_LENGTH, (pos.getZ(i) + W) / BOARD_WIDTH);
  }
  uv.needsUpdate = true;
  return geo;
}

function limb(radius: number, length: number, material: MeshStandardMaterial): Mesh {
  const geo = new CapsuleGeometry(radius, length, 4, 10);
  const mesh = new Mesh(geo, material);
  mesh.castShadow = true;
  return mesh;
}

const Y_AXIS = new Vector3(0, 1, 0);
const tmpDir = new Vector3();

/** Positions a Y-aligned capsule so it spans from a to b. */
function span(mesh: Object3D, a: Vector3, b: Vector3): void {
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  tmpDir.copy(b).sub(a).normalize();
  mesh.quaternion.setFromUnitVectors(Y_AXIS, tmpDir);
}

/** Knee (or elbow) position for a two-bone chain from root to end, bending towards `bend`. */
function solveJoint(root: Vector3, end: Vector3, a: number, b: number, bend: Vector3, out: Vector3): Vector3 {
  const d = Math.min(root.distanceTo(end), a + b - 1e-3);
  const along = (a * a - b * b + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, a * a - along * along));
  const axis = tmpDir.copy(end).sub(root).normalize();
  const perp = bend.clone().sub(axis.clone().multiplyScalar(bend.dot(axis))).normalize();
  return out.copy(root).addScaledVector(axis, along).addScaledVector(perp, h);
}

export class RiderModel {
  readonly root = new Group();
  private readonly posed = new Group();
  private readonly legs: Array<{ shin: Mesh; thigh: Mesh; foot: Vector3; hipSide: number }>;
  private readonly arms: Array<{ upper: Mesh; fore: Mesh; hand: Mesh; side: number }>;
  private readonly torso: Mesh;
  private readonly head: Group;
  private readonly hips = new Vector3();
  private readonly tilt = new Quaternion();
  private readonly fwd = new Vector3();
  private readonly up = new Vector3();
  private readonly side = new Vector3();
  private readonly basis = new Matrix4();

  constructor() {
    const jacket = new MeshStandardMaterial({ color: JACKET, roughness: 0.7 });
    const pants = new MeshStandardMaterial({ color: PANTS, roughness: 0.8 });
    const gloves = new MeshStandardMaterial({ color: GLOVES, roughness: 0.6 });
    const helmet = new MeshStandardMaterial({ color: HELMET, roughness: 0.35 });
    const goggles = new MeshStandardMaterial({ color: new Color('#1a1208'), roughness: 0.15, metalness: 0.6, emissive: new Color('#c0601c'), emissiveIntensity: 0.25 });
    const boardTop = new MeshStandardMaterial({ map: boardTexture(), roughness: 0.4 });

    const board = new Mesh(boardGeometry(), boardTop);
    board.castShadow = true;
    this.posed.add(board);

    // Bindings and boots.
    const bootGeo = new CapsuleGeometry(0.065, 0.16, 4, 8);
    bootGeo.rotateX(Math.PI / 2);
    for (const x of [-0.27, 0.27]) {
      const boot = new Mesh(bootGeo, gloves);
      boot.position.set(x, 0.09, 0);
      boot.castShadow = true;
      this.posed.add(boot);
    }

    this.legs = [-1, 1].map((sideSign) => {
      const shin = limb(0.07, SHIN - 0.14, pants);
      const thigh = limb(0.085, THIGH - 0.17, pants);
      this.posed.add(shin, thigh);
      return { shin, thigh, foot: new Vector3(0.27 * sideSign, 0.13, 0), hipSide: sideSign };
    });

    this.torso = limb(0.16, TORSO - 0.2, jacket);
    this.posed.add(this.torso);

    this.arms = [-1, 1].map((side) => {
      const upper = limb(0.06, UPPER_ARM - 0.12, jacket);
      const fore = limb(0.055, FOREARM - 0.11, jacket);
      const hand = new Mesh(new SphereGeometry(0.055, 10, 8), gloves);
      hand.castShadow = true;
      this.posed.add(upper, fore, hand);
      return { upper, fore, hand, side };
    });

    this.head = new Group();
    const helm = new Mesh(new SphereGeometry(0.135, 20, 14), helmet);
    helm.castShadow = true;
    const lens = new Mesh(new CapsuleGeometry(0.05, 0.12, 4, 10), goggles);
    lens.rotation.x = Math.PI / 2;
    lens.rotation.z = Math.PI / 2;
    lens.position.set(0, 0.0, 0.11);
    this.head.add(helm, lens);
    this.posed.add(this.head);

    this.root.add(this.posed);
    this.root.name = 'rider';
  }

  /**
   * Poses the model from the physics state. Local frame: board nose along +x,
   * the rider's chest faces +z (the toe edge), up is +y.
   */
  update(s: RiderState, smoothedNormal: Vector3, dt: number): void {
    this.root.position.set(s.pos.x, s.pos.y, s.pos.z);

    // Orientation: the nose follows the heading and pitches with the slope along
    // it, but the body stays upright across the slope (the board edges in,
    // the rider does not tip over sideways on a traverse). Lean is added below.
    const ch = Math.cos(s.heading);
    const sh = Math.sin(s.heading);
    const n = smoothedNormal;
    const pitch = s.mode === 'air' ? 0 : -(n.x * ch + n.z * sh) / Math.max(0.2, n.y);
    this.fwd.set(ch, pitch, sh).normalize();
    this.up.set(0, 1, 0).addScaledVector(this.fwd, -this.fwd.y).normalize();
    this.side.crossVectors(this.fwd, this.up);
    this.basis.makeBasis(this.fwd, this.up, this.side);
    this.tilt.setFromRotationMatrix(this.basis);
    this.root.quaternion.slerp(this.tilt, Math.min(1, dt * (s.mode === 'air' ? 8 : 16)));

    const crouch = s.crouch;
    const hipHeight = 0.95 - 0.33 * crouch;
    // Show part of the physical bank angle: full bank reads as lying down at speed.
    const lean = s.mode === 'crashed' ? 0 : Math.max(-0.55, Math.min(0.55, s.lean * 0.5));
    // Hips shift over the toe or heel edge when leaning; chest pitches forward when crouched.
    this.hips.set(0, hipHeight, 0.04 + 0.12 * crouch);
    const knees = new Vector3(0.05, 0, 1);

    for (const leg of this.legs) {
      const hip = new Vector3(this.hips.x + 0.1 * leg.hipSide, this.hips.y, this.hips.z);
      const knee = solveJoint(leg.foot, hip, SHIN, THIGH, knees, new Vector3());
      span(leg.shin, leg.foot, knee);
      span(leg.thigh, knee, hip);
    }

    const forward = 0.12 + 0.4 * crouch;
    const chest = new Vector3(this.hips.x, this.hips.y + TORSO * Math.cos(forward), this.hips.z + TORSO * Math.sin(forward));
    span(this.torso, this.hips, chest);
    this.head.position.set(chest.x - 0.02, chest.y + 0.2, chest.z + 0.03);
    this.head.rotation.set(0, Math.PI / 2 - 0.45, 0);

    for (const arm of this.arms) {
      const shoulder = new Vector3(chest.x + 0.17 * arm.side, chest.y - 0.04, chest.z - 0.02);
      // Arms out over the nose and tail for balance, lower when tucked.
      const reach = 0.5 - 0.15 * crouch;
      const hand = new Vector3(shoulder.x + arm.side * reach, shoulder.y - 0.3 - 0.05 * crouch, shoulder.z + 0.12 + 0.18 * crouch);
      const elbow = solveJoint(shoulder, hand, UPPER_ARM, FOREARM, new Vector3(0, -0.3, -1), new Vector3());
      span(arm.upper, shoulder, elbow);
      span(arm.fore, elbow, hand);
      arm.hand.position.copy(hand);
    }

    // Bank into the turn around the board's long axis; tumble when crashed.
    this.posed.rotation.set(lean, 0, 0);
    if (s.mode === 'crashed') {
      // Slam down onto the heel side, slide, then get back up before the run resumes.
      const t = s.crashTime;
      const smooth = (a: number, b: number, x: number): number => {
        const k = Math.max(0, Math.min(1, (x - a) / (b - a)));
        return k * k * (3 - 2 * k);
      };
      const down = smooth(0, 0.22, t) * (1 - smooth(PHYS.crashDuration - 0.45, PHYS.crashDuration, t));
      const wobble = Math.sin(t * 9) * 0.06 * (1 - smooth(0.2, 1.0, t)) * down;
      this.posed.rotation.set(-1.3 * down + wobble, 0, 0.25 * down);
      this.posed.position.y = -0.12 * down;
    } else {
      this.posed.position.y = 0;
    }
  }
}
