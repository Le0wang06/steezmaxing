// Where the gear presses into the snow on one physics step, as stamps for the
// SnowTrails interface (src/effects/snowTrailsApi.ts). Pure: no rendering.

import type { TrailStamp } from './snowTrailsApi.ts';
import type { Discipline } from '../core/discipline.ts';
import type { RiderState } from '../physics/physics.ts';

export const TRACKS = {
  /** Snowboard: contact width flat on the base, and on a hard edge: a carve's groove (m). */
  boardFlatWidth: 0.28,
  boardEdgeWidth: 0.05,
  /** A full skid's smear, for the board and for each ski (m): the gear swept sideways over its base. */
  skidWidth: 0.3,
  /** Edge angle by which the contact has narrowed to the edge (rad), board and skis. */
  boardEdgeFull: 0.9,
  /** Board waist half-width: the edge in the snow sits this far off the centre line. */
  boardWaistHalf: 0.125,
  /** Depth at 1 g of load, and its cap (m). */
  depthPerG: 0.035,
  maxBoardDepth: 0.08,
  /** Skis: contact width flat and on a hard edge, half the spacing between the two, and depth per g (m). */
  skiWidth: 0.08,
  skiEdgeWidth: 0.05,
  skiHalfSpacing: 0.11,
  skiDepthPerG: 0.03,
  maxSkiDepth: 0.06,
  /** Snowplough: extra half-spacing and width of each ski's mark at full plough (m). */
  ploughSpread: 0.08,
  ploughWidth: 0.3,
  /** Pole plant: dot size and depth (m). */
  poleWidth: 0.05,
  poleDepth: 0.05,
} as const;

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/**
 * Writes this step's stamps into `out` (cleared first) and returns how many.
 * No stamps in the air or below walking pace.
 */
export function trailStamps(s: RiderState, discipline: Discipline, out: TrailStamp[]): number {
  out.length = 0;
  if (s.mode !== 'ground') return 0;
  const vx = s.vel.x;
  const vz = s.vel.z;
  const v = Math.hypot(vx, vz);
  if (v < 0.5) return 0;
  const dirX = vx / v;
  const dirZ = vz / v;
  // Toe side of the board (the nose's right) in the ground plane.
  const tx = -Math.sin(s.heading);
  const tz = Math.cos(s.heading);
  const load = Math.hypot(1, s.carveG);
  const edge = smoothstep(0, TRACKS.boardEdgeFull, Math.abs(s.edge));
  // A skid sweeps the base sideways: the mark widens from the edge's groove to the skid's smear.
  const skid = Math.max(0, Math.min(1, Number.isFinite(s.skid) ? s.skid : 0));
  if (discipline === 'snowboard') {
    const cut = TRACKS.boardFlatWidth + (TRACKS.boardEdgeWidth - TRACKS.boardFlatWidth) * edge;
    const width = cut + (TRACKS.skidWidth - cut) * skid;
    const offset = Math.sign(s.edge) * TRACKS.boardWaistHalf * edge;
    out.push({
      x: s.pos.x + tx * offset,
      z: s.pos.z + tz * offset,
      dirX,
      dirZ,
      width,
      depth: Math.min(TRACKS.maxBoardDepth, TRACKS.depthPerG * load * (1 - 0.5 * skid)),
    });
    return 1;
  }
  // Skis point along the heading in a parallel stance; their tracks sit either side of it.
  const hx = Math.cos(s.heading);
  const hz = Math.sin(s.heading);
  const px = -hz;
  const pz = hx;
  const depth = Math.min(TRACKS.maxSkiDepth, TRACKS.skiDepthPerG * load);
  const cut = TRACKS.skiWidth + (TRACKS.skiEdgeWidth - TRACKS.skiWidth) * edge;
  const width = cut + (TRACKS.skidWidth - cut) * skid;
  // A snowplough pushes the tails apart: two wider, scraped fans further apart.
  const spacing = TRACKS.skiHalfSpacing + TRACKS.ploughSpread * s.plough;
  for (const side of [-1, 1]) {
    out.push({
      x: s.pos.x + px * spacing * side,
      z: s.pos.z + pz * spacing * side,
      dirX,
      dirZ,
      width: width + TRACKS.ploughWidth * s.plough,
      depth: depth * (1 - 0.4 * s.plough),
    });
  }
  return 2;
}

/** A pole plant: a small round dot beside the skis, on the inside of the coming turn. */
export function polePlantStamp(x: number, z: number, out: TrailStamp[]): void {
  out.push({ x, z, dirX: 1, dirZ: 0, width: TRACKS.poleWidth, depth: TRACKS.poleDepth });
}
