// Renderer, scene, light, sky, fog, and the terrain meshes for one spot.

import {
  ACESFilmicToneMapping,
  Color,
  DirectionalLight,
  FogExp2,
  Group,
  HemisphereLight,
  Mesh,
  PCFShadowMap,
  PerspectiveCamera,
  SRGBColorSpace,
  Scene,
  Vector3,
  WebGLRenderer,
} from 'three';
import type { Terrain } from '../terrain/terrainSpec.ts';
import { seedFromLonLat } from '../util/rng.ts';
import { createSky } from './sky.ts';
import { createTerrainMaterial } from './terrainMaterial.ts';
import { buildTerrainGeometry } from './terrainMesh.ts';
import { placeTrees, treeLineFor, TreeIndex, TREE_STRIDE, type Forest } from '../terrain/forest.ts';
import { createTreeMeshes } from './trees.ts';

/** Direction towards the sun: south-west, about 30 degrees up (z is south). */
export const SUN_DIR = new Vector3(-0.58, 0.5, 0.64).normalize();
const HORIZON = new Color(0.52, 0.65, 0.82);
const ZENITH = new Color(0.09, 0.22, 0.5);
const SHADOW_HALF = 28;
const SHADOW_MAP = 2048;

export interface LoadedSpot {
  readonly terrain: Terrain;
  readonly group: Group;
  readonly forest: Forest;
  readonly treeIndex: TreeIndex;
}

export class World {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(62, 1, 0.5, 70_000);
  readonly sun: DirectionalLight;
  private readonly sky: Mesh;
  private spot: LoadedSpot | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.82;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;

    this.scene.background = HORIZON.clone();
    this.scene.fog = new FogExp2(HORIZON.getHex(), 4.6e-5);

    const hemi = new HemisphereLight(new Color(0.5, 0.64, 0.95), new Color(0.3, 0.28, 0.26), 0.85);
    this.scene.add(hemi);

    this.sun = new DirectionalLight(new Color(1.0, 0.94, 0.84), 3.6);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(SHADOW_MAP, SHADOW_MAP);
    const cam = this.sun.shadow.camera;
    cam.left = -SHADOW_HALF;
    cam.right = SHADOW_HALF;
    cam.top = SHADOW_HALF;
    cam.bottom = -SHADOW_HALF;
    cam.near = 1;
    cam.far = 600;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.04;
    this.sun.shadow.radius = 3;
    this.scene.add(this.sun, this.sun.target);

    this.sky = createSky(60_000, SUN_DIR, { zenith: ZENITH, horizon: HORIZON, sunColor: new Color(1.0, 0.9, 0.75) });
    this.scene.add(this.sky);
  }

  get loaded(): LoadedSpot | null {
    return this.spot;
  }

  /** Builds meshes and trees for a terrain, replacing whatever was there. */
  setTerrain(terrain: Terrain): LoadedSpot {
    this.clearTerrain();
    const group = new Group();
    group.name = 'terrain';
    const treeLine = treeLineFor(terrain.layout.lat);
    const near = new Mesh(buildTerrainGeometry(terrain.near, { skirtDepth: 250 }), createTerrainMaterial({ treeLine, forestTint: 0.75 }));
    near.receiveShadow = true;
    near.name = 'terrain-near';
    const n = terrain.near;
    const inset = n.spacing;
    const far = new Mesh(
      buildTerrainGeometry(terrain.far, {
        hole: {
          minX: n.originX + inset,
          maxX: n.originX + n.extent - inset,
          minZ: n.originZ + inset,
          maxZ: n.originZ + n.extent - inset,
        },
        holeDrop: 80,
      }),
      createTerrainMaterial({ treeLine, forestTint: 0.92 }),
    );
    far.name = 'terrain-far';
    group.add(near, far);
    const forest = placeTrees(n, terrain.layout.lat, seedFromLonLat(terrain.layout.lon, terrain.layout.lat));
    group.add(createTreeMeshes(forest, n));
    this.scene.add(group);
    this.spot = { terrain, group, forest, treeIndex: new TreeIndex(forest) };
    return this.spot;
  }

  /** Debug/stills: the tree nearest (x, z) as [x, groundY, z, height], or null. */
  nearestTree(x: number, z: number): [number, number, number, number] | null {
    const f = this.spot?.forest;
    if (!f) return null;
    let best = -1;
    let bestD = Infinity;
    for (let k = 0; k < f.count; k++) {
      const d = ((f.trees[k * TREE_STRIDE] ?? 0) - x) ** 2 + ((f.trees[k * TREE_STRIDE + 2] ?? 0) - z) ** 2;
      if (d < bestD) {
        bestD = d;
        best = k;
      }
    }
    if (best < 0) return null;
    const o = best * TREE_STRIDE;
    return [f.trees[o] ?? 0, f.trees[o + 1] ?? 0, f.trees[o + 2] ?? 0, f.trees[o + 3] ?? 0];
  }

  clearTerrain(): void {
    if (!this.spot) return;
    this.scene.remove(this.spot.group);
    this.spot.group.traverse((o) => {
      if (o instanceof Mesh) {
        o.geometry.dispose();
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) m.dispose();
      }
    });
    this.spot = null;
  }

  /** Keeps the sun's shadow box centred on the rider, snapped to shadow texels to stop shimmering. */
  followWithShadow(target: Vector3): void {
    const texel = (SHADOW_HALF * 2) / SHADOW_MAP;
    const x = Math.round(target.x / texel) * texel;
    const y = Math.round(target.y / texel) * texel;
    const z = Math.round(target.z / texel) * texel;
    this.sun.target.position.set(x, y, z);
    this.sun.position.set(x + SUN_DIR.x * 300, y + SUN_DIR.y * 300, z + SUN_DIR.z * 300);
    this.sun.target.updateMatrixWorld();
  }

  resize(width: number, height: number): void {
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
  }

  render(): void {
    this.sky.position.copy(this.camera.position);
    this.renderer.render(this.scene, this.camera);
  }
}
