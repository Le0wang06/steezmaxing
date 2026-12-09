// node tools/terrain/refine-report.ts [mountain-id ...]
// What the terrain refinement (src/terrain/refine.ts) does to the real zoom-13 tiles around curated mountains:
// per mountain, over the tiles of the window the game loads, on ridable pixels (slope under 32 degrees):
//   - facet jitter: the mean change in slope angle between neighbouring pixels along x and z (degrees),
//     the staircase the whole-metre heights leave;
//   - mean |Laplacian| (m), the bumpiness at one pixel;
//   - the largest and mean height change, and how many tile-edge pixels changed (must be 0).
// Tiles come from the Node tile cache (.cache/tiles, or STEEZ_TILE_CACHE).

import { MOUNTAINS, findMountain } from '../../src/geospatial/mountains.ts';
import { layoutFor, tilesForLayout } from '../../src/geospatial/terrainSpec.ts';
import { REFINE, refineTile, tileSpacing } from '../../src/terrain/refine.ts';
import { loadTile } from './tiles.ts';

const ids = process.argv.slice(2);
const list = ids.length ? ids.map((id) => findMountain(id) ?? (() => { throw new Error(`No mountain ${id}`); })()) : MOUNTAINS.slice(0, 8);

const N = 256;
const DEG = 180 / Math.PI;

interface Stats {
  jitter: number;
  lap: number;
  count: number;
}

function measure(h: Float32Array, sp: number): Stats {
  const at = (i: number, j: number): number => h[j * N + i] ?? 0;
  const tanRide = Math.tan((REFINE.rideDeg * Math.PI) / 180);
  let jitter = 0;
  let lap = 0;
  let count = 0;
  for (let j = 2; j < N - 2; j++) {
    for (let i = 2; i < N - 2; i++) {
      const gx = (at(i + 1, j) - at(i - 1, j)) / (2 * sp);
      const gz = (at(i, j + 1) - at(i, j - 1)) / (2 * sp);
      if (Math.hypot(gx, gz) > tanRide) continue;
      // Facet slope angles of the two cells either side, along x and along z.
      const ax0 = Math.atan((at(i, j) - at(i - 1, j)) / sp) * DEG;
      const ax1 = Math.atan((at(i + 1, j) - at(i, j)) / sp) * DEG;
      const az0 = Math.atan((at(i, j) - at(i, j - 1)) / sp) * DEG;
      const az1 = Math.atan((at(i, j + 1) - at(i, j)) / sp) * DEG;
      jitter += 0.5 * (Math.abs(ax1 - ax0) + Math.abs(az1 - az0));
      lap += Math.abs(at(i - 1, j) + at(i + 1, j) + at(i, j - 1) + at(i, j + 1) - 4 * at(i, j));
      count++;
    }
  }
  return { jitter: jitter / Math.max(1, count), lap: lap / Math.max(1, count), count };
}

console.log('mountain              tiles  ridable px   facet jitter deg (raw > refined)   |lap| m (raw > refined)   max moved m   mean moved m   edge px moved   ms/tile');
for (const m of list) {
  const layout = layoutFor(m.center.lon, m.center.lat);
  const tiles = tilesForLayout(layout).filter((t) => t.zoom === 13);
  let raw: Stats = { jitter: 0, lap: 0, count: 0 };
  let ref: Stats = { jitter: 0, lap: 0, count: 0 };
  let maxMoved = 0;
  let sumMoved = 0;
  let moved = 0;
  let edgeMoved = 0;
  let ms = 0;
  for (const t of tiles) {
    const h = await loadTile(t.zoom, t.x, t.y);
    const sp = tileSpacing(t.zoom, t.y);
    const t0 = performance.now();
    const r = refineTile(h, sp);
    ms += performance.now() - t0;
    const a = measure(h, sp);
    const b = measure(r, sp);
    raw = { jitter: raw.jitter + a.jitter * a.count, lap: raw.lap + a.lap * a.count, count: raw.count + a.count };
    ref = { jitter: ref.jitter + b.jitter * b.count, lap: ref.lap + b.lap * b.count, count: ref.count + b.count };
    for (let k = 0; k < h.length; k++) {
      const d = Math.abs((r[k] ?? 0) - (h[k] ?? 0));
      maxMoved = Math.max(maxMoved, d);
      sumMoved += d;
      moved++;
      const i = k % N;
      const j = Math.floor(k / N);
      if ((i === 0 || j === 0 || i === N - 1 || j === N - 1) && d > 0) edgeMoved++;
    }
  }
  const f = (v: number): string => v.toFixed(2);
  console.log(
    `${m.id.padEnd(22)}${String(tiles.length).padStart(5)}${String(raw.count).padStart(13)}   ${f(raw.jitter / raw.count).padStart(14)} > ${f(ref.jitter / ref.count).padEnd(19)}${f(raw.lap / raw.count).padStart(12)} > ${f(ref.lap / ref.count).padEnd(13)}${f(maxMoved).padStart(10)}${f(sumMoved / moved).padStart(15)}${String(edgeMoved).padStart(16)}${(ms / tiles.length).toFixed(1).padStart(10)}`,
  );
}
