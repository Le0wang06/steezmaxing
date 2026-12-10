// The conifer model: a spruce built of branch cards, and the branch texture they carry.
//
// Real spruce and fir read as dense, dark, ragged cones made of drooping branches whose tips turn up, with
// snow lodged on the top of each branch. A cone with a jagged rim cannot get that close up, so the near
// tree is a trunk, a dark inner crown (so the tree never looks hollow), and whorls of branches round the
// trunk, each branch a "tent" of two cards along a drooping spine, rolled either side of level so it reads
// from above and from the side. The cards carry one branch texture, drawn here on a canvas at load time:
// a spine, twigs either side swept towards the tip, and needles along every twig, with the alpha cut the
// shape out. Nothing is downloaded; the drawing is seeded, so every load draws the same branch.
//
// The far tree (from about 200 m) is a silhouette of five star-shaped tiers, the same outline and colours
// without a texture. Both are 1 unit tall and about 0.72 across at the base; instance matrices scale them
// by height and width (src/terrain/bake.ts treeInstances).
//
// Geometry and layout are plain functions (unit tested in Node); the texture needs a DOM canvas.

import { BufferAttribute, BufferGeometry, CanvasTexture, LinearMipmapLinearFilter, LinearFilter, SRGBColorSpace, type Texture } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32 } from '../core/rng.ts';
import { PALETTE } from './artStyle.ts';

type RGB = readonly [number, number, number];

/** Branch texture size in pixels (along the branch, across it). */
export const BRANCH_TEX = { width: 256, height: 128 } as const;
/** The texture's solid patch (u from here to 1): the trunk and the inner crown sample it, opaque white. */
export const SOLID_U = 0.93;

/**
 * The near spruce: whorls of branches from `crownBase` to the top, `whorls` of them, `branches` per whorl
 * at the base thinning to `branchesTop` at the top; crown radius at the base (unit width); how far the
 * branch drops (share of its length) and how far the tip turns back up; the tent's roll either side of
 * level (radians); the card's width as a share of the branch's length; and the inner crown's radius as a
 * share of the branches' reach.
 */
export const SPRUCE = {
  crownBase: 0.1,
  whorls: 17,
  branches: 8,
  branchesTop: 4,
  radius: 0.4,
  droop: 0.34,
  tipLift: 0.12,
  roll: 0.48,
  cardWidth: 0.4,
  core: 0.5,
} as const;

/** Crown radius (unit width) at height y (0 ground, 1 top): a spruce's cone, a little fuller low down. */
export function crownRadius(y: number): number {
  const t = Math.min(1, Math.max(0, (y - SPRUCE.crownBase) / (1 - SPRUCE.crownBase)));
  return SPRUCE.radius * Math.pow(1 - t, 0.92) + 0.012;
}

interface Card {
  readonly positions: number[];
  readonly normals: number[];
  readonly uvs: number[];
  /** Per vertex: share of the way out along the branch (0 at the trunk), and 1 for a branch, 0 for the solid parts. */
  readonly along: number[];
  readonly indices: number[];
}

function emptyCard(): Card {
  return { positions: [], normals: [], uvs: [], along: [], indices: [] };
}

function toGeometry(c: Card): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(c.positions), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(c.normals), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(c.uvs), 2));
  g.setAttribute('branchAt', new BufferAttribute(new Float32Array(c.along), 2));
  g.setIndex(c.indices);
  return g;
}

function normalize(v: [number, number, number]): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function cross(a: readonly number[], b: readonly number[]): [number, number, number] {
  return [(a[1] ?? 0) * (b[2] ?? 0) - (a[2] ?? 0) * (b[1] ?? 0), (a[2] ?? 0) * (b[0] ?? 0) - (a[0] ?? 0) * (b[2] ?? 0), (a[0] ?? 0) * (b[1] ?? 0) - (a[1] ?? 0) * (b[0] ?? 0)];
}

/**
 * One branch as a tent of two cards along a drooping spine. The spine leaves the trunk at height y0 in
 * direction `az`, rises a little, droops by SPRUCE.droop of its length and turns its tip back up. Each card
 * spans from the spine out to one side, rolled `roll` above level, so the pair reads as a ridge.
 */
export function branchCard(out: Card, y0: number, az: number, length: number, roll: number, segs = 3): void {
  const dx = Math.cos(az);
  const dz = Math.sin(az);
  // Sideways, level, perpendicular to the branch.
  const sx = -dz;
  const sz = dx;
  const spine: Array<[number, number, number]> = [];
  for (let k = 0; k <= segs; k++) {
    const t = k / segs;
    const r = 0.01 + length * t;
    // Drop grows along the branch, then the tip lifts back up.
    const drop = length * (SPRUCE.droop * t * t - SPRUCE.tipLift * Math.max(0, t - 0.7) * 3.3 * t) - length * 0.06 * t;
    spine.push([dx * r, y0 - drop, dz * r]);
  }
  const width = length * SPRUCE.cardWidth;
  for (const side of [-1, 1]) {
    const base = out.positions.length / 3;
    // The side edge: out sideways, and up by the roll (a tent), narrowing to the tip.
    const ex = sx * side * Math.cos(roll);
    const ey = -Math.sin(roll);
    const ez = sz * side * Math.cos(roll);
    for (let k = 0; k <= segs; k++) {
      const t = k / segs;
      const p = spine[k] ?? [0, y0, 0];
      const w = width * (0.35 + 0.65 * Math.sin(Math.PI * Math.min(1, t * 0.92 + 0.08)));
      const q: [number, number, number] = [p[0] + ex * w, p[1] + ey * w, p[2] + ez * w];
      const along: [number, number, number] = normalize([
        (spine[Math.min(segs, k + 1)]?.[0] ?? 0) - (spine[Math.max(0, k - 1)]?.[0] ?? 0),
        (spine[Math.min(segs, k + 1)]?.[1] ?? 0) - (spine[Math.max(0, k - 1)]?.[1] ?? 0),
        (spine[Math.min(segs, k + 1)]?.[2] ?? 0) - (spine[Math.max(0, k - 1)]?.[2] ?? 0),
      ]);
      // The card's face normal, turned to point up.
      let n = normalize(cross(along, [ex, ey, ez]));
      if (n[1] < 0) n = [-n[0], -n[1], -n[2]];
      // u runs along the branch (0 trunk .. the branch tip), v from the spine (0.5) to the side's edge.
      const u = t * (SOLID_U - 0.06) + 0.01;
      for (const [pt, v] of [
        [p, 0.5],
        [q, side > 0 ? 0.02 : 0.98],
      ] as const) {
        out.positions.push(pt[0], pt[1], pt[2]);
        out.normals.push(n[0], n[1], n[2]);
        out.uvs.push(u, v);
        out.along.push(t, 1);
      }
    }
    for (let k = 0; k < segs; k++) {
      const a = base + k * 2;
      out.indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
}

/** An open cone (or a cylinder) as solid geometry: the inner crown and the trunk. */
function solidCone(out: Card, rBottom: number, rTop: number, y0: number, y1: number, sides: number, seed: number): void {
  const rand = mulberry32(seed);
  const base = out.positions.length / 3;
  const jitter = Array.from({ length: sides }, () => 0.8 + rand() * 0.4);
  for (let s = 0; s <= sides; s++) {
    const a = (s / sides) * Math.PI * 2;
    const j = jitter[s % sides] ?? 1;
    const c = Math.cos(a);
    const sn = Math.sin(a);
    const slope = (rBottom - rTop) / Math.max(1e-6, y1 - y0);
    const n = normalize([c, slope, sn]);
    for (const [r, y] of [
      [rBottom * j, y0],
      [rTop * j, y1],
    ] as const) {
      out.positions.push(c * r, y, sn * r);
      out.normals.push(n[0], n[1], n[2]);
      out.uvs.push(0.97, 0.5);
      out.along.push(0, 0);
    }
  }
  for (let s = 0; s < sides; s++) {
    const a = base + s * 2;
    out.indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
}

/** Vertex colours: the branches take the texture's own green (white here), the trunk bark, the core deep needles. */
function colourise(g: BufferGeometry, colourAt: (along: number, isBranch: boolean, y: number) => RGB): BufferGeometry {
  const at = g.getAttribute('branchAt');
  const pos = g.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const c = colourAt(at.getX(i), at.getY(i) > 0.5, pos.getY(i));
    colors[i * 3] = c[0];
    colors[i * 3 + 1] = c[1];
    colors[i * 3 + 2] = c[2];
  }
  g.setAttribute('color', new BufferAttribute(colors, 3));
  return g;
}

/** Near spruce, 1 unit tall: trunk, inner crown and whorls of branch cards. Seeded, so every build is the same. */
export function spruceNearGeometry(seed = 0x5bc3): BufferGeometry {
  const rand = mulberry32(seed);
  const trunk = emptyCard();
  solidCone(trunk, 0.034, 0.012, 0, 0.98, 7, seed + 1);
  const core = emptyCard();
  // The inner crown: a dark, ragged cone inside the branches, so light never shows through the middle.
  const coreTiers = 4;
  for (let k = 0; k < coreTiers; k++) {
    const y0 = SPRUCE.crownBase + ((1 - SPRUCE.crownBase) * k) / coreTiers - 0.02;
    const y1 = Math.min(1, y0 + (1 - SPRUCE.crownBase) / coreTiers + 0.12);
    solidCone(core, crownRadius(y0) * SPRUCE.core * 1.15, crownRadius(y1) * SPRUCE.core * 0.4, y0, y1, 9, seed + 7 + k);
  }
  const cards = emptyCard();
  let phase = rand() * Math.PI * 2;
  for (let w = 0; w < SPRUCE.whorls; w++) {
    const t = w / (SPRUCE.whorls - 1);
    // Whorls closer together towards the top, as the tree's yearly growth shortens.
    const y = SPRUCE.crownBase + (1 - SPRUCE.crownBase) * (1 - Math.pow(1 - t, 1.25)) * 0.97;
    const n = Math.round(SPRUCE.branches + (SPRUCE.branchesTop - SPRUCE.branches) * t);
    phase += 2.39996; // the golden angle, so no two whorls line up
    for (let b = 0; b < n; b++) {
      const az = phase + (b / n) * Math.PI * 2 + (rand() - 0.5) * 0.5;
      const reach = crownRadius(y) * (0.85 + rand() * 0.3);
      const roll = SPRUCE.roll * (0.8 + rand() * 0.4);
      branchCard(cards, y + (rand() - 0.5) * 0.02, az, reach, roll, t > 0.75 ? 2 : 3);
    }
  }
  // A leader at the top: two short crossed cards standing up.
  branchCard(cards, 0.93, phase, 0.07, 1.25, 1);
  branchCard(cards, 0.93, phase + Math.PI / 2, 0.07, 1.25, 1);
  const parts = [
    colourise(toGeometry(trunk), () => PALETTE.bark),
    colourise(toGeometry(core), (_a, _b, y) => {
      const k = 0.7 + 0.3 * Math.min(1, Math.max(0, y));
      return [PALETTE.foliageDeep[0] * k * 1.2, PALETTE.foliageDeep[1] * k * 1.2, PALETTE.foliageDeep[2] * k * 1.2];
    }),
    colourise(toGeometry(cards), () => [1, 1, 1]),
  ];
  const merged = mergeGeometries(parts);
  if (!merged) throw new Error('Could not build the near spruce');
  return merged;
}

/**
 * Far spruce: five star-shaped tiers (points and notches round the rim, so the edge stays ragged at a
 * distance), dark green with snow on the upper faces of the lower tiers. No texture.
 */
export function spruceFarGeometry(): BufferGeometry {
  // Four tiers of five points, forty triangles: thousands of these draw at once, so every triangle counts.
  const tiers: Array<[number, number, number]> = [
    [0.36, 0.34, 0.09],
    [0.28, 0.32, 0.3],
    [0.19, 0.3, 0.5],
    [0.1, 0.3, 0.7],
  ];
  const card = emptyCard();
  const points = 5;
  tiers.forEach(([r, h, y], k) => {
    const base = card.positions.length / 3;
    const apex = base;
    card.positions.push(0, y + h, 0);
    card.normals.push(0, 1, 0);
    card.uvs.push(0.97, 0.5);
    card.along.push(0, 0);
    for (let s = 0; s <= points * 2; s++) {
      const a = (s / (points * 2)) * Math.PI * 2 + k * 0.7;
      const rr = s % 2 === 0 ? r : r * 0.72;
      const droop = s % 2 === 0 ? 0.05 : 0;
      const n = normalize([Math.cos(a), r / h, Math.sin(a)]);
      card.positions.push(Math.cos(a) * rr, y - droop, Math.sin(a) * rr);
      card.normals.push(n[0], n[1], n[2]);
      card.uvs.push(0.97, 0.5);
      // `along` carries the share of the rim (1) for the snow.
      card.along.push(1, 0);
    }
    for (let s = 0; s < points * 2; s++) card.indices.push(apex, base + 1 + s + 1, base + 1 + s);
  });
  const g = toGeometry(card);
  return colourise(g, (along, _b, y) => {
    const deep = PALETTE.foliageDeep;
    const tip = PALETTE.foliageTip;
    const k = 0.35 + 0.25 * along;
    const green: RGB = [deep[0] + (tip[0] - deep[0]) * k, deep[1] + (tip[1] - deep[1]) * k, deep[2] + (tip[2] - deep[2]) * k];
    // A dusting of snow on the rims of the lower tiers.
    const s = along * 0.12 * (1 - y);
    const snow = PALETTE.ledgeSnow;
    return [green[0] + (snow[0] - green[0]) * s, green[1] + (snow[1] - green[1]) * s, green[2] + (snow[2] - green[2]) * s];
  });
}

function srgbByte(linear: number): number {
  const c = Math.min(1, Math.max(0, linear));
  return Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055));
}

function rgbString(c: RGB, k: number): string {
  return `rgb(${srgbByte(c[0] * k)}, ${srgbByte(c[1] * k)}, ${srgbByte(c[2] * k)})`;
}

let branchTexture: Texture | null = null;

/**
 * The branch texture (drawn once, on first use): a spine across the middle from the trunk end (u 0) to
 * the tip, twigs either side swept towards the tip, needles along every twig, transparent between; and an
 * opaque white patch past SOLID_U for the solid parts. Null where there is no DOM canvas (Node tests).
 */
export function spruceBranchTexture(): Texture | null {
  if (branchTexture) return branchTexture;
  if (typeof document === 'undefined') return null;
  const { width: W, height: H } = BRANCH_TEX;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const rand = mulberry32(0x7ee5);
  ctx.clearRect(0, 0, W, H);
  ctx.lineCap = 'round';
  const tipX = W * (SOLID_U - 0.05);
  const deep = PALETTE.foliageDeep;
  const tip = PALETTE.foliageTip;
  // Half-width of the branch's outline at x: widest a third of the way out, pointed at the tip.
  const half = (x: number): number => {
    const t = x / tipX;
    return H * 0.47 * Math.pow(Math.sin(Math.PI * Math.min(1, Math.pow(t, 0.75))), 0.7) + 3;
  };
  const spineY = (x: number): number => H / 2 + Math.sin(x * 0.03) * 2;
  // Needles along a segment, both sides, swept forward, darker at the base of the twig.
  const needles = (x0: number, y0: number, x1: number, y1: number, len: number, light: number): void => {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const l = Math.hypot(dx, dy) || 1;
    const ux = dx / l;
    const uy = dy / l;
    const steps = Math.max(2, Math.floor(l / 1.6));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const px = x0 + dx * t;
      const py = y0 + dy * t;
      for (const side of [-1, 1]) {
        const ang = side * (0.9 + rand() * 0.35);
        const c = Math.cos(ang);
        const sn = Math.sin(ang);
        const nx = ux * c - uy * sn;
        const ny = ux * sn + uy * c;
        const nl = len * (0.7 + rand() * 0.5) * (1 - 0.35 * t);
        const k = light * (0.75 + rand() * 0.5) * (0.75 + 0.5 * t);
        ctx.strokeStyle = rgbString([deep[0] + (tip[0] - deep[0]) * k, deep[1] + (tip[1] - deep[1]) * k, deep[2] + (tip[2] - deep[2]) * k], 1.05 + 0.7 * k);
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + nx * nl, py + ny * nl);
        ctx.stroke();
      }
    }
  };
  // Twigs either side of the spine, swept towards the tip, shorter towards it.
  for (let x = 6; x < tipX - 6; x += 10 + rand() * 5) {
    for (const side of [-1, 1]) {
      const reach = half(x) * (0.75 + rand() * 0.3);
      const sweep = 0.55 + rand() * 0.3;
      const ex = x + reach * sweep;
      const ey = spineY(x) + side * reach;
      ctx.strokeStyle = rgbString(PALETTE.bark, 1.4);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x, spineY(x));
      ctx.quadraticCurveTo(x + reach * sweep * 0.3, spineY(x) + side * reach * 0.6, ex, ey);
      ctx.stroke();
      needles(x, spineY(x), ex, ey, 5, 0.45 + 0.55 * (x / tipX));
    }
  }
  // The spine itself, with needles of its own, and a tuft at the tip.
  ctx.strokeStyle = rgbString(PALETTE.bark, 1.2);
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(0, spineY(0));
  for (let x = 0; x <= tipX; x += 8) ctx.lineTo(x, spineY(x));
  ctx.stroke();
  needles(0, spineY(0), tipX + 4, spineY(tipX), 7, 0.8);
  // The solid patch the trunk and inner crown sample.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(Math.floor(W * SOLID_U), 0, W - Math.floor(W * SOLID_U), H);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.magFilter = LinearFilter;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  branchTexture = tex;
  return tex;
}

/** For tests: how many triangles a geometry draws. */
export function triangleCount(g: BufferGeometry): number {
  const idx = g.getIndex();
  return (idx ? idx.count : g.getAttribute('position').count) / 3;
}

export type { Card };
