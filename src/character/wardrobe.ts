// The fitting shells the modelled outfit is built round (bind pose, T-pose:
// metres, y up, facing +z, left hand towards +x): each discipline's boot shell,
// whose sole fixes where the animator holds each foot on the binding and where
// tools/character/blender/foot_gear.py models the boots, and the patch of face
// left uncovered between the gaiter and the goggles. Landmarks measured on the
// Quaternius male base: wrists at |x| 0.70, chin 1.58, nose tip 1.65, eyes
// 1.68 to 1.72, crown 1.81, ankle 0.09.
//
// The clothes themselves are modelled in Blender (tools/character/blender/garments.py).

import type { GarmentSpec, Vec3 } from './outfit.ts';

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Snowboard boot collar and ski boot cuff heights. */
const BOOT_TOP = 0.25;
const SKI_BOOT_TOP = 0.34;

const isHead = (p: Vec3): boolean => p.y > 1.45 && Math.abs(p.x) < 0.14;

export const BOOTS: GarmentSpec = {
  name: 'boots',
  include: (p, w) => p.y < BOOT_TOP && (w.foot + w.calf > 0.5 || p.y < 0.2),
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

/**
 * Ski boots: a taller, stiffer shell than the snowboard boot, wider at the
 * cuff, with a flat sole that reaches out at the toe and heel into the welts
 * the binding clamps.
 */
export const SKI_BOOTS: GarmentSpec = {
  name: 'skiBoots',
  include: (p, w) => p.y < SKI_BOOT_TOP && (w.foot + w.calf > 0.5 || p.y < 0.2),
  offset: (p) => 0.036 + 0.012 * smoothstep(0.1, 0.26, p.y),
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

/**
 * How much face the gaiter leaves open: 'lower' rolls it down under the jaw so the chin and mouth
 * show, 'eyes' pulls it up over the nose to the goggles. The Blender build reads it from the
 * fitting reference (tools/character/blender/garments.py), so the gaiter and the face mesh agree.
 */
export const FACE_OPEN: 'lower' | 'eyes' = 'lower';

/**
 * Height of the beanie's rim at azimuth a round the head's centre (0 = front, +-pi = back), as
 * tools/character/blender/head_gear.py beanie_edge models it: high over the brow, down over the
 * ears, low at the nape.
 */
export function beanieEdge(a: number): number {
  const w = (0.5 + 0.5 * Math.cos(a)) ** 1.6;
  const ear = 0.014 * Math.exp(-(((Math.abs(a) - (100 * Math.PI) / 180) / ((28 * Math.PI) / 180)) ** 2));
  return 1.63 + (1.747 - 1.63) * w - ear;
}

/** Body skin left visible: the face between gaiter and goggles, and the skin just under the beanie's rim. */
export function skinVisible(p: Vec3): boolean {
  if (!isHead(p) || p.y >= 1.75) return false;
  if (p.z <= -0.02) {
    // Behind the jaw, the ears and the nape: from inside the gaiter's top (1.605) to 3 cm up under
    // the beanie's rim, so the knit's edge never shows a gap into the head. A helmet's ear pads
    // used to hide this band.
    return p.y > 1.57 && p.y < beanieEdge(Math.atan2(p.x, p.z + 0.005)) + 0.03;
  }
  // Lower: from just under the gaiter's top (1.565 under the chin), the sides of the neck excepted,
  // up to the middle of the goggles (above it the frame, lens and beanie hide the face).
  if (FACE_OPEN === 'lower') return p.y > 1.56 && p.y < 1.715 && (p.y > 1.6 || Math.abs(p.x) < 0.08);
  return p.y > 1.6;
}
