// A square grid of heights in world metres, plus exact sampling on the
// triangles the renderer draws.
//
// World axes: x grows east, z grows south, y is altitude in metres.
// Vertex (i, j) sits at x = originX + i * spacing, z = originZ + j * spacing.
//
// Triangulation (shared with the mesh builder; see terrainMesh.ts):
// each cell has corners a = (i, j), b = (i + 1, j), c = (i, j + 1),
// d = (i + 1, j + 1) and is split along the b-c diagonal into the triangles
// (a, c, b) and (b, c, d). heightAt() interpolates on exactly those triangles.

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

const slopeScratch: Vec3Like = { x: 0, y: 1, z: 0 };

export class Heightmap {
  readonly size: number;
  readonly spacing: number;
  readonly originX: number;
  readonly originZ: number;
  readonly heights: Float32Array;

  constructor(size: number, spacing: number, heights: Float32Array, originX?: number, originZ?: number) {
    if (!Number.isInteger(size) || size < 2) throw new Error(`Heightmap size must be an integer >= 2, got ${size}`);
    if (!(spacing > 0)) throw new Error(`Heightmap spacing must be positive, got ${spacing}`);
    if (heights.length !== size * size) {
      throw new Error(`Heightmap expects ${size * size} heights, got ${heights.length}`);
    }
    this.size = size;
    this.spacing = spacing;
    this.heights = heights;
    // Default: centred on the world origin.
    this.originX = originX ?? (-(size - 1) / 2) * spacing;
    this.originZ = originZ ?? (-(size - 1) / 2) * spacing;
  }

  /** Width of the grid in metres, edge vertex to edge vertex. */
  get extent(): number {
    return (this.size - 1) * this.spacing;
  }

  vertexHeight(i: number, j: number): number {
    const ci = Math.max(0, Math.min(this.size - 1, i));
    const cj = Math.max(0, Math.min(this.size - 1, j));
    return this.heights[cj * this.size + ci] ?? 0;
  }

  vertexX(i: number): number {
    return this.originX + i * this.spacing;
  }

  vertexZ(j: number): number {
    return this.originZ + j * this.spacing;
  }

  /** True when (x, z) lies at least `margin` metres inside the grid edge. */
  contains(x: number, z: number, margin = 0): boolean {
    const maxX = this.originX + this.extent;
    const maxZ = this.originZ + this.extent;
    return x >= this.originX + margin && x <= maxX - margin && z >= this.originZ + margin && z <= maxZ - margin;
  }

  /** Height on the rendered triangle under (x, z). Points outside the grid clamp to the edge. */
  heightAt(x: number, z: number): number {
    const gx = (x - this.originX) / this.spacing;
    const gz = (z - this.originZ) / this.spacing;
    const last = this.size - 1;
    const cx = Math.max(0, Math.min(last, gx));
    const cz = Math.max(0, Math.min(last, gz));
    let i = Math.floor(cx);
    let j = Math.floor(cz);
    if (i >= last) i = last - 1;
    if (j >= last) j = last - 1;
    const fx = cx - i;
    const fz = cz - j;
    const n = this.size;
    const h = this.heights;
    const ha = h[j * n + i] ?? 0;
    const hb = h[j * n + i + 1] ?? 0;
    const hc = h[(j + 1) * n + i] ?? 0;
    const hd = h[(j + 1) * n + i + 1] ?? 0;
    if (fx + fz <= 1) {
      // Triangle (a, c, b).
      return ha + (hb - ha) * fx + (hc - ha) * fz;
    }
    // Triangle (b, c, d).
    return hd + (hc - hd) * (1 - fx) + (hb - hd) * (1 - fz);
  }

  /**
   * Smoothed surface normal from central differences over one grid spacing.
   * It is continuous across triangle edges, so steering and lean do not jitter
   * on facets, while heightAt() keeps the rider exactly on the drawn surface.
   */
  normalAt(x: number, z: number, out: Vec3Like): Vec3Like {
    const d = this.spacing;
    const dhdx = (this.heightAt(x + d, z) - this.heightAt(x - d, z)) / (2 * d);
    const dhdz = (this.heightAt(x, z + d) - this.heightAt(x, z - d)) / (2 * d);
    const len = Math.hypot(dhdx, 1, dhdz);
    out.x = -dhdx / len;
    out.y = 1 / len;
    out.z = -dhdz / len;
    return out;
  }

  /** Slope in degrees from the smoothed normal (no allocation). */
  slopeDegAt(x: number, z: number): number {
    const n = this.normalAt(x, z, slopeScratch);
    return (Math.acos(Math.max(-1, Math.min(1, n.y))) * 180) / Math.PI;
  }

  minMax(): { min: number; max: number } {
    let min = Infinity;
    let max = -Infinity;
    for (let k = 0; k < this.heights.length; k++) {
      const v = this.heights[k] ?? 0;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    return { min, max };
  }
}
