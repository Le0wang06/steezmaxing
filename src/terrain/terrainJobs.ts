// The terrain jobs (fetch + decode, tile bake, backdrop bake, physics
// window stitch) and the
// messages that carry them. The same class runs inside the terrain worker and,
// where workers are unavailable, on the main thread.

import { bakeFar, bakeTile, type BakeParams, type FarBake, type FarSpec, type TileBake } from './bake.ts';
import { fetchTerrariumTile } from '../geospatial/tileFetch.ts';
import { TileField } from './tileField.ts';
import { refineTile, tileSpacing } from './refine.ts';
import { benchTile, isBenchTile } from './benchCourse.ts';
import { NEAR_ZOOM } from '../geospatial/terrainSpec.ts';
import { applyShape, validateShape, type ShapeFrame, type TerrainShape } from './shape.ts';

/** The decoded heights of a tile, from the elevation source (the bench course's own, where it lies), and whether they need refining. */
async function sourceTile(zoom: number, x: number, y: number): Promise<{ heights: Float32Array; refine: boolean }> {
  if (isBenchTile(zoom, x, y)) return { heights: benchTile(zoom, x, y), refine: false };
  return { heights: await fetchTerrariumTile(zoom, x, y), refine: zoom === NEAR_ZOOM };
}

export type JobRequest =
  | { readonly kind: 'fetch'; readonly zoom: number; readonly x: number; readonly y: number }
  | { readonly kind: 'bake'; readonly tx: number; readonly ty: number; readonly params: BakeParams }
  | { readonly kind: 'far'; readonly spec: FarSpec; readonly params: BakeParams }
  | { readonly kind: 'evict'; readonly zoom: number; readonly x: number; readonly y: number }
  | { readonly kind: 'window'; readonly gx0: number; readonly gy0: number; readonly size: number }
  | { readonly kind: 'shape'; readonly shape: TerrainShape | null; readonly frame: ShapeFrame };

export type JobResult =
  | { readonly kind: 'fetch'; readonly heights: Float32Array }
  | { readonly kind: 'bake'; readonly bake: TileBake; readonly ms: number }
  | { readonly kind: 'far'; readonly far: FarBake; readonly ms: number }
  | { readonly kind: 'evict' }
  | { readonly kind: 'window'; readonly heights: Float32Array }
  | { readonly kind: 'shape' };

export interface JobMessage {
  readonly id: number;
  readonly request: JobRequest;
}

export type JobReply =
  | { readonly id: number; readonly ok: true; readonly result: JobResult }
  | { readonly id: number; readonly ok: false; readonly error: string };

/** Buffers a result can hand over without copying. */
export function transferables(result: JobResult): ArrayBuffer[] {
  const out: ArrayBuffer[] = [];
  const add = (a: { buffer: ArrayBufferLike }): void => {
    if (a.buffer instanceof ArrayBuffer && !out.includes(a.buffer)) out.push(a.buffer);
  };
  if (result.kind === 'fetch') add(result.heights);
  if (result.kind === 'bake') {
    const b = result.bake;
    for (const a of [b.detail, b.canopy, b.trees, b.treeCells, b.treeDraw.matrices, b.treeDraw.tints, b.treeDraw.offsets, b.features, b.rocks, b.rockDraw.matrices, b.rockDraw.looks, b.rockDraw.offsets, b.rockDraw.farCounts, b.positions, b.normals, b.morph, b.bounds, b.skirts]) add(a);
  }
  if (result.kind === 'far') {
    const f = result.far;
    for (const a of [f.positions, f.normals, f.light, f.indices]) add(a);
  }
  if (result.kind === 'window') add(result.heights);
  return out;
}

export class TerrainJobs {
  readonly field = new TileField();
  /** The trails pressed into the ground (shape.ts): every bake and physics window after it is set carries them. */
  private shape: TerrainShape | null = null;
  private shapeFrame: ShapeFrame | null = null;
  private readonly inflight = new Map<string, Promise<Float32Array>>();

  async run(request: JobRequest): Promise<JobResult> {
    switch (request.kind) {
      case 'fetch': {
        const heights = await this.ensureTile(request.zoom, request.x, request.y);
        // The caller gets its own copy; the field keeps the original for bakes.
        return { kind: 'fetch', heights: heights.slice() };
      }
      case 'bake': {
        const t0 = performance.now();
        const bake = bakeTile(this.field, request.tx, request.ty, request.params, this.shape);
        return { kind: 'bake', bake, ms: performance.now() - t0 };
      }
      case 'far': {
        const t0 = performance.now();
        const far = bakeFar(this.field, request.spec, request.params);
        return { kind: 'far', far, ms: performance.now() - t0 };
      }
      case 'evict':
        this.field.deleteTile(request.zoom, request.x, request.y);
        return { kind: 'evict' };
      case 'window': {
        // The physics heightmap around the rider, stitched here so the main thread only swaps it in.
        const { gx0, gy0, size } = request;
        if (!Number.isInteger(size) || size < 2 || !Number.isInteger(gx0) || !Number.isInteger(gy0)) {
          throw new Error(`Bad physics window ${gx0},${gy0} x ${size}`);
        }
        const heights = new Float32Array(size * size);
        if (!this.field.stitch(gx0, gy0, size, size, heights, false)) {
          throw new Error(`Physics window ${gx0},${gy0} x ${size} needs a zoom-13 tile this thread does not hold`);
        }
        if (this.shapeFrame) applyShape(heights, gx0, gy0, size, size, this.shapeFrame, this.shape);
        return { kind: 'window', heights };
      }
      case 'shape': {
        if (request.shape) validateShape(request.shape);
        this.shape = request.shape;
        this.shapeFrame = request.frame;
        return { kind: 'shape' };
      }
      default: {
        const never: never = request;
        throw new Error(`Unknown terrain job ${JSON.stringify(never)}`);
      }
    }
  }

  private ensureTile(zoom: number, x: number, y: number): Promise<Float32Array> {
    const have = this.field.getTile(zoom, x, y);
    if (have) return Promise.resolve(have);
    const key = `${zoom}/${x}/${y}`;
    const pending = this.inflight.get(key);
    if (pending) return pending;
    const job = sourceTile(zoom, x, y)
      .then((src) => {
        // Every zoom-13 tile is refined once, here, before the physics, the bakes or the main thread see it.
        const heights = src.refine ? refineTile(src.heights, tileSpacing(zoom, y)) : src.heights;
        this.field.setTile(zoom, x, y, heights);
        return heights;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, job);
    return job;
  }
}
