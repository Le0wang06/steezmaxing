import { describe, expect, it } from 'vitest';
import { frameTimeChartSvg } from '../../src/performance/chart.ts';
import { perfRequested } from '../../src/performance/probe.ts';
import { countOver, distribution, percentile, rounded, slope } from '../../src/performance/stats.ts';

describe('percentile', () => {
  it('uses the nearest rank', () => {
    const s = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect(percentile(s, 50)).toBe(5);
    expect(percentile(s, 95)).toBe(10);
    expect(percentile(s, 99)).toBe(10);
    expect(percentile(s, 10)).toBe(1);
    expect(percentile(s, 0)).toBe(1);
    expect(percentile(s, 100)).toBe(10);
  });

  it('is 0 for no values', () => {
    expect(percentile([], 50)).toBe(0);
  });

  it('finds the one slow frame in a hundred at p99 only when it is in the top 1%', () => {
    const frames = Array.from({ length: 100 }, (_, i) => (i === 37 ? 80 : 8.3)).sort((a, b) => a - b);
    expect(percentile(frames, 99)).toBe(8.3);
    expect(percentile(frames, 100)).toBe(80);
    const two = Array.from({ length: 100 }, (_, i) => (i < 2 ? 80 : 8.3)).sort((a, b) => a - b);
    expect(percentile(two, 99)).toBe(80);
  });
});

describe('distribution', () => {
  it('skips NaN and reports the spread', () => {
    const d = distribution([4, Number.NaN, 2, 8, 6]);
    expect(d.count).toBe(4);
    expect(d.mean).toBe(5);
    expect(d.min).toBe(2);
    expect(d.p50).toBe(4);
    expect(d.max).toBe(8);
  });

  it('is all zeros for nothing', () => {
    expect(distribution([])).toEqual({ count: 0, mean: 0, min: 0, p50: 0, p95: 0, p99: 0, max: 0 });
  });

  it('rounds for reports', () => {
    expect(rounded(distribution([1 / 3]), 2).p50).toBe(0.33);
  });
});

describe('countOver and slope', () => {
  it('counts strictly over the limit', () => {
    expect(countOver([10, 25, 25.1, 60], 25)).toBe(2);
  });

  it('fits a straight line', () => {
    expect(slope([0, 1, 2, 3], [5, 7, 9, 11])).toBeCloseTo(2, 10);
    expect(slope([1, 1], [3, 4])).toBe(0);
    expect(slope([0, 1, 2], [1, Number.NaN, 5])).toBeCloseTo(2, 10);
  });
});

describe('perfRequested', () => {
  it('needs perf=1', () => {
    expect(perfRequested('?perf=1')).toBe(true);
    expect(perfRequested('?peak=x&perf=1&quality=high')).toBe(true);
    expect(perfRequested('?perf=0')).toBe(false);
    expect(perfRequested('')).toBe(false);
  });
});

describe('frameTimeChartSvg', () => {
  const t = Array.from({ length: 600 }, (_, i) => i / 120);
  const frameMs = t.map((_, i) => (i === 300 ? 70 : 8.3));
  const svg = frameTimeChartSvg({
    title: 'Test <run> & "quotes"',
    subtitle: 'sub',
    t,
    frameMs,
    cpuMs: frameMs.map((v) => v / 2),
    hitches: [{ t: 2.5, ms: 70, cause: 'shader compile (SteezGrade)' }],
  });

  it('is a standalone SVG with escaped text', () => {
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(svg.trim().endsWith('</svg>')).toBe(true);
    expect(svg).toContain('Test &lt;run&gt; &amp; &quot;quotes&quot;');
  });

  it('draws the budget lines and marks the hitch with its cause', () => {
    expect(svg).toContain('8.3 ms');
    expect(svg).toContain('16.7 ms');
    expect(svg).toContain('25 ms');
    expect(svg).toContain('50 ms');
    expect(svg).toContain('<circle');
    expect(svg).toContain('shader compile (SteezGrade)');
    expect(svg).toContain('#dc2626');
  });

  it('copes with no frames', () => {
    const empty = frameTimeChartSvg({ title: 'x', subtitle: 'y', t: [], frameMs: [], cpuMs: [], hitches: [] });
    expect(empty).toContain('</svg>');
    expect(empty).not.toContain('NaN');
  });
});
