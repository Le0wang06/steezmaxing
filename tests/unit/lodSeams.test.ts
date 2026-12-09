// Terrain level-of-detail seams and transitions, on rough synthetic ground and
// on the real Mount Hood tile:
//  - watertight: along every edge two nodes share (same tile or across tiles,
//    every pairing of levels, also pairings the selector never makes), at many
//    morph states, the gap between the two drawn edges is closed by the higher
//    node's skirt;
//  - what the selector actually draws has (almost) no step at all;
//  - geomorphing removes the pop when a node splits or merges;
//  - under the rider the drawn surface is the physics heightmap (no morph).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { NODE_VERTEX_COUNT, bakeTile, type BakeParams, type TileBake } from '../../src/terrain/bake.ts';
import { MORPH_CODE, MORPH_START, MORPH_STRIDE, levelHeight, morphRanges, morphedHeight, smoothstep, type MorphRanges } from '../../src/terrain/lodMorph.ts';
import { NODES_PER_TILE, NODE_CELLS, NODE_VERTS, nodeFromIndex, nodeSpan, nodeStep, pathDistToTile, selectMask } from '../../src/terrain/streamPlan.ts';
import { TileField } from '../../src/terrain/tileField.ts';
import { TILE_SIZE } from '../../src/geospatial/tileMath.ts';
import { decodePngTile } from '../../tools/mountain-importer/nodeTiles.ts';

/** The three quality levels' split distances (src/rendering/quality.ts): l0M, l1M. */
const PRESETS: ReadonlyArray<readonly [number, number]> = [
  [1200, 3000],
  [900, 2000],
  [320, 1000],
];

interface World {
  readonly name: string;
  readonly params: BakeParams;
  readonly bakes: TileBake[];
}

interface DrawnNode {
  readonly bake: TileBake;
  readonly k: number;
  readonly level: number;
  /** Global zoom-13 pixel box. */
  readonly x0: number;
  readonly y0: number;
  readonly span: number;
  readonly step: number;
}

function nodesOf(bake: TileBake): DrawnNode[] {
  const out: DrawnNode[] = [];
  for (let k = 0; k < NODES_PER_TILE; k++) {
    const n = nodeFromIndex(k);
    const span = nodeSpan(n.level);
    out.push({ bake, k, level: n.level, x0: bake.tx * TILE_SIZE + n.ix * span, y0: bake.ty * TILE_SIZE + n.iy * span, span, step: nodeStep(n.level) });
  }
  return out;
}

const SPACING = 13.4;

/** Drawn (morphed) height of grid vertex (i, j) of a node, focus in world metres. */
function vertexY(n: DrawnNode, i: number, j: number, fx: number, fz: number, r: MorphRanges): number {
  const v = n.k * NODE_VERTEX_COUNT + j * NODE_VERTS + i;
  const p = n.bake.positions;
  const m = n.bake.morph.subarray(v * MORPH_STRIDE, (v + 1) * MORPH_STRIDE);
  return morphedHeight(p[v * 3 + 1] ?? 0, m, p[v * 3] ?? 0, p[v * 3 + 2] ?? 0, fx, fz, r, SPACING);
}

/** Drawn height of a node's edge at global pixel (gx, gy) on its boundary (linear between edge vertices). */
function edgeHeight(n: DrawnNode, gx: number, gy: number, fx: number, fz: number, r: MorphRanges): number {
  const lx = (gx - n.x0) / n.step;
  const ly = (gy - n.y0) / n.step;
  const along = (a: number): [number, number] => {
    const a0 = Math.min(NODE_CELLS - 1, Math.floor(a));
    return [a0, a - a0];
  };
  if (lx === 0 || lx === NODE_CELLS) {
    const [j0, t] = along(ly);
    return vertexY(n, lx, j0, fx, fz, r) * (1 - t) + vertexY(n, lx, j0 + 1, fx, fz, r) * t;
  }
  if (ly === 0 || ly === NODE_CELLS) {
    const [i0, t] = along(lx);
    return vertexY(n, i0, ly, fx, fz, r) * (1 - t) + vertexY(n, i0 + 1, ly, fx, fz, r) * t;
  }
  throw new Error(`(${gx}, ${gy}) is not on node ${n.k}'s edge`);
}

/** Drawn height of a node's surface at global pixel (gx, gy) inside it (its triangles, b-c split). */
function surfaceHeight(n: DrawnNode, gx: number, gy: number, fx: number, fz: number, r: MorphRanges): number {
  const lx = (gx - n.x0) / n.step;
  const ly = (gy - n.y0) / n.step;
  const i = Math.min(NODE_CELLS - 1, Math.floor(lx));
  const j = Math.min(NODE_CELLS - 1, Math.floor(ly));
  const u = lx - i;
  const v = ly - j;
  const ha = vertexY(n, i, j, fx, fz, r);
  const hb = vertexY(n, i + 1, j, fx, fz, r);
  const hc = vertexY(n, i, j + 1, fx, fz, r);
  if (u + v <= 1) return ha + (hb - ha) * u + (hc - ha) * v;
  const hd = vertexY(n, i + 1, j + 1, fx, fz, r);
  return hd + (hc - hd) * (1 - u) + (hb - hd) * (1 - v);
}

interface SharedEdge {
  readonly a: DrawnNode;
  readonly b: DrawnNode;
  /** Points along the shared segment, global pixels. */
  readonly pts: ReadonlyArray<readonly [number, number]>;
}

/** Every pair of non-overlapping nodes that share an edge segment, with sample points every half pixel. */
function sharedEdges(nodes: DrawnNode[]): SharedEdge[] {
  const out: SharedEdge[] = [];
  for (let p = 0; p < nodes.length; p++) {
    for (let q = p + 1; q < nodes.length; q++) {
      const a = nodes[p]!;
      const b = nodes[q]!;
      const ax1 = a.x0 + a.span;
      const ay1 = a.y0 + a.span;
      const bx1 = b.x0 + b.span;
      const by1 = b.y0 + b.span;
      const ox = Math.min(ax1, bx1) - Math.max(a.x0, b.x0);
      const oy = Math.min(ay1, by1) - Math.max(a.y0, b.y0);
      if (ox > 0 && oy > 0) continue; // One holds the other (parent and child).
      const pts: Array<[number, number]> = [];
      if (ox === 0 && oy > 0) {
        const x = ax1 === b.x0 ? ax1 : a.x0;
        for (let y = Math.max(a.y0, b.y0); y <= Math.min(ay1, by1); y += 0.5) pts.push([x, y]);
      } else if (oy === 0 && ox > 0) {
        const y = ay1 === b.y0 ? ay1 : a.y0;
        for (let x = Math.max(a.x0, b.x0); x <= Math.min(ax1, bx1); x += 0.5) pts.push([x, y]);
      } else continue;
      out.push({ a, b, pts });
    }
  }
  return out;
}

/** Focus points (world metres) across and around the baked tiles: every node sees every morph state somewhere. */
function focusPoints(w: World): Array<[number, number]> {
  const sp = w.params.spacing;
  const xs = w.bakes.map((b) => b.tx);
  const ys = w.bakes.map((b) => b.ty);
  const gx0 = Math.min(...xs) * TILE_SIZE;
  const gy0 = Math.min(...ys) * TILE_SIZE;
  const gx1 = (Math.max(...xs) + 1) * TILE_SIZE;
  const gy1 = (Math.max(...ys) + 1) * TILE_SIZE;
  const out: Array<[number, number]> = [];
  for (let a = -1; a <= 5; a++) {
    for (let c = -1; c <= 5; c++) {
      const gx = gx0 + ((gx1 - gx0) * a) / 4 + 7.3;
      const gy = gy0 + ((gy1 - gy0) * c) / 4 + 3.1;
      out.push([(gx - w.params.originPx) * sp, (gy - w.params.originPy) * sp]);
    }
  }
  return out;
}

const pairName = (e: SharedEdge): string => {
  const [lo, hi] = [Math.min(e.a.level, e.b.level), Math.max(e.a.level, e.b.level)];
  const across = e.a.bake !== e.b.bake;
  return `L${lo}-L${hi}${across ? ' across tiles' : ' in tile'}`;
};

// ---- worlds --------------------------------------------------------------

const SYN_TX = 1000;
const SYN_TY = 2000;

/** Rough synthetic terrain: 300 m hills with 40 m ridges every few pixels. */
function synHeight(gx: number, gy: number): number {
  return 1500 + 300 * Math.sin(gx * 0.021) * Math.cos(gy * 0.017) + 40 * Math.sin(gx * 0.9 + gy * 1.3) + 0.25 * ((gx * 7 + gy * 13) % 11);
}

function fieldFrom(height: (gx: number, gy: number) => number, cx: number, cy: number, reach: number): TileField {
  const f = new TileField();
  for (let dy = -reach; dy <= reach; dy++) {
    for (let dx = -reach; dx <= reach; dx++) {
      const tx = cx + dx;
      const ty = cy + dy;
      const t = new Float32Array(TILE_SIZE * TILE_SIZE);
      for (let j = 0; j < TILE_SIZE; j++) for (let i = 0; i < TILE_SIZE; i++) t[j * TILE_SIZE + i] = height(tx * TILE_SIZE + i, ty * TILE_SIZE + j);
      f.setTile(13, tx, ty, t);
    }
  }
  return f;
}

function params(cx: number, cy: number): BakeParams {
  return { originPx: cx * TILE_SIZE + 100, originPy: cy * TILE_SIZE + 60, spacing: SPACING, sunDir: [-0.6486, 0.2588, 0.7157], treeLine: 1800, seed: 0x5eed };
}

function bake2x2(name: string, field: TileField, cx: number, cy: number): World {
  const p = params(cx, cy);
  const bakes: TileBake[] = [];
  for (let dy = 0; dy <= 1; dy++) for (let dx = 0; dx <= 1; dx++) bakes.push(bakeTile(field, cx + dx, cy + dy, p));
  return { name, params: p, bakes };
}

const HOOD_TX = 1326;
const HOOD_TY = 2934;

/** The real Mount Hood tile (13/1326/2934), extended past its edges by its edge values. */
function hoodField(): TileField {
  const path = fileURLToPath(new URL('../fixtures/terrarium-13-1326-2934-mount-hood.png', import.meta.url));
  const tile = decodePngTile(readFileSync(path), 'mount-hood');
  const at = (gx: number, gy: number): number => {
    const i = Math.min(TILE_SIZE - 1, Math.max(0, gx - HOOD_TX * TILE_SIZE));
    const j = Math.min(TILE_SIZE - 1, Math.max(0, gy - HOOD_TY * TILE_SIZE));
    return tile[j * TILE_SIZE + i] ?? 0;
  };
  return fieldFrom(at, HOOD_TX, HOOD_TY, 3);
}

// ---- tests ---------------------------------------------------------------

describe('terrain level-of-detail seams', () => {
  const worlds: World[] = [];
  beforeAll(() => {
    worlds.push(bake2x2('synthetic', fieldFrom(synHeight, SYN_TX, SYN_TY, 3), SYN_TX, SYN_TY));
    worlds.push(bake2x2('mount hood', hoodField(), HOOD_TX, HOOD_TY));
  });

  it('closes every gap between neighbouring nodes at every level pairing and morph state (skirts)', () => {
    const seen = new Map<string, { samples: number; worstRatio: number; worstGap: number }>();
    for (const w of worlds) {
      const nodes = w.bakes.flatMap(nodesOf);
      const edges = sharedEdges(nodes);
      const states: Array<{ r: MorphRanges; f: [number, number] }> = [];
      // No morph at all (everything at full detail), and everything fully morphed.
      states.push({ r: { a0: 1e9, b0: 2e9, a1: 3e9, b1: 4e9 }, f: [0, 0] });
      states.push({ r: { a0: -2, b0: -1, a1: -2, b1: -1 }, f: [0, 0] });
      for (const [l0M, l1M] of PRESETS) for (const f of focusPoints(w)) states.push({ r: morphRanges(l0M, l1M), f });
      for (const e of edges) {
        const name = `${w.name} ${pairName(e)}`;
        const rec = seen.get(name) ?? { samples: 0, worstRatio: 0, worstGap: 0 };
        const sa = e.a.bake.skirts[e.a.k] ?? 0;
        const sb = e.b.bake.skirts[e.b.k] ?? 0;
        for (const { r, f } of states) {
          for (const [gx, gy] of e.pts) {
            const ha = edgeHeight(e.a, gx, gy, f[0], f[1], r);
            const hb = edgeHeight(e.b, gx, gy, f[0], f[1], r);
            const gap = Math.abs(ha - hb);
            const skirt = ha >= hb ? sa : sb;
            rec.samples++;
            if (gap > rec.worstGap) rec.worstGap = gap;
            if (gap / skirt > rec.worstRatio) rec.worstRatio = gap / skirt;
          }
        }
        seen.set(name, rec);
      }
    }
    for (const [name, rec] of [...seen].sort()) {
      console.info(`[lod] ${name}: ${rec.samples} samples, widest gap ${rec.worstGap.toFixed(2)} m, ${(rec.worstRatio * 100).toFixed(0)}% of the skirt`);
    }
    // Every pairing of levels, inside a tile and across a tile edge, on both terrains.
    for (const w of ['synthetic', 'mount hood']) {
      for (const pair of ['L0-L0', 'L0-L1', 'L0-L2', 'L1-L1', 'L1-L2', 'L2-L2']) {
        for (const where of [' in tile', ' across tiles']) {
          // A level-2 node holds its whole tile: it only meets other nodes across a tile edge.
          if (pair.includes('L2') && where === ' in tile') continue;
          const rec = seen.get(`${w} ${pair}${where}`);
          expect(rec, `${w} ${pair}${where}`).toBeDefined();
          expect(rec!.samples, `${w} ${pair}${where}`).toBeGreaterThan(1000);
          // The skirt reaches past the gap; < 1 means watertight.
          expect(rec!.worstRatio, `${w} ${pair}${where}: gap ${rec!.worstGap.toFixed(2)} m`).toBeLessThan(1);
        }
      }
    }
    // About 4.3 s alone (before this change too); with the whole suite running in parallel it passed the 5 s default.
  }, 20_000);

  it('draws what the selector picks with no step between neighbours', () => {
    let worst = 0;
    let pairs = 0;
    for (const w of worlds) {
      const sp = w.params.spacing;
      for (const [l0M, l1M] of PRESETS) {
        const r = morphRanges(l0M, l1M);
        const ranges = { l0: l0M / sp, l1: l1M / sp };
        for (const [fx, fz] of focusPoints(w)) {
          const px = fx / sp + w.params.originPx;
          const py = fz / sp + w.params.originPy;
          const drawn = w.bakes.flatMap((b) => {
            const mask = selectMask(b.tx, b.ty, px, py, ranges);
            return nodesOf(b).filter((n) => mask & (1 << n.k));
          });
          for (const e of sharedEdges(drawn)) {
            pairs++;
            for (const [gx, gy] of e.pts) worst = Math.max(worst, Math.abs(edgeHeight(e.a, gx, gy, fx, fz, r) - edgeHeight(e.b, gx, gy, fx, fz, r)));
          }
        }
      }
    }
    expect(pairs).toBeGreaterThan(500);
    // Neighbours the selector draws differ by at most one level, and on their shared edge the finer one has
    // fully morphed onto the coarser node's drawn edge: only float rounding is left.
    expect(worst).toBeLessThan(1e-3);
    console.info(`[lod] largest step between drawn neighbours: ${worst.toFixed(3)} m over ${pairs} shared edges`);
  });

  it('removes the pop when a node splits or merges (geomorphing)', () => {
    // Compare, at every vertex of the finer nodes, the surface drawn just before and just after the switch.
    let worstMorph = 0;
    let worstPlain = 0;
    for (const w of worlds) {
      const sp = w.params.spacing;
      for (const [l0M, l1M] of PRESETS) {
        const r = morphRanges(l0M, l1M);
        const none: MorphRanges = { a0: 1e9, b0: 2e9, a1: 3e9, b1: 4e9 };
        for (const b of w.bakes) {
          const nodes = nodesOf(b);
          for (const fine of nodes.filter((n) => n.level < 2)) {
            const parent = nodes.find((n) => n.level === fine.level + 1 && fine.x0 >= n.x0 && fine.x0 < n.x0 + n.span && fine.y0 >= n.y0 && fine.y0 < n.y0 + n.span)!;
            // The focus that makes `parent` split: exactly at its split distance, west of the parent box.
            const split = fine.level === 0 ? l0M : l1M;
            const fx = (parent.x0 - w.params.originPx) * sp - split;
            const fz = (parent.y0 + parent.span / 2 - w.params.originPy) * sp;
            for (let j = 0; j <= NODE_CELLS; j += 3) {
              for (let i = 0; i <= NODE_CELLS; i += 3) {
                const gx = fine.x0 + i * fine.step;
                const gy = fine.y0 + j * fine.step;
                worstMorph = Math.max(worstMorph, Math.abs(vertexY(fine, i, j, fx, fz, r) - surfaceHeight(parent, gx, gy, fx, fz, r)));
                worstPlain = Math.max(worstPlain, Math.abs(vertexY(fine, i, j, fx, fz, none) - surfaceHeight(parent, gx, gy, fx, fz, none)));
              }
            }
          }
        }
      }
    }
    console.info(`[lod] largest pop at a split: ${worstPlain.toFixed(2)} m without morphing, ${worstMorph.toFixed(3)} m with`);
    expect(worstPlain).toBeGreaterThan(5);
    expect(worstMorph).toBeLessThan(1e-3);
  });

  it('draws the full-resolution heights (the physics surface) near the rider', () => {
    for (const w of worlds) {
      for (const [l0M, l1M] of PRESETS) {
        const r = morphRanges(l0M, l1M);
        for (const b of w.bakes) {
          const n = nodesOf(b).find((x) => x.level === 0)!;
          // Focus on this node's centre: every vertex within a0 is exactly at its baked height.
          const cx = (n.x0 + n.span / 2 - w.params.originPx) * w.params.spacing;
          const cz = (n.y0 + n.span / 2 - w.params.originPy) * w.params.spacing;
          for (let j = 0; j <= NODE_CELLS; j++) {
            for (let i = 0; i <= NODE_CELLS; i++) {
              const v = n.k * NODE_VERTEX_COUNT + j * NODE_VERTS + i;
              const x = b.positions[v * 3] ?? 0;
              const z = b.positions[v * 3 + 2] ?? 0;
              if (Math.hypot(x - cx, z - cz) >= r.a0) continue;
              expect(vertexY(n, i, j, cx, cz, r)).toBe(b.positions[v * 3 + 1]);
            }
          }
        }
      }
    }
    expect(smoothstep(MORPH_START * 100, 100, MORPH_START * 100)).toBe(0);
  });

  it('bakes morph data that lands each vertex on the coarser levels when fully morphed', () => {
    const w = worlds[0]!;
    const b = w.bakes[0]!;
    const at = (px: number, py: number): number => synHeight(b.tx * TILE_SIZE + px, b.ty * TILE_SIZE + py);
    const full: MorphRanges = { a0: -2, b0: -1, a1: -2, b1: -1 };
    const fine: MorphRanges = { a0: -2, b0: -1, a1: 1e9, b1: 2e9 };
    const codes = new Set<number>();
    for (const n of nodesOf(b).filter((x) => x.k === 0 || x.k === 2 || x.k === 10)) {
      const lx0 = n.x0 - b.tx * TILE_SIZE;
      const ly0 = n.y0 - b.ty * TILE_SIZE;
      for (let j = 0; j <= NODE_CELLS; j += 3) {
        for (let i = 0; i <= NODE_CELLS; i += 1) {
          const v = n.k * NODE_VERTEX_COUNT + j * NODE_VERTS + i;
          codes.add(b.morph[v * MORPH_STRIDE + 3] ?? -1);
          const px = lx0 + i * n.step;
          const py = ly0 + j * n.step;
          // Every k = 1: the level-2 surface. k0 = 1, k1 = 0: the level-1 surface (level 0 only).
          expect(vertexY(n, i, j, 0, 0, full)).toBeCloseTo(levelHeight(at, 2, px, py), 2);
          if (n.level === 0) expect(vertexY(n, i, j, 0, 0, fine)).toBeCloseTo(levelHeight(at, 1, px, py), 2);
          if (n.level === 2) expect(vertexY(n, i, j, 0, 0, full)).toBe(b.positions[v * 3 + 1]);
        }
      }
    }
    expect([...codes].sort()).toEqual(Object.values(MORPH_CODE).sort());
  });

  it('keeps the level-0 morph band inside the distance where level 1 is still unmorphed, for every quality level', () => {
    for (const [l0M, l1M] of PRESETS) {
      const r = morphRanges(l0M, l1M);
      expect(r.b0).toBeLessThanOrEqual(r.a1);
    }
    expect(() => morphRanges(900, 1000)).toThrow(/l0 <=/);
  });
});

describe('stream order', () => {
  it('puts tiles on the way ahead of the rider before tiles behind', () => {
    const fx = 10 * TILE_SIZE + 128;
    const fy = 10 * TILE_SIZE + 128;
    // Heading east, two tiles ahead.
    const ax = fx + 2 * TILE_SIZE;
    expect(pathDistToTile(10, 10, fx, fy, ax, fy)).toBe(0);
    expect(pathDistToTile(12, 10, fx, fy, ax, fy)).toBe(0);
    expect(pathDistToTile(8, 10, fx, fy, ax, fy)).toBeGreaterThan(pathDistToTile(11, 10, fx, fy, ax, fy));
    expect(pathDistToTile(9, 10, fx, fy, ax, fy)).toBeGreaterThan(0);
  });

  it('selects nodes as a bit mask without allocating per call', () => {
    const ranges = { l1: 300, l0: 120 };
    expect(selectMask(10, 10, 10 * TILE_SIZE + 128, 5000, ranges)).toBe(1);
    const mask = selectMask(10, 10, 10 * TILE_SIZE + 5, 10 * TILE_SIZE + 5, ranges);
    expect(mask & 1).toBe(0);
    // Under the focus: level-0 node 5 (the north-west sixteenth).
    expect(mask & (1 << 5)).not.toBe(0);
  });
});
