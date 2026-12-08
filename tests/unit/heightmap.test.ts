import { Mesh, MeshBasicMaterial, Raycaster, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { buildTerrainGeometry } from '../../src/terrain/terrainMesh.ts';
import { Heightmap } from '../../src/terrain/heightmap.ts';
import { mulberry32 } from '../../src/core/rng.ts';

function bumpyMap(size: number, spacing: number, seed: number): Heightmap {
  const rand = mulberry32(seed);
  const h = new Float32Array(size * size);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      // Rough on purpose: big random jumps make any triangle mismatch obvious.
      h[j * size + i] = 2000 + 40 * Math.sin(i * 0.7) * Math.cos(j * 0.4) + 25 * rand();
    }
  }
  return new Heightmap(size, spacing, h);
}

describe('heightmap sampling', () => {
  it('returns vertex heights exactly at vertices', () => {
    const hm = bumpyMap(9, 10, 1);
    for (let j = 0; j < 9; j++) {
      for (let i = 0; i < 9; i++) {
        expect(hm.heightAt(hm.vertexX(i), hm.vertexZ(j))).toBeCloseTo(hm.vertexHeight(i, j), 3);
      }
    }
  });

  it('matches the rendered mesh triangles everywhere (raycast against the real geometry)', () => {
    const hm = bumpyMap(24, 13.3, 7);
    const mesh = new Mesh(buildTerrainGeometry(hm), new MeshBasicMaterial());
    mesh.updateMatrixWorld();
    const ray = new Raycaster();
    const rand = mulberry32(99);
    const down = new Vector3(0, -1, 0);
    let worst = 0;
    for (let k = 0; k < 2000; k++) {
      const x = hm.originX + rand() * hm.extent;
      const z = hm.originZ + rand() * hm.extent;
      ray.set(new Vector3(x, 5000, z), down);
      const hit = ray.intersectObject(mesh)[0];
      expect(hit, `no hit at ${x},${z}`).toBeDefined();
      worst = Math.max(worst, Math.abs((hit?.point.y ?? NaN) - hm.heightAt(x, z)));
    }
    // float32 vertex positions near 2000 m: sub-millimetre agreement.
    expect(worst).toBeLessThan(2e-3);
  });

  it('builds the same triangles when the far-mesh hole and skirt are on', () => {
    const hm = bumpyMap(12, 50, 3);
    const plain = buildTerrainGeometry(hm);
    const skirted = buildTerrainGeometry(hm, { skirtDepth: 100 });
    expect(plain.index?.count).toBe(11 * 11 * 6);
    expect(skirted.index?.count).toBe(11 * 11 * 6 + 4 * 11 * 6);
    const holed = buildTerrainGeometry(hm, { hole: { minX: -120, maxX: 120, minZ: -120, maxZ: 120 }, holeDrop: 60 });
    expect(holed.index?.count).toBeLessThan(11 * 11 * 6);
  });

  it('gives an upward unit normal that tilts downhill on a plane', () => {
    const size = 11;
    const h = new Float32Array(size * size);
    // Plane falling towards +x at 30 degrees.
    const tan30 = Math.tan(Math.PI / 6);
    for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) h[j * size + i] = 1000 - i * 10 * tan30;
    const hm = new Heightmap(size, 10, h);
    const n = hm.normalAt(0, 0, { x: 0, y: 0, z: 0 });
    expect(Math.hypot(n.x, n.y, n.z)).toBeCloseTo(1, 9);
    expect(n.x).toBeGreaterThan(0);
    expect(n.z).toBeCloseTo(0, 9);
    expect(hm.slopeDegAt(0, 0)).toBeCloseTo(30, 4);
  });

  it('clamps outside the grid and knows its bounds', () => {
    const hm = bumpyMap(5, 10, 2);
    expect(hm.heightAt(-1000, -1000)).toBeCloseTo(hm.vertexHeight(0, 0), 3);
    expect(hm.contains(0, 0, 5)).toBe(true);
    expect(hm.contains(19, 0, 5)).toBe(false);
    expect(() => new Heightmap(3, 10, new Float32Array(4))).toThrow();
  });
});
