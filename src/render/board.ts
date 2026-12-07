// The snowboard and bindings, modelled in code. Board frame: x along the board
// (nose +x), y out of the topsheet, z towards the toe edge, base at y = 0.
//
// Shape: 156 cm long, 25 cm waist, 7.6 m sidecut over a 118 cm effective edge,
// rounded tip and tail with 5.5 cm of rise, 13 mm thick at the centre tapering
// to 6 mm at the ends. Bindings at +-26 cm, +15 / -6 degrees (duck), each a
// baseplate, heel cup, highback and two straps with ratchets.

import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  Group,
  LinearMipmapLinearFilter,
  Mesh,
  MeshPhysicalMaterial,
  SRGBColorSpace,
  TorusGeometry,
  Vector3,
  type Texture,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { PHYS } from '../game/physics.ts';
import { STANCE } from '../character/animator.ts';
import { PALETTE } from './riderLook.ts';

export const BOARD = {
  length: 1.56,
  waistHalf: 0.125,
  effectiveEdgeHalf: 0.59,
  rise: 0.055,
  thickCentre: 0.013,
  thickTip: 0.006,
  bevel: 0.002,
} as const;

/** Half-width of the board at x along it. */
export function boardHalfWidth(x: number): number {
  const R = PHYS.sidecutRadius;
  const e = BOARD.effectiveEdgeHalf;
  const ax = Math.min(Math.abs(x), e);
  const sidecut = BOARD.waistHalf + R - Math.sqrt(R * R - ax * ax);
  if (Math.abs(x) <= e) return sidecut;
  // Tip and tail: a rounded super-ellipse from the contact point to the end.
  const tipLen = BOARD.length / 2 - e;
  const t = Math.min(1, (Math.abs(x) - e) / tipLen);
  return sidecut * Math.pow(Math.max(0, 1 - Math.pow(t, 2.6)), 1 / 2.6);
}

/** Height of the base above the snow line at x (rise in the tip and tail). */
export function boardBaseY(x: number): number {
  const e = BOARD.effectiveEdgeHalf;
  const t = Math.max(0, (Math.abs(x) - e) / (BOARD.length / 2 - e));
  return BOARD.rise * t * t;
}

function boardThickness(x: number): number {
  const t = Math.min(1, Math.abs(x) / (BOARD.length / 2));
  return BOARD.thickCentre + (BOARD.thickTip - BOARD.thickCentre) * t * t;
}

/**
 * Board mesh with three groups: 0 topsheet, 1 base, 2 sidewalls and edges.
 * Rings of vertices along the length; each face set has its own vertices so
 * the edges stay crisp.
 */
export function buildBoardGeometry(segments = 120, across = 12): BufferGeometry {
  const L = BOARD.length / 2;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const groups: number[][] = [[], [], []];
  const xs: number[] = [];
  for (let i = 0; i <= segments; i++) {
    // Denser sampling near the rounded ends.
    const u = i / segments;
    const s = Math.sin((u - 0.5) * Math.PI);
    xs.push(L * 0.999 * s);
  }
  const addVertex = (x: number, y: number, z: number, u: number, v: number): number => {
    pos.push(x, y, z);
    uv.push(u, v);
    return pos.length / 3 - 1;
  };
  // Top and base surfaces.
  for (const [face, yOf] of [
    [0, (x: number) => boardBaseY(x) + boardThickness(x)],
    [1, (x: number) => boardBaseY(x)],
  ] as const) {
    const start = pos.length / 3;
    for (const x of xs) {
      const w = Math.max(1e-4, boardHalfWidth(x) - BOARD.bevel);
      for (let j = 0; j <= across; j++) {
        const z = -w + (2 * w * j) / across;
        addVertex(x, yOf(x), z, (x + L) / (2 * L), (z / (2 * boardHalfWidth(0.0)) + 0.5));
      }
    }
    const row = across + 1;
    for (let i = 0; i < segments; i++) {
      for (let j = 0; j < across; j++) {
        const a = start + i * row + j;
        const b = a + row;
        // Top faces +y, base faces -y.
        if (face === 0) groups[0]?.push(a, a + 1, b, a + 1, b + 1, b);
        else groups[1]?.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
  }
  // Sidewalls: a strip on each side from the base edge up to the top edge, bevelled.
  for (const side of [-1, 1]) {
    const start = pos.length / 3;
    for (const x of xs) {
      const w = boardHalfWidth(x);
      const yb = boardBaseY(x);
      const yt = yb + boardThickness(x);
      addVertex(x, yb, side * (w - BOARD.bevel), 0, 0);
      addVertex(x, yb + 0.0015, side * w, 0, 0.2);
      addVertex(x, yt - 0.001, side * w, 0, 0.8);
      addVertex(x, yt, side * (w - BOARD.bevel), 0, 1);
    }
    for (let i = 0; i < segments; i++) {
      for (let j = 0; j < 3; j++) {
        const a = start + i * 4 + j;
        const b = a + 4;
        if (side > 0) groups[2]?.push(a, b, a + 1, a + 1, b, b + 1);
        else groups[2]?.push(a, a + 1, b, a + 1, b + 1, b);
      }
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  let offset = 0;
  for (let g = 0; g < 3; g++) {
    const list = groups[g] ?? [];
    idx.push(...list);
    geo.addGroup(offset, list.length, g);
    offset += list.length;
  }
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** Topsheet: contour lines of a mountain over deep navy, a nod to riding real terrain. */
function topsheetTexture(): CanvasTexture {
  const w = 1024;
  const h = 256;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  if (!g) throw new Error('2D canvas unavailable');
  g.fillStyle = '#18243b';
  g.fillRect(0, 0, w, h);
  // Contour lines of a made-up summit, as a height field sampled on the board.
  const field = (x: number, y: number): number => {
    const a = Math.exp(-((x - 640) ** 2) / 60000 - ((y - 120) ** 2) / 9000);
    const b = 0.6 * Math.exp(-((x - 330) ** 2) / 40000 - ((y - 170) ** 2) / 12000);
    return a + b + 0.08 * Math.sin(x * 0.013 + y * 0.02);
  };
  const img = g.getImageData(0, 0, w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const f = field(x, y) * 14;
      const d = Math.abs(f - Math.round(f));
      const major = Math.round(f) % 5 === 0;
      const line = d < (major ? 0.09 : 0.05) ? (major ? 1 : 0.55) : 0;
      if (line > 0) {
        const k = (y * w + x) * 4;
        const accent = major ? [227, 169, 51] : [212, 86, 42];
        img.data[k] = (img.data[k] ?? 0) * (1 - line) + (accent[0] ?? 0) * line;
        img.data[k + 1] = (img.data[k + 1] ?? 0) * (1 - line) + (accent[1] ?? 0) * line;
        img.data[k + 2] = (img.data[k + 2] ?? 0) * (1 - line) + (accent[2] ?? 0) * line;
      }
    }
  }
  g.putImageData(img, 0, 0);
  // A pale stripe down the middle and the name near the tail.
  g.fillStyle = 'rgba(238, 234, 222, 0.92)';
  g.fillRect(0, h / 2 - 5, w, 10);
  g.font = '600 34px system-ui, sans-serif';
  g.fillStyle = '#eeeade';
  g.textBaseline = 'middle';
  g.fillText('steezmaxing', 120, h * 0.78);
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 8;
  tex.minFilter = LinearMipmapLinearFilter;
  return tex;
}

/** Base: black sintered base with an ember stripe, slightly glossy from wax. */
function baseTexture(): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 128;
  const g = c.getContext('2d');
  if (!g) throw new Error('2D canvas unavailable');
  g.fillStyle = '#121315';
  g.fillRect(0, 0, 512, 128);
  g.fillStyle = PALETTE.ember;
  g.beginPath();
  g.moveTo(170, 0);
  g.lineTo(230, 0);
  g.lineTo(330, 128);
  g.lineTo(270, 128);
  g.closePath();
  g.fill();
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

export interface BoardMaterials {
  readonly top: MeshPhysicalMaterial;
  readonly base: MeshPhysicalMaterial;
  readonly side: MeshPhysicalMaterial;
  readonly binding: MeshPhysicalMaterial;
}

export function createBoardMaterials(envMap: Texture | null): BoardMaterials {
  return {
    // A lacquered topsheet, but not a mirror: a broad, low clearcoat lobe.
    top: new MeshPhysicalMaterial({ map: topsheetTexture(), roughness: 0.5, clearcoat: 0.3, clearcoatRoughness: 0.16, envMap, envMapIntensity: 0.5 }),
    // Sintered P-tex is waxed, not lacquered: no clearcoat, a satin sheen. The old glossy coat
    // mirrored the bright snow horizon across the whole flat base whenever it tipped up into a grab.
    base: new MeshPhysicalMaterial({ map: baseTexture(), roughness: 0.52, metalness: 0.0, envMap, envMapIntensity: 0.6 }),
    side: new MeshPhysicalMaterial({ color: new Color('#b9bcc0'), roughness: 0.25, metalness: 0.85, envMap, envMapIntensity: 1 }),
    binding: new MeshPhysicalMaterial({ vertexColors: true, roughness: 0.45, clearcoat: 0.25, envMap, envMapIntensity: 0.7 }),
  };
}

function colored(geo: BufferGeometry, hex: string): BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const c = new Color(hex);
  const n = g.getAttribute('position').count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new BufferAttribute(col, 3));
  if (g.getAttribute('uv')) g.deleteAttribute('uv');
  return g;
}

/** A curved band: an arch of a rectangle cross-section swept along a half ellipse. */
function strapGeometry(halfSpan: number, height: number, width: number, thick: number, segments = 18): BufferGeometry {
  const pos: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= segments; i++) {
    const a = Math.PI * (i / segments);
    // Arch over the boot in the (x, y) plane of the binding frame (x across the foot).
    const cx = -Math.cos(a) * halfSpan;
    const cy = Math.sin(a) * height;
    const nx = -Math.cos(a) / halfSpan;
    const ny = Math.sin(a) / height;
    const nl = Math.hypot(nx, ny) || 1;
    for (const [o, z] of [
      [0, -width / 2],
      [thick, -width / 2],
      [thick, width / 2],
      [0, width / 2],
    ] as const) {
      pos.push(cx + (nx / nl) * o, cy + (ny / nl) * o, z);
    }
  }
  for (let i = 0; i < segments; i++) {
    for (let k = 0; k < 4; k++) {
      const a = i * 4 + k;
      const b = i * 4 + ((k + 1) % 4);
      idx.push(a, b, a + 4, b, b + 4, a + 4);
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** A rounded-rectangle plate of thickness t, length along z, width along x. */
function plateGeometry(width: number, length: number, t: number, radius: number): BufferGeometry {
  const pts: Array<[number, number]> = [];
  const hw = width / 2 - radius;
  const hl = length / 2 - radius;
  for (const [cx, cz, a0] of [
    [hw, hl, 0],
    [-hw, hl, Math.PI / 2],
    [-hw, -hl, Math.PI],
    [hw, -hl, (3 * Math.PI) / 2],
  ] as const) {
    for (let k = 0; k <= 5; k++) {
      const a = a0 + (k / 5) * (Math.PI / 2);
      pts.push([cx + Math.cos(a) * radius, cz + Math.sin(a) * radius]);
    }
  }
  const pos: number[] = [];
  const idx: number[] = [];
  const n = pts.length;
  for (const [y] of [[0], [t]] as const) for (const [x, z] of pts) pos.push(x, y, z);
  pos.push(0, 0, 0, 0, t, 0);
  const cb = 2 * n;
  const ct = 2 * n + 1;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    idx.push(cb, j, i, ct, n + i, n + j, i, j, n + i, j, n + j, n + i);
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  geo.setIndex(idx);
  return geo.toNonIndexed();
}

/**
 * One binding in its own frame: z along the foot (toes +z), x across it, y up
 * from the topsheet. The boot sole sits at y = baseplate thickness.
 */
function bindingGeometry(): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const base = plateGeometry(0.15, 0.3, 0.012, 0.035);
  base.computeVertexNormals();
  parts.push(colored(base, '#1b1c1f'));
  const disc = new CylinderGeometry(0.06, 0.06, 0.004, 24);
  disc.translate(0, 0.002, 0);
  parts.push(colored(disc, '#3a3d42'));
  // Heel cup: a half ring around the back of the heel.
  const cup = new TorusGeometry(0.078, 0.008, 6, 20, Math.PI);
  cup.rotateX(Math.PI / 2);
  cup.rotateY(Math.PI);
  cup.scale(1, 1, 0.8);
  cup.translate(0, 0.05, -0.085);
  parts.push(colored(cup, '#1b1c1f'));
  // Highback: a curved plate behind the calf, leaning forward 14 degrees.
  const hb = strapGeometry(0.068, 0.07, 0.24, 0.007, 16);
  hb.rotateX(-Math.PI / 2);
  hb.rotateZ(Math.PI);
  hb.translate(0, 0.14, -0.125);
  hb.rotateX(0.25);
  parts.push(colored(hb, '#26292e'));
  // Ankle strap over the instep, toe strap over the toes, mustard ratchets.
  const ankle = strapGeometry(0.088, 0.115, 0.052, 0.012);
  ankle.rotateX(-0.25);
  ankle.translate(0, 0.012, -0.015);
  parts.push(colored(ankle, '#202226'));
  const toe = strapGeometry(0.085, 0.07, 0.03, 0.01);
  toe.rotateX(0.35);
  toe.translate(0, 0.012, 0.11);
  parts.push(colored(toe, '#202226'));
  for (const [z, y] of [
    [-0.015, 0.085],
    [0.11, 0.05],
  ] as const) {
    const ratchet = new CylinderGeometry(0.012, 0.012, 0.035, 10);
    ratchet.rotateX(Math.PI / 2);
    ratchet.translate(0.085, y, z);
    parts.push(colored(ratchet, PALETTE.mustard));
  }
  const merged = mergeGeometries(parts.map((p) => (p.index ? p.toNonIndexed() : p)));
  if (!merged) throw new Error('Could not merge binding parts');
  merged.computeVertexNormals();
  return merged;
}

/** Board with both bindings, in the board frame. */
export function buildBoard(materials: BoardMaterials): Group {
  const group = new Group();
  group.name = 'board';
  const board = new Mesh(buildBoardGeometry(), [materials.top, materials.base, materials.side]);
  board.castShadow = true;
  board.receiveShadow = true;
  group.add(board);
  const bindings: BufferGeometry[] = [];
  for (const [x, angle] of [
    [STANCE.halfWidth, STANCE.leadAngle],
    [-STANCE.halfWidth, STANCE.rearAngle],
  ] as const) {
    const b = bindingGeometry();
    // Toes point to +z rotated towards the nose by the binding angle (about +y by -angle maps +z to +x side).
    b.rotateY(angle);
    b.translate(x, boardBaseY(x) + boardThickness(x), 0);
    bindings.push(b);
  }
  const merged = mergeGeometries(bindings);
  if (!merged) throw new Error('Could not merge bindings');
  const mesh = new Mesh(merged, materials.binding);
  mesh.castShadow = true;
  group.add(mesh);
  return group;
}

export const BINDING_SOLE = new Vector3(0, BOARD.thickCentre + 0.012, 0);
