import { describe, expect, it } from 'vitest';
import { SUN_WHITE_BALANCE, sunLightColour } from '../../src/render/atmosphere.ts';
import { SHAPE_AMOUNT, SHAPE_PIVOT, highlightShape } from '../../src/render/grade.ts';

const encode = (c: number): number => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
const decode = (y: number): number => (y <= 0.04045 ? y / 12.92 : Math.pow((y + 0.055) / 1.055, 2.4));

describe('highlightShape', () => {
  it('leaves shade and mid-tones alone (the per-spawn drops cannot go darker)', () => {
    for (let y = 0; y <= 0.62; y += 0.01) {
      const l = decode(y);
      expect(Math.abs(encode(highlightShape(l)) - y) * 255).toBeLessThan(0.6);
    }
  });

  it('is monotonic and stays inside 0..1', () => {
    let prev = -1;
    for (let k = 0; k <= 2000; k++) {
      const out = highlightShape(k / 2000);
      expect(out).toBeGreaterThanOrEqual(prev);
      expect(out).toBeGreaterThanOrEqual(0);
      expect(out).toBeLessThanOrEqual(1);
      prev = out;
    }
    expect(SHAPE_AMOUNT * 0.446).toBeLessThan(1);
  });

  it('stretches the sunlit-snow band: a slope 6 levels darker than the pivot comes out about 11 darker', () => {
    const at = (y: number) => encode(highlightShape(decode(y))) * 255;
    expect(at(SHAPE_PIVOT)).toBeCloseTo(SHAPE_PIVOT * 255, 3);
    const d = SHAPE_PIVOT * 255 - at(SHAPE_PIVOT - 6 / 255);
    expect(d).toBeGreaterThan(10);
    expect(d).toBeLessThan(12);
  });
});

describe('sunLightColour', () => {
  it('keeps the luminance and pulls the low sun part way to white', () => {
    const t: [number, number, number] = [0.86, 0.69, 0.63];
    const raw = t.map((v) => v / 0.86);
    const out = sunLightColour(t);
    const lum = (c: readonly number[]) => 0.2126 * (c[0] ?? 0) + 0.7152 * (c[1] ?? 0) + 0.0722 * (c[2] ?? 0);
    expect(lum(out)).toBeCloseTo(lum(raw), 6);
    const spreadRaw = (raw[0] ?? 0) - (raw[2] ?? 0);
    expect(out[0] - out[2]).toBeCloseTo(spreadRaw * (1 - SUN_WHITE_BALANCE), 6);
    expect(out[0]).toBeGreaterThan(out[1]);
    expect(out[1]).toBeGreaterThan(out[2]);
  });
});
