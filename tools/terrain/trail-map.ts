// node tools/terrain/trail-map.ts [mountain-id] [out.png]   (default whistler, .cache/trail-map-<id>.png)
// Lays the mountain's trails on the game's own ground (refined tiles, the same plans the game lays: its mapped
// runs from public/trails/<id>.json when it has them, the generated lines otherwise) and draws a top-down map:
// hillshade of the loaded window, every mapped piste thin in its difficulty's tint, the lifts thin red, the laid
// trails thick in their class colour, the start as a white dot. Next to the PNG it writes <out>.svg: the same
// map with each laid run's name at its top (open it in a browser, or shoot it with Playwright).
// Prints each trail's length, drop, gradients, how far its centre line strays from the mapped one and how
// smooth its groomed surface is, then the park.

import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PNG } from 'pngjs';
import { findMountain, startForMountain } from '../../src/geospatial/mountains.ts';
import type { Trail } from '../../src/environment/trails.ts';
import { trailPlansFor } from '../../src/environment/trailPlans.ts';
import { loadGameTerrain } from './tiles.ts';
import { layTrailNetwork } from '../../src/environment/trailNetwork.ts';
import { layoutFor } from '../../src/geospatial/terrainSpec.ts';
import { BENCH, BENCH_MOUNTAIN } from '../../src/terrain/benchCourse.ts';
import { runsInLayout, validatePisteFile, type PisteFile, type PisteRun } from '../../src/terrain/pisteData.ts';
import { distanceToLine, type XZ } from '../../src/terrain/realRuns.ts';
import { surfaceRoughness } from '../../src/environment/trails.ts';

const id = process.argv[2] ?? 'whistler';
const out = process.argv[3] ?? join('.cache', `trail-map-${id}.png`);
const m = id === BENCH.id ? { ...BENCH_MOUNTAIN, key: BENCH.id } : findMountain(id);
if (!m) throw new Error(`No mountain ${id}`);
const terrain = await loadGameTerrain(m.center.lon, m.center.lat);
const near = terrain.near;
const start = startForMountain(terrain, m);
const layout = layoutFor(m.center.lon, m.center.lat);
const fileUrl = new URL(`../../public/trails/${id}.json`, import.meta.url);
let runs: PisteRun[] | null = null;
if (existsSync(fileUrl)) {
  const file = JSON.parse(readFileSync(fileUrl, 'utf8')) as PisteFile;
  const problems = validatePisteFile(file);
  if (problems.length) throw new Error(`${id}: ${problems.join('; ')}`);
  runs = runsInLayout(file, layout);
}
const { plans, source } = trailPlansFor(id, near, start.x, start.z, runs);
const net = layTrailNetwork(near, layout.near.x0, layout.near.y0, { originPx: layout.centerPx, originPy: layout.centerPy, spacing: near.spacing }, start.x, start.z, plans, id === BENCH.id);
const trails: Trail[] = net.trails;
console.log(`${id}: ${source} trails, ${trails.length} laid in ${net.ms.toFixed(0)} ms`);
const mapped = new Map<number, XZ[]>();
for (const r of runs ?? []) {
  if (r.area) continue;
  const pts: XZ[] = [];
  for (let i = 0; i + 1 < r.xz.length; i += 2) pts.push({ x: r.xz[i] ?? 0, z: r.xz[i + 1] ?? 0 });
  mapped.set(r.osm, [...(mapped.get(r.osm) ?? []), ...pts]);
}
/** Largest and mean distance of a trail's centre line (past its lead-in) from the mapped ways it follows. */
function stray(t: Trail): [number, number] {
  const lines = t.osm.map((o) => mapped.get(o)).filter((l): l is XZ[] => !!l);
  if (lines.length === 0) return [Number.NaN, Number.NaN];
  let max = 0;
  let sum = 0;
  let n = 0;
  t.points.forEach((p, i) => {
    if (i * 4 < t.leadInM + 8) return;
    const d = Math.min(...lines.map((l) => distanceToLine(l, p.x, p.z)));
    max = Math.max(max, d);
    sum += d;
    n++;
  });
  return [max, n ? sum / n : 0];
}
console.log('trail                          class   groomed half-w  lead m  length m  drop m  median deg  p90 deg  stray max/mean m  bump max m');
for (const t of trails) {
  const [smax, smean] = stray(t);
  const rough = t.groomed ? surfaceRoughness(t) : Number.NaN;
  console.log(
    `${t.name.slice(0, 30).padEnd(31)}${t.cls.padEnd(8)}${String(t.groomed).padEnd(8)}${t.shape.halfWidth.toFixed(1).padStart(6)}${t.leadInM.toFixed(0).padStart(8)}${t.lengthM.toFixed(0).padStart(10)}${t.dropM.toFixed(0).padStart(8)}${t.medianDeg.toFixed(1).padStart(12)}${t.p90Deg.toFixed(1).padStart(9)}${(Number.isNaN(smax) ? '-' : `${smax.toFixed(1)}/${smean.toFixed(1)}`).padStart(18)}${(Number.isNaN(rough) ? '-' : rough.toFixed(2)).padStart(12)}`,
  );
}

// The park, laid on the shaped ground with the network (as in the game).
{
  const park = net.park;
  console.log(`park: ${park.jumps.length} tables, ${park.boxes.length} boxes, missing [${park.missing.join(', ')}]`);
  for (const run of new Set(park.jumps.map((j) => j.run))) {
    const lips = park.jumps.filter((j) => j.run === run).map((j) => j.lipM);
    const gaps = lips.slice(1).map((l, i) => l - (lips[i] ?? 0));
    console.log(`  ${run}: first lip ${lips[0]?.toFixed(0)} m, ${lips.length} lips, gaps ${gaps.map((g) => g.toFixed(0)).join(' ')}`);
  }
  console.log('run                 size    lip m  inrun m  height m  lip deg  build m  window km/h  flights (km/h airtime s impact m/s)');
  for (const j of park.jumps) {
    const d = j.check.design;
    const w = j.check.window;
    const fl = j.check.flights.map((f) => `${(f.speed * 3.6).toFixed(0)} ${f.airtime.toFixed(2)} ${f.impact.toFixed(1)}${f.ok ? '' : ' X'}`).join(' | ');
    console.log(`${j.run.slice(0, 19).padEnd(20)}${j.size.padEnd(8)}${j.lipM.toFixed(0).padStart(5)}${(d.inrunM ?? 0).toFixed(1).padStart(9)}${d.heightM.toFixed(2).padStart(10)}${d.lipRelDeg.toFixed(0).padStart(9)}${(d.knuckleM ?? 0).toFixed(1).padStart(9)}${(w ? `${(w[0] * 3.6).toFixed(0)}-${(w[1] * 3.6).toFixed(0)}` : '-').padStart(13)}  ${fl}`);
  }
}
const N = near.size;
const png = new PNG({ width: N, height: N });
const set = (i: number, j: number, r: number, g: number, b: number): void => {
  if (i < 0 || j < 0 || i >= N || j >= N) return;
  const k = (j * N + i) * 4;
  png.data[k] = r;
  png.data[k + 1] = g;
  png.data[k + 2] = b;
  png.data[k + 3] = 255;
};
for (let j = 0; j < N; j++) {
  for (let i = 0; i < N; i++) {
    const dx = near.vertexHeight(i + 1, j) - near.vertexHeight(i - 1, j);
    const dz = near.vertexHeight(i, j + 1) - near.vertexHeight(i, j - 1);
    const l = Math.hypot(dx, dz, 2 * near.spacing);
    const shade = Math.max(0, (-dx * 0.6 - dz * 0.6 + 2 * near.spacing * 0.5) / l);
    const v = Math.round(60 + 170 * shade);
    set(i, j, v, v, v + 10);
  }
}
const toPx = (x: number, z: number): [number, number] => [Math.round((x - near.originX) / near.spacing), Math.round((z - near.originZ) / near.spacing)];
const drawLine = (pts: readonly number[], rgb: readonly [number, number, number]): void => {
  for (let k = 2; k + 1 < pts.length; k += 2) {
    const [i0, j0] = toPx(pts[k - 2] ?? 0, pts[k - 1] ?? 0);
    const [i1, j1] = toPx(pts[k] ?? 0, pts[k + 1] ?? 0);
    const n = Math.max(1, Math.abs(i1 - i0), Math.abs(j1 - j0));
    for (let s = 0; s <= n; s++) set(Math.round(i0 + ((i1 - i0) * s) / n), Math.round(j0 + ((j1 - j0) * s) / n), rgb[0], rgb[1], rgb[2]);
  }
};
const pisteTint: Record<string, [number, number, number]> = { novice: [120, 220, 140], easy: [120, 220, 140], intermediate: [140, 170, 255], advanced: [90, 90, 90], expert: [255, 140, 140], freeride: [255, 200, 120] };
for (const r of runs ?? []) if (!r.area) drawLine(r.xz, r.park ? [255, 120, 255] : (pisteTint[r.diff ?? ''] ?? [200, 200, 200]));
const lifts = existsSync(fileUrl) ? (JSON.parse(readFileSync(fileUrl, 'utf8')) as PisteFile).lifts : [];
for (const l of lifts) drawLine(l.xz, [200, 60, 60]);
// A 1 km grid, for reading positions off the map.
for (let gx = Math.ceil(near.originX / 1000) * 1000; gx < near.originX + near.extent; gx += 1000) {
  for (let j = 0; j < N; j += 2) set(toPx(gx, 0)[0], j, 255, 255, 0);
}
for (let gz = Math.ceil(near.originZ / 1000) * 1000; gz < near.originZ + near.extent; gz += 1000) {
  for (let i = 0; i < N; i += 2) set(i, toPx(0, gz)[1], 255, 255, 0);
}
const colour: Record<string, [number, number, number]> = { green: [40, 200, 60], blue: [40, 110, 255], black: [10, 10, 10], expert: [230, 40, 40] };
const trailRgb = (t: Trail): [number, number, number] => (t.park ? [230, 40, 230] : t.glade ? [230, 160, 20] : (colour[t.cls] ?? [255, 0, 255]));
for (const t of trails) {
  const [r, g, b] = trailRgb(t);
  for (const p of t.points) {
    const [i, j] = toPx(p.x, p.z);
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) set(i + di, j + dj, r, g, b);
  }
}
for (const jmp of net.park.jumps) {
  const [i, j] = toPx(jmp.feature.x, jmp.feature.z);
  for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) set(i + di, j + dj, 255, 160, 0);
}
const [si, sj] = toPx(start.x, start.z);
for (let dj = -3; dj <= 3; dj++) for (let di = -3; di <= 3; di++) set(si + di, sj + dj, 255, 255, 255);
mkdirSync(dirname(out), { recursive: true });
const pngBytes = PNG.sync.write(png);
writeFileSync(out, pngBytes);

// The labelled map: the PNG scaled up, each laid run's name at the top of its mapped part.
const S = 2;
const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const labels: string[] = [];
const placed: Array<[number, number]> = [];
for (const t of trails) {
  if (!t.name) continue;
  const k = Math.min(t.points.length - 1, Math.round(t.leadInM / 4) + 6);
  const p = t.points[k];
  if (!p) continue;
  let [i, j] = toPx(p.x, p.z);
  // Nudge a label down past one already placed close by.
  while (placed.some(([a, b]) => Math.abs(a - i) < 60 && Math.abs(b - j) < 7)) j += 8;
  placed.push([i, j]);
  const [r, g, b] = trailRgb(t);
  labels.push(`<circle cx="${i * S}" cy="${toPx(p.x, p.z)[1] * S}" r="4" fill="rgb(${r},${g},${b})" stroke="white" stroke-width="1.5"/>`);
  labels.push(`<text x="${i * S + 8}" y="${j * S + 4}" font-family="Helvetica, Arial, sans-serif" font-size="15" font-weight="700" fill="white" stroke="rgba(0,0,0,0.85)" stroke-width="3.5" paint-order="stroke">${esc(t.name)}${t.park ? ' (park)' : ''}</text>`);
}
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${N * S}" height="${N * S + 40}" viewBox="0 0 ${N * S} ${N * S + 40}">
<image href="data:image/png;base64,${pngBytes.toString('base64')}" x="0" y="0" width="${N * S}" height="${N * S}" style="image-rendering:pixelated"/>
${labels.join('\n')}
<rect x="0" y="${N * S}" width="${N * S}" height="40" fill="#111"/>
<text x="10" y="${N * S + 26}" font-family="Helvetica, Arial, sans-serif" font-size="15" fill="#ddd">${esc(m.name)}: ${source === 'osm' ? 'mapped runs' : `${source} lines`} (white dot: start, orange: tables, thin lines: every mapped piste and lift). Pistes and lifts © OpenStreetMap contributors, ODbL.</text>
</svg>`;
writeFileSync(out.replace(/\.png$/, '') + '.svg', svg);
console.log(`map: ${out} and ${out.replace(/\.png$/, '')}.svg`);
