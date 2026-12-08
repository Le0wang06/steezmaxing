// The line a race is ridden on: shared by the autopilot (which follows it) and the kicker
// placement (which puts jumps on it), so the jumps stand where the autopilot rides.

import { directionAt, type Course } from '../gameplay/course.ts';

/**
 * The line to ride: the course's centre line, each point moved sideways by the
 * offset the openings ask for there (interpolated between openings, back to the
 * middle at the finish). It passes through every opening and stays inside the
 * cleared forest corridor, where a straight chord between openings would not on a bend.
 */
export function ridePath(course: Course): Array<{ x: number; z: number }> {
  const gates = course.gates;
  const out: Array<{ x: number; z: number }> = [];
  for (const p of course.line) {
    let offset = 0;
    const first = gates[0];
    const last = gates[gates.length - 1];
    if (first && last) {
      if (p.s <= first.s) offset = first.offset;
      else if (p.s >= last.s) {
        const t = course.length > last.s ? Math.min(1, (p.s - last.s) / (course.length - last.s)) : 1;
        offset = last.offset * (1 - t);
      } else {
        for (let k = 1; k < gates.length; k++) {
          const a = gates[k - 1];
          const b = gates[k];
          if (a && b && p.s <= b.s) {
            offset = a.offset + ((b.offset - a.offset) * (p.s - a.s)) / (b.s - a.s);
            break;
          }
        }
      }
    }
    const { dx, dz } = directionAt(course.line, p.s);
    // Right of travel is (-dz, dx), as in buildCourse.
    out.push({ x: p.x - dz * offset, z: p.z + dx * offset });
  }
  return out;
}
