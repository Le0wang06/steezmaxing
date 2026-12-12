// Groomed corduroy inside a race course's corridor. A piste machine leaves the
// snow in fine ridges running down the slope, in lanes a few metres wide; on a
// real mountain that is how the course reads from above, and here it marks the
// run without any wall or line standing in the way.
//
// The groomed trails (trails.ts) get the same corduroy: one mask covers the
// course and every groomed run, each line with its own width (stored as an
// effective distance, d - halfWidth + GROOM_HALF_WIDTH_M, so the shader's one
// width serves them all). Its texel grows with the extent, up to 1024 a side.
//
// The corridor is a small mask texture over the lines' bounding box, built
// once when the course is laid: per texel the distance to the centre line and
// the line's direction there (as the doubled angle, so a line and its reverse
// agree and linear filtering never wraps). The terrain shader turns it into the
// ridges as a normal perturbation, fading them out where they would alias.
// The mask builder is pure TypeScript and unit tested.

import { DataTexture, LinearFilter, RGBAFormat, UnsignedByteType, Vector2, type Texture } from 'three';

/** Metres per mask texel. */
export const GROOM_CELL_M = 5;
/** Distances up to this many metres are stored (the byte range). */
export const GROOM_MAX_DIST_M = 40;
/** Half-width of the groomed lane either side of the centre line, metres (trees are cleared to 22). */
export const GROOM_HALF_WIDTH_M = 17;
/** Margin added round the line's bounding box, metres. */
const MARGIN_M = GROOM_MAX_DIST_M + GROOM_CELL_M * 2;

export interface GroomMask {
  /** RGBA bytes: r distance to the line (0..GROOM_MAX_DIST_M), g and b cos and sin of twice the line direction (0..1), a 255. */
  readonly data: Uint8Array;
  readonly width: number;
  readonly height: number;
  /** World x, z of texel (0, 0)'s corner. */
  readonly originX: number;
  readonly originZ: number;
  readonly cell: number;
}

/** Uniforms the terrain shader reads; shared objects, updated in place. */
export const groomUniforms = {
  uGroom: { value: null as Texture | null },
  uGroomOrigin: { value: new Vector2() },
  /** Mask extent in metres (x, z). */
  uGroomSize: { value: new Vector2(1, 1) },
  /** 1 while a groomed course is shown. */
  uGroomOn: { value: 0 },
};

/** Largest mask side, texels. */
export const GROOM_MAX_TEXELS = 1024;

/** A groomed centre line and its groomed half width (m). */
export interface GroomLine {
  readonly points: ReadonlyArray<{ x: number; z: number }>;
  readonly halfWidth: number;
}

/** Builds the corridor mask for a centre line (points in order, a few metres apart). Null for fewer than two points. */
export function buildGroomMask(line: ReadonlyArray<{ x: number; z: number }>, cell = GROOM_CELL_M): GroomMask | null {
  return buildGroomMaskFor([{ points: line, halfWidth: GROOM_HALF_WIDTH_M }], cell);
}

/** One mask for several groomed lines; the texel grows past `cell` so no side exceeds GROOM_MAX_TEXELS. Null without a line of two points. */
export function buildGroomMaskFor(lines: readonly GroomLine[], minCell = GROOM_CELL_M): GroomMask | null {
  const used = lines.filter((l) => l.points.length >= 2);
  if (used.length === 0) return null;
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const l of used) {
    for (const p of l.points) {
      minX = Math.min(minX, p.x);
      minZ = Math.min(minZ, p.z);
      maxX = Math.max(maxX, p.x);
      maxZ = Math.max(maxZ, p.z);
    }
  }
  const cell = Math.max(minCell, (Math.max(maxX - minX, maxZ - minZ) + 2 * MARGIN_M) / (GROOM_MAX_TEXELS - 1));
  const originX = minX - MARGIN_M;
  const originZ = minZ - MARGIN_M;
  const width = Math.max(2, Math.ceil((maxX - minX + 2 * MARGIN_M) / cell));
  const height = Math.max(2, Math.ceil((maxZ - minZ + 2 * MARGIN_M) / cell));
  const dist = new Float32Array(width * height).fill(Infinity);
  const dirs = new Float32Array(width * height * 2);
  for (const l of used) {
    const line = l.points;
    // Effective distance: a wider line reads nearer, so the shader's single width fits it.
    const shift = l.halfWidth - GROOM_HALF_WIDTH_M;
    const reach = Math.ceil((GROOM_MAX_DIST_M + Math.max(0, shift)) / cell) + 1;
    // Rasterise each segment into the texels near it, keeping the nearest segment per texel.
    for (let s = 0; s + 1 < line.length; s++) {
      const a = line[s];
      const b = line[s + 1];
      if (!a || !b) continue;
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len2 = dx * dx + dz * dz;
      if (len2 < 1e-6) continue;
      const ang = Math.atan2(dz, dx);
      const c2 = Math.cos(2 * ang);
      const s2 = Math.sin(2 * ang);
      const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - originX) / cell) - reach);
      const i1 = Math.min(width - 1, Math.floor((Math.max(a.x, b.x) - originX) / cell) + reach);
      const j0 = Math.max(0, Math.floor((Math.min(a.z, b.z) - originZ) / cell) - reach);
      const j1 = Math.min(height - 1, Math.floor((Math.max(a.z, b.z) - originZ) / cell) + reach);
      for (let j = j0; j <= j1; j++) {
        const pz = originZ + (j + 0.5) * cell;
        for (let i = i0; i <= i1; i++) {
          const px = originX + (i + 0.5) * cell;
          const t = Math.max(0, Math.min(1, ((px - a.x) * dx + (pz - a.z) * dz) / len2));
          const d = Math.max(0, Math.hypot(px - (a.x + dx * t), pz - (a.z + dz * t)) - shift);
          const k = j * width + i;
          if (d < (dist[k] ?? Infinity)) {
            dist[k] = d;
            dirs[k * 2] = c2;
            dirs[k * 2 + 1] = s2;
          }
        }
      }
  }
}
  const data = new Uint8Array(width * height * 4);
  for (let k = 0; k < width * height; k++) {
    const d = dist[k] ?? Infinity;
    data[k * 4] = Math.round(255 * Math.min(1, d / GROOM_MAX_DIST_M));
    // Far from the line the direction does not matter; keep it the nearest one's (defaults to along +x).
    data[k * 4 + 1] = Math.round(255 * (0.5 + 0.5 * (Number.isFinite(d) ? (dirs[k * 2] ?? 1) : 1)));
    data[k * 4 + 2] = Math.round(255 * (0.5 + 0.5 * (Number.isFinite(d) ? (dirs[k * 2 + 1] ?? 0) : 0)));
    data[k * 4 + 3] = 255;
  }
  return { data, width, height, originX, originZ, cell };
}

/** Reads the mask at a world point the way the shader does (nearest texel): distance in metres and the line direction (radians, mod pi). */
export function sampleGroomMask(m: GroomMask, x: number, z: number): { dist: number; dir: number } | null {
  const i = Math.floor((x - m.originX) / m.cell);
  const j = Math.floor((z - m.originZ) / m.cell);
  if (i < 0 || j < 0 || i >= m.width || j >= m.height) return null;
  const k = (j * m.width + i) * 4;
  const c2 = ((m.data[k + 1] ?? 128) / 255) * 2 - 1;
  const s2 = ((m.data[k + 2] ?? 128) / 255) * 2 - 1;
  return { dist: ((m.data[k] ?? 255) / 255) * GROOM_MAX_DIST_M, dir: 0.5 * Math.atan2(s2, c2) };
}

let activeMask: GroomMask | null = null;
let courseLine: ReadonlyArray<{ x: number; z: number }> | null = null;
let trailLines: readonly GroomLine[] = [];

/** Shows corduroy along `line` (or none with null), with the groomed trails; the texture is replaced, the old one disposed. */
export function setGroomedCourse(line: ReadonlyArray<{ x: number; z: number }> | null): void {
  courseLine = line;
  rebuildGroom();
}

/** Shows corduroy on the groomed trails (none with an empty list), with the race course if one is laid. */
export function setGroomedTrails(lines: readonly GroomLine[]): void {
  trailLines = lines;
  rebuildGroom();
}

function rebuildGroom(): void {
  groomUniforms.uGroom.value?.dispose();
  groomUniforms.uGroom.value = null;
  groomUniforms.uGroomOn.value = 0;
  const lines = courseLine ? [{ points: courseLine, halfWidth: GROOM_HALF_WIDTH_M }, ...trailLines] : trailLines;
  const mask = buildGroomMaskFor(lines);
  activeMask = mask;
  if (!mask) return;
  const tex = new DataTexture(mask.data, mask.width, mask.height, RGBAFormat, UnsignedByteType);
  tex.magFilter = LinearFilter;
  tex.minFilter = LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  groomUniforms.uGroom.value = tex;
  groomUniforms.uGroomOrigin.value.set(mask.originX, mask.originZ);
  groomUniforms.uGroomSize.value.set(mask.width * mask.cell, mask.height * mask.cell);
  groomUniforms.uGroomOn.value = 1;
}

/** Physics reads the same bilinear distance as the GPU, without allocating a sample. */
export function onCorduroy(x: number, z: number): boolean {
  const m = activeMask;
  if (!m) return false;
  const u = (x - m.originX) / m.cell - 0.5;
  const v = (z - m.originZ) / m.cell - 0.5;
  const i = Math.floor(u);
  const j = Math.floor(v);
  if (i < 0 || j < 0 || i + 1 >= m.width || j + 1 >= m.height) return false;
  const a = 4 * (j * m.width + i);
  const b = a + 4 * m.width;
  const t = u - i;
  const s = v - j;
  const top = (m.data[a] ?? 255) * (1 - t) + (m.data[a + 4] ?? 255) * t;
  const bottom = (m.data[b] ?? 255) * (1 - t) + (m.data[b + 4] ?? 255) * t;
  return (top * (1 - s) + bottom * s) * GROOM_MAX_DIST_M < GROOM_HALF_WIDTH_M * 255;
}
