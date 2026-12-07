// The skier's hard gear in one skinned mesh and one draw call: two skis with
// their bindings, rigid on the foot bones, and two poles, rigid on the hand
// bones. The animator places the feet so each binding sits where its ski
// should be, and turns each hand so its pole points where it should.
//
// Everything is built in the bind pose around the boots and hands it rides
// on. Colour is vertex colour times a canvas atlas (the topsheet across most
// of it, a white strip for the plain parts); roughness and metalness come from
// a second canvas with the same layout, so plastic, rubber and aluminium
// share the one material.

import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  MeshPhysicalMaterial,
  SRGBColorSpace,
  Uint16BufferAttribute,
  Vector3,
  type Texture,
} from 'three';
import { gripFrame, POLE, SKI, type SkiBinding } from '../character/skiAnimator.ts';
import type { Rig } from '../character/rig.ts';
import { PALETTE } from './riderLook.ts';

/** Gear colours: a slate and ember topsheet to match the jacket, graphite bindings, aluminium poles. */
export const GEAR_PALETTE = {
  top: '#ffffff',
  sidewall: '#d9dce1',
  base: '#15171b',
  binding: '#2a2f36',
  bindingLight: '#5b636e',
  lever: PALETTE.mustard,
  grip: '#1b1d21',
  shaft: '#c4c9d0',
  basket: PALETTE.mustard,
} as const;

/** Atlas texture coordinates of the plain strip, by finish. */
const FINISH = {
  plastic: [0.5, 0.06],
  rubber: [0.82, 0.06],
  metal: [0.18, 0.06],
} as const;
type Finish = keyof typeof FINISH;

/** Topsheet: the part of the atlas the ski tops use (texture v from here to 1). */
const TOP_V0 = 0.25;

class GearMesh {
  readonly pos: number[] = [];
  readonly col: number[] = [];
  readonly uv: number[] = [];
  readonly si: number[] = [];
  readonly sw: number[] = [];
  readonly idx: number[] = [];
  private readonly c = new Color();

  vertex(p: Vector3, color: string, u: number, v: number, bone: number): number {
    this.c.set(color);
    this.pos.push(p.x, p.y, p.z);
    this.col.push(this.c.r, this.c.g, this.c.b);
    this.uv.push(u, v);
    this.si.push(bone, 0, 0, 0);
    this.sw.push(1, 0, 0, 0);
    return this.pos.length / 3 - 1;
  }

  quad(a: number, b: number, c: number, d: number): void {
    // a-b-c-d counter-clockwise seen from outside.
    this.idx.push(a, b, c, a, c, d);
  }

  /** A box from its centre, half sizes and axes (unit, right-handed). */
  box(centre: Vector3, half: Vector3, ax: Vector3, ay: Vector3, az: Vector3, color: string, finish: Finish, bone: number): void {
    const [u, v] = FINISH[finish];
    const corner = (sx: number, sy: number, sz: number): Vector3 =>
      centre.clone().addScaledVector(ax, sx * half.x).addScaledVector(ay, sy * half.y).addScaledVector(az, sz * half.z);
    // Each face: its normal axis and sign, then two in-plane axes.
    const faces: [number, number, number][][] = [
      [[1, -1, -1], [1, 1, -1], [1, 1, 1], [1, -1, 1]],
      [[-1, -1, 1], [-1, 1, 1], [-1, 1, -1], [-1, -1, -1]],
      [[-1, 1, -1], [-1, 1, 1], [1, 1, 1], [1, 1, -1]],
      [[-1, -1, 1], [-1, -1, -1], [1, -1, -1], [1, -1, 1]],
      [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]],
      [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]],
    ];
    for (const f of faces) {
      const ids = f.map(([x, y, z]) => this.vertex(corner(x, y, z), color, u, v, bone));
      this.quad(ids[0] as number, ids[1] as number, ids[2] as number, ids[3] as number);
    }
  }

  /** A tube along `axis` from `from`, radius per station, `sides` around; `around` is any unit vector across the axis. */
  tube(from: Vector3, axis: Vector3, around: Vector3, stations: readonly { at: number; r: number }[], sides: number, color: string, finish: Finish, bone: number, capEnds: boolean): void {
    const [u, v] = FINISH[finish];
    const a = around.clone().addScaledVector(axis, -around.dot(axis)).normalize();
    const b = new Vector3().crossVectors(axis, a);
    const rings: number[][] = [];
    for (const st of stations) {
      const centre = from.clone().addScaledVector(axis, st.at);
      const ring: number[] = [];
      for (let k = 0; k <= sides; k++) {
        const t = (k / sides) * Math.PI * 2;
        const p = centre.clone().addScaledVector(a, Math.cos(t) * st.r).addScaledVector(b, Math.sin(t) * st.r);
        ring.push(this.vertex(p, color, u, v, bone));
      }
      rings.push(ring);
    }
    for (let r = 0; r + 1 < rings.length; r++) {
      const r0 = rings[r] as number[];
      const r1 = rings[r + 1] as number[];
      for (let k = 0; k < sides; k++) this.quad(r0[k] as number, r0[k + 1] as number, r1[k + 1] as number, r1[k] as number);
    }
    if (!capEnds) return;
    for (const [ri, dir] of [
      [0, -1],
      [rings.length - 1, 1],
    ] as const) {
      const st = stations[ri] as { at: number; r: number };
      const centre = this.vertex(from.clone().addScaledVector(axis, st.at), color, u, v, bone);
      const ring = rings[ri] as number[];
      // Cap rings get their own vertices so their normals stay flat.
      const cap = ring.map((id) => this.vertex(new Vector3(this.pos[id * 3], this.pos[id * 3 + 1], this.pos[id * 3 + 2]), color, u, v, bone));
      for (let k = 0; k < sides; k++) {
        if (dir > 0) this.idx.push(centre, cap[k] as number, cap[k + 1] as number);
        else this.idx.push(centre, cap[k + 1] as number, cap[k] as number);
      }
    }
  }

  geometry(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(this.uv), 2));
    g.setAttribute('skinIndex', new Uint16BufferAttribute(new Uint16Array(this.si), 4));
    g.setAttribute('skinWeight', new BufferAttribute(new Float32Array(this.sw), 4));
    g.setIndex(this.idx);
    g.computeVertexNormals();
    return g;
  }
}

/** Half width of a ski at `u` metres from its centre towards the tip: sidecut between the contact points, rounded ends beyond. */
export function skiHalfWidth(u: number): number {
  const c = SKI.contactHalf;
  const R = SKI.sidecut;
  const atContact = SKI.waistHalf + (R - Math.sqrt(R * R - c * c));
  if (Math.abs(u) <= c) return SKI.waistHalf + (R - Math.sqrt(R * R - u * u));
  const end = SKI.length / 2 - c;
  const s = Math.min(1, (Math.abs(u) - c) / end);
  // The shovel flares a touch past the contact point before it rounds off; the tail is squarer.
  return u > 0 ? atContact * (1 + 0.1 * s) * Math.sqrt(Math.max(0, 1 - s ** 4)) : atContact * Math.sqrt(Math.max(0, 1 - s ** 6));
}

/** Height of the base above the snow at `u` (tip and tail rise). */
export function skiRise(u: number): number {
  const c = SKI.contactHalf;
  const end = SKI.length / 2 - c;
  if (Math.abs(u) <= c) return 0;
  const s = Math.min(1, (Math.abs(u) - c) / end);
  return (u > 0 ? SKI.tipRise : SKI.tailRise) * s * s;
}

function skiThickness(u: number): number {
  const t = Math.min(1, Math.abs(u) / (SKI.length / 2));
  return SKI.thickEnd + (SKI.thickWaist - SKI.thickEnd) * (1 - t * t);
}

/**
 * One ski and its binding around a boot sole (bind space): along +z, up +y,
 * its right edge towards -x.
 */
function addSki(m: GearMesh, sole: Vector3, bone: number): void {
  const along = new Vector3(0, 0, 1);
  const up = new Vector3(0, 1, 0);
  const right = new Vector3(-1, 0, 0);
  const centre = sole.clone().addScaledVector(up, -SKI.stack).addScaledVector(along, SKI.mount);
  const n = 72;
  const half = SKI.length / 2;
  const top: number[][] = [];
  const base: number[][] = [];
  const sideL: number[][] = [];
  const sideR: number[][] = [];
  const [pu, pv] = FINISH.plastic;
  for (let i = 0; i <= n; i++) {
    // Stations crowd towards the ends, where the outline and rise change fastest.
    const t = i / n;
    const u = -half + SKI.length * (0.5 - 0.5 * Math.cos(Math.PI * t));
    const w = Math.max(0.0015, skiHalfWidth(u));
    const y0 = skiRise(u);
    const y1 = y0 + skiThickness(u);
    const at = (across: number, y: number): Vector3 => centre.clone().addScaledVector(along, u).addScaledVector(right, across).addScaledVector(up, y);
    const tu = (u + half) / SKI.length;
    top.push([m.vertex(at(-w, y1), GEAR_PALETTE.top, tu, TOP_V0, bone), m.vertex(at(w, y1), GEAR_PALETTE.top, tu, 1, bone)]);
    base.push([m.vertex(at(-w, y0), GEAR_PALETTE.base, pu, pv, bone), m.vertex(at(w, y0), GEAR_PALETTE.base, pu, pv, bone)]);
    sideL.push([m.vertex(at(-w, y0), GEAR_PALETTE.sidewall, pu, pv, bone), m.vertex(at(-w, y1), GEAR_PALETTE.sidewall, pu, pv, bone)]);
    sideR.push([m.vertex(at(w, y0), GEAR_PALETTE.sidewall, pu, pv, bone), m.vertex(at(w, y1), GEAR_PALETTE.sidewall, pu, pv, bone)]);
  }
  for (let i = 0; i < n; i++) {
    const a = top[i] as number[];
    const b = top[i + 1] as number[];
    // Seen from above (+y): left (-right) to right, tail to tip.
    m.quad(a[1] as number, b[1] as number, b[0] as number, a[0] as number);
    const c = base[i] as number[];
    const d = base[i + 1] as number[];
    m.quad(c[0] as number, d[0] as number, d[1] as number, c[1] as number);
    const e = sideL[i] as number[];
    const f = sideL[i + 1] as number[];
    m.quad(e[0] as number, e[1] as number, f[1] as number, f[0] as number);
    const g = sideR[i] as number[];
    const h = sideR[i + 1] as number[];
    m.quad(g[0] as number, h[0] as number, h[1] as number, g[1] as number);
  }

  // Binding: a plate under the boot, a toe piece and a heel piece with a lever.
  const skiTop = SKI.thickWaist;
  const plateTop = SKI.stack - 0.002;
  const toe = 0.16;
  const heel = -0.16;
  const at = (z: number, y: number): Vector3 => centre.clone().addScaledVector(along, z - SKI.mount).addScaledVector(up, y);
  const box = (z0: number, z1: number, y0: number, y1: number, hx: number, color: string, finish: Finish): void =>
    m.box(at((z0 + z1) / 2, (y0 + y1) / 2), new Vector3(hx, (y1 - y0) / 2, (z1 - z0) / 2), new Vector3(1, 0, 0), up, along, color, finish, bone);
  box(heel - 0.09, toe + 0.07, skiTop, plateTop, 0.034, GEAR_PALETTE.bindingLight, 'plastic');
  box(toe - 0.02, toe + 0.065, plateTop, SKI.stack + 0.04, 0.038, GEAR_PALETTE.binding, 'plastic');
  box(toe + 0.02, toe + 0.07, SKI.stack + 0.012, SKI.stack + 0.03, 0.03, GEAR_PALETTE.lever, 'plastic');
  box(heel - 0.085, heel + 0.015, plateTop, SKI.stack + 0.05, 0.04, GEAR_PALETTE.binding, 'plastic');
  box(heel - 0.12, heel - 0.08, SKI.stack + 0.02, SKI.stack + 0.045, 0.026, GEAR_PALETTE.lever, 'plastic');
}

/** One pole along its grip frame (bind space). */
function addPole(m: GearMesh, grip: Vector3, shaft: Vector3, finger: Vector3, bone: number): void {
  const top = POLE.length - POLE.gripToTip;
  const from = grip.clone().addScaledVector(shaft, -top);
  const tipAt = POLE.length;
  m.tube(
    from,
    shaft,
    finger,
    [
      { at: 0, r: 0.012 },
      { at: 0.01, r: 0.017 },
      { at: top + 0.075, r: 0.016 },
      { at: top + 0.09, r: 0.011 },
    ],
    10,
    GEAR_PALETTE.grip,
    'rubber',
    bone,
    true,
  );
  m.tube(
    from,
    shaft,
    finger,
    [
      { at: top + 0.085, r: 0.0095 },
      { at: tipAt - 0.11, r: 0.0068 },
      { at: tipAt - 0.03, r: 0.006 },
    ],
    8,
    GEAR_PALETTE.shaft,
    'metal',
    bone,
    false,
  );
  // Basket, then the steel tip.
  m.tube(
    from,
    shaft,
    finger,
    [
      { at: tipAt - 0.1, r: 0.008 },
      { at: tipAt - 0.095, r: 0.045 },
      { at: tipAt - 0.088, r: 0.045 },
      { at: tipAt - 0.08, r: 0.008 },
    ],
    14,
    GEAR_PALETTE.basket,
    'plastic',
    bone,
    false,
  );
  m.tube(
    from,
    shaft,
    finger,
    [
      { at: tipAt - 0.03, r: 0.0055 },
      { at: tipAt, r: 0.0008 },
    ],
    8,
    GEAR_PALETTE.shaft,
    'metal',
    bone,
    false,
  );
}

/** Skis, bindings and poles, skinned rigidly to the foot and hand bones of `rig`. */
export function buildSkiGear(rig: Rig, soles: { left: SkiBinding; right: SkiBinding }): BufferGeometry {
  const m = new GearMesh();
  addSki(m, soles.left.soleBind, rig.index('foot_l'));
  addSki(m, soles.right.soleBind, rig.index('foot_r'));
  for (const s of ['l', 'r'] as const) {
    const g = gripFrame(rig, s);
    addPole(m, g.grip, g.shaft, g.finger, rig.index(`hand_${s}`));
  }
  return m.geometry();
}

function canvas(w: number, h: number): { el: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const el = document.createElement('canvas');
  el.width = w;
  el.height = h;
  const ctx = el.getContext('2d');
  if (!ctx) throw new Error('No 2D canvas context for the ski atlas');
  return { el, ctx };
}

/** Colour atlas: the topsheet over the top three quarters, white below. Canvas y runs down; texture v up. */
function drawTopsheet(w: number, h: number): HTMLCanvasElement {
  const { el, ctx } = canvas(w, h);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  const th = Math.round(h * (1 - TOP_V0));
  // Base: deep slate running into night blue towards the tip.
  const grad = ctx.createLinearGradient(0, 0, w, 0);
  grad.addColorStop(0, '#1c2129');
  grad.addColorStop(0.55, PALETTE.slate);
  grad.addColorStop(1, '#141c2c');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, th);
  // Contour lines, like a map of the mountain, faint.
  ctx.lineWidth = 1.4;
  for (let k = 0; k < 9; k++) {
    ctx.strokeStyle = `rgba(227, 169, 51, ${0.1 + 0.025 * (k % 3)})`;
    ctx.beginPath();
    for (let x = 0; x <= w; x += 8) {
      const y = th * (0.12 + k * 0.1) + Math.sin(x * 0.011 + k * 1.7) * 9 + Math.sin(x * 0.027 + k) * 4;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  // Ember shovel with a chevron cut into it, and a thin ember tail cap.
  const tipX = w * 0.86;
  ctx.fillStyle = PALETTE.ember;
  ctx.beginPath();
  ctx.moveTo(tipX, 0);
  ctx.lineTo(w, 0);
  ctx.lineTo(w, th);
  ctx.lineTo(tipX, th);
  ctx.lineTo(tipX + w * 0.035, th / 2);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = PALETTE.slate;
  ctx.beginPath();
  ctx.moveTo(tipX + w * 0.05, th * 0.18);
  ctx.lineTo(tipX + w * 0.085, th / 2);
  ctx.lineTo(tipX + w * 0.05, th * 0.82);
  ctx.lineTo(tipX + w * 0.062, th * 0.82);
  ctx.lineTo(tipX + w * 0.097, th / 2);
  ctx.lineTo(tipX + w * 0.062, th * 0.18);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = PALETTE.ember;
  ctx.fillRect(0, 0, w * 0.025, th);
  // Mustard pinstripes along both edges.
  ctx.fillStyle = PALETTE.mustard;
  ctx.fillRect(w * 0.025, th * 0.07, tipX - w * 0.025, th * 0.03);
  ctx.fillRect(w * 0.025, th * 0.9, tipX - w * 0.025, th * 0.03);
  // Wordmark ahead of the binding, reading from tail to tip.
  ctx.fillStyle = 'rgba(244, 241, 234, 0.92)';
  ctx.font = `600 ${Math.round(th * 0.34)}px system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.fillText('steezmaxing', w * 0.6, th / 2);
  ctx.font = `500 ${Math.round(th * 0.18)}px system-ui, sans-serif`;
  ctx.fillStyle = 'rgba(244, 241, 234, 0.6)';
  ctx.fillText('170 / R15', w * 0.07, th / 2);
  return el;
}

/** Roughness (green) and metalness (blue), same layout as the colour atlas. */
function drawFinish(w: number, h: number): HTMLCanvasElement {
  const { el, ctx } = canvas(w, h);
  const th = Math.round(h * (1 - TOP_V0));
  // Topsheet: glossy lacquer.
  ctx.fillStyle = 'rgb(0, 60, 0)';
  ctx.fillRect(0, 0, w, th);
  // Plain strip: metal on the left third, plastic in the middle, rubber on the right.
  ctx.fillStyle = 'rgb(0, 80, 255)';
  ctx.fillRect(0, th, w / 3, h - th);
  ctx.fillStyle = 'rgb(0, 110, 0)';
  ctx.fillRect(w / 3, th, w / 3, h - th);
  ctx.fillStyle = 'rgb(0, 225, 0)';
  ctx.fillRect((2 * w) / 3, th, w / 3, h - th);
  return el;
}

/** The gear material. Needs a DOM (canvas). */
export function createSkiGearMaterial(envMap: Texture | null): MeshPhysicalMaterial {
  const map = new CanvasTexture(drawTopsheet(1024, 128));
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 8;
  const finish = new CanvasTexture(drawFinish(64, 16));
  const mat = new MeshPhysicalMaterial({
    vertexColors: true,
    map,
    roughnessMap: finish,
    metalnessMap: finish,
    roughness: 1,
    metalness: 1,
    clearcoat: 0.5,
    clearcoatRoughness: 0.2,
    envMap,
    envMapIntensity: 0.9,
  });
  mat.name = 'rider-ski-gear';
  return mat;
}
