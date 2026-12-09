// The bench course (?course=bench): a synthetic, deterministic slope for testing how the game rides,
// served in place of the elevation tiles of a patch of open Pacific (46 N, 140 W) where no real
// mountain is replaced. Every height is a closed-form function of world position, so the course is
// identical on every machine and needs no network. Documented in docs/BENCH_COURSE.md.
//
// The course runs south (+z) from the start at the world origin. Sections, by distance south (m):
//      0-300   smooth intro, 8 degrees
//    300-900   fast descent, 20 degrees
//    900-1200  banked S-turn (the line swings 90 m right and back), 12 degrees
//   1200-1500  ollie section (rollers), 10 degrees
//   1500-1900  medium tabletop: 15 degree run-in, a 27 degree landing slope, run-out
//   1900-2300  large jump: 13 degree run-in, a 34 degree landing slope, run-out
//   2300-2800  forest, 12 degrees (below the tree line at this latitude), with a glade beside the run
//   2800-3300  park line (box, small tables), 15 degrees
//   3300-      run-out
// Across, the ground rises gently from the line (so the fall line stays on it) and, 0.6 to 2.4 km out,
// into ridges 600 m high: landmarks on both sides.

import { TILE_SIZE, lonLatToGlobalPixel, metersPerPixel } from '../geospatial/tileMath.ts';
import type { MountainData } from '../geospatial/mountainTypes.ts';

export const BENCH = {
  id: 'bench',
  name: 'Bench course',
  lat: 46,
  lon: -140,
  /** Height of the start (m). */
  topM: 2250,
} as const;

/** Sections: start (m south of the start) and slope (degrees, positive falling southwards). */
export const BENCH_SECTIONS: ReadonlyArray<{ readonly name: string; readonly from: number; readonly deg: number }> = [
  { name: 'intro', from: 0, deg: 8 },
  { name: 'descent', from: 300, deg: 20 },
  { name: 'turn', from: 900, deg: 12 },
  { name: 'ollie', from: 1200, deg: 10 },
  { name: 'medium-runin', from: 1500, deg: 15 },
  { name: 'medium-landing', from: 1640, deg: 27 },
  { name: 'medium-runout', from: 1760, deg: 12 },
  { name: 'large-runin', from: 1900, deg: 13 },
  { name: 'large-landing', from: 1985, deg: 34 },
  { name: 'large-runout', from: 2160, deg: 12 },
  { name: 'forest', from: 2300, deg: 12 },
  { name: 'park', from: 2800, deg: 15 },
  { name: 'runout', from: 3300, deg: 4 },
  { name: 'flat', from: 3700, deg: 0 },
];

/** Section boundaries are eased over this width (m). */
const EASE_M = 24;
/** The profile is tabulated every metre over this range of z (m). */
const Z_MIN = -3000;
const Z_MAX = 7000;

function smooth01(t: number): number {
  return t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
}

/** Slope (rise per metre southwards, negative falling) at z, eased between sections. North of the start the ground falls away north. */
function gradeAt(z: number): number {
  if (z < 0) return 0.08 * smooth01(-z / EASE_M);
  let g = 0;
  for (let k = 0; k < BENCH_SECTIONS.length; k++) {
    const s = BENCH_SECTIONS[k];
    if (!s) continue;
    const w = k === 0 ? 1 : smooth01((z - s.from + EASE_M / 2) / EASE_M);
    const prev = k === 0 ? 0 : -Math.tan(((BENCH_SECTIONS[k - 1]?.deg ?? 0) * Math.PI) / 180);
    const cur = -Math.tan((s.deg * Math.PI) / 180);
    if (k === 0) g = cur;
    else g += (cur - prev) * w;
  }
  return g;
}

let profile: Float64Array | null = null;

/** Height along the course centre line at z (m), integrated from the slopes. */
export function benchProfile(z: number): number {
  if (!profile) {
    const n = Z_MAX - Z_MIN + 1;
    const p = new Float64Array(n);
    const i0 = -Z_MIN;
    p[i0] = BENCH.topM;
    for (let i = i0 + 1; i < n; i++) p[i] = (p[i - 1] ?? 0) + 0.5 * (gradeAt(i - 1 + Z_MIN) + gradeAt(i + Z_MIN));
    for (let i = i0 - 1; i >= 0; i--) p[i] = (p[i + 1] ?? 0) - 0.5 * (gradeAt(i + Z_MIN) + gradeAt(i + 1 + Z_MIN));
    profile = p;
  }
  const t = Math.min(Z_MAX, Math.max(Z_MIN, z)) - Z_MIN;
  const i = Math.min(Z_MAX - Z_MIN - 1, Math.floor(t));
  const f = t - i;
  return (profile[i] ?? 0) * (1 - f) + (profile[i + 1] ?? 0) * f;
}

/** The course centre line's x at z: straight, but for the S-turn. */
export function benchLineX(z: number): number {
  if (z <= 900 || z >= 1200) return 0;
  return 90 * Math.sin((Math.PI * (z - 900)) / 300);
}

/** Ground height at world (x, z). */
export function benchHeight(x: number, z: number): number {
  const d = Math.abs(x - benchLineX(z));
  // A gentle V towards the line, then the side ridges.
  let h = benchProfile(z) + 0.07 * Math.sqrt(d * d + 100) + 600 * smooth01((d - 600) / 1800);
  // Off the line, a little natural relief (fixed waves, so it is the same everywhere it is sampled).
  const rough = smooth01((d - 45) / 40);
  if (rough > 0) h += rough * (2.2 * Math.sin(x * 0.0137 + 1.3) * Math.sin(z * 0.0113 + 0.4) + 0.8 * Math.sin(x * 0.041 - z * 0.029 + 2.1));
  return h;
}

/** Global zoom-13 pixel of the bench's world origin (the layout's centre sample). */
function centrePx(): { px: number; py: number } {
  const p = lonLatToGlobalPixel(BENCH.lon, BENCH.lat, 13);
  return { px: Math.floor(p.px), py: Math.floor(p.py) };
}

/** True for a tile this course serves (every tile within 40 km of its centre, at any zoom). */
export function isBenchTile(zoom: number, x: number, y: number): boolean {
  const p = lonLatToGlobalPixel(BENCH.lon, BENCH.lat, zoom);
  const reach = Math.ceil(40_000 / (metersPerPixel(BENCH.lat, zoom) * TILE_SIZE));
  return Math.abs(x - Math.floor(p.px / TILE_SIZE)) <= reach && Math.abs(y - Math.floor(p.py / TILE_SIZE)) <= reach;
}

/** The heights of a bench tile, TILE_SIZE^2 row-major, as a decoded elevation tile. */
export function benchTile(zoom: number, x: number, y: number): Float32Array {
  const c = centrePx();
  const sp = metersPerPixel(BENCH.lat, 13);
  // Pixels of this zoom per zoom-13 pixel, and where a pixel's centre falls on the zoom-13 grid.
  const scale = 2 ** (13 - zoom);
  const out = new Float32Array(TILE_SIZE * TILE_SIZE);
  for (let j = 0; j < TILE_SIZE; j++) {
    for (let i = 0; i < TILE_SIZE; i++) {
      const gx = (x * TILE_SIZE + i + 0.5) * scale - 0.5;
      const gy = (y * TILE_SIZE + j + 0.5) * scale - 0.5;
      out[j * TILE_SIZE + i] = benchHeight((gx - c.px) * sp, (gy - c.py) * sp);
    }
  }
  return out;
}

/** The bench as a mountain the game can start a ride on (its start at the world origin, facing south). */
export const BENCH_MOUNTAIN: MountainData = {
  id: BENCH.id,
  name: BENCH.name,
  region: 'Test course',
  group: 'Volcanoes and surprises',
  country: '',
  kind: 'area',
  aliases: [],
  summit: { lat: BENCH.lat, lon: BENCH.lon, elevM: BENCH.topM },
  start: { lat: BENCH.lat, lon: BENCH.lon, headingDeg: 180, verticalM: 1000, slopeDeg: 8, lineM: 3600, maxSlopeDeg: 30 },
  center: { lat: BENCH.lat, lon: BENCH.lon },
  source: 'synthetic',
};

/** True when a loaded window is the bench course's. */
export function isBenchLayout(lon: number, lat: number): boolean {
  return Math.abs(lon - BENCH.lon) < 1e-9 && Math.abs(lat - BENCH.lat) < 1e-9;
}
