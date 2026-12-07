// Builds the terrain BufferGeometry from a Heightmap using exactly the
// triangulation Heightmap.heightAt() samples: each cell (a, b, c, d) with
// a = (i, j), b = (i + 1, j), c = (i, j + 1), d = (i + 1, j + 1) becomes the
// triangles (a, c, b) and (b, c, d), both wound counter-clockwise seen from above.

import { BufferAttribute, BufferGeometry } from 'three';
import type { Heightmap } from '../terrain/heightmap.ts';

export interface Rect {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

export interface TerrainGeometryOptions {
  /** Depth in metres of a vertical skirt around the edge, hiding seams with the far mesh. */
  readonly skirtDepth?: number;
  /** Cells entirely inside this rectangle are dropped (the far mesh's hole for the near mesh). */
  readonly hole?: Rect;
  /** Vertices inside the hole are lowered by this much so straddling cells tuck under the near mesh. */
  readonly holeDrop?: number;
}

function inside(rect: Rect, x: number, z: number): boolean {
  return x > rect.minX && x < rect.maxX && z > rect.minZ && z < rect.maxZ;
}

export function buildTerrainGeometry(hm: Heightmap, options: TerrainGeometryOptions = {}): BufferGeometry {
  const n = hm.size;
  const skirt = options.skirtDepth ?? 0;
  const perimeter = 4 * (n - 1);
  const vertexCount = n * n + (skirt > 0 ? perimeter : 0);
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const tmp = { x: 0, y: 1, z: 0 };

  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      const x = hm.vertexX(i);
      const z = hm.vertexZ(j);
      let y = hm.vertexHeight(i, j);
      if (options.hole && options.holeDrop && inside(options.hole, x, z)) y -= options.holeDrop;
      positions[k * 3] = x;
      positions[k * 3 + 1] = y;
      positions[k * 3 + 2] = z;
      hm.normalAt(x, z, tmp);
      normals[k * 3] = tmp.x;
      normals[k * 3 + 1] = tmp.y;
      normals[k * 3 + 2] = tmp.z;
    }
  }

  const maxIndices = (n - 1) * (n - 1) * 6 + (skirt > 0 ? perimeter * 6 : 0);
  const indices = new Uint32Array(maxIndices);
  let ip = 0;
  const push3 = (p: number, q: number, r: number): void => {
    indices[ip++] = p;
    indices[ip++] = q;
    indices[ip++] = r;
  };
  for (let j = 0; j < n - 1; j++) {
    for (let i = 0; i < n - 1; i++) {
      const a = j * n + i;
      const b = a + 1;
      const c = a + n;
      const d = c + 1;
      if (options.hole) {
        const h = options.hole;
        const allInside =
          inside(h, hm.vertexX(i), hm.vertexZ(j)) &&
          inside(h, hm.vertexX(i + 1), hm.vertexZ(j)) &&
          inside(h, hm.vertexX(i), hm.vertexZ(j + 1)) &&
          inside(h, hm.vertexX(i + 1), hm.vertexZ(j + 1));
        if (allInside) continue;
      }
      push3(a, c, b);
      push3(b, c, d);
    }
  }

  if (skirt > 0) {
    // Perimeter walked clockwise on the map (north edge eastwards, east edge
    // southwards, ...), so the quads below face outwards.
    const ring: number[] = [];
    for (let i = 0; i < n - 1; i++) ring.push(i);
    for (let j = 0; j < n - 1; j++) ring.push(j * n + (n - 1));
    for (let i = n - 1; i > 0; i--) ring.push((n - 1) * n + i);
    for (let j = n - 1; j > 0; j--) ring.push(j * n);
    const base = n * n;
    ring.forEach((top, r) => {
      const v = base + r;
      positions[v * 3] = positions[top * 3] ?? 0;
      positions[v * 3 + 1] = (positions[top * 3 + 1] ?? 0) - skirt;
      positions[v * 3 + 2] = positions[top * 3 + 2] ?? 0;
      normals[v * 3] = normals[top * 3] ?? 0;
      normals[v * 3 + 1] = normals[top * 3 + 1] ?? 1;
      normals[v * 3 + 2] = normals[top * 3 + 2] ?? 0;
    });
    for (let r = 0; r < ring.length; r++) {
      const t0 = ring[r] ?? 0;
      const t1 = ring[(r + 1) % ring.length] ?? 0;
      const b0 = base + r;
      const b1 = base + ((r + 1) % ring.length);
      push3(t0, t1, b0);
      push3(t1, b1, b0);
    }
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new BufferAttribute(normals, 3));
  geometry.setIndex(new BufferAttribute(indices.slice(0, ip), 1));
  geometry.computeBoundingSphere();
  geometry.computeBoundingBox();
  return geometry;
}
