// Geomorphing between terrain levels of detail (after CDLOD, Strugar 2010;
// github.com/fstrugar/CDLOD, MIT): each vertex of a finer node slides, by its
// distance from the camera, onto the surface the coarser node draws there, so
// a node that splits or merges already lies exactly on its parent's drawn
// surface at the distance where it switches. No pop when the level changes,
// and no step where a finer node meets a coarser neighbour.
//
// Only heights move (x and z stay on the grid). With k0 = smoothstep(a0, b0,
// dist) and k1 = smoothstep(a1, b1, dist), where b0 and b1 are the split
// distances of levels 0 and 1 (the quality level's l0M and l1M) and
// a = MORPH_START * b:
//
//  - a level-1 vertex v draws M1(v) = L1(v) + k1(v) * (L2(v) - L1(v)): its
//    own height sliding onto the level-2 surface;
//  - a level-0 vertex p that is not on the level-1 grid is the midpoint of two
//    level-1 vertices v1 = p + o and v2 = p - o (along a row, a column, or the
//    b-c diagonal every grid here splits its cells along), so the level-1 node
//    draws (M1(v1) + M1(v2)) / 2 there. The level-0 vertex draws
//
//      y' = y + k0 * (d1 + e1 * k1(v1) + e2 * k1(v2))
//
//    with d1 = L1(p) - y, e1 = (L2 - L1)(v1) / 2, e2 = (L2 - L1)(v2) / 2: at
//    k0 = 1 that is exactly the level-1 node's drawn height, whatever k1 is;
//    a level-0 vertex on the level-1 grid uses o = 0;
//  - level 2 never moves.
//
// A level-0 node only exists where the focus is within b0 of its quarter, so
// at the moment it appears every vertex is at least b0 away (k0 = 1) and it
// lies on the level-1 node's drawn surface; between levels 1 and 2 the same.
// Where k0 < 1 the distance is under b0 <= a1, so k1 = 0 there: the formula
// needs no level-2 term of the vertex's own. Under the rider k0 = k1 = 0 and
// the drawn triangles are the full-resolution heightmap the physics reads.
//
// Per vertex this is four floats (d1, e1, e2, code), code saying which way o
// points (MORPH_CODE). The file is pure (no three.js): the bake, the tests and
// the shader text share it.

/** The morph starts at this share of a level's split distance and ends at it. */
export const MORPH_START = 0.65;

/** Floats of morph data per vertex: d1, e1, e2, code. */
export const MORPH_STRIDE = 4;

/** Which way a vertex's two level-1 vertices lie (o, in pixels), and level-1 vertices' own code. */
export const MORPH_CODE = {
  /** On the level-1 grid (o = 0), or level 2 (all zero). */
  onGrid: 0,
  /** Midpoint of a row: o = (1, 0) pixels. */
  row: 1,
  /** Midpoint of a column: o = (0, 1). */
  column: 2,
  /** Midpoint of a cell's b-c diagonal: o = (1, -1). */
  diagonal: 3,
  /** A level-1 vertex: k0 is taken as 1 and o = 0. */
  level1: 4,
} as const;

export interface MorphRanges {
  /** Level 0 to level 1: k0 runs 0..1 over [a0, b0] metres. */
  readonly a0: number;
  readonly b0: number;
  /** Level 1 to level 2. */
  readonly a1: number;
  readonly b1: number;
}

/**
 * Morph bands for a quality level's split distances (metres). The level-0
 * band must end before the level-1 band starts (see the file comment).
 */
export function morphRanges(l0M: number, l1M: number): MorphRanges {
  if (!(l0M > 0) || !(l1M > l0M)) throw new Error(`Morph ranges need 0 < l0 < l1, got l0 ${l0M}, l1 ${l1M}`);
  if (l0M > l1M * MORPH_START) throw new Error(`Morph ranges need l0 <= ${MORPH_START} * l1, got l0 ${l0M}, l1 ${l1M}`);
  return { a0: l0M * MORPH_START, b0: l0M, a1: l1M * MORPH_START, b1: l1M };
}

/** GLSL's smoothstep. */
export function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** The offset o (pixels) of a morph code. */
export function morphOffset(code: number): readonly [number, number] {
  if (code === MORPH_CODE.row) return [1, 0];
  if (code === MORPH_CODE.column) return [0, 1];
  if (code === MORPH_CODE.diagonal) return [1, -1];
  return [0, 0];
}

/**
 * Height drawn for a vertex at world (x, z) with baked height y and morph data
 * m (d1, e1, e2, code), seen from focus (fx, fz); `spacing` is metres per
 * pixel. Mirrors the terrain vertex shader (MORPH_GLSL).
 */
export function morphedHeight(
  y: number,
  m: ArrayLike<number>,
  x: number,
  z: number,
  fx: number,
  fz: number,
  r: MorphRanges,
  spacing: number,
): number {
  const code = m[3] ?? 0;
  const k0 = code === MORPH_CODE.level1 ? 1 : smoothstep(r.a0, r.b0, Math.hypot(x - fx, z - fz));
  if (k0 === 0) return y;
  const [ox, oz] = morphOffset(code);
  const k1a = smoothstep(r.a1, r.b1, Math.hypot(x + ox * spacing - fx, z + oz * spacing - fz));
  const k1b = smoothstep(r.a1, r.b1, Math.hypot(x - ox * spacing - fx, z - oz * spacing - fz));
  return y + k0 * ((m[0] ?? 0) + (m[1] ?? 0) * k1a + (m[2] ?? 0) * k1b);
}

/**
 * The same formula as GLSL, for the terrain vertex shader: attribute vec4
 * stzMorph, uniforms uMorphFocus (vec2), uMorphRanges (a0, b0, a1, b1) and
 * uMorphStep (metres per pixel).
 */
export const MORPH_GLSL = /* glsl */ `
  {
    float stzCode = stzMorph.w;
    float stzK0 = stzCode > 3.5 ? 1.0 : smoothstep(uMorphRanges.x, uMorphRanges.y, length(transformed.xz - uMorphFocus));
    vec2 stzO = stzCode > 0.5 && stzCode < 1.5 ? vec2(uMorphStep, 0.0)
      : stzCode > 1.5 && stzCode < 2.5 ? vec2(0.0, uMorphStep)
      : stzCode > 2.5 && stzCode < 3.5 ? vec2(uMorphStep, -uMorphStep)
      : vec2(0.0);
    float stzK1a = smoothstep(uMorphRanges.z, uMorphRanges.w, length(transformed.xz + stzO - uMorphFocus));
    float stzK1b = smoothstep(uMorphRanges.z, uMorphRanges.w, length(transformed.xz - stzO - uMorphFocus));
    transformed.y += stzK0 * (stzMorph.x + stzMorph.y * stzK1a + stzMorph.z * stzK1b);
  }
`;

/**
 * Height of the level-`level` mesh at integer tile-local pixel (px, py), where
 * `at` reads full-resolution heights. Each level's grid has a vertex every
 * 2^level pixels from the tile corner, and splits its cells along the same
 * b-c diagonal as Heightmap.
 */
export function levelHeight(at: (px: number, py: number) => number, level: number, px: number, py: number): number {
  const s = 1 << level;
  const cx = Math.floor(px / s) * s;
  const cz = Math.floor(py / s) * s;
  const fx = (px - cx) / s;
  const fz = (py - cz) / s;
  if (fx === 0 && fz === 0) return at(cx, cz);
  const ha = at(cx, cz);
  const hb = at(cx + s, cz);
  const hc = at(cx, cz + s);
  if (fx + fz <= 1) return ha + (hb - ha) * fx + (hc - ha) * fz;
  const hd = at(cx + s, cz + s);
  return hd + (hc - hd) * (1 - fx) + (hb - hd) * (1 - fz);
}

/**
 * Morph data (d1, e1, e2, code) of the vertex at tile-local pixel (px, py) of
 * a level-`level` node, written to out[o .. o + 3].
 */
export function morphData(at: (px: number, py: number) => number, level: number, px: number, py: number, out: Float32Array, o: number): void {
  if (level >= 2) {
    out[o] = 0;
    out[o + 1] = 0;
    out[o + 2] = 0;
    out[o + 3] = MORPH_CODE.onGrid;
    return;
  }
  const lift = (x: number, y: number): number => levelHeight(at, 2, x, y) - levelHeight(at, 1, x, y);
  if (level === 1) {
    const half = lift(px, py) / 2;
    out[o] = 0;
    out[o + 1] = half;
    out[o + 2] = half;
    out[o + 3] = MORPH_CODE.level1;
    return;
  }
  const code = px & 1 ? (py & 1 ? MORPH_CODE.diagonal : MORPH_CODE.row) : py & 1 ? MORPH_CODE.column : MORPH_CODE.onGrid;
  const [ox, oy] = morphOffset(code);
  out[o] = levelHeight(at, 1, px, py) - at(px, py);
  out[o + 1] = lift(px + ox, py + oy) / 2;
  out[o + 2] = lift(px - ox, py - oy) / 2;
  out[o + 3] = code;
}

/**
 * The widest spread, along a node's four edges, between the edges every level
 * would draw there. Any two neighbours' edges, morphed or not, lie inside this
 * band (up to the morph's own small departure, see skirtFor), so a skirt this
 * deep closes every gap whatever level the neighbour is drawn at.
 */
export function edgeSpread(at: (px: number, py: number) => number, x0: number, y0: number, span: number): number {
  let worst = 0;
  const visit = (px: number, py: number): void => {
    const e0 = at(px, py);
    const e1 = levelHeight(at, 1, px, py);
    const e2 = levelHeight(at, 2, px, py);
    const spread = Math.max(e0, e1, e2) - Math.min(e0, e1, e2);
    if (spread > worst) worst = spread;
  };
  for (let t = 0; t <= span; t++) {
    visit(x0 + t, y0);
    visit(x0 + t, y0 + span);
    visit(x0, y0 + t);
    visit(x0 + span, y0 + t);
  }
  return worst;
}

/**
 * Skirt depth for a node: at least `base`, and deep enough for its edges'
 * level spread. Morphing mixes the levels per vertex with factors that differ
 * a little along an edge, which can carry an edge somewhat outside that band;
 * 1.25x plus 2 m covers it (tests/unit/lodSeams.test.ts checks every pairing).
 */
export function skirtFor(base: number, spread: number): number {
  return Math.max(base, spread * 1.25 + 2);
}
