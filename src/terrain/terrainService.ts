// Main-thread side of the terrain jobs: a promise per request, answered by the
// terrain worker, or by the same jobs run in-thread when a module worker
// cannot start (then bakes do block the main thread, so the streamer spaces
// them out).

import type { BakeParams, FarBake, FarSpec, TileBake } from './bake.ts';
import { TerrainJobs, type JobReply, type JobRequest, type JobResult } from './terrainJobs.ts';
import type { ShapeFrame, TerrainShape } from './shape.ts';

const JOB_TIMEOUT_MS = 60_000;

interface Pending {
  resolve(result: JobResult): void;
  reject(err: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

export class TerrainService {
  private readonly worker: Worker | null;
  private readonly local: TerrainJobs | null;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;

  constructor() {
    let worker: Worker | null = null;
    try {
      worker = new Worker(new URL('./terrainWorker.ts', import.meta.url), { type: 'module', name: 'terrain' });
      worker.addEventListener('message', (e: MessageEvent<JobReply>) => this.settle(e.data));
      worker.addEventListener('error', (e) => this.failAll(new Error(`Terrain worker failed: ${e.message}`)));
    } catch {
      worker = null;
    }
    this.worker = worker;
    this.local = worker ? null : new TerrainJobs();
  }

  /** True when jobs run on a worker thread. */
  get threaded(): boolean {
    return this.worker !== null;
  }

  fetchTile(zoom: number, x: number, y: number): Promise<Float32Array> {
    return this.call({ kind: 'fetch', zoom, x, y }).then((r) => {
      if (r.kind !== 'fetch') throw new Error(`Expected a fetch result, got ${r.kind}`);
      return r.heights;
    });
  }

  bake(tx: number, ty: number, params: BakeParams): Promise<{ bake: TileBake; ms: number }> {
    return this.call({ kind: 'bake', tx, ty, params }).then((r) => {
      if (r.kind !== 'bake') throw new Error(`Expected a bake result, got ${r.kind}`);
      return { bake: r.bake, ms: r.ms };
    });
  }

  far(spec: FarSpec, params: BakeParams): Promise<{ far: FarBake; ms: number }> {
    return this.call({ kind: 'far', spec, params }).then((r) => {
      if (r.kind !== 'far') throw new Error(`Expected a backdrop result, got ${r.kind}`);
      return { far: r.far, ms: r.ms };
    });
  }

  /** The zoom-13 heights of a size x size block at global pixel (gx0, gy0), stitched off the main thread. */
  window(gx0: number, gy0: number, size: number): Promise<Float32Array> {
    return this.call({ kind: 'window', gx0, gy0, size }).then((r) => {
      if (r.kind !== 'window') throw new Error(`Expected a window result, got ${r.kind}`);
      return r.heights;
    });
  }

  /** Sets the trails pressed into the ground for every later bake and physics window (in order with them). */
  setShape(shape: TerrainShape | null, frame: ShapeFrame): Promise<void> {
    return this.call({ kind: 'shape', shape, frame }).then((r) => {
      if (r.kind !== 'shape') throw new Error(`Expected a shape result, got ${r.kind}`);
    });
  }

  evict(zoom: number, x: number, y: number): void {
    void this.call({ kind: 'evict', zoom, x, y }).catch(() => undefined);
  }

  dispose(): void {
    this.worker?.terminate();
    this.failAll(new Error('Terrain service stopped'));
  }

  private call(request: JobRequest): Promise<JobResult> {
    if (this.local) return this.local.run(request);
    const worker = this.worker;
    if (!worker) return Promise.reject(new Error('No terrain worker'));
    const id = this.nextId++;
    return new Promise<JobResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Terrain job ${request.kind} timed out after ${JOB_TIMEOUT_MS / 1000} s`));
      }, JOB_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      worker.postMessage({ id, request });
    });
  }

  private settle(reply: JobReply): void {
    if (typeof reply !== 'object' || reply === null || typeof reply.id !== 'number') return;
    const p = this.pending.get(reply.id);
    if (!p) return;
    this.pending.delete(reply.id);
    clearTimeout(p.timer);
    if (reply.ok) p.resolve(reply.result);
    else p.reject(new Error(reply.error));
  }

  private failAll(err: Error): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }
}
