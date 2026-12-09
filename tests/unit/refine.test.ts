// Terrain refinement (src/terrain/refine.ts). On a whole-metre staircase (the zoom-13 source's rounding,
// built here from a smooth slope) it takes out the facet buzz without moving any height further than the
// rounding plus the ridable smoothing allow. On the real Mount Hood tile (sub-metre data) it smooths the
// ridable ground, takes out spikes, leaves every tile's edge exactly as the data has it (so tiles meet
// whatever order they load in), and is deterministic.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { REFINE, refineTile, tileSpacing, wholeMetres } from '../../src/terrain/refine.ts';
import { TILE_SIZE } from '../../src/geospatial/tileMath.ts';
import { decodePngTile } from '../../tools/mountain-importer/nodeTiles.ts';

const FIXTURE = fileURLToPath(new URL('../fixtures/terrarium-13-1326-2934-mount-hood.png', import.meta.url));
const raw = decodePngTile(readFileSync(FIXTURE), 'mount-hood');
const SP = tileSpacing(13, 2934);
const N = TILE_SIZE;

/** Mean change in facet slope between neighbouring pixels (degrees), on ground under 32 degrees. */
function facetJitter(h: Float32Array): number {
  const at = (i: number, j: number): number => h[j * N + i] ?? 0;
  let sum = 0;
  let n = 0;
  for (let j = 2; j < N - 2; j++) {
    for (let i = 2; i < N - 2; i++) {
      const g = Math.hypot(at(i + 1, j) - at(i - 1, j), at(i, j + 1) - at(i, j - 1)) / (2 * SP);
      if (g > Math.tan((32 * Math.PI) / 180)) continue;
      const a0 = Math.atan((at(i, j) - at(i - 1, j)) / SP);
      const a1 = Math.atan((at(i + 1, j) - at(i, j)) / SP);
      sum += Math.abs(a1 - a0);
      n++;
    }
  }
  return ((sum / n) * 180) / Math.PI;
}

describe('terrain refinement', () => {
  const out = refineTile(raw, SP);

  it('smooths the facet jitter of the real tile on ridable ground', () => {
    expect(facetJitter(out)).toBeLessThan(facetJitter(raw) * 0.9);
  });

  describe('on a whole-metre staircase', () => {
    // A 10 degree slope with gentle relief, rounded to whole metres as the zoom-13 source is.
    const smooth = new Float32Array(N * N);
    const stairs = new Float32Array(N * N);
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const v = 1500 - Math.tan((10 * Math.PI) / 180) * j * SP + 6 * Math.sin(i * 0.05) * Math.cos(j * 0.04);
        smooth[j * N + i] = v;
        stairs[j * N + i] = Math.round(v);
      }
    }
    const fixed = refineTile(stairs, SP);

    it('recognises the rounding and removes it', () => {
      expect(wholeMetres(stairs)).toBe(true);
      expect(wholeMetres(fixed)).toBe(false);
    });

    it('cuts the facet jitter by more than half', () => {
      expect(facetJitter(fixed)).toBeLessThan(facetJitter(stairs) * 0.5);
    });

    it('lands closer to the true smooth surface than the staircase was', () => {
      let errStairs = 0;
      let errFixed = 0;
      for (let k = 0; k < smooth.length; k++) {
        errStairs += Math.abs((stairs[k] ?? 0) - (smooth[k] ?? 0));
        errFixed += Math.abs((fixed[k] ?? 0) - (smooth[k] ?? 0));
      }
      expect(errFixed).toBeLessThan(errStairs);
    });

    it('moves no height further than the rounding plus the ridable smoothing clamp', () => {
      let worst = 0;
      for (let k = 0; k < stairs.length; k++) worst = Math.max(worst, Math.abs((fixed[k] ?? 0) - (stairs[k] ?? 0)));
      expect(worst).toBeLessThanOrEqual(0.5 + REFINE.smoothClampM + 1e-4);
    });
  });

  it('keeps every tile edge exactly as the data (tiles meet in any load order)', () => {
    for (let k = 0; k < N; k++) {
      for (const idx of [k, (N - 1) * N + k, k * N, k * N + N - 1]) expect(out[idx]).toBe(raw[idx]);
    }
  });

  it('on the real tile, moves past the smoothing clamp only where a pixel was a spike (under 2% of pixels)', () => {
    let large = 0;
    for (let k = 0; k < raw.length; k++) if (Math.abs((out[k] ?? 0) - (raw[k] ?? 0)) > REFINE.smoothClampM + 1e-4) large++;
    expect(large).toBeLessThan(raw.length * 0.02);
  });

  it('is deterministic and leaves its input alone', () => {
    const copy = Float32Array.from(raw);
    const again = refineTile(raw, SP);
    expect(Array.from(again)).toEqual(Array.from(out));
    expect(Array.from(raw)).toEqual(Array.from(copy));
  });

  it('takes a lone spike on gentle ground down to its neighbours', () => {
    const flat = new Float32Array(N * N);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) flat[j * N + i] = 1000 + Math.round(0.1 * i);
    flat[100 * N + 100] = 1030;
    const r = refineTile(flat, SP);
    expect(Math.abs((r[100 * N + 100] ?? 0) - 1010)).toBeLessThan(1.5);
  });

  it('rejects malformed input', () => {
    expect(() => refineTile(new Float32Array(10), SP)).toThrow();
    expect(() => refineTile(raw, 0)).toThrow();
    const bad = Float32Array.from(raw);
    bad[5] = Number.NaN;
    expect(() => refineTile(bad, SP)).toThrow();
  });
});
