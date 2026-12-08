// npm run plot:packages -- [id id ...] [--out <dir>] [--file <package.json>] [--scale 2]
//
// Debug plots for the data packages: each package's pistes, lifts, area outline, start and summit drawn
// over a hillshade of the real tiles, as one PNG per mountain, so a person can see that the pistes
// run down the real slopes and the lifts climb them. Nothing here is the game's rendering.
//
//   piste colours: novice green, easy blue, intermediate red, advanced black, expert yellow,
//   freeride orange, no difficulty grey; area pistes are filled lightly. Lifts are magenta with a
//   white square on the top end. The winter sports outline is yellow. Start: lime ring. Summit: white ring.
//
// It also prints, per mountain, the checks the plot is for: how many pistes OSM drew uphill (and
// the importer reversed), the share of piste length on ground between 5 and 45 degrees, the mean
// slope under pistes and the mean climb of lifts.

import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pngjs from 'pngjs';
import type { MountainPackage } from '../../src/geospatial/mountainPackage.ts';
import { loadTerrainNode } from './nodeTiles.ts';

const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'mountains');
const args = process.argv.slice(2);
const opt = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const valueIdx = new Set(['--out', '--file', '--scale'].map((n) => args.indexOf(n) + 1).filter((i) => i > 0));
const ids = args.filter((a, i) => !a.startsWith('--') && !valueIdx.has(i));
const outDir = opt('out') ?? join(PACKAGE_DIR, '..', '..', '.cache', 'plots');
const SCALE = Number(opt('scale') ?? 2);

type RGB = readonly [number, number, number];
const DIFF: Record<string, RGB> = {
  novice: [20, 170, 60],
  easy: [30, 110, 255],
  intermediate: [235, 30, 30],
  advanced: [10, 10, 10],
  expert: [255, 225, 0],
  freeride: [255, 130, 0],
};
const NO_DIFF: RGB = [150, 60, 200];
const LIFT: RGB = [255, 0, 255];
const AREA: RGB = [255, 235, 60];

class Canvas {
  readonly png: InstanceType<typeof pngjs.PNG>;
  readonly size: number;
  constructor(size: number) {
    this.size = size;
    this.png = new pngjs.PNG({ width: size, height: size });
  }
  px(x: number, y: number, c: RGB, a = 1): void {
    const xi = Math.round(x);
    const yi = Math.round(y);
    if (xi < 0 || yi < 0 || xi >= this.size || yi >= this.size) return;
    const o = (yi * this.size + xi) * 4;
    const d = this.png.data;
    for (let k = 0; k < 3; k++) d[o + k] = Math.round((d[o + k] ?? 0) * (1 - a) + c[k]! * a);
    d[o + 3] = 255;
  }
  disc(x: number, y: number, r: number, c: RGB, a = 1): void {
    for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) if (i * i + j * j <= r * r) this.px(x + i, y + j, c, a);
  }
  line(x0: number, y0: number, x1: number, y1: number, c: RGB, w = 1, a = 1): void {
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
    for (let k = 0; k <= n; k++) this.disc(x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n, w / 2, c, a);
  }
  ring(x: number, y: number, r: number, c: RGB): void {
    for (let t = 0; t < 360; t += 4) this.disc(x + r * Math.cos((t * Math.PI) / 180), y + r * Math.sin((t * Math.PI) / 180), 1.2, c);
  }
}

/** Fills a polygon (even-odd) lightly. */
function fillPoly(cv: Canvas, ring: ReadonlyArray<readonly [number, number]>, c: RGB, a: number): void {
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of ring) {
    minY = Math.min(minY, p[1]);
    maxY = Math.max(maxY, p[1]);
  }
  for (let y = Math.max(0, Math.floor(minY)); y <= Math.min(cv.size - 1, Math.ceil(maxY)); y++) {
    const xs: number[] = [];
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i]!;
      const q = ring[(i + 1) % ring.length]!;
      if ((p[1] <= y && q[1] > y) || (q[1] <= y && p[1] > y)) xs.push(p[0] + ((y - p[1]) / (q[1] - p[1])) * (q[0] - p[0]));
    }
    xs.sort((m, n) => m - n);
    for (let k = 0; k + 1 < xs.length; k += 2) for (let x = Math.ceil(xs[k]!); x <= xs[k + 1]!; x++) cv.px(x, y, c, a);
  }
}

async function plot(pkg: MountainPackage): Promise<void> {
  const terrain = await loadTerrainNode(pkg.frame.lon, pkg.frame.lat);
  const hm = terrain.near;
  const size = Math.round((hm.size - 1) * SCALE) + 1;
  const cv = new Canvas(size);
  const { minX, minZ } = pkg.frame.bounds;
  const toPx = (x: number, z: number): [number, number] => [((x - minX) / hm.spacing) * SCALE, ((z - minZ) / hm.spacing) * SCALE];
  // Hillshade: light from the north-west at 40 degrees, over a height tint.
  const { min, max } = hm.minMax();
  const lx = -Math.sin((315 * Math.PI) / 180) * Math.cos((40 * Math.PI) / 180);
  const lz = -Math.cos((315 * Math.PI) / 180) * Math.cos((40 * Math.PI) / 180);
  const ly = Math.sin((40 * Math.PI) / 180);
  const n = { x: 0, y: 1, z: 0 };
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const x = minX + (i / SCALE) * hm.spacing;
      const z = minZ + (j / SCALE) * hm.spacing;
      hm.normalAt(x, z, n);
      // Exaggerate relief a little so gentle ground still reads.
      const shade = Math.max(0, Math.min(1, 0.55 + 1.6 * (n.x * lx + n.y * ly + n.z * lz - 0.7)));
      const t = (hm.heightAt(x, z) - min) / Math.max(1, max - min);
      const base = 70 + 150 * shade;
      const o = (j * size + i) * 4;
      cv.png.data[o] = Math.round(base * (0.8 + 0.2 * t) + 18 * t);
      cv.png.data[o + 1] = Math.round(base * (0.88 + 0.1 * t) + 10 * t);
      cv.png.data[o + 2] = Math.round(base * (1 - 0.1 * t) + 6 * t);
      cv.png.data[o + 3] = 255;
    }
  }
  const pts = (flat: readonly number[]): Array<[number, number]> => {
    const out: Array<[number, number]> = [];
    for (let i = 0; i + 2 < flat.length; i += 3) out.push(toPx(flat[i]!, flat[i + 1]!));
    return out;
  };
  for (const a of pkg.areas) {
    const p = pts(a.pts);
    for (let i = 0; i < p.length; i++) cv.line(p[i]![0], p[i]![1], p[(i + 1) % p.length]![0], p[(i + 1) % p.length]![1], AREA, 2, 0.9);
  }
  for (const pi of pkg.pistes.filter((p) => p.area)) fillPoly(cv, pts(pi.pts), DIFF[pi.difficulty ?? ''] ?? NO_DIFF, 0.35);
  for (const pi of pkg.pistes.filter((p) => !p.area)) {
    const c = DIFF[pi.difficulty ?? ''] ?? NO_DIFF;
    const p = pts(pi.pts);
    for (let i = 0; i + 1 < p.length; i++) cv.line(p[i]![0], p[i]![1], p[i + 1]![0], p[i + 1]![1], c, 2.2);
  }
  for (const lf of pkg.lifts) {
    const p = pts(lf.pts);
    for (let i = 0; i + 1 < p.length; i++) {
      cv.line(p[i]![0], p[i]![1], p[i + 1]![0], p[i + 1]![1], [255, 255, 255], 5);
      cv.line(p[i]![0], p[i]![1], p[i + 1]![0], p[i + 1]![1], LIFT, 3);
    }
    const top = p[p.length - 1]!;
    cv.disc(top[0], top[1], 5, [255, 255, 255]);
    cv.disc(top[0], top[1], 3, [0, 0, 0]);
  }
  const s = toPx(pkg.start.x, pkg.start.z);
  cv.ring(s[0], s[1], 11, [0, 255, 0]);
  cv.ring(s[0], s[1], 12, [0, 90, 0]);
  const m = toPx(pkg.summit.x, pkg.summit.z);
  cv.ring(m[0], m[1], 11, [255, 255, 255]);
  cv.ring(m[0], m[1], 12, [0, 0, 0]);
  // 1 km scale bar, bottom left.
  const bar = (1000 / hm.spacing) * SCALE;
  cv.line(20, size - 20, 20 + bar, size - 20, [0, 0, 0], 6);
  cv.line(20, size - 20, 20 + bar, size - 20, [255, 255, 255], 3);
  await mkdir(outDir, { recursive: true });
  const file = join(outDir, `${pkg.id}.png`);
  await writeFile(file, pngjs.PNG.sync.write(cv.png));

  // The numbers behind "the pistes run down the real slopes".
  const lines = pkg.pistes.filter((p) => !p.area);
  let len = 0;
  let onSlope = 0;
  let slopeSum = 0;
  for (const pi of lines) {
    for (let i = 0; i + 5 < pi.pts.length; i += 3) {
      const l = Math.hypot(pi.pts[i + 3]! - pi.pts[i]!, pi.pts[i + 4]! - pi.pts[i + 1]!);
      const sl = hm.slopeDegAt((pi.pts[i]! + pi.pts[i + 3]!) / 2, (pi.pts[i + 1]! + pi.pts[i + 4]!) / 2);
      len += l;
      slopeSum += sl * l;
      if (sl >= 5 && sl <= 45) onSlope += l;
    }
  }
  const flipped = lines.filter((p) => p.flipped).length;
  const downhill = lines.filter((p) => p.dropM > 0).length;
  const climbs = pkg.lifts.filter((l) => l.riseM > 0).length;
  const meanRise = pkg.lifts.length ? pkg.lifts.reduce((a, l) => a + l.riseM, 0) / pkg.lifts.length : 0;
  console.log(
    `${pkg.id.padEnd(18)} pistes ${String(lines.length).padStart(3)} (${flipped} reversed, ${downhill} end lower than they start)  on 5-45 deg ground ${len ? Math.round((onSlope / len) * 100) : 0}%  mean slope ${len ? (slopeSum / len).toFixed(1) : '-'} deg  lifts ${pkg.lifts.length} (${climbs} climb, mean rise ${meanRise.toFixed(0)} m)  ${file}`,
  );
}

const files = opt('file')
  ? [opt('file')!]
  : (await readdir(PACKAGE_DIR)).filter((f) => f.endsWith('.json') && f !== 'index.json' && (ids.length === 0 || ids.includes(f.replace('.json', '')))).map((f) => join(PACKAGE_DIR, f));
for (const f of files.sort()) {
  const pkg = JSON.parse(await readFile(f, 'utf8')) as MountainPackage;
  if (pkg.pistes.length + pkg.lifts.length + pkg.areas.length === 0 && ids.length === 0) continue;
  await plot(pkg);
}
