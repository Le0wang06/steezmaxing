// Motion jitter: how far each drawn frame sits off the smooth path through its
// neighbours. Pure functions over recorded columns: no DOM, no Three.js, so they
// run in Node and in unit tests.
//
// For frame i drawn at time t[i], the smooth expectation is the straight line (for
// a position) or the shortest rotation (for an orientation) from frame i-1 to
// frame i+1, sampled at t[i]. Smooth motion sits on it to within a fraction of a
// millimetre at 120 Hz (a carve's 10 m/s^2 bends the path by a*dt1*dt2/2, 0.35 mm),
// whatever the frame times are. A rider drawn at the latest physics step instead
// of the blended one sits up to one step (25 cm at 30 m/s) off it; a spring fed a
// noisy target, a hard clamp, or a pose that snaps shows the same way. This is the
// second difference of the motion, normalised for uneven frame times, in the
// units the eye sees: millimetres, milliradians and screen pixels.

/** Columns of one frame stream. `ok[i]` says frame i may be compared with its neighbours. */
export interface Track3 {
  readonly t: ArrayLike<number>;
  readonly x: ArrayLike<number>;
  readonly y: ArrayLike<number>;
  readonly z: ArrayLike<number>;
}

export interface TrackQuat extends Track3 {
  readonly w: ArrayLike<number>;
}

function at(a: ArrayLike<number>, i: number): number {
  const v = a[i];
  return v === undefined ? Number.NaN : v;
}

/** Where t[i] falls between t[i-1] and t[i+1] (0..1), or NaN when the times do not advance. */
function fraction(t: ArrayLike<number>, i: number): number {
  const t0 = at(t, i - 1);
  const t1 = at(t, i);
  const t2 = at(t, i + 1);
  const span = t2 - t0;
  if (!(span > 0) || !(t1 >= t0) || !(t1 <= t2)) return Number.NaN;
  return (t1 - t0) / span;
}

/**
 * Per frame, the distance of point i from the line between points i-1 and i+1 at frame i's time
 * (the units of x, y, z). NaN at the ends, where `ok` rules a frame or a neighbour out, or where
 * any value is missing. `y` may be all zeros for a 2D track (screen positions).
 */
export function pathDeviation(track: Track3, ok: (i: number) => boolean): Float64Array {
  const n = Math.min(track.t.length, track.x.length, track.y.length, track.z.length);
  const out = new Float64Array(n).fill(Number.NaN);
  for (let i = 1; i + 1 < n; i++) {
    if (!ok(i - 1) || !ok(i) || !ok(i + 1)) continue;
    const f = fraction(track.t, i);
    if (!Number.isFinite(f)) continue;
    let sum = 0;
    for (const c of [track.x, track.y, track.z]) {
      const a = at(c, i - 1);
      const b = at(c, i + 1);
      const d = at(c, i) - (a + (b - a) * f);
      sum += d * d;
    }
    const dev = Math.sqrt(sum);
    out[i] = Number.isFinite(dev) ? dev : Number.NaN;
  }
  return out;
}

/**
 * Per frame, the angle (radians) between rotation i and the shortest rotation from i-1 to i+1 at
 * frame i's time (slerp). Quaternions need not be normalised; q and -q are the same rotation.
 */
export function rotationDeviation(track: TrackQuat, ok: (i: number) => boolean): Float64Array {
  const n = Math.min(track.t.length, track.x.length, track.y.length, track.z.length, track.w.length);
  const out = new Float64Array(n).fill(Number.NaN);
  const q = (i: number): [number, number, number, number] | null => {
    const x = at(track.x, i);
    const y = at(track.y, i);
    const z = at(track.z, i);
    const w = at(track.w, i);
    const len = Math.hypot(x, y, z, w);
    if (!(len > 1e-9)) return null;
    return [x / len, y / len, z / len, w / len];
  };
  for (let i = 1; i + 1 < n; i++) {
    if (!ok(i - 1) || !ok(i) || !ok(i + 1)) continue;
    const f = fraction(track.t, i);
    const a = q(i - 1);
    const b = q(i + 1);
    const c = q(i);
    if (!Number.isFinite(f) || !a || !b || !c) continue;
    const s = slerp(a, b, f);
    const dot = Math.min(1, Math.abs(s[0] * c[0] + s[1] * c[1] + s[2] * c[2] + s[3] * c[3]));
    out[i] = 2 * Math.acos(dot);
  }
  return out;
}

/** Spherical interpolation of unit quaternions a to b by f, through the nearer of b and -b. */
export function slerp(a: readonly number[], b: readonly number[], f: number): [number, number, number, number] {
  let bx = b[0] ?? 0;
  let by = b[1] ?? 0;
  let bz = b[2] ?? 0;
  let bw = b[3] ?? 1;
  const ax = a[0] ?? 0;
  const ay = a[1] ?? 0;
  const az = a[2] ?? 0;
  const aw = a[3] ?? 1;
  let cos = ax * bx + ay * by + az * bz + aw * bw;
  if (cos < 0) {
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
    cos = -cos;
  }
  let ka: number;
  let kb: number;
  if (cos > 0.9995) {
    ka = 1 - f;
    kb = f;
  } else {
    const theta = Math.acos(cos);
    const sin = Math.sin(theta);
    ka = Math.sin((1 - f) * theta) / sin;
    kb = Math.sin(f * theta) / sin;
  }
  const x = ax * ka + bx * kb;
  const y = ay * ka + by * kb;
  const z = az * ka + bz * kb;
  const w = aw * ka + bw * kb;
  const len = Math.hypot(x, y, z, w) || 1;
  return [x / len, y / len, z / len, w / len];
}

/** How many of the finite values are strictly over `limit`. */
export function countFiniteOver(values: ArrayLike<number>, limit: number): number {
  let n = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v !== undefined && Number.isFinite(v) && v > limit) n++;
  }
  return n;
}

/**
 * The display's own beat under a stream of frame timestamps (seconds): each frame moved to its vsync
 * tick. Browsers stamp a frame when its work begins, and on the studio's 120 Hz Mac that stamp wobbles
 * by up to a millisecond either side of the steady refresh (about one frame in nine comes 7.4 ms after
 * the last and the next 9.3 ms after it) while the screen still shows each frame on the beat. Motion
 * judged against the stamps then looks smooth when it is not: a world advanced by the wobbling gap
 * reaches the glass a millisecond early or late, 26 mm at 94 km/h. Each gap counts as whole refreshes
 * of the median gap (a dropped frame counts two), and the beat's phase and period are the least-squares
 * fit of the stamps to those counts. A gap over `restartGap` seconds (a pause) starts a new fit.
 */
export function displayBeat(t: ArrayLike<number>, restartGap = 0.25): Float64Array {
  const n = t.length;
  const out = new Float64Array(n);
  const gaps: number[] = [];
  for (let i = 1; i < n; i++) {
    const g = at(t, i) - at(t, i - 1);
    if (g > 0 && g < restartGap) gaps.push(g);
  }
  if (gaps.length === 0) {
    for (let i = 0; i < n; i++) out[i] = at(t, i);
    return out;
  }
  gaps.sort((a, b) => a - b);
  const median = gaps[Math.floor(gaps.length / 2)] as number;
  let start = 0;
  while (start < n) {
    let end = start + 1;
    while (end < n && at(t, end) - at(t, end - 1) < restartGap) end++;
    // Ticks counted from the segment's first frame.
    const k = new Float64Array(end - start);
    for (let i = start + 1; i < end; i++) k[i - start] = (k[i - start - 1] as number) + Math.max(1, Math.round((at(t, i) - at(t, i - 1)) / median));
    let mk = 0;
    let mt = 0;
    for (let i = start; i < end; i++) {
      mk += k[i - start] as number;
      mt += at(t, i);
    }
    mk /= end - start;
    mt /= end - start;
    let sxy = 0;
    let sxx = 0;
    for (let i = start; i < end; i++) {
      const dk = (k[i - start] as number) - mk;
      sxy += dk * (at(t, i) - mt);
      sxx += dk * dk;
    }
    const period = sxx > 0 ? sxy / sxx : median;
    for (let i = start; i < end; i++) out[i] = mt + ((k[i - start] as number) - mk) * period;
    start = end;
  }
  return out;
}
