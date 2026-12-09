// node tools/terrain/piste-gradients.ts [mountain-id]   (default whistler)
// Measures the mapped pistes of a mountain's data package on the game's own (refined) ground: the gradient
// along each piste over 40 m steps, pooled by difficulty, as percentiles. The trail generator's gradient
// bands (src/environment/trails.ts, TRAIL_CLASSES) come from this run on Whistler.

import { readFileSync } from 'node:fs';
import { findMountain } from '../../src/geospatial/mountains.ts';
import { loadGameTerrain } from './tiles.ts';

const id = process.argv[2] ?? 'whistler';
const m = findMountain(id);
if (!m) throw new Error(`No mountain ${id}`);
const pkg = JSON.parse(readFileSync(new URL(`../../public/mountains/${id}.json`, import.meta.url), 'utf8')) as {
  pistes: Array<{ name?: string; difficulty?: string; pts: number[] }>;
};
const terrain = await loadGameTerrain(m.center.lon, m.center.lat);
const near = terrain.near;
const STEP = 40;
const pooled = new Map<string, number[]>();
for (const p of pkg.pistes) {
  const diff = p.difficulty ?? 'unknown';
  const n = Math.floor(p.pts.length / 3);
  let carry = 0;
  let lastX = p.pts[0] ?? 0;
  let lastZ = p.pts[1] ?? 0;
  let lastY = near.contains(lastX, lastZ, 20) ? near.heightAt(lastX, lastZ) : NaN;
  for (let k = 1; k < n; k++) {
    const ax = p.pts[(k - 1) * 3] ?? 0;
    const az = p.pts[(k - 1) * 3 + 1] ?? 0;
    const bx = p.pts[k * 3] ?? 0;
    const bz = p.pts[k * 3 + 1] ?? 0;
    const seg = Math.hypot(bx - ax, bz - az);
    let along = STEP - carry;
    while (along <= seg) {
      const x = ax + ((bx - ax) * along) / seg;
      const z = az + ((bz - az) * along) / seg;
      if (near.contains(x, z, 20)) {
        const y = near.heightAt(x, z);
        if (Number.isFinite(lastY)) {
          const g = (Math.atan(Math.abs(lastY - y) / Math.hypot(x - lastX, z - lastZ)) * 180) / Math.PI;
          const list = pooled.get(diff) ?? [];
          list.push(g);
          pooled.set(diff, list);
        }
        lastY = y;
      } else lastY = NaN;
      lastX = x;
      lastZ = z;
      along += STEP;
    }
    carry = seg - (along - STEP);
  }
}
const pct = (a: number[], q: number): number => a[Math.min(a.length - 1, Math.floor(q * a.length))] ?? NaN;
console.log(`${id}: piste gradient over ${STEP} m steps, degrees (refined ground)`);
console.log('difficulty     samples    p10    p25    p50    p75    p90');
for (const [d, a] of [...pooled.entries()].sort((x, y) => y[1].length - x[1].length)) {
  a.sort((x, y) => x - y);
  console.log(`${d.padEnd(14)}${String(a.length).padStart(8)}${[0.1, 0.25, 0.5, 0.75, 0.9].map((q) => pct(a, q).toFixed(1).padStart(7)).join('')}`);
}
