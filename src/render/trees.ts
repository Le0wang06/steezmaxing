// Instanced conifers for a Forest, split into chunks so frustum and shadow
// culling skip what is off screen.

import {
  BufferAttribute,
  ConeGeometry,
  CylinderGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
  type BufferGeometry,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { TREE_STRIDE, type Forest } from '../terrain/forest.ts';
import type { Heightmap } from '../terrain/heightmap.ts';

function paint(geometry: BufferGeometry, foliage: [number, number, number], snow: [number, number, number], snowAmount: number): BufferGeometry {
  const normal = geometry.getAttribute('normal');
  const colors = new Float32Array(normal.count * 3);
  for (let i = 0; i < normal.count; i++) {
    const up = normal.getY(i);
    const s = Math.min(1, Math.max(0, (up - 0.25) / 0.45)) * snowAmount;
    colors[i * 3] = foliage[0] + (snow[0] - foliage[0]) * s;
    colors[i * 3 + 1] = foliage[1] + (snow[1] - foliage[1]) * s;
    colors[i * 3 + 2] = foliage[2] + (snow[2] - foliage[2]) * s;
  }
  geometry.setAttribute('color', new BufferAttribute(colors, 3));
  return geometry;
}

/** One conifer, 1 m tall at scale 1: three stacked cones and a trunk. */
function coniferGeometry(): BufferGeometry {
  const foliage: [number, number, number] = [0.045, 0.1, 0.075];
  const snow: [number, number, number] = [0.82, 0.86, 0.9];
  const parts: BufferGeometry[] = [];
  const trunk = new CylinderGeometry(0.025, 0.035, 0.2, 6, 1, true);
  trunk.translate(0, 0.1, 0);
  parts.push(paint(trunk, [0.12, 0.085, 0.06], [0.12, 0.085, 0.06], 0));
  const tiers: Array<[number, number, number]> = [
    // radius, height, base y
    [0.3, 0.5, 0.12],
    [0.23, 0.42, 0.38],
    [0.15, 0.34, 0.64],
  ];
  for (const [r, h, y] of tiers) {
    const cone = new ConeGeometry(r, h, 7, 1, true);
    cone.translate(0, y + h / 2, 0);
    parts.push(paint(cone, foliage, snow, 0.75));
  }
  const merged = mergeGeometries(parts.map((g) => g.toNonIndexed()));
  if (!merged) throw new Error('Could not build the tree geometry');
  merged.computeVertexNormals();
  return merged;
}

const CHUNKS = 8;

export function createTreeMeshes(forest: Forest, hm: Heightmap): Group {
  const group = new Group();
  group.name = 'trees';
  const geometry = coniferGeometry();
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
  const buckets: number[][] = Array.from({ length: CHUNKS * CHUNKS }, () => []);
  const t = forest.trees;
  for (let k = 0; k < forest.count; k++) {
    const u = ((t[k * TREE_STRIDE] ?? 0) - hm.originX) / hm.extent;
    const v = ((t[k * TREE_STRIDE + 2] ?? 0) - hm.originZ) / hm.extent;
    const b = Math.min(CHUNKS - 1, Math.max(0, Math.floor(u * CHUNKS))) + Math.min(CHUNKS - 1, Math.max(0, Math.floor(v * CHUNKS))) * CHUNKS;
    buckets[b]?.push(k);
  }
  const m = new Matrix4();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const pos = new Vector3();
  const scale = new Vector3();
  for (const bucket of buckets) {
    if (bucket.length === 0) continue;
    const mesh = new InstancedMesh(geometry, material, bucket.length);
    bucket.forEach((k, slot) => {
      const o = k * TREE_STRIDE;
      q.setFromAxisAngle(up, t[o + 5] ?? 0);
      // Sink the base a little so trees on slopes do not float.
      pos.set(t[o] ?? 0, (t[o + 1] ?? 0) - 0.6, t[o + 2] ?? 0);
      const w = t[o + 4] ?? 1;
      scale.set(w, t[o + 3] ?? 1, w);
      m.compose(pos, q, scale);
      mesh.setMatrixAt(slot, m);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}
