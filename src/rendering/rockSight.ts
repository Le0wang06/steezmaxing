// The rocks drawn round the camera, as sight occluders for the chase camera (src/camera/occluders.ts).
//
// Rocks are drawn, not ridden: the rider's ground has none of them, so without this the chase camera would
// look straight through a boulder at the rider. The near rocks are one instanced mesh the environment keeps
// round the camera (named 'rocks-near', src/environment/rocks.ts); each time its instances change, or the
// camera has moved a few metres on, the rocks within GRID_HALF_M of the camera are read out of it into a
// small grid of cells. A query is a cell lookup and a few dome tests: each rock stands as a dome on its
// footprint (an ellipse in its world box), as high as the box's top at the middle and its bottom at the rim,
// which is close to a rounded boulder's shape and never lower than one at its middle.

import { Box3, InstancedMesh, Matrix4, Vector3, type Object3D } from 'three';
import type { SightOccluders } from '../camera/occluders.ts';

/** The name of the environment's near-rock mesh. */
export const NEAR_ROCKS_NAME = 'rocks-near';
/** Half the side of the square read round the camera (m): wider than the chase boom and its sight line. */
export const GRID_HALF_M = 40;
/** The grid's cell side (m). */
const CELL_M = 4;
const CELLS = (GRID_HALF_M * 2) / CELL_M;
/** The camera moves this far (m) from where the grid was read before it is read again. */
const REREAD_M = 12;
/** At most this many rocks are kept in the grid (the nearest first is not guaranteed: the first read). */
export const SIGHT_ROCKS_MAX = 1024;
/** While no rock mesh is in the scene, look for it this often (s). */
const SEARCH_EVERY_S = 1;
/** Floats per rock: centre x, centre z, half width x, half width z, bottom y, top y. */
const STRIDE = 6;

export class RockSight implements SightOccluders {
  private mesh: InstancedMesh | null = null;
  private searchedAt = Number.NEGATIVE_INFINITY;
  private readonly local = new Box3();
  private hasLocal = false;
  private version = -1;
  private count = -1;
  private cx = Number.POSITIVE_INFINITY;
  private cz = Number.POSITIVE_INFINITY;
  /** The grid's low corner (m). */
  private x0 = 0;
  private z0 = 0;
  private readonly rocks = new Float32Array(SIGHT_ROCKS_MAX * STRIDE);
  private n = 0;
  /** Cell c's rocks are items[start[c] .. start[c + 1]). */
  private readonly start = new Int32Array(CELLS * CELLS + 1);
  private items = new Int32Array(SIGHT_ROCKS_MAX * 4);
  private readonly fill = new Int32Array(CELLS * CELLS);
  private readonly m = new Matrix4();
  private readonly centre = new Vector3();
  private readonly half = new Vector3();

  /** Rocks in the grid now (tests and the debug overlay). */
  get size(): number {
    return this.n;
  }

  /**
   * Brings the grid up to date round the camera at (x, z). `scene` is searched for the near-rock mesh when it
   * is not known yet (at most once a second); `now` is in seconds.
   */
  refresh(scene: Object3D, x: number, z: number, now: number): void {
    if (this.mesh && !this.attached(this.mesh, scene)) this.forget();
    if (!this.mesh) {
      if (now - this.searchedAt < SEARCH_EVERY_S) return;
      this.searchedAt = now;
      const found = scene.getObjectByName(NEAR_ROCKS_NAME);
      if (!(found instanceof InstancedMesh)) return;
      this.mesh = found;
      this.hasLocal = false;
    }
    const mesh = this.mesh;
    if (!this.hasLocal) {
      const g = mesh.geometry;
      if (!g.boundingBox) g.computeBoundingBox();
      if (!g.boundingBox) return;
      this.local.copy(g.boundingBox);
      this.hasLocal = true;
    }
    const version = mesh.instanceMatrix.version;
    if (version === this.version && mesh.count === this.count && Math.hypot(x - this.cx, z - this.cz) < REREAD_M) return;
    this.read(mesh, x, z);
    this.version = version;
    this.count = mesh.count;
  }

  /** Drops the grid and the mesh (a new spot is loading). */
  clear(): void {
    this.forget();
    this.searchedAt = Number.NEGATIVE_INFINITY;
  }

  topAt(x: number, z: number): number {
    if (this.n === 0) return Number.NEGATIVE_INFINITY;
    const i = Math.floor((x - this.x0) / CELL_M);
    const j = Math.floor((z - this.z0) / CELL_M);
    if (i < 0 || j < 0 || i >= CELLS || j >= CELLS) return Number.NEGATIVE_INFINITY;
    const c = j * CELLS + i;
    const r = this.rocks;
    let top = Number.NEGATIVE_INFINITY;
    for (let k = this.start[c] as number; k < (this.start[c + 1] as number); k++) {
      const o = (this.items[k] as number) * STRIDE;
      const u = (x - (r[o] as number)) / (r[o + 2] as number);
      const v = (z - (r[o + 1] as number)) / (r[o + 3] as number);
      const d = u * u + v * v;
      if (d >= 1) continue;
      const bottom = r[o + 4] as number;
      const h = bottom + ((r[o + 5] as number) - bottom) * Math.sqrt(1 - d);
      if (h > top) top = h;
    }
    return top;
  }

  private forget(): void {
    this.mesh = null;
    this.hasLocal = false;
    this.version = -1;
    this.count = -1;
    this.n = 0;
    this.cx = Number.POSITIVE_INFINITY;
    this.cz = Number.POSITIVE_INFINITY;
  }

  /** True while `o` is still under `scene` (a disposed tile set takes its mesh out). */
  private attached(o: Object3D, scene: Object3D): boolean {
    for (let p: Object3D | null = o; p; p = p.parent) if (p === scene) return true;
    return false;
  }

  /** Reads the rocks within the grid round (x, z) out of the mesh's instances, and buckets them into cells. */
  private read(mesh: InstancedMesh, x: number, z: number): void {
    this.cx = x;
    this.cz = z;
    this.x0 = Math.floor((x - GRID_HALF_M) / CELL_M) * CELL_M;
    this.z0 = Math.floor((z - GRID_HALF_M) / CELL_M) * CELL_M;
    const x1 = this.x0 + CELLS * CELL_M;
    const z1 = this.z0 + CELLS * CELL_M;
    const r = this.rocks;
    const lc = this.local.getCenter(this.centre);
    const lcx = lc.x;
    const lcy = lc.y;
    const lcz = lc.z;
    const lh = this.local.getSize(this.half).multiplyScalar(0.5);
    const hx = lh.x;
    const hy = lh.y;
    const hz = lh.z;
    const a = mesh.instanceMatrix.array as ArrayLike<number>;
    const parent = mesh.matrixWorld;
    const worldIsIdentity = parent.equals(IDENTITY);
    let n = 0;
    for (let k = 0; k < mesh.count && n < SIGHT_ROCKS_MAX; k++) {
      const m = this.m.fromArray(a as number[], k * 16);
      if (!worldIsIdentity) m.premultiply(parent);
      const e = m.elements;
      // The world box of the local box: the centre carried, the half sizes through the absolute matrix.
      const wx = (e[0] as number) * lcx + (e[4] as number) * lcy + (e[8] as number) * lcz + (e[12] as number);
      const wy = (e[1] as number) * lcx + (e[5] as number) * lcy + (e[9] as number) * lcz + (e[13] as number);
      const wz = (e[2] as number) * lcx + (e[6] as number) * lcy + (e[10] as number) * lcz + (e[14] as number);
      const ex = Math.abs(e[0] as number) * hx + Math.abs(e[4] as number) * hy + Math.abs(e[8] as number) * hz;
      const ey = Math.abs(e[1] as number) * hx + Math.abs(e[5] as number) * hy + Math.abs(e[9] as number) * hz;
      const ez = Math.abs(e[2] as number) * hx + Math.abs(e[6] as number) * hy + Math.abs(e[10] as number) * hz;
      if (wx + ex < this.x0 || wx - ex > x1 || wz + ez < this.z0 || wz - ez > z1) continue;
      if (ex < 1e-3 || ez < 1e-3) continue;
      const o = n * STRIDE;
      r[o] = wx;
      r[o + 1] = wz;
      r[o + 2] = ex;
      r[o + 3] = ez;
      r[o + 4] = wy - ey;
      r[o + 5] = wy + ey;
      n++;
    }
    this.n = n;
    this.bucket();
  }

  /** Counting sort of the rocks into the cells their footprints overlap. */
  private bucket(): void {
    const r = this.rocks;
    const fill = this.fill;
    fill.fill(0);
    let total = 0;
    for (let q = 0; q < 2; q++) {
      for (let k = 0; k < this.n; k++) {
        const o = k * STRIDE;
        const i0 = Math.max(0, Math.floor(((r[o] as number) - (r[o + 2] as number) - this.x0) / CELL_M));
        const i1 = Math.min(CELLS - 1, Math.floor(((r[o] as number) + (r[o + 2] as number) - this.x0) / CELL_M));
        const j0 = Math.max(0, Math.floor(((r[o + 1] as number) - (r[o + 3] as number) - this.z0) / CELL_M));
        const j1 = Math.min(CELLS - 1, Math.floor(((r[o + 1] as number) + (r[o + 3] as number) - this.z0) / CELL_M));
        for (let j = j0; j <= j1; j++) {
          for (let i = i0; i <= i1; i++) {
            const c = j * CELLS + i;
            if (q === 0) {
              fill[c] = (fill[c] as number) + 1;
              total++;
            } else {
              this.items[(this.start[c] as number) + (fill[c] as number)] = k;
              fill[c] = (fill[c] as number) + 1;
            }
          }
        }
      }
      if (q === 0) {
        let at = 0;
        for (let c = 0; c < CELLS * CELLS; c++) {
          this.start[c] = at;
          at += fill[c] as number;
        }
        this.start[CELLS * CELLS] = at;
        if (total > this.items.length) this.items = new Int32Array(total * 2);
        fill.fill(0);
      }
    }
  }
}

const IDENTITY = new Matrix4();
