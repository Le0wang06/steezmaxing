// Terrain refinement: cleans the artefacts out of a decoded zoom-13 elevation tile before anything
// else sees it.
//
// Measured on the real tiles (tools/terrain/refine-report.ts): the terrarium heights at zoom 13 are
// whole metres. On a 12 to 19 m pixel a slope of 2.5 m per pixel reads 2, 3, 2, 3 metres between
// neighbours, so the surface is a staircase whose facets alternate between about 9 and 14 degrees
// every pixel. The rider feels it as a buzz in the normal; the light shows it as stripes. A few
// pixels also stand metres off their neighbours on ground that is otherwise smooth (old voids filled
// badly in the source data).
//
// Three passes, all on the tile's own pixels:
//   1. spikes: on ridable ground, a pixel more than `spikeM` off the median of its 8 neighbours
//      takes that median;
//   2. dequantise: smooth, then pull every pixel back inside the half metre its whole-metre value
//      stands for, and repeat (projection onto the quantisation interval, so no height moves by more
//      than the data's own rounding, anywhere: cliffs and ridges keep their shape);
//   3. ridable smoothing: on slopes a rider holds (fading out between `rideDeg` and `rockDeg`), a
//      further smoothing that may move a height by at most `smoothClampM`, which takes out bumps a
//      single pixel wide and the facet creases they leave in the fall line.
// Each pass fades to nothing towards the tile's edge (`anchorPx`), so the outermost row and column of
// every tile are the raw data: two neighbouring tiles meet exactly as the data meets, whichever one
// was loaded or refined first, and no tile needs its neighbours.
//
// It runs once per tile where tiles enter the game (the terrain jobs, src/terrain/terrainJobs.ts), so
// the physics heightmap, every terrain mesh, the bakes and the start search all read the same refined
// heights: collision and the drawn ground cannot disagree about it.
//
// Pure, no three.js: runs in the terrain worker, on the main thread and in Node.

import { TILE_SIZE } from '../geospatial/tileMath.ts';

export const REFINE = {
  /** A pixel this far (m) off the median of its neighbours, on ridable ground, is a spike. */
  spikeM: 4,
  /** Smooth-and-project rounds of the dequantise pass. */
  dequantiseRounds: 8,
  /** Rounds of the ridable smoothing, and the most it may move a height (m). */
  smoothRounds: 4,
  smoothClampM: 1.2,
  /** The ridable smoothing is full below this slope and gone above rockDeg (degrees). */
  rideDeg: 32,
  rockDeg: 44,
  /** The dequantise pass fades in over this many pixels from the tile edge; the ridable smoothing over this many. */
  anchorQuantPx: 3,
  anchorSmoothPx: 10,
} as const;

/** True when every height of the tile is a whole number of metres (the source's rounding is 1 m). */
export function wholeMetres(h: Float32Array): boolean {
  for (let k = 0; k < h.length; k++) {
    const v = h[k] ?? 0;
    if (v !== Math.round(v)) return false;
  }
  return true;
}

/** Three-tap binomial blur (1, 2, 1) along rows then columns, edges clamped, `src` into `dst` via `tmp`. */
function blur(src: Float32Array, dst: Float32Array, tmp: Float32Array, n: number): void {
  for (let j = 0; j < n; j++) {
    const row = j * n;
    for (let i = 0; i < n; i++) {
      const a = src[row + (i > 0 ? i - 1 : 0)] ?? 0;
      const b = src[row + i] ?? 0;
      const c = src[row + (i < n - 1 ? i + 1 : n - 1)] ?? 0;
      tmp[row + i] = 0.25 * a + 0.5 * b + 0.25 * c;
    }
  }
  for (let j = 0; j < n; j++) {
    const up = (j > 0 ? j - 1 : 0) * n;
    const row = j * n;
    const down = (j < n - 1 ? j + 1 : n - 1) * n;
    for (let i = 0; i < n; i++) dst[row + i] = 0.25 * (tmp[up + i] ?? 0) + 0.5 * (tmp[row + i] ?? 0) + 0.25 * (tmp[down + i] ?? 0);
  }
}

/** Pixels from (i, j) to the nearest tile edge (0 on the outermost row or column). */
function edgeDist(i: number, j: number, n: number): number {
  return Math.min(i, j, n - 1 - i, n - 1 - j);
}

const smooth01 = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/**
 * The refined copy of a decoded tile (`raw` is left as it was). `spacingM` is the tile's metres per pixel
 * (it sets which slopes count as ridable). Tiles whose heights are not whole metres skip the dequantise pass.
 */
export function refineTile(raw: Float32Array, spacingM: number, n = TILE_SIZE): Float32Array {
  if (raw.length !== n * n) throw new Error(`refineTile expects ${n * n} heights, got ${raw.length}`);
  if (!(spacingM > 0) || !Number.isFinite(spacingM)) throw new Error(`refineTile needs a positive spacing, got ${spacingM}`);
  for (let k = 0; k < raw.length; k++) {
    if (!Number.isFinite(raw[k] ?? Number.NaN)) throw new Error(`refineTile: height ${k} is not finite`);
  }
  const quantised = wholeMetres(raw);
  const tanRide = Math.tan((REFINE.rideDeg * Math.PI) / 180);
  const tanRock = Math.tan((REFINE.rockDeg * Math.PI) / 180);
  const at = (a: Float32Array, i: number, j: number): number => a[Math.max(0, Math.min(n - 1, j)) * n + Math.max(0, Math.min(n - 1, i))] ?? 0;
  const grade = (a: Float32Array, i: number, j: number): number =>
    Math.hypot(at(a, i + 1, j) - at(a, i - 1, j), at(a, i, j + 1) - at(a, i, j - 1)) / (2 * spacingM);
  /** 1 on ground a rider holds, 0 on rock, from the gradient (rise per metre). */
  const ridable = (g: number): number => 1 - smooth01((g - tanRide) / (tanRock - tanRide));

  // 1. Spikes, on ridable ground only (a lone pinnacle on a face is real, or at least not ours to judge).
  const base = Float32Array.from(raw);
  const nb = new Float64Array(8);
  for (let j = 1; j < n - 1; j++) {
    for (let i = 1; i < n - 1; i++) {
      nb[0] = at(raw, i - 1, j - 1);
      nb[1] = at(raw, i, j - 1);
      nb[2] = at(raw, i + 1, j - 1);
      nb[3] = at(raw, i - 1, j);
      nb[4] = at(raw, i + 1, j);
      nb[5] = at(raw, i - 1, j + 1);
      nb[6] = at(raw, i, j + 1);
      nb[7] = at(raw, i + 1, j + 1);
      nb.sort();
      const med = 0.5 * ((nb[3] ?? 0) + (nb[4] ?? 0));
      const v = raw[j * n + i] ?? 0;
      if (Math.abs(v - med) <= REFINE.spikeM) continue;
      // The slope of the neighbours alone (the spike itself would read as steep).
      // Over a 3 x 3 block a plane's neighbours span at most 2 sqrt(2) pixels of its rise.
      const g = ((nb[7] ?? 0) - (nb[0] ?? 0)) / (2 * Math.SQRT2 * spacingM);
      if (g < tanRide) base[j * n + i] = med;
    }
  }

  // 2. Dequantise: smooth, then back inside +-0.5 m of each whole-metre value.
  const tmp = new Float32Array(n * n);
  const s = new Float32Array(n * n);
  const deq = Float32Array.from(base);
  if (quantised) {
    for (let r = 0; r < REFINE.dequantiseRounds; r++) {
      blur(deq, s, tmp, n);
      for (let k = 0; k < deq.length; k++) {
        const q = base[k] ?? 0;
        const v = s[k] ?? q;
        deq[k] = v < q - 0.5 ? q - 0.5 : v > q + 0.5 ? q + 0.5 : v;
      }
    }
  }

  // 3. Ridable smoothing around the dequantised surface, each height held within smoothClampM of it.
  const ride = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) ride[j * n + i] = ridable(grade(deq, i, j)) * REFINE.smoothClampM;
  const sm = Float32Array.from(deq);
  for (let r = 0; r < REFINE.smoothRounds; r++) {
    blur(sm, s, tmp, n);
    for (let k = 0; k < sm.length; k++) {
      const d0 = deq[k] ?? 0;
      const lim = ride[k] ?? 0;
      const v = (s[k] ?? d0) - d0;
      sm[k] = d0 + (v < -lim ? -lim : v > lim ? lim : v);
    }
  }

  // Anchor every pass to the raw data at the tile's edge.
  const out = new Float32Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      const e = edgeDist(i, j, n);
      const wq = Math.min(1, e / REFINE.anchorQuantPx);
      const ws = smooth01(e / REFINE.anchorSmoothPx);
      const r0 = raw[k] ?? 0;
      const b = base[k] ?? r0;
      const d = deq[k] ?? b;
      const v = sm[k] ?? d;
      out[k] = r0 + wq * (b - r0 + (d - b)) + ws * (v - d);
    }
  }
  return out;
}

/** Metres per pixel of tile row `ty` at a zoom (Web Mercator, at the tile's middle latitude). */
export function tileSpacing(zoom: number, ty: number): number {
  const rows = 2 ** zoom;
  const y = (ty + 0.5) / rows;
  const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * y)));
  return (40_075_016.686 * Math.cos(lat)) / (TILE_SIZE * rows);
}
