// The modelled gear (public/models/gear.glb, built by tools/character/blender/ and
// tools/character/build-gear-model.ts): helmet, goggles and lens, gloves, snowboard
// boots, ski boots, skis with bindings, poles, the board and its bindings.
//
// The file is meshopt-compressed and quantized; this module decodes it once
// into plain float geometries in bind space (or the board frame), with the
// skin indices remapped onto the rider skeleton's own bone order, so each
// RiderModel only merges and binds them.

import { BufferAttribute, BufferGeometry, Uint16BufferAttribute, type Mesh, type Object3D } from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';

/** Draw groups in the file: each piece's primitives are named by the material that draws them. */
export type GearGroup = 'gear' | 'lens' | 'boardTop' | 'boardBase';
const GROUPS: readonly GearGroup[] = ['gear', 'lens', 'boardTop', 'boardBase'];

export const GEAR_MODEL_URL = `${import.meta.env.BASE_URL}models/gear.glb`;

export interface GearAsset {
  /** A piece's geometry for one draw group; throws if the file has no such piece. */
  geometry(piece: string, group: GearGroup): BufferGeometry;
}

/** Copies an attribute (possibly quantized, normalized or interleaved) into plain floats. */
function floats(a: BufferGeometry['attributes'][string]): BufferAttribute {
  const out = new Float32Array(a.count * a.itemSize);
  for (let i = 0; i < a.count; i++) for (let k = 0; k < a.itemSize; k++) out[i * a.itemSize + k] = a.getComponent(i, k);
  return new BufferAttribute(out, a.itemSize);
}

/** Copies an attribute's raw values (a normalized byte attribute stays normalized bytes). */
function bytes(a: BufferGeometry['attributes'][string]): BufferAttribute {
  const out = new Uint8Array(a.count * a.itemSize);
  for (let i = 0; i < a.count; i++) {
    for (let k = 0; k < a.itemSize; k++) {
      const v = a.getComponent(i, k);
      out[i * a.itemSize + k] = a.normalized ? Math.round(v * 255) : v;
    }
  }
  return new BufferAttribute(out, a.itemSize, a.normalized);
}

function pieceOf(o: Object3D, root: Object3D): string {
  let p = o;
  while (p.parent && p.parent !== root) p = p.parent;
  return p.name;
}

/**
 * Turns the loaded gear.glb into float geometries keyed by piece and group,
 * the joints remapped by name onto `boneNames` (the rider skeleton's order).
 */
export function gearFromGltf(gltf: Pick<GLTF, 'scene' | 'parser'>, boneNames: readonly string[]): GearAsset {
  const extras: unknown = (gltf.parser.json as { extras?: { joints?: unknown } }).extras?.joints;
  if (!Array.isArray(extras) || !extras.every((j): j is string => typeof j === 'string')) throw new Error('gear.glb has no joint names');
  const remap = extras.map((name) => {
    const i = boneNames.indexOf(name);
    if (i < 0) throw new Error(`gear.glb is skinned to ${name}, which the rider has no bone for`);
    return i;
  });
  const out = new Map<string, BufferGeometry>();
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    const group = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material)?.name as GearGroup;
    if (!GROUPS.includes(group)) throw new Error(`gear.glb has a primitive in unknown group ${String(group)}`);
    const src = mesh.geometry;
    const geo = new BufferGeometry();
    for (const name of ['position', 'normal', 'uv', 'color'] as const) {
      const a = src.getAttribute(name);
      if (a) geo.setAttribute(name, floats(a));
    }
    const pbr = src.getAttribute('_pbr');
    if (pbr) geo.setAttribute('_pbr', bytes(pbr));
    const joints = src.getAttribute('_joints');
    const weights = src.getAttribute('_weights');
    if (joints && weights) {
      const si = new Uint16Array(joints.count * 4);
      for (let i = 0; i < joints.count; i++) for (let k = 0; k < 4; k++) si[i * 4 + k] = remap[joints.getComponent(i, k)] ?? 0;
      geo.setAttribute('skinIndex', new Uint16BufferAttribute(si, 4));
      geo.setAttribute('skinWeight', bytes(weights));
    }
    const index = src.getIndex();
    if (!index) throw new Error('gear.glb has an unindexed primitive');
    geo.setIndex(Array.from(index.array as ArrayLike<number>));
    // Quantization put a scale and offset on each node: bake it into the floats.
    geo.applyMatrix4(mesh.matrixWorld);
    out.set(`${pieceOf(mesh, gltf.scene)}/${group}`, geo);
  });
  return {
    geometry(piece, group) {
      const g = out.get(`${piece}/${group}`);
      if (!g) throw new Error(`gear.glb has no ${group} for ${piece}`);
      return g;
    },
  };
}

/** Loads gear.glb, fetching the file and the meshopt decoder (a separate chunk) at the same time. */
export async function loadGearGltf(url: string = GEAR_MODEL_URL): Promise<GLTF> {
  const [data, { MeshoptDecoder }] = await Promise.all([
    fetch(url).then((res) => {
      if (!res.ok) throw new Error(`Gear model ${url}: HTTP ${res.status}`);
      return res.arrayBuffer();
    }),
    import('three/examples/jsm/libs/meshopt_decoder.module.js'),
  ]);
  return new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(data, '');
}
