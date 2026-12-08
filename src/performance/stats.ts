// Frame-time statistics shared by the in-game probe and the benchmark spec.
// Pure functions: no DOM, no Three.js, so they run in Node and in unit tests.

/** A frame over this is a hitch (two missed frames at 60 Hz). */
export const HITCH_MS = 25;
/** A frame over this breaks the budget's "no single frame over 50 ms" rule. */
export const SEVERE_MS = 50;
/** Frame budgets drawn on charts and counted in summaries: 120 Hz, 60 Hz, hitch, severe. */
export const BUDGET_LINES_MS: readonly number[] = [1000 / 120, 1000 / 60, HITCH_MS, SEVERE_MS];

export interface Distribution {
  readonly count: number;
  readonly mean: number;
  readonly min: number;
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly max: number;
}

const EMPTY: Distribution = { count: 0, mean: 0, min: 0, p50: 0, p95: 0, p99: 0, max: 0 };

/**
 * Nearest-rank percentile of an ascending array (p in 0..100): the smallest
 * value with at least p% of the values at or below it. 0 for an empty array.
 */
export function percentile(sorted: ArrayLike<number>, p: number): number {
  const n = sorted.length;
  if (n === 0) return 0;
  if (!(p > 0)) return sorted[0] ?? 0;
  const rank = Math.min(n, Math.ceil((Math.min(p, 100) / 100) * n));
  return sorted[rank - 1] ?? 0;
}

/** Count, mean, min, p50, p95, p99 and max of the finite values (NaN entries are skipped). */
export function distribution(values: ArrayLike<number>): Distribution {
  const finite: number[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v !== undefined && Number.isFinite(v)) finite.push(v);
  }
  if (finite.length === 0) return EMPTY;
  finite.sort((a, b) => a - b);
  let sum = 0;
  for (const v of finite) sum += v;
  return {
    count: finite.length,
    mean: sum / finite.length,
    min: finite[0] ?? 0,
    p50: percentile(finite, 50),
    p95: percentile(finite, 95),
    p99: percentile(finite, 99),
    max: finite[finite.length - 1] ?? 0,
  };
}

/** How many values are strictly over `limit`. */
export function countOver(values: ArrayLike<number>, limit: number): number {
  let n = 0;
  for (let i = 0; i < values.length; i++) if ((values[i] ?? 0) > limit) n++;
  return n;
}

/** Rounds every number in a distribution to `digits` decimals, for reports. */
export function rounded(d: Distribution, digits = 2): Distribution {
  const k = 10 ** digits;
  const r = (v: number): number => Math.round(v * k) / k;
  return { count: d.count, mean: r(d.mean), min: r(d.min), p50: r(d.p50), p95: r(d.p95), p99: r(d.p99), max: r(d.max) };
}

/** Least-squares slope of y over x (units of y per unit of x); 0 with fewer than two distinct x. */
export function slope(x: ArrayLike<number>, y: ArrayLike<number>): number {
  const n = Math.min(x.length, y.length);
  let sx = 0;
  let sy = 0;
  let m = 0;
  for (let i = 0; i < n; i++) {
    const xi = x[i];
    const yi = y[i];
    if (xi === undefined || yi === undefined || !Number.isFinite(xi) || !Number.isFinite(yi)) continue;
    sx += xi;
    sy += yi;
    m++;
  }
  if (m < 2) return 0;
  const mx = sx / m;
  const my = sy / m;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const xi = x[i];
    const yi = y[i];
    if (xi === undefined || yi === undefined || !Number.isFinite(xi) || !Number.isFinite(yi)) continue;
    num += (xi - mx) * (yi - my);
    den += (xi - mx) * (xi - mx);
  }
  return den > 0 ? num / den : 0;
}
