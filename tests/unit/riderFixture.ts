// Loads public/models/rider.glb in Node (no WebGL) as plain body data and a
// three.js skeleton, so rig and animation tests run on the real asset.

import { join } from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { Bone, Quaternion, Vector3 } from 'three';
import type { BodyData } from '../../src/character/bodyData.ts';

export interface RiderFixture {
  readonly body: BodyData;
  readonly bones: Bone[];
}

let cached: Promise<RiderFixture> | null = null;

export function loadRiderFixture(): Promise<RiderFixture> {
  cached ??= load();
  return cached;
}

async function load(): Promise<RiderFixture> {
  const doc = await new NodeIO().read(join(import.meta.dirname, '..', '..', 'public', 'models', 'rider.glb'));
  const root = doc.getRoot();
  const prim = root.listMeshes()[0]?.listPrimitives()[0];
  const skin = root.listSkins()[0];
  if (!prim || !skin) throw new Error('rider.glb has no skinned mesh');
  const arr = (name: string): ArrayLike<number> => {
    const a = prim.getAttribute(name)?.getArray();
    if (!a) throw new Error(`rider.glb is missing ${name}`);
    return a;
  };
  const joints = skin.listJoints();
  const bones = joints.map((j) => {
    const b = new Bone();
    b.name = j.getName();
    b.position.fromArray(j.getTranslation());
    b.quaternion.fromArray(j.getRotation());
    return b;
  });
  joints.forEach((j, i) => {
    const parent = j.getParentNode();
    const p = parent ? joints.indexOf(parent) : -1;
    if (p >= 0) bones[p]?.add(bones[i] as Bone);
  });
  const index = prim.getIndices()?.getArray();
  if (!index) throw new Error('rider.glb has no indices');
  const body: BodyData = {
    positions: Float32Array.from(arr('POSITION')),
    normals: Float32Array.from(arr('NORMAL')),
    skinIndex: Uint16Array.from(arr('JOINTS_0')),
    skinWeight: Float32Array.from(arr('WEIGHTS_0')),
    index: Uint32Array.from(index),
    boneNames: joints.map((j) => j.getName()),
  };
  return { body, bones };
}

/** World position of a bone after updateMatrixWorld. */
export function boneWorld(b: Bone): Vector3 {
  return new Vector3().setFromMatrixPosition(b.matrixWorld);
}

export function boneWorldQuat(b: Bone): Quaternion {
  const q = new Quaternion();
  b.getWorldQuaternion(q);
  return q;
}
