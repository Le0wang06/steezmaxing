// The snowboard's numbers and its printed materials. The board itself and its
// bindings are modelled in Blender (tools/character/blender/board_gear.py) from these
// numbers and ship in public/models/gear.glb. Board frame: x along the board
// (nose +x), y out of the topsheet, z towards the toe edge, base at y = 0.
//
// Shape: 156 cm long, 25 cm waist, 7.6 m sidecut over a 118 cm effective edge,
// rounded tip and tail with 5.5 cm of rise, 13 mm thick at the centre tapering
// to 6 mm at the ends. Bindings at +-26 cm, +15 / -6 degrees (duck), each a
// baseplate, heel hoop, highback and two straps with ratchets.

import { CanvasTexture, LinearMipmapLinearFilter, MeshPhysicalMaterial, SRGBColorSpace, type Texture } from 'three';
import { PHYS } from '../physics/physics.ts';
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

/** Half the board's width at `x` along it (m): the sidecut's arc, held at its end value past the effective edge. */
export function edgeHalfWidth(x: number): number {
  const r = PHYS.sidecutRadius;
  const ax = Math.min(Math.abs(x), BOARD.effectiveEdgeHalf);
  return BOARD.waistHalf + r - Math.sqrt(r * r - ax * ax);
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
}

export function createBoardMaterials(envMap: Texture | null): BoardMaterials {
  return {
    // A lacquered topsheet, but not a mirror: a broad, low clearcoat lobe.
    top: new MeshPhysicalMaterial({ map: topsheetTexture(), roughness: 0.5, clearcoat: 0.3, clearcoatRoughness: 0.16, envMap, envMapIntensity: 0.5 }),
    // Sintered P-tex is waxed, not lacquered: no clearcoat, a satin sheen. The old glossy coat
    // mirrored the bright snow horizon across the whole flat base whenever it tipped up into a grab.
    base: new MeshPhysicalMaterial({ map: baseTexture(), roughness: 0.52, metalness: 0.0, envMap, envMapIntensity: 0.6 }),
  };
}
