// The open face at spawn often points away from the nearest mapped trail. Mark the
// first descent with soft pennants that follow its bends, on the actual ground.
import { BufferGeometry, Float32BufferAttribute, Color } from 'three';
import { directionAt, pointAt, type CoursePoint } from '../gameplay/course.ts';
import type { TrailPropGround } from './trailProps.ts';

export function descentMarkers(line: readonly CoursePoint[], ground: TrailPropGround) {
  const out: Array<{ x: number; y: number; z: number; yaw: number; paint: number; scale: number }> = [];
  const end = Math.min(1050, (line.at(-1)?.s ?? 0) - 60);
  for (let i = 0, s = 14; s < end; i++, s += i < 4 ? 22 : 39) {
    const p = pointAt(line, s);
    const { dx, dz } = directionAt(line, s, 14);
    const ahead = directionAt(line, s + 32, 18);
    const bend = dx * ahead.dz - dz * ahead.dx;
    // Single flags on the outside of a turn, periodic pairs on long straights.
    const both = i === 0 || (i % 5 === 0 && Math.abs(bend) < 0.16);
    const outside = Math.abs(bend) > 0.13 ? -Math.sign(bend) : i % 2 ? 1 : -1;
    for (const side of [-1, 1]) {
      if (!both && side !== outside) continue;
      const offset = (i === 0 ? 9 : i < 4 ? 14 : 21) * side;
      const x = p.x - dz * offset;
      const z = p.z + dx * offset;
      if (!ground.contains(x, z, 3)) continue;
      const y = ground.heightAt(x, z);
      if (!Number.isFinite(y) || Math.abs(y - ground.heightAt(p.x, p.z)) > 8) continue;
      if (out.some((q) => Math.hypot(q.x - x, q.z - z) < 10)) continue;
      out.push({ x, y, z, yaw: Math.atan2(dx * side, -dz * side), paint: 0xffffff, scale: both ? 1 : 0.69 });
    }
  }
  return out;
}

// One continuous curved blade with a reinforced hem, diagonal stripes and a
// flexible shaft. Vertex-coloured so all three fabrics share the same draw.
export function pennantGeometry(): BufferGeometry {
  const vertices: number[] = [];
  const colours: number[] = [];
  const ink = new Color(0x14243a);
  const amber = new Color(0xff6c19);
  const white = new Color(0xfff5df);
  const quad = (a: number[], b: number[], c: number[], d: number[], col: Color) => {
    vertices.push(...a, ...b, ...c, ...a, ...c, ...d);
    for (let i = 0; i < 6; i++) colours.push(col.r, col.g, col.b);
  };
  const edge = (v: number, u: number) => [
    0.03 + v * v * 0.24 + u * (1.28 - 0.21 * v - 0.86 * Math.pow(v, 12)),
    1.03 + 4.8 * v + u * (0.4 - 0.53 * Math.pow(v, 10)),
    u * (Math.sin(8 * v + u) * 0.1 + 0.22),
  ];
  for (let i = 0; i < 32; i++) {
    const a = i / 32,
      b = (i + 1) / 32;
    const col = i < 4 || i >= 29 ? ink : i === 6 || i === 8 || i === 9 ? white : amber;
    quad(edge(a, 0), edge(a, 1), edge(b, 1), edge(b, 0), col);
    quad(edge(a, -0.07), edge(a, 0), edge(b, 0), edge(b, -0.07), ink);
  }
  for (let i = 0; i < 6; i++) {
    const shaft = (t: number, y: number) => [0.055 * Math.cos((t * Math.PI) / 3), y, 0.055 * Math.sin((t * Math.PI) / 3)];
    quad(shaft(i, -0.55), shaft(i, 1.1), shaft(i + 1, 1.1), shaft(i + 1, -0.55), ink);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(vertices, 3));
  g.setAttribute('color', new Float32BufferAttribute(colours, 3));
  g.computeVertexNormals();
  return g;
}
