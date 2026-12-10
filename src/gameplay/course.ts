// A race course down the fall line: the centre line, the gates along it and
// the finish. Pure (no rendering, no DOM), so the same course exists in the
// browser, in tests and in the offline scripts.
//
// The centre line is the start spot's traced fall line (startPoint.ts). The
// finish sits where that line has dropped COURSE.targetDropM, or at its end
// when the mountain has less. Gates stand every COURSE.gateSpacingM along the
// line, alternating either side of it, so a fast line still has to turn.

export interface LinePoint {
  readonly x: number;
  readonly z: number;
  readonly y: number;
}

export interface CoursePoint extends LinePoint {
  /** Distance along the line from the start, metres. */
  readonly s: number;
}

/** A line across the course that the rider crosses (a gate or the finish). */
export interface CourseLine {
  /** Centre of the opening. */
  readonly x: number;
  readonly z: number;
  /** Altitude of the centre line at this point (approximate; renderers resample the ground). */
  readonly y: number;
  /** Distance along the centre line, metres. */
  readonly s: number;
  /** Unit horizontal direction of travel through the opening. */
  readonly dirX: number;
  readonly dirZ: number;
  /** Half the width of the opening: the flags stand this far either side of the centre. */
  readonly halfWidth: number;
}

export interface Gate extends CourseLine {
  readonly index: number;
  /** Signed offset of the opening from the centre line (positive = right of travel). */
  readonly offset: number;
}

export interface Course {
  readonly line: readonly CoursePoint[];
  readonly gates: readonly Gate[];
  readonly finish: CourseLine;
  /** Distance from the start to the finish along the line, metres. */
  readonly length: number;
  /** Vertical metres from the start to the finish. */
  readonly drop: number;
}

export const COURSE = {
  /** Aim for this much vertical; a mountain with less gets its whole fall line. */
  targetDropM: 2000,
  /** Shorter or flatter than this is no race (free ride only). */
  minLengthM: 250,
  minDropM: 60,
  /** First gate this far down the line, sitting on it (a welcome gate). */
  firstGateM: 110,
  gateSpacingM: 210,
  /** No gate within this distance of the finish. */
  finishClearM: 120,
  /** Sideways offset of every gate after the first, alternating sides. */
  gateStaggerM: 12,
  /** Half the opening between the two flags. */
  gateHalfWidthM: 8,
  /** Half the finish arch. */
  finishHalfWidthM: 26,
  /** How far a gate may slide sideways to stand clear of trees. */
  maxTreeShiftM: 12,
  /** The forest is cleared this far either side of the centre line (m); main.ts and the headless rides use it. */
  clearHalfWidthM: 22,
} as const;

/** Ground the course builder may ask about (trees in the way of an opening). */
export interface CourseSite {
  /** True when something solid stands within `radius` metres of (x, z). */
  blocked(x: number, z: number, radius: number): boolean;
}

/** Adds the running distance to each point. */
export function measureLine(points: readonly LinePoint[]): CoursePoint[] {
  const out: CoursePoint[] = [];
  let s = 0;
  let prev: LinePoint | null = null;
  for (const p of points) {
    if (prev) s += Math.hypot(p.x - prev.x, p.z - prev.z);
    out.push({ x: p.x, z: p.z, y: p.y, s });
    prev = p;
  }
  return out;
}

/** Position on the line at distance s (clamped to its ends). */
export function pointAt(line: readonly CoursePoint[], s: number): LinePoint {
  const first = line[0];
  const last = line[line.length - 1];
  if (!first || !last) throw new Error('pointAt needs a line with at least one point');
  if (s <= first.s) return first;
  if (s >= last.s) return last;
  let lo = 0;
  let hi = line.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((line[mid]?.s ?? 0) <= s) lo = mid;
    else hi = mid;
  }
  const a = line[lo] ?? first;
  const b = line[hi] ?? last;
  const t = b.s > a.s ? (s - a.s) / (b.s - a.s) : 0;
  return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, y: a.y + (b.y - a.y) * t };
}

/** Unit horizontal direction of travel at s, averaged over ±span metres so kinks in the line do not twist a gate. */
export function directionAt(line: readonly CoursePoint[], s: number, span = 25): { dx: number; dz: number } {
  const a = pointAt(line, s - span);
  const b = pointAt(line, s + span);
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len = Math.hypot(dx, dz);
  if (len < 1e-6) return { dx: 1, dz: 0 };
  return { dx: dx / len, dz: dz / len };
}

/** True when any of five points across the opening is blocked. */
function openingBlocked(site: CourseSite, cx: number, cz: number, px: number, pz: number, halfWidth: number): boolean {
  for (const t of [-1, -0.5, 0, 0.5, 1]) {
    if (site.blocked(cx + px * halfWidth * t, cz + pz * halfWidth * t, 2.5)) return true;
  }
  return false;
}

/** Builds the race course along a fall line, or returns null when the line is too short or flat to race. */
export function buildCourse(fallLine: readonly LinePoint[], site: CourseSite | null = null): Course | null {
  const full = measureLine(fallLine);
  const start = full[0];
  if (!start || full.length < 2) return null;

  // Cut the line at the target drop.
  let endIndex = full.length - 1;
  for (let k = 1; k < full.length; k++) {
    const p = full[k];
    if (p && start.y - p.y >= COURSE.targetDropM) {
      endIndex = k;
      break;
    }
  }
  const line = full.slice(0, endIndex + 1);
  const end = line[line.length - 1];
  if (!end) return null;
  const length = end.s;
  const drop = start.y - end.y;
  if (length < COURSE.minLengthM || drop < COURSE.minDropM) return null;

  const gates: Gate[] = [];
  for (let s = COURSE.firstGateM; s <= length - COURSE.finishClearM; s += COURSE.gateSpacingM) {
    const index = gates.length;
    const c = pointAt(line, s);
    const { dx, dz } = directionAt(line, s);
    // Right of travel, seen from behind: heading measured from +x towards +z.
    const px = -dz;
    const pz = dx;
    const side = index === 0 ? 0 : index % 2 === 1 ? 1 : -1;
    const preferred = side * COURSE.gateStaggerM;
    let offset = preferred;
    if (site) {
      // Slide the opening sideways, nearest first and towards the line first, until it stands clear
      // of trees. If nothing nearby is clear the gate keeps its place (riders can thread the trees).
      const toward = preferred === 0 ? 1 : -Math.sign(preferred);
      const candidates = [preferred];
      for (let shift = 3; shift <= COURSE.maxTreeShiftM; shift += 3) candidates.push(preferred + toward * shift, preferred - toward * shift);
      const clear = candidates.find((o) => !openingBlocked(site, c.x + px * o, c.z + pz * o, px, pz, COURSE.gateHalfWidthM));
      if (clear !== undefined) offset = clear;
    }
    gates.push({
      index,
      s,
      x: c.x + px * offset,
      z: c.z + pz * offset,
      y: c.y,
      dirX: dx,
      dirZ: dz,
      halfWidth: COURSE.gateHalfWidthM,
      offset,
    });
  }

  const { dx, dz } = directionAt(line, length, 20);
  const finish: CourseLine = { x: end.x, z: end.z, y: end.y, s: length, dirX: dx, dirZ: dz, halfWidth: COURSE.finishHalfWidthM };
  return { line, gates, finish, length, drop };
}

export interface Crossing {
  /** Signed distance from the opening's centre along the line, at the crossing (positive = right of travel). */
  readonly lateral: number;
}

/**
 * Whether the move from (x0, z0) to (x1, z1) crosses a course line going
 * downhill (from its uphill side to its downhill side), and where along it.
 * Only crossings within `capture` metres of the centre count, so a line's far
 * extension never fires somewhere else on the mountain.
 */
export function crossLine(l: CourseLine, x0: number, z0: number, x1: number, z1: number, capture: number): Crossing | null {
  const a0 = (x0 - l.x) * l.dirX + (z0 - l.z) * l.dirZ;
  const a1 = (x1 - l.x) * l.dirX + (z1 - l.z) * l.dirZ;
  if (!(a0 < 0 && a1 >= 0)) return null;
  const t = a0 / (a0 - a1);
  const cx = x0 + (x1 - x0) * t;
  const cz = z0 + (z1 - z0) * t;
  const lateral = (cx - l.x) * -l.dirZ + (cz - l.z) * l.dirX;
  if (Math.abs(lateral) > capture) return null;
  return { lateral };
}
