// The modelled rider (public/models/gear.glb, built by tools/character/blender/ and
// tools/character/build-gear-model.ts): the clothes (with the beanie), the face, goggles and
// lens, gloves, snowboard boots and highbacks, ski boots, skis with bindings,
// poles, the board and its bindings, and the skeleton they are all skinned to.
//
// The file is meshopt-compressed and quantized; this module decodes it once
// into plain float geometries in bind space (or the board frame), with the
// skin indices remapped onto the skeleton's own bone order, so each
// RiderModel only merges and binds them.

import { BufferAttribute, BufferGeometry, Uint16BufferAttribute, Vector3, type Mesh, type Object3D } from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { Discipline } from '../core/discipline.ts';

/** Draw groups in the file: each piece's primitives are named by the material that draws them. */
export type GearGroup = 'gear' | 'fabric' | 'skin' | 'lens' | 'boardTop' | 'boardBase';
const GROUPS: readonly GearGroup[] = ['gear', 'fabric', 'skin', 'lens', 'boardTop', 'boardBase'];

export const GEAR_MODEL_URL = `${import.meta.env.BASE_URL}models/gear.glb`;

/** One bone of the rider's skeleton: bind-pose local transform, parents listed before children. */
export interface BoneSpec {
  readonly name: string;
  /** Index of the parent bone, -1 for the root. */
  readonly parent: number;
  readonly t: readonly [number, number, number];
  readonly q: readonly [number, number, number, number];
}

/** Boot sole centres in bind space: lead is the left foot (+x), rear the right. */
export interface Soles {
  readonly lead: Vector3;
  readonly rear: Vector3;
}

export interface GearAsset {
  /** A piece's geometry for one draw group; throws if the file has no such piece. */
  geometry(piece: string, group: GearGroup): BufferGeometry;
  /** The skeleton every skinned piece is weighted to. */
  readonly skeleton: readonly BoneSpec[];
  /** Where each discipline's boot soles sit, which the animators hold on the bindings. */
  readonly soles: Readonly<Record<Discipline, Soles>>;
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

const isNumbers = (v: unknown, n: number): v is number[] => Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'number' && Number.isFinite(x));

/** The skeleton from the file's extras, checked: names unique, parents before children. */
function readSkeleton(raw: unknown): BoneSpec[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('gear.glb has no skeleton');
  const names = new Set<string>();
  return raw.map((b: unknown, i) => {
    const r = b as Partial<Record<keyof BoneSpec, unknown>>;
    if (typeof r.name !== 'string' || names.has(r.name)) throw new Error(`gear.glb bone ${i} has a missing or repeated name`);
    if (typeof r.parent !== 'number' || !Number.isInteger(r.parent) || r.parent < -1 || r.parent >= i) throw new Error(`gear.glb bone ${r.name} has a bad parent`);
    if (!isNumbers(r.t, 3) || !isNumbers(r.q, 4)) throw new Error(`gear.glb bone ${r.name} has a bad transform`);
    names.add(r.name);
    return { name: r.name, parent: r.parent, t: [r.t[0], r.t[1], r.t[2]], q: [r.q[0], r.q[1], r.q[2], r.q[3]] } as BoneSpec;
  });
}

function readSoles(raw: unknown): Record<Discipline, Soles> {
  const sole = (d: Discipline, side: 'lead' | 'rear'): Vector3 => {
    const v = (raw as Record<string, Record<string, unknown> | undefined> | undefined)?.[d]?.[side];
    if (!isNumbers(v, 3)) throw new Error(`gear.glb has no ${d} ${side} sole`);
    return new Vector3(v[0], v[1], v[2]);
  };
  return {
    snowboard: { lead: sole('snowboard', 'lead'), rear: sole('snowboard', 'rear') },
    ski: { lead: sole('ski', 'lead'), rear: sole('ski', 'rear') },
  };
}

/** Turns the loaded gear.glb into float geometries keyed by piece and group, skinned to its own skeleton. */
export function gearFromGltf(gltf: Pick<GLTF, 'scene' | 'parser'>): GearAsset {
  const extras = (gltf.parser.json as { extras?: { joints?: unknown; skeleton?: unknown; soles?: unknown } }).extras;
  const skeleton = readSkeleton(extras?.skeleton);
  const soles = readSoles(extras?.soles);
  const joints = extras?.joints;
  if (!Array.isArray(joints) || !joints.every((j): j is string => typeof j === 'string')) throw new Error('gear.glb has no joint names');
  const boneNames = skeleton.map((b) => b.name);
  const remap = joints.map((name) => {
    const i = boneNames.indexOf(name);
    if (i < 0) throw new Error(`gear.glb is skinned to ${name}, which its skeleton has no bone for`);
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
    for (const name of ['_pbr', '_cloth'] as const) {
      const a = src.getAttribute(name);
      if (a) geo.setAttribute(name, bytes(a));
    }
    const skinJoints = src.getAttribute('_joints');
    const weights = src.getAttribute('_weights');
    if (skinJoints && weights) {
      const si = new Uint16Array(skinJoints.count * 4);
      for (let i = 0; i < skinJoints.count; i++) for (let k = 0; k < 4; k++) si[i * 4 + k] = remap[skinJoints.getComponent(i, k)] ?? 0;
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
    skeleton,
    soles,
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
