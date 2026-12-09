// node tools/terrain/trail-map.ts [mountain-id] [out.png]   (default whistler, .cache/trail-map-<id>.png)
// Lays the mountain's trails on the game's own ground (refined tiles, the same plan the game uses) and
// draws a top-down map: hillshade of the loaded window, the mapped OSM pistes thin and grey, the trails
// thick in their class colour, the start as a white dot. Prints each trail's length, drop and gradients.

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

const id = process.argv[2] ?? 'whistler';
const out = process.argv[3] ?? join('.cache', `trail-map-${id}.png`);
const m = id === BENCH.id ? { ...BENCH_MOUNTAIN, key: BENCH.id } : findMountain(id);
if (!m) throw new Error(`No mountain ${id}`);
const terrain = await loadGameTerrain(m.center.lon, m.center.lat);
const near = terrain.near;
const start = startForMountain(terrain, m);
const trails: Trail[] = [];
const layout = layoutFor(m.center.lon, m.center.lat);
const net = layTrailNetwork(near, layout.near.x0, layout.near.y0, { originPx: layout.centerPx, originPy: layout.centerPy, spacing: near.spacing }, start.x, start.z, trailPlansFor(id), id === BENCH.id);
trails.push(...net.trails);
console.log(`network laid in ${net.ms.toFixed(0)} ms`);
console.log('trail                         class   glade  length m  drop m  median deg  p90 deg');
for (const t of trails) {
  console.log(`${t.name.padEnd(30)}${t.cls.padEnd(8)}${String(t.glade).padEnd(7)}${t.lengthM.toFixed(0).padStart(8)}${t.dropM.toFixed(0).padStart(8)}${t.medianDeg.toFixed(1).padStart(12)}${t.p90Deg.toFixed(1).padStart(9)}`);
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
    console.log(`${j.run.padEnd(20)}${j.size.padEnd(8)}${j.lipM.toFixed(0).padStart(5)}${(d.inrunM ?? 0).toFixed(1).padStart(9)}${d.heightM.toFixed(2).padStart(10)}${d.lipRelDeg.toFixed(0).padStart(9)}${(d.knuckleM ?? 0).toFixed(1).padStart(9)}${(w ? `${(w[0] * 3.6).toFixed(0)}-${(w[1] * 3.6).toFixed(0)}` : '-').padStart(13)}  ${fl}`);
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
const pkgUrl = new URL(`../../public/mountains/${id}.json`, import.meta.url);
const pkg = (existsSync(pkgUrl) ? JSON.parse(readFileSync(pkgUrl, 'utf8')) : {}) as { pistes?: Array<{ difficulty?: string; pts: number[] }> };
const pisteTint: Record<string, [number, number, number]> = { novice: [120, 220, 140], easy: [120, 220, 140], intermediate: [140, 170, 255], advanced: [90, 90, 90], expert: [255, 140, 140], freeride: [255, 200, 120] };
for (const p of pkg.pistes ?? []) {
  const [r, g, b] = pisteTint[p.difficulty ?? ''] ?? [200, 200, 200];
  for (let k = 3; k + 2 < p.pts.length; k += 3) {
    const [i0, j0] = toPx(p.pts[k - 3] ?? 0, p.pts[k - 2] ?? 0);
    const [i1, j1] = toPx(p.pts[k] ?? 0, p.pts[k + 1] ?? 0);
    const n = Math.max(1, Math.abs(i1 - i0), Math.abs(j1 - j0));
    for (let s = 0; s <= n; s++) set(Math.round(i0 + ((i1 - i0) * s) / n), Math.round(j0 + ((j1 - j0) * s) / n), r, g, b);
  }
}
// A 1 km grid, for reading waypoints off the map.
for (let gx = Math.ceil(near.originX / 1000) * 1000; gx < near.originX + near.extent; gx += 1000) {
  for (let j = 0; j < N; j += 2) set(toPx(gx, 0)[0], j, 255, 255, 0);
}
for (let gz = Math.ceil(near.originZ / 1000) * 1000; gz < near.originZ + near.extent; gz += 1000) {
  for (let i = 0; i < N; i += 2) set(i, toPx(0, gz)[1], 255, 255, 0);
}
const colour: Record<string, [number, number, number]> = { green: [40, 200, 60], blue: [40, 110, 255], black: [10, 10, 10], expert: [230, 40, 40] };
for (const t of trails) {
  const [r, g, b] = t.glade ? [230, 160, 20] : (colour[t.cls] ?? [255, 0, 255]);
  for (const p of t.points) {
    const [i, j] = toPx(p.x, p.z);
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) set(i + di, j + dj, r, g, b);
  }
}
const [si, sj] = toPx(start.x, start.z);
for (let dj = -3; dj <= 3; dj++) for (let di = -3; di <= 3; di++) set(si + di, sj + dj, 255, 255, 255);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, PNG.sync.write(png));
console.log(`map: ${out}`);
