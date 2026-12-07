// The rider's outfit, as shell specs over the base body (bind pose, T-pose:
// metres, y up, facing +z, left hand towards +x). Landmarks measured on the
// Quaternius male base: crotch 0.78 m, wrists at |x| 0.70, chin 1.58, nose tip
// 1.65, eyes 1.68 to 1.72, crown 1.81, ankle 0.09.
//
// See docs/CHARACTER.md for the look these numbers produce.

import type { GarmentSpec, Vec3 } from './outfit.ts';

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export const LANDMARKS = {
  crotch: 0.78,
  wristX: 0.7,
  chin: 1.58,
  noseTip: 1.65,
  ankle: 0.09,
  /** Jacket hem, above the crotch so it does not split into two tubes. */
  jacketHem: 0.86,
  /** Jacket cuff, where the glove gauntlet takes over. */
  cuffX: 0.655,
  /** Pants waist, tucked under the jacket. */
  waist: 0.99,
  /** Pants hem, flared over the boot shaft. */
  pantsHem: 0.15,
  /** Boot collar. */
  bootTop: 0.25,
  /** Collar top and gaiter range. */
  collarTop: 1.545,
  gaiterBottom: 1.47,
  gaiterTop: 1.646,
  goggleBottom: 1.655,
  goggleTop: 1.75,
  /** Ski boot cuff top (under the pants) and the pants hem that covers it. */
  skiBootTop: 0.34,
  skiPantsHem: 0.12,
} as const;

const L = LANDMARKS;

/** Lowest point of the helmet shell: low at the back and over the ears, high over the brow. */
export function helmetEdge(p: Vec3): number {
  return 1.668 + 0.6 * p.z;
}

const isHead = (p: Vec3): boolean => p.y > 1.45 && Math.abs(p.x) < 0.14;

export const JACKET: GarmentSpec = {
  name: 'jacket',
  include: (p, w) => p.y > L.jacketHem && Math.abs(p.x) < L.cuffX && p.y < L.collarTop && w.hand < 0.5 && w.head < 0.5,
  offset: (p) => {
    const arm = smoothstep(0.22, 0.36, Math.abs(p.x));
    // Roomier body, a little room in the sleeves, a stand-up collar and a flared hem.
    // Thin over the shoulder caps, so the jacket drapes instead of padding them out.
    let d = lerp(0.034, 0.02, arm);
    d -= 0.016 * smoothstep(0.1, 0.2, Math.abs(p.x)) * smoothstep(1.34, 1.42, p.y) * (1 - smoothstep(0.36, 0.44, Math.abs(p.x)));
    d += 0.012 * (1 - smoothstep(L.jacketHem, L.jacketHem + 0.12, p.y)) * (1 - arm);
    d += 0.022 * smoothstep(1.47, 1.53, p.y) * (1 - smoothstep(0.08, 0.16, Math.abs(p.x)));
    d += 0.006 * smoothstep(0.5, 0.64, Math.abs(p.x));
    return d;
  },
  smooth: 14,
  weightSmooth: 3,
  hem: 0.016,
};

export const PANTS: GarmentSpec = {
  name: 'pants',
  include: (p, w) => p.y > L.pantsHem && p.y < L.waist && w.torso < 0.6 && w.foot < 0.7,
  offset: (p) => {
    // Relaxed fit through the thigh and knee, flared over the boot.
    let d = 0.036;
    d += 0.008 * smoothstep(0.38, 0.5, p.y) * (1 - smoothstep(0.5, 0.62, p.y));
    d += 0.022 * (1 - smoothstep(L.pantsHem, L.bootTop + 0.08, p.y));
    d -= 0.014 * smoothstep(0.86, 0.96, p.y);
    return d;
  },
  smooth: 12,
  weightSmooth: 3,
  hem: 0.02,
};

export const BOOTS: GarmentSpec = {
  name: 'boots',
  include: (p, w) => p.y < L.bootTop && (w.foot + w.calf > 0.5 || p.y < 0.2),
  offset: (p) => 0.03 + 0.006 * smoothstep(0.1, 0.22, p.y),
  smooth: 26,
  weightSmooth: 2,
  hem: 0.018,
  shape(pos) {
    // Flat, slightly wider sole under the whole foot.
    for (let i = 0; i < pos.length; i += 3) {
      const y = pos[i + 1] ?? 0;
      if (y < 0.012) pos[i + 1] = -0.03;
      else if (y < 0.03) pos[i + 1] = lerp(-0.03, y, smoothstep(0.012, 0.03, y));
    }
  },
};

/** Ski boot shell offset above the skin: a stiff plastic shell, wider at the cuff. */
function skiBootOffset(y: number): number {
  return 0.036 + 0.012 * smoothstep(0.1, 0.26, y);
}

/**
 * Ski boots: a taller, stiffer shell than the snowboard boot, its cuff hidden
 * under the pants, with a flat sole that reaches out at the toe and heel into
 * the welts the binding clamps.
 */
export const SKI_BOOTS: GarmentSpec = {
  name: 'skiBoots',
  include: (p, w) => p.y < L.skiBootTop && (w.foot + w.calf > 0.5 || p.y < 0.2),
  offset: (p) => skiBootOffset(p.y),
  smooth: 30,
  weightSmooth: 1,
  hem: 0.02,
  shape(pos) {
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < pos.length; i += 3) {
      if ((pos[i + 1] ?? 1) > 0.04) continue;
      minZ = Math.min(minZ, pos[i + 2] ?? 0);
      maxZ = Math.max(maxZ, pos[i + 2] ?? 0);
    }
    for (let i = 0; i < pos.length; i += 3) {
      const y = pos[i + 1] ?? 0;
      const z = pos[i + 2] ?? 0;
      // Flat, thick sole.
      if (y < 0.014) pos[i + 1] = -0.034;
      else if (y < 0.034) pos[i + 1] = lerp(-0.034, y, smoothstep(0.014, 0.034, y));
      // Welts: the lowest 4 cm push out at the toe and heel.
      const low = 1 - smoothstep(0.0, 0.045, y);
      if (z > maxZ - 0.05) pos[i + 2] = z + 0.016 * low * smoothstep(maxZ - 0.05, maxZ, z);
      if (z < minZ + 0.05) pos[i + 2] = z - 0.014 * low * smoothstep(minZ + 0.05, minZ, z);
    }
  },
};

/** Ski pants: the hem drops over the ski boot cuff and stays clear of it. */
export const SKI_PANTS: GarmentSpec = {
  name: 'pants',
  include: (p, w) => p.y > L.skiPantsHem && p.y < L.waist && w.torso < 0.6 && (w.foot < 0.7 || p.y > 0.13),
  offset: (p, w) => {
    const d = PANTS.offset(p, w);
    // Clear of the boot shell up to its cuff.
    return Math.max(d, (skiBootOffset(p.y) + 0.014) * (1 - smoothstep(L.skiBootTop, L.skiBootTop + 0.06, p.y)));
  },
  smooth: 12,
  weightSmooth: 3,
  hem: 0.02,
};

export const GLOVES: GarmentSpec = {
  name: 'gloves',
  include: (p, w) => Math.abs(p.x) > L.cuffX - 0.06 && p.y > 1.2 && (w.hand + w.foreArm > 0.5),
  offset: (p) => {
    const ax = Math.abs(p.x);
    // Gauntlet over the sleeve cuff, then an insulated hand.
    const gauntlet = 1 - smoothstep(0.7, 0.74, ax);
    return lerp(0.012, 0.044, gauntlet);
  },
  smooth: 4,
  weightSmooth: 1,
  hem: 0.012,
};

export const GAITER: GarmentSpec = {
  name: 'gaiter',
  include: (p) => isHead(p) && p.y > L.gaiterBottom && p.y < L.gaiterTop,
  offset: (p) => lerp(0.02, 0.012, smoothstep(1.56, 1.62, p.y)),
  smooth: 10,
  weightSmooth: 2,
  hem: 0.008,
};

export const HELMET: GarmentSpec = {
  name: 'helmet',
  include: (p) => isHead(p) && p.y > helmetEdge(p),
  offset: () => 0.034,
  smooth: 40,
  weightSmooth: 0,
  rigidJoint: 'Head',
  hem: 0.022,
};

export const GOGGLES: GarmentSpec = {
  name: 'goggles',
  include: (p) => isHead(p) && p.y > L.goggleBottom && p.y < L.goggleTop,
  offset: (p) => {
    // Out over the brow and nose at the front; a strap snug on the helmet at the back.
    const front = smoothstep(-0.03, 0.04, p.z);
    // A big spherical lens bulging out in front of the eyes.
    const lens = front * Math.max(0, 1 - (p.x / 0.1) ** 2);
    return lerp(0.04, 0.044, front) + 0.008 * front + 0.008 * lens;
  },
  smooth: 30,
  weightSmooth: 0,
  rigidJoint: 'Head',
  hem: 0.012,
};

export const OUTFIT: readonly GarmentSpec[] = [BOOTS, PANTS, JACKET, GLOVES, GAITER, HELMET, GOGGLES];

/** The skier's outfit: the same clothes over ski boots, the pants dropped over the boot cuffs. */
export const SKI_OUTFIT: readonly GarmentSpec[] = [SKI_BOOTS, SKI_PANTS, JACKET, GLOVES, GAITER, HELMET, GOGGLES];

/** Body skin left visible: the face between gaiter and goggles (everything else is covered). */
export function skinVisible(p: Vec3): boolean {
  return isHead(p) && p.y > 1.6 && p.y < 1.75 && p.z > -0.02;
}
