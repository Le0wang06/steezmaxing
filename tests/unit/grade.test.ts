import { describe, expect, it } from 'vitest';
import { SUN_WHITE, SUN_WHITE_BALANCE, sunLightColour } from '../../src/rendering/atmosphere.ts';
import { SHAPE_LIFT, SHAPE_PIVOT, highlightShape } from '../../src/rendering/grade.ts';

const encode = (c: number): number => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
const decode = (y: number): number => (y <= 0.04045 ? y / 12.92 : Math.pow((y + 0.055) / 1.055, 2.4));

describe('highlightShape', () => {
  it('leaves shade and mid-tones alone (the per-spawn drops cannot go darker)', () => {
    for (let y = 0; y <= SHAPE_PIVOT - 0.21; y += 0.01) {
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
  });

  it('stretches the sunlit-snow band: two slopes 6 levels apart about the pivot come out about 11 apart', () => {
    const at = (y: number) => encode(highlightShape(decode(y))) * 255;
    expect(at(SHAPE_PIVOT) - SHAPE_PIVOT * 255).toBeCloseTo(SHAPE_LIFT * 255, 3);
    const d = at(SHAPE_PIVOT + 3 / 255) - at(SHAPE_PIVOT - 3 / 255);
    expect(d).toBeGreaterThan(10);
    expect(d).toBeLessThan(12);
  });

  it('keeps the band about where it was: averaged over 40 levels either side of the pivot it moves by under 4', () => {
    let sum = 0;
    let n = 0;
    const p = Math.round(SHAPE_PIVOT * 255);
    for (let v = p - 40; v <= Math.min(255, p + 40); v++) {
      sum += encode(highlightShape(decode(v / 255))) * 255 - v;
      n++;
    }
    expect(Math.abs(sum / n)).toBeLessThan(4);
  });
});

describe('sunLightColour', () => {
  const lum = (c: readonly number[]) => 0.2126 * (c[0] ?? 0) + 0.7152 * (c[1] ?? 0) + 0.0722 * (c[2] ?? 0);

  it('keeps the luminance and pulls the low sun part way to the warm white', () => {
    const t: [number, number, number] = [0.86, 0.69, 0.63];
    const raw = t.map((v) => v / 0.86);
    const out = sunLightColour(t);
    expect(lum(out)).toBeCloseTo(lum(raw), 6);
    const k = lum(raw) / lum(SUN_WHITE);
    for (let i = 0; i < 3; i++) {
      const target = (SUN_WHITE[i] ?? 1) * k;
      expect(out[i] ?? 0).toBeCloseTo((raw[i] ?? 0) + (target - (raw[i] ?? 0)) * SUN_WHITE_BALANCE, 6);
    }
  });

  it('is warm and leans yellow, not pink: red over green over blue, and green nearer red than the salmon sun', () => {
    // The model's 15-20 degree sun: salmon, its green close to its blue (ozone), which read magenta on snow.
    const t: [number, number, number] = [0.87, 0.705, 0.646];
    const raw = t.map((v) => v / 0.87);
    const out = sunLightColour(t);
    expect(out[0]).toBeGreaterThan(out[1]);
    expect(out[1]).toBeGreaterThan(out[2]);
    // Hue: where green sits between blue (0) and red (1). Salmon is low; a yellow-white is at least half way.
    const hue = (c: readonly number[]) => ((c[1] ?? 0) - (c[2] ?? 0)) / ((c[0] ?? 0) - (c[2] ?? 0));
    expect(hue(raw)).toBeLessThan(0.3);
    expect(hue(out)).toBeGreaterThan(0.45);
    // Still clearly warmer than white, and nowhere near cream.
    expect(out[0] / out[2]).toBeGreaterThan(1.1);
    expect(out[0] / out[2]).toBeLessThan(1.3);
  });
});
