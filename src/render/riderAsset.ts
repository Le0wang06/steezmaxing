// Loads the base body (public/models/rider.glb, CC0, Quaternius Universal Base
// Characters) and the modelled gear (public/models/gear.glb) once, in
// parallel, and builds the outfit from them once. Each RiderModel clones the
// skeleton and makes its own meshes from this shared data.

import { SRGBColorSpace, type Bone, type Group, type SkinnedMesh, type Texture } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { BodyData } from '../character/bodyData.ts';
import { jointPositions, slimBody } from '../character/physique.ts';
import { Rig } from '../character/rig.ts';
import { buildRider, type RiderBuild } from '../character/riderBuild.ts';
import type { Discipline } from '../game/discipline.ts';
import { gearFromGltf, loadGearGltf, type GearAsset } from './gearAsset.ts';

export interface RiderAsset {
  /** The glTF scene (the armature with the body mesh); clone it per model. */
  readonly scene: Group;
  /** The body slimmed to an athletic build (physique.ts); the outfit grows from it. */
  readonly body: BodyData;
  readonly skinMap: Texture | null;
  /** Helmet, goggles, gloves, boots, board, skis and poles, skinned to this skeleton's bones. */
  readonly gear: GearAsset;
  /** The outfit for a discipline, built on first use and kept. */
  build(discipline: Discipline): RiderBuild;
}

export const RIDER_MODEL_URL = `${import.meta.env.BASE_URL}models/rider.glb`;

let pending: Promise<RiderAsset> | null = null;

/** Starts loading the rider (once) and returns the shared promise. */
export function loadRiderAsset(url: string = RIDER_MODEL_URL): Promise<RiderAsset> {
  pending ??= load(url).catch((err: unknown) => {
    pending = null;
    throw err;
  });
  return pending;
}

function findBody(scene: Group): SkinnedMesh {
  let found: SkinnedMesh | null = null;
  scene.traverse((o) => {
    if (!found && (o as SkinnedMesh).isSkinnedMesh) found = o as SkinnedMesh;
  });
  if (!found) throw new Error('rider.glb has no skinned mesh');
  return found;
}

async function load(url: string): Promise<RiderAsset> {
  const [gltf, gearGltf] = await Promise.all([new GLTFLoader().loadAsync(url), loadGearGltf()]);
  const scene = gltf.scene;
  const mesh = findBody(scene);
  const g = mesh.geometry;
  // GLTFLoader may hand back interleaved attributes: read element by element.
  const attr = (name: string): number[] => {
    const a = g.getAttribute(name);
    if (!a) throw new Error(`rider.glb is missing ${name}`);
    const out = new Array<number>(a.count * a.itemSize);
    for (let i = 0; i < a.count; i++) for (let k = 0; k < a.itemSize; k++) out[i * a.itemSize + k] = a.getComponent(i, k);
    return out;
  };
  const index = g.getIndex();
  if (!index) throw new Error('rider.glb has no index');
  const bones: Bone[] = mesh.skeleton.bones;
  const raw: BodyData = {
    positions: Float32Array.from(attr('position')),
    normals: Float32Array.from(attr('normal')),
    skinIndex: Uint16Array.from(attr('skinIndex')),
    skinWeight: Float32Array.from(attr('skinWeight')),
    index: Uint32Array.from(index.array as ArrayLike<number>),
    boneNames: bones.map((b) => b.name),
  };
  const material = mesh.material as { map?: Texture | null };
  const skinMap = material.map ?? null;
  if (skinMap) skinMap.colorSpace = SRGBColorSpace;
  const body = slimBody(raw, jointPositions(new Rig(bones).bindP));
  const builds = new Map<Discipline, RiderBuild>();
  const build = (d: Discipline): RiderBuild => {
    let b = builds.get(d);
    if (!b) {
      b = buildRider(body, d);
      builds.set(d, b);
    }
    return b;
  };
  const gear = gearFromGltf(gearGltf, raw.boneNames);
  return { scene, body, skinMap, gear, build };
}
