// The goggle lens: a smooth curved patch laid just in front of the goggle
// band, inside a rounded-rectangle outline. Cutting the lens out of the band's
// own triangles gave a jagged edge, and the band's facets broke the mirror's
// reflection into a starburst. The patch follows a smooth quadratic surface
// fitted to the band's front instead, so its edge is clean and its reflection
// one unbroken sweep of sky and snow.

import { BufferAttribute, BufferGeometry, Uint16BufferAttribute } from 'three';
import type { GarmentGeometry } from '../character/outfit.ts';
import { LANDMARKS } from '../character/wardrobe.ts';

export const LENS = {
  /** Half width (m), and the inset from the band's top and bottom (m). */
  halfWidth: 0.09,
  inset: 0.009,
  /** Squareness of the outline: 2 is an ellipse, higher is a squarer rounded rectangle. */
  squareness: 5,
  /** Stand-off in front of the band (m). */
  standOff: 0.0025,
  /** Grid resolution across and up. */
  cols: 28,
  rows: 10,
  /** Band vertices this far outside the lens outline still count for the fitted surface (m). */
  fitMargin: 0.015,
} as const;

/**
 * Builds the lens over the front of `band` (bind space), skinned rigidly to
 * bone `head`. Returns null when the band has no front to sample.
 */
export function buildLensPatch(band: GarmentGeometry, head: number): BufferGeometry | null {
  const yLow = LANDMARKS.goggleBottom + LENS.inset;
  const yHigh = LANDMARKS.goggleTop - LENS.inset;
  const yMid = (yLow + yHigh) / 2;
  const halfH = (yHigh - yLow) / 2;
  // Front-facing band vertices over the lens.
  const front: number[] = [];
  const bp = band.positions;
  for (let i = 0; i < bp.length / 3; i++) {
    const x = bp[i * 3] ?? 0;
    const y = bp[i * 3 + 1] ?? 0;
    if ((bp[i * 3 + 2] ?? 0) > 0.02 && (band.normals[i * 3 + 2] ?? 0) > 0.2 && Math.abs(x) < LENS.halfWidth + LENS.fitMargin && Math.abs(y - yMid) < halfH + LENS.fitMargin) front.push(i);
  }
  const surface = fitSurface(bp, front, yMid);
  if (!surface) return null;
  // Clear the band's facets that stand proud of the fitted surface, so none pokes through.
  let proud = 0;
  for (const i of front) proud = Math.max(proud, (bp[i * 3 + 2] ?? 0) - surface(bp[i * 3] ?? 0, bp[i * 3 + 1] ?? 0));
  const standOff = LENS.standOff + proud;

  const cols = LENS.cols;
  const rows = LENS.rows;
  const count = (cols + 1) * (rows + 1);
  const pos = new Float32Array(count * 3);
  const p = LENS.squareness;
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= cols; c++) {
      // Square grid to the rounded-rectangle outline: scale each ray from the centre to the outline.
      const u = (c / cols) * 2 - 1;
      const v = (r / rows) * 2 - 1;
      const m = Math.max(Math.abs(u), Math.abs(v));
      let x = 0;
      let y = 0;
      if (m > 1e-9) {
        const du = u / m;
        const dv = v / m;
        const rho = (Math.abs(du) ** p + Math.abs(dv) ** p) ** (-1 / p);
        x = du * rho * m * LENS.halfWidth;
        y = dv * rho * m * halfH;
      }
      y += yMid;
      const z = surface(x, y);
      const k = (r * (cols + 1) + c) * 3;
      pos[k] = x;
      pos[k + 1] = y;
      pos[k + 2] = z + standOff;
    }
  }
  const index = new Uint32Array(cols * rows * 6);
  let n = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = r * (cols + 1) + c;
      const b = a + 1;
      const d = a + cols + 1;
      const e = d + 1;
      // Counter-clockwise seen from the front (+z).
      index.set([a, b, e, a, e, d], n);
      n += 6;
    }
  }
  const si = new Uint16Array(count * 4);
  const sw = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    si[i * 4] = head;
    sw[i * 4] = 1;
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(pos, 3));
  geo.setIndex(new BufferAttribute(index, 1));
  geo.computeVertexNormals();
  geo.setAttribute('skinIndex', new Uint16BufferAttribute(si, 4));
  geo.setAttribute('skinWeight', new BufferAttribute(sw, 4));
  return geo;
}

/**
 * Least-squares fit z = a + bx + cy + dx^2 + ey^2 + fxy over the given band
 * vertices (y measured from yMid). Returns null when the fit is degenerate.
 */
function fitSurface(bp: ArrayLike<number>, ids: readonly number[], yMid: number): ((x: number, y: number) => number) | null {
  if (ids.length < 12) return null;
  const n = 6;
  const ata = new Float64Array(n * n);
  const atb = new Float64Array(n);
  const row = new Float64Array(n);
  for (const i of ids) {
    const x = bp[i * 3] ?? 0;
    const y = (bp[i * 3 + 1] ?? 0) - yMid;
    const z = bp[i * 3 + 2] ?? 0;
    row.set([1, x, y, x * x, y * y, x * y]);
    for (let r = 0; r < n; r++) {
      atb[r] = (atb[r] ?? 0) + (row[r] ?? 0) * z;
      for (let c = 0; c < n; c++) ata[r * n + c] = (ata[r * n + c] ?? 0) + (row[r] ?? 0) * (row[c] ?? 0);
    }
  }
  const k = solve(ata, atb, n);
  if (!k) return null;
  const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = k;
  return (x, y) => {
    const v = y - yMid;
    return a + b * x + c * v + d * x * x + e * v * v + f * x * v;
  };
}

/** Gaussian elimination with partial pivoting; null if singular. */
function solve(m: Float64Array, rhs: Float64Array, n: number): number[] | null {
  const a = Float64Array.from(m);
  const b = Float64Array.from(rhs);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(a[r * n + col] ?? 0) > Math.abs(a[piv * n + col] ?? 0)) piv = r;
    if (Math.abs(a[piv * n + col] ?? 0) < 1e-14) return null;
    if (piv !== col) {
      for (let c = 0; c < n; c++) {
        const t = a[col * n + c] ?? 0;
        a[col * n + c] = a[piv * n + c] ?? 0;
        a[piv * n + c] = t;
      }
      const t = b[col] ?? 0;
      b[col] = b[piv] ?? 0;
      b[piv] = t;
    }
    for (let r = col + 1; r < n; r++) {
      const f = (a[r * n + col] ?? 0) / (a[col * n + col] ?? 1);
      for (let c = col; c < n; c++) a[r * n + c] = (a[r * n + c] ?? 0) - f * (a[col * n + c] ?? 0);
      b[r] = (b[r] ?? 0) - f * (b[col] ?? 0);
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let sum = b[r] ?? 0;
    for (let c = r + 1; c < n; c++) sum -= (a[r * n + c] ?? 0) * (x[c] ?? 0);
    x[r] = sum / (a[r * n + r] ?? 1);
  }
  return x;
}
