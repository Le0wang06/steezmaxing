import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { decodePngTile } from '../../tools/mountain-importer/nodeTiles.ts';
import { decodeTerrarium, decodeTerrariumPixels } from '../../src/geospatial/terrarium.ts';

const fixture = fileURLToPath(new URL('../fixtures/terrarium-13-1326-2934-mount-hood.png', import.meta.url));

describe('terrarium decoding', () => {
  it('decodes the formula', () => {
    expect(decodeTerrarium(128, 0, 0)).toBe(0);
    expect(decodeTerrarium(0, 0, 0)).toBe(-32768);
    expect(decodeTerrarium(141, 101, 128)).toBeCloseTo(3429.5, 6);
    expect(decodeTerrarium(127, 255, 128)).toBeCloseTo(-0.5, 6);
  });

  it('decodes RGB and RGBA buffers the same way', () => {
    const rgb = new Uint8Array(256 * 256 * 3);
    const rgba = new Uint8Array(256 * 256 * 4);
    for (let i = 0; i < 256 * 256; i++) {
      const [r, g, b] = [128 + (i % 7), i % 256, (i * 13) % 256];
      rgb.set([r, g, b], i * 3);
      rgba.set([r, g, b, 255], i * 4);
    }
    expect(decodeTerrariumPixels(rgb, 3)).toEqual(decodeTerrariumPixels(rgba, 4));
  });

  it('rejects a short buffer', () => {
    expect(() => decodeTerrariumPixels(new Uint8Array(10), 4)).toThrow(/expected/);
  });

  it('decodes a real tile: the summit of Mount Hood (3429 m)', () => {
    const heights = decodePngTile(readFileSync(fixture), 'fixture');
    expect(heights).toHaveLength(256 * 256);
    let max = -Infinity;
    let min = Infinity;
    for (const h of heights) {
      max = Math.max(max, h);
      min = Math.min(min, h);
    }
    expect(Math.abs(max - 3429)).toBeLessThan(25);
    expect(min).toBeGreaterThan(1000);
    // Spot values pinned from the decoded fixture.
    expect(heights[0]).toBeCloseTo(1796.785, 2);
    expect(heights[256 * 256 - 1]).toBeCloseTo(2681.008, 2);
  });
});
