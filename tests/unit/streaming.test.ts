import { BufferAttribute, BufferGeometry, DoubleSide, Mesh, MeshBasicMaterial, Raycaster, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  DETAIL_SIZE,
  NODE_VERTEX_COUNT,
  bakeTile,
  nodeIndices,
  treeInstances,
  type BakeParams,
  type TileBake,
} from '../../src/terrain/bake.ts';
import { TREE_STRIDE } from '../../src/environment/forest.ts';
import { fromHalf, toHalf } from '../../src/terrain/halfFloat.ts';
import { Heightmap } from '../../src/terrain/heightmap.ts';
import {
  NODES_PER_TILE,
  bakeNeighbourhood,
  needsRecentre,
  nodeFromIndex,
  nodeIndex,
  selectNodes,
  tilesAround,
  windowAround,
} from '../../src/terrain/streamPlan.ts';
import { TileField, nearTilesForBlock } from '../../src/terrain/tileField.ts';
import { TILE_SIZE } from '../../src/geospatial/tileMath.ts';

const TX = 1000;
const TY = 2000;

/** Rough synthetic terrain as a function of the global zoom-13 pixel: any triangle mismatch shows. */
function heightAtPixel(gx: number, gy: number): number {
  return 1500 + 300 * Math.sin(gx * 0.021) * Math.cos(gy * 0.017) + 40 * Math.sin(gx * 0.9 + gy * 1.3) + 0.25 * ((gx * 7 + gy * 13) % 11);
}

function syntheticTile(tx: number, ty: number): Float32Array {
  const t = new Float32Array(TILE_SIZE * TILE_SIZE);
  for (let j = 0; j < TILE_SIZE; j++) for (let i = 0; i < TILE_SIZE; i++) t[j * TILE_SIZE + i] = heightAtPixel(tx * TILE_SIZE + i, ty * TILE_SIZE + j);
  return t;
}

function syntheticField(): TileField {
  const f = new TileField();
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) f.setTile(13, TX + dx, TY + dy, syntheticTile(TX + dx, TY + dy));
  return f;
}

const PARAMS: BakeParams = {
  originPx: TX * TILE_SIZE + 100,
  originPy: TY * TILE_SIZE + 60,
  spacing: 13.4,
  sunDir: [-0.6486, 0.2588, 0.7157],
  // Above the synthetic terrain's lowest ground so trees are placed.
  treeLine: 1800,
  seed: 0x5eed,
};

describe('stream plan', () => {
  it('maps every node index to a node and back', () => {
    for (let k = 0; k < NODES_PER_TILE; k++) expect(nodeIndex(nodeFromIndex(k))).toBe(k);
  });

  it('draws a far tile as one node and splits towards the focus', () => {
    const ranges = { l1: 200, l0: 80 };
    expect(selectNodes(10, 10, 10 * TILE_SIZE + 128, 2000, ranges)).toEqual([0]);
    const near = selectNodes(10, 10, 10 * TILE_SIZE + 5, 10 * TILE_SIZE + 5, ranges);
    const levels = near.map((k) => nodeFromIndex(k).level);
    expect(levels).toContain(0);
    expect(levels).not.toContain(2);
  });

  it('covers each tile exactly once whatever the focus', () => {
    const ranges = { l1: 300, l0: 120 };
    for (const [fx, fy] of [
      [10 * TILE_SIZE + 3, 10 * TILE_SIZE + 250],
      [10 * TILE_SIZE + 128, 10 * TILE_SIZE + 128],
      [9 * TILE_SIZE, 11 * TILE_SIZE + 40],
    ] as const) {
      const covered = new Uint8Array(TILE_SIZE * TILE_SIZE);
      for (const k of selectNodes(10, 10, fx, fy, ranges)) {
        const n = nodeFromIndex(k);
        const span = TILE_SIZE >> (2 - n.level);
        for (let j = 0; j < span; j++) for (let i = 0; i < span; i++) covered[(n.iy * span + j) * TILE_SIZE + n.ix * span + i]! += 1;
      }
      expect(covered.every((c) => c === 1)).toBe(true);
    }
  });

  it('lists tiles around a focus nearest first, inside the world', () => {
    const tiles = tilesAround(5 * TILE_SIZE + 10, 5 * TILE_SIZE + 10, 300, 8192);
    expect(tiles[0]).toMatchObject({ tx: 5, ty: 5, dist: 0 });
    for (let k = 1; k < tiles.length; k++) expect(tiles[k]!.dist).toBeGreaterThanOrEqual(tiles[k - 1]!.dist);
    expect(tilesAround(10, 10, 600, 8192).every((t) => t.tx >= 0 && t.ty >= 0)).toBe(true);
  });

  it('waits for the 3 x 3 neighbourhood before a bake (the margin beyond reads the zoom-10 backdrop)', () => {
    expect(bakeNeighbourhood(3, 4)).toHaveLength(9);
    expect(bakeNeighbourhood(3, 4)).toContainEqual([2, 5]);
  });

  it('moves the physics window only once the rider is far from its centre', () => {
    const w = windowAround(10_000, 20_000, 641);
    expect(w.gx0 + 320).toBe(10_000);
    expect(needsRecentre(w, 10_050, 20_050, 100)).toBe(false);
    expect(needsRecentre(w, 10_120, 20_000, 100)).toBe(true);
  });
});

describe('tile field', () => {
  it('samples across a tile seam without a step', () => {
    const f = syntheticField();
    for (const gx of [TX * TILE_SIZE - 1, TX * TILE_SIZE, TX * TILE_SIZE + 1]) {
      expect(f.sample(gx, TY * TILE_SIZE + 7)).toBeCloseTo(heightAtPixel(gx, TY * TILE_SIZE + 7), 3);
    }
  });

  it('stitches a block spanning four tiles exactly, and reports a missing tile', () => {
    const f = syntheticField();
    const w = 300;
    const out = new Float32Array(w * w);
    const gx0 = TX * TILE_SIZE - 150;
    const gy0 = TY * TILE_SIZE - 150;
    expect(f.stitch(gx0, gy0, w, w, out, false)).toBe(true);
    let worst = 0;
    for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) worst = Math.max(worst, Math.abs(out[j * w + i]! - heightAtPixel(gx0 + i, gy0 + j)));
    expect(worst).toBeLessThan(1e-3);
    expect(nearTilesForBlock(gx0, gy0, w, w)).toHaveLength(4);
    expect(f.stitch(TX * TILE_SIZE + 3 * TILE_SIZE - 10, gy0, 40, 40, new Float32Array(1600), false)).toBe(false);
  });

  it('falls back to the zoom-10 surface where zoom-13 is missing', () => {
    const f = new TileField();
    const z10 = new Float32Array(TILE_SIZE * TILE_SIZE).fill(777);
    f.setTile(10, Math.floor(TX / 8), Math.floor(TY / 8), z10);
    expect(Number.isNaN(f.sampleNear(TX * TILE_SIZE + 5, TY * TILE_SIZE + 5))).toBe(true);
    expect(f.sample(TX * TILE_SIZE + 5, TY * TILE_SIZE + 5)).toBeCloseTo(777, 3);
  });
});

describe('half floats', () => {
  it('round-trips normals and occlusion values within half precision', () => {
    for (const v of [0, 1, -1, 0.5, 0.123, -0.987, 0.0001, 65504]) {
      expect(Math.abs(fromHalf(toHalf(v)) - v)).toBeLessThanOrEqual(Math.max(Math.abs(v) * 1e-3, 1e-7));
    }
  });
});

describe('tile bake', () => {
  let field: TileField;
  let bake: TileBake;
  beforeAll(() => {
    field = syntheticField();
    bake = bakeTile(field, TX, TY, PARAMS);
  });

  it('puts the full-resolution node exactly on the triangles heightAt uses (raycast)', () => {
    // The physics heightmap the streamer stitches around the rider.
    const size = 400;
    const gx0 = TX * TILE_SIZE - 60;
    const gy0 = TY * TILE_SIZE - 60;
    const h = new Float32Array(size * size);
    field.stitch(gx0, gy0, size, size, h, false);
    const hm = new Heightmap(size, PARAMS.spacing, h, (gx0 - PARAMS.originPx) * PARAMS.spacing, (gy0 - PARAMS.originPy) * PARAMS.spacing);
    const index = nodeIndices();
    const ray = new Raycaster();
    const down = new Vector3(0, -1, 0);
    let worst = 0;
    let hits = 0;
    for (const k of [5, 12, 20]) {
      const off = k * NODE_VERTEX_COUNT * 3;
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(bake.positions.slice(off, off + NODE_VERTEX_COUNT * 3), 3));
      g.setIndex(new BufferAttribute(index, 1));
      const mesh = new Mesh(g, new MeshBasicMaterial({ side: DoubleSide }));
      mesh.updateMatrixWorld();
      const box = (g.computeBoundingBox(), g.boundingBox!);
      for (let s = 0; s < 400; s++) {
        const x = box.min.x + ((s * 0.6180339) % 1) * (box.max.x - box.min.x);
        const z = box.min.z + ((s * 0.4142135) % 1) * (box.max.z - box.min.z);
        ray.set(new Vector3(x, 10_000, z), down);
        const hit = ray.intersectObject(mesh)[0];
        if (!hit) continue;
        hits++;
        worst = Math.max(worst, Math.abs(hit.point.y - hm.heightAt(x, z)));
      }
    }
    expect(hits).toBeGreaterThan(1000);
    expect(worst).toBeLessThan(0.01);
  });

  it('bakes plausible normals, occlusion and sun visibility', () => {
    for (let t = 0; t < DETAIL_SIZE * DETAIL_SIZE; t += 97) {
      const nx = fromHalf(bake.detail[t * 4]!);
      const nz = fromHalf(bake.detail[t * 4 + 1]!);
      const ao = fromHalf(bake.detail[t * 4 + 2]!);
      const sun = fromHalf(bake.detail[t * 4 + 3]!);
      expect(nx * nx + nz * nz).toBeLessThanOrEqual(1.0001);
      expect(ao).toBeGreaterThanOrEqual(0);
      expect(ao).toBeLessThanOrEqual(1);
      expect(sun).toBeGreaterThanOrEqual(0);
      expect(sun).toBeLessThanOrEqual(1);
    }
  });

  it('indexes every tree by the pixel it stands in (the collision lookup)', () => {
    expect(bake.treeCount).toBeGreaterThan(100);
    expect(bake.treeCells[TILE_SIZE * TILE_SIZE]).toBe(bake.treeCount);
    for (let k = 0; k < bake.treeCount; k++) {
      const gx = bake.trees[k * TREE_STRIDE]! / PARAMS.spacing + PARAMS.originPx;
      const gy = bake.trees[k * TREE_STRIDE + 2]! / PARAMS.spacing + PARAMS.originPy;
      const cell = (Math.floor(gy) - TY * TILE_SIZE) * TILE_SIZE + (Math.floor(gx) - TX * TILE_SIZE);
      expect(k).toBeGreaterThanOrEqual(bake.treeCells[cell]!);
      expect(k).toBeLessThan(bake.treeCells[cell + 1]!);
    }
  });

  it('builds one instance per tree, grouped by tile quarter, standing on the ground', () => {
    const d = bake.treeDraw;
    expect(d.offsets[d.offsets.length - 1]).toBe(bake.treeCount);
    expect(d.matrices.length).toBe(bake.treeCount * 16);
    const ys = new Set<number>();
    for (let k = 0; k < bake.treeCount; k++) ys.add(Math.round(bake.trees[k * TREE_STRIDE + 1]! - 0.6));
    for (let s = 0; s < bake.treeCount; s++) expect(ys.has(Math.round(d.matrices[s * 16 + 13]!))).toBe(true);
  });

  it('gives the same trees whichever thread or order bakes them (seeded per tile)', () => {
    const again = bakeTile(field, TX, TY, PARAMS);
    expect(again.treeCount).toBe(bake.treeCount);
    expect(Array.from(again.trees.slice(0, 60))).toEqual(Array.from(bake.trees.slice(0, 60)));
  });
});

describe('tree instances', () => {
  it('composes yaw, width and height like Matrix4.compose', () => {
    const trees = new Float32Array([10, 100, 20, 12, 5, Math.PI / 2]);
    const d = treeInstances(trees, 1, 0, 0, 1000);
    const m = d.matrices;
    // Column 0 is the local x axis turned 90 degrees about y and scaled by the width.
    expect(m[0]).toBeCloseTo(0, 5);
    expect(m[2]).toBeCloseTo(-5, 5);
    expect(m[5]).toBeCloseTo(12, 5);
    expect(m[12]).toBe(10);
    expect(m[13]).toBeCloseTo(99.4, 5);
    expect(m[14]).toBe(20);
  });
});
