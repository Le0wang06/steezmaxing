// Collision terrain against visual terrain, through the real terrain jobs (src/terrain/terrainJobs.ts):
// the bench course's tiles are served offline, its trails' shape is set on the jobs as the streamer sets it,
// then one tile is baked (what is drawn) and one physics window stitched (what the rider collides with).
// Every drawn level-0 vertex must sit exactly on the physics heightmap, and the drawn surface between
// vertices (the same two triangles per cell) must match Heightmap.heightAt everywhere: no invisible bumps,
// no seams. The same holds for a refined real tile (Mount Hood) stitched and baked through a TileField.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { TerrainJobs } from '../../src/terrain/terrainJobs.ts';
import { NODE_VERTEX_COUNT, bakeTile, type BakeParams, type TileBake } from '../../src/terrain/bake.ts';
import { NODES_PER_TILE, NODE_VERTS, nodeFromIndex } from '../../src/terrain/streamPlan.ts';
import { Heightmap } from '../../src/terrain/heightmap.ts';
import { TILE_SIZE } from '../../src/geospatial/tileMath.ts';
import { layoutFor } from '../../src/geospatial/terrainSpec.ts';
import { BENCH, benchHeight } from '../../src/terrain/benchCourse.ts';
import { layTrailNetwork } from '../../src/environment/trailNetwork.ts';
import { benchTrailPlans } from '../../src/environment/trailPlans.ts';
import { refineTile, tileSpacing } from '../../src/terrain/refine.ts';
import { TileField } from '../../src/terrain/tileField.ts';
import { decodePngTile } from '../../tools/mountain-importer/nodeTiles.ts';

/** Every level-0 grid vertex of a bake: world x, drawn y, world z. */
function level0Vertices(b: TileBake): Array<[number, number, number]> {
  const out: Array<[number, number, number]> = [];
  for (let k = 0; k < NODES_PER_TILE; k++) {
    if (nodeFromIndex(k).level !== 0) continue;
    for (let v = 0; v < NODE_VERTS * NODE_VERTS; v++) {
      const o = (k * NODE_VERTEX_COUNT + v) * 3;
      out.push([b.positions[o] ?? 0, b.positions[o + 1] ?? 0, b.positions[o + 2] ?? 0]);
    }
  }
  return out;
}

/** The drawn surface at (x, z) from the bake's level-0 vertices (cells split as the heightmap splits them). */
function drawnAt(verts: Map<string, number>, sp: number, x: number, z: number): number | null {
  const i = Math.floor(x / sp);
  const j = Math.floor(z / sp);
  const fx = x / sp - i;
  const fz = z / sp - j;
  const h = (a: number, b: number): number | undefined => verts.get(`${a},${b}`);
  const a = h(i, j);
  const b = h(i + 1, j);
  const c = h(i, j + 1);
  const d = h(i + 1, j + 1);
  if (a === undefined || b === undefined || c === undefined || d === undefined) return null;
  // Split along the b-c diagonal (Heightmap.heightAt and the node index buffer).
  return fx + fz <= 1 ? a + (b - a) * fx + (c - a) * fz : d + (c - d) * (1 - fx) + (b - d) * (1 - fz);
}

describe('collision terrain matches the drawn terrain (bench course, through the terrain jobs)', () => {
  const layout = layoutFor(BENCH.lon, BENCH.lat);
  const sp = layout.nearSpacing;
  const params: BakeParams = { originPx: layout.centerPx, originPy: layout.centerPy, spacing: sp, sunDir: [0.4, 0.7, 0.3], treeLine: 2068, seed: 0x5eed };
  const jobs = new TerrainJobs();
  let bake: TileBake;
  let physics: Heightmap;
  let shaped = 0;

  beforeAll(async () => {
    // The tile holding a point 1.6 km down the course (the medium table's section) and its neighbours.
    const gx = layout.centerPx + Math.round(0 / sp);
    const gy = layout.centerPy + Math.round(1600 / sp);
    const tx = Math.floor(gx / TILE_SIZE);
    const ty = Math.floor(gy / TILE_SIZE);
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) await jobs.run({ kind: 'fetch', zoom: 13, x: tx + dx, y: ty + dy });
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) await jobs.run({ kind: 'fetch', zoom: 10, x: Math.floor((tx + dx) / 8), y: Math.floor((ty + dy) / 8) });
    // The trails, laid on the start heightmap as the streamer lays them, their shape handed to the jobs.
    const nearRes = await jobs.run({ kind: 'window', gx0: layout.near.x0, gy0: layout.near.y0, size: layout.near.count });
    if (nearRes.kind !== 'window') throw new Error('no window');
    const near = new Heightmap(layout.near.count, sp, nearRes.heights);
    const before = Float32Array.from(near.heights);
    const net = layTrailNetwork(near, layout.near.x0, layout.near.y0, params, 0, 0, benchTrailPlans(), true);
    for (let k = 0; k < before.length; k++) if (before[k] !== near.heights[k]) shaped++;
    await jobs.run({ kind: 'shape', shape: net.shape, frame: params });
    const b = await jobs.run({ kind: 'bake', tx, ty, params });
    if (b.kind !== 'bake') throw new Error('no bake');
    bake = b.bake;
    const size = 641;
    const gx0 = tx * TILE_SIZE - 100;
    const gy0 = ty * TILE_SIZE - 100;
    const w = await jobs.run({ kind: 'window', gx0, gy0, size });
    if (w.kind !== 'window') throw new Error('no window');
    physics = new Heightmap(size, sp, w.heights, (gx0 - layout.centerPx) * sp, (gy0 - layout.centerPy) * sp);
  }, 60_000);

  it('the trails really change the ground here (the test is not comparing untouched heights)', () => {
    expect(shaped).toBeGreaterThan(1000);
  });

  it('every drawn level-0 vertex is on the physics heightmap', () => {
    const verts = level0Vertices(bake);
    expect(verts.length).toBe(16 * NODE_VERTS * NODE_VERTS);
    let worst = 0;
    for (const [x, y, z] of verts) worst = Math.max(worst, Math.abs(physics.heightAt(x, z) - y));
    expect(worst).toBeLessThan(1e-3);
  });

  it('between vertices the drawn triangles and heightAt agree everywhere (no invisible bumps or seams)', () => {
    const map = new Map<string, number>();
    for (const [x, y, z] of level0Vertices(bake)) map.set(`${Math.round(x / sp)},${Math.round(z / sp)}`, y);
    let worst = 0;
    let n = 0;
    const x0 = bake.tx * TILE_SIZE;
    for (let k = 0; k < 4000; k++) {
      // A fixed scatter over the tile, including points on cell and node edges.
      const u = ((k * 0.6180339887) % 1) * (TILE_SIZE - 1);
      const v = ((k * 0.7548776662) % 1) * (TILE_SIZE - 1);
      const x = (x0 + u - layout.centerPx) * sp;
      const z = (bake.ty * TILE_SIZE + v - layout.centerPy) * sp;
      const d = drawnAt(map, sp, x, z);
      if (d === null) continue;
      worst = Math.max(worst, Math.abs(d - physics.heightAt(x, z)));
      n++;
    }
    expect(n).toBeGreaterThan(3900);
    expect(worst).toBeLessThan(2e-3);
  });

  it('the shaped ground differs from the bench formula only on the trails', () => {
    // Far off the course (about 500 m east), on a grid node, the ground is the formula (float32 storage aside).
    const x = Math.round(500 / sp) * sp;
    const z = Math.round(1600 / sp) * sp;
    expect(Math.abs(physics.heightAt(x, z) - benchHeight(x, z))).toBeLessThan(0.01);
  });
});

describe('collision terrain matches the drawn terrain (refined real tile)', () => {
  it('a refined Mount Hood tile bakes to the same surface its physics window stitches', () => {
    const raw = decodePngTile(readFileSync(fileURLToPath(new URL('../fixtures/terrarium-13-1326-2934-mount-hood.png', import.meta.url))), 'hood');
    const refined = refineTile(raw, tileSpacing(13, 2934));
    const field = new TileField();
    // The one real tile, surrounded by flat neighbours at its mean height (the bake reads a margin around it).
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) field.setTile(13, 1326 + dx, 2934 + dy, dx === 0 && dy === 0 ? refined : new Float32Array(TILE_SIZE * TILE_SIZE).fill(refined[0] ?? 0));
    const sp = tileSpacing(13, 2934);
    const params: BakeParams = { originPx: 1326 * TILE_SIZE + 128, originPy: 2934 * TILE_SIZE + 128, spacing: sp, sunDir: [0.4, 0.7, 0.3], treeLine: 2000, seed: 1 };
    const bake = bakeTile(field, 1326, 2934, params);
    const h = new Float32Array(TILE_SIZE * TILE_SIZE);
    expect(field.stitch(1326 * TILE_SIZE, 2934 * TILE_SIZE, TILE_SIZE, TILE_SIZE, h, false)).toBe(true);
    const physics = new Heightmap(TILE_SIZE, sp, h, -128 * sp, -128 * sp);
    let worst = 0;
    for (const [x, y, z] of level0Vertices(bake)) {
      if (!physics.contains(x, z, 0)) continue;
      worst = Math.max(worst, Math.abs(physics.heightAt(x, z) - y));
    }
    expect(worst).toBeLessThan(1e-3);
  });
});
