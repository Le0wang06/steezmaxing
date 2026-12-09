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
import { PALETTE } from './palette.ts';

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

function canvas2d(w: number, h: number): { c: HTMLCanvasElement; g: CanvasRenderingContext2D } {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  if (!g) throw new Error('2D canvas unavailable');
  return { c, g };
}

function fillPolygon(g: CanvasRenderingContext2D, pts: ReadonlyArray<readonly [number, number]>): void {
  g.beginPath();
  pts.forEach(([x, y], i) => (i === 0 ? g.moveTo(x, y) : g.lineTo(x, y)));
  g.closePath();
  g.fill();
}

/**
 * Topsheet: one big, flat, two-colour graphic, so the board reads at chase-camera distance. An
 * accent ground with a black ridge line of three made-up peaks across the middle, black tip and tail
 * with chevron edges, a jacket-colour sun, and the game's name in the tail. Texture x runs from the
 * tail (0) to the nose; y across the board.
 */
function topsheetTexture(): CanvasTexture {
  const w = 1024;
  const h = 256;
  const { c, g } = canvas2d(w, h);
  g.fillStyle = PALETTE.board;
  g.fillRect(0, 0, w, h);
  g.fillStyle = '#141518';
  // Tail and nose caps.
  fillPolygon(g, [[0, 0], [150, 0], [118, h / 2], [150, h], [0, h]]);
  fillPolygon(g, [[w, 0], [w - 150, 0], [w - 118, h / 2], [w - 150, h], [w, h]]);
  // The ridge: peaks rising from the heel edge towards the toe edge.
  fillPolygon(g, [
    [250, h],
    [330, 150],
    [372, 178],
    [470, 34],
    [548, 140],
    [590, 104],
    [690, 196],
    [730, 176],
    [790, h],
  ]);
  // Snow on the main peak, in the ground colour.
  g.fillStyle = PALETTE.board;
  fillPolygon(g, [[470, 34], [508, 90], [486, 80], [470, 98], [452, 78], [436, 84]]);
  g.fillStyle = PALETTE.jacket;
  g.beginPath();
  g.arc(640, 62, 30, 0, Math.PI * 2);
  g.fill();
  // Pinstripes along both edges between the caps.
  g.fillStyle = '#141518';
  g.fillRect(150, 10, w - 300, 6);
  g.fillRect(150, h - 16, w - 300, 6);
  g.font = 'italic 800 50px system-ui, sans-serif';
  g.fillStyle = PALETTE.board;
  g.textBaseline = 'middle';
  g.save();
  g.translate(24, h / 2);
  g.rotate(-Math.PI / 2);
  g.textAlign = 'center';
  g.font = 'italic 800 34px system-ui, sans-serif';
  g.fillText('steez', 0, 30);
  g.restore();
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 8;
  tex.minFilter = LinearMipmapLinearFilter;
  return tex;
}

/** Base: black sintered base with two diagonal stripes, accent and jacket colour, matte from wax. */
function baseTexture(): CanvasTexture {
  const { c, g } = canvas2d(512, 128);
  g.fillStyle = '#121315';
  g.fillRect(0, 0, 512, 128);
  g.fillStyle = PALETTE.accent;
  fillPolygon(g, [[170, 0], [236, 0], [336, 128], [270, 128]]);
  g.fillStyle = PALETTE.jacket;
  fillPolygon(g, [[250, 0], [282, 0], [382, 128], [350, 128]]);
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
    top: new MeshPhysicalMaterial({ map: topsheetTexture(), roughness: 0.55, clearcoat: 0.15, clearcoatRoughness: 0.25, envMap, envMapIntensity: 0.45 }),
    // Sintered P-tex is waxed, not lacquered: no clearcoat, a satin sheen. The old glossy coat
    // mirrored the bright snow horizon across the whole flat base whenever it tipped up into a grab.
    base: new MeshPhysicalMaterial({ map: baseTexture(), roughness: 0.52, metalness: 0.0, envMap, envMapIntensity: 0.6 }),
  };
}
