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

type RGB = readonly [number, number, number];

/** Colours a tier from dark green at its apex to a snow-loaded rim. */
function paintTier(geometry: BufferGeometry, baseY: number, height: number, foliage: RGB, snow: RGB, snowAmount: number): BufferGeometry {
  const pos = geometry.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    // 0 at the rim, 1 at the apex.
    const t = Math.min(1, Math.max(0, (pos.getY(i) - baseY) / height));
    const s = snowAmount * (1 - t) ** 1.6;
    colors[i * 3] = foliage[0] + (snow[0] - foliage[0]) * s;
    colors[i * 3 + 1] = foliage[1] + (snow[1] - foliage[1]) * s;
    colors[i * 3 + 2] = foliage[2] + (snow[2] - foliage[2]) * s;
  }
  geometry.setAttribute('color', new BufferAttribute(colors, 3));
  return geometry;
}

/** One conifer, 1 m tall at scale 1: four stacked open cones over a short trunk. */
function coniferGeometry(): BufferGeometry {
  const foliage: RGB = [0.03, 0.085, 0.05];
  const snow: RGB = [0.8, 0.84, 0.88];
  const parts: BufferGeometry[] = [];
  const trunk = new CylinderGeometry(0.022, 0.032, 0.16, 6, 1, true);
  trunk.translate(0, 0.08, 0);
  parts.push(paintTier(trunk, 0, 1, [0.11, 0.08, 0.06], [0.11, 0.08, 0.06], 0));
  const tiers: Array<[number, number, number]> = [
    // radius, height, base y
    [0.3, 0.4, 0.1],
    [0.25, 0.36, 0.3],
    [0.19, 0.32, 0.5],
    [0.12, 0.3, 0.7],
  ];
  tiers.forEach(([r, h, y], tier) => {
    const cone = new ConeGeometry(r, h, 11, 1, true);
    cone.translate(0, y + h / 2, 0);
    // Ragged, drooping rim: push rim vertices in and out by a function of their
    // angle (so duplicated vertices move together) instead of a perfect circle.
    const pos = cone.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      if (pos.getY(i) > y + 1e-4) continue;
      const a = Math.atan2(pos.getZ(i), pos.getX(i));
      const ragged = 1 + 0.16 * Math.sin(a * 5 + tier * 1.7) + 0.08 * Math.sin(a * 11 + tier * 4.1);
      pos.setXYZ(i, pos.getX(i) * ragged, y - 0.025 * (ragged - 0.85), pos.getZ(i) * ragged);
    }
    cone.computeVertexNormals();
    parts.push(paintTier(cone, y, h, foliage, snow, 0.55));
  });
  // Keep each part's own smooth normals (recomputing on merged, non-indexed data would facet them).
  const merged = mergeGeometries(parts.map((g) => g.toNonIndexed()));
  if (!merged) throw new Error('Could not build the tree geometry');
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
