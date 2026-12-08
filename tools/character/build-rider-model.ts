// Builds public/models/rider.glb from Quaternius "Universal Base Characters"
// (Standard, CC0): the male base body only, skinned to its humanoid skeleton.
//
//   node tools/character/build-rider-model.ts <Superhero_Male_FullBody.gltf> <skin.jpg> [out.glb]
//
// The glTF comes from "Base Characters/Godot - UE/" in the free Standard zip
// (https://quaternius.itch.io/universal-base-characters). The skin texture is
// the pack's T_Superhero_Male_Ligh.png scaled to 1024 px and saved as JPEG, for
// example on macOS:
//   sips -s format jpeg -s formatOptions 82 -Z 1024 T_Superhero_Male_Ligh.png --out skin.jpg
//
// What it keeps: the body mesh with POSITION, NORMAL, TEXCOORD_0, JOINTS_0,
// WEIGHTS_0, the 65-joint skeleton and one material with the skin texture.
// What it drops: eyebrows and eyes (the goggles cover them), the hair and eye
// textures, normal and roughness maps, extra UV sets and vertex colours. The
// clothes are built at runtime from this body (src/character/outfit.ts).

import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { NodeIO, type GLTF } from '@gltf-transform/core';

const KEEP_MESH_NODE = 'SuperHero_Male';
const KEEP_ATTRIBUTES = new Set(['POSITION', 'NORMAL', 'TEXCOORD_0', 'JOINTS_0', 'WEIGHTS_0']);

const [srcPath, skinPath, outArg] = process.argv.slice(2);
if (!srcPath || !skinPath) {
  console.error('usage: node tools/character/build-rider-model.ts <Superhero_Male_FullBody.gltf> <skin.jpg> [out.glb]');
  process.exit(2);
}
const outPath = outArg ?? join(import.meta.dirname, '..', 'public', 'models', 'rider.glb');

const json = JSON.parse(readFileSync(srcPath, 'utf8')) as GLTF.IGLTF;
// The source references textures this pack ships under other names; load the geometry without them.
delete json.images;
delete json.textures;
delete json.samplers;
for (const m of json.materials ?? []) {
  if (m.pbrMetallicRoughness) {
    delete m.pbrMetallicRoughness.baseColorTexture;
    delete m.pbrMetallicRoughness.metallicRoughnessTexture;
  }
  delete m.normalTexture;
  delete m.occlusionTexture;
  delete m.emissiveTexture;
}
const resources: Record<string, Uint8Array<ArrayBuffer>> = {};
for (const b of json.buffers ?? []) {
  if (!b.uri) throw new Error('Expected external .bin buffers');
  resources[b.uri] = new Uint8Array(readFileSync(join(dirname(srcPath), b.uri)));
}

const io = new NodeIO();
const doc = await io.readJSON({ json, resources });
const root = doc.getRoot();

const skins = root.listSkins();
if (skins.length !== 1) throw new Error(`Expected one skin, found ${skins.length}`);
const bodyNode = root.listNodes().find((n) => n.getName() === KEEP_MESH_NODE);
const bodyMesh = bodyNode?.getMesh();
if (!bodyNode || !bodyMesh) throw new Error(`No mesh node named ${KEEP_MESH_NODE}`);

// Drop every other mesh node and mesh.
for (const node of root.listNodes()) {
  const mesh = node.getMesh();
  if (mesh && node !== bodyNode) {
    node.dispose();
    for (const prim of mesh.listPrimitives()) {
      for (const a of prim.listAttributes()) a.dispose();
      prim.getIndices()?.dispose();
    }
    mesh.dispose();
  }
}

const prims = bodyMesh.listPrimitives();
if (prims.length !== 1) throw new Error(`Expected one body primitive, found ${prims.length}`);
const prim = prims[0]!;
for (const semantic of prim.listSemantics()) {
  if (KEEP_ATTRIBUTES.has(semantic)) continue;
  const accessor = prim.getAttribute(semantic);
  prim.setAttribute(semantic, null);
  accessor?.dispose();
}
for (const semantic of KEEP_ATTRIBUTES) {
  if (!prim.getAttribute(semantic)) throw new Error(`Body is missing ${semantic}`);
}

for (const mat of root.listMaterials()) if (mat !== prim.getMaterial()) mat.dispose();
const material = prim.getMaterial();
if (!material) throw new Error('Body has no material');
material.setName('Skin');
const skin = doc.createTexture('Skin').setMimeType('image/jpeg').setImage(new Uint8Array(readFileSync(skinPath))).setURI('skin.jpg');
material.setBaseColorTexture(skin).setRoughnessFactor(0.6).setMetallicFactor(0);

// One buffer for the GLB.
const buffers = root.listBuffers();
const main = buffers[0];
if (!main) throw new Error('No buffer');
for (const accessor of root.listAccessors()) accessor.setBuffer(main);
for (const b of buffers.slice(1)) b.dispose();
main.setURI('');

root.getAsset().generator = 'steezmaxing tools/character/build-rider-model.ts (source: Quaternius Universal Base Characters, CC0)';
writeFileSync(outPath, await io.writeBinary(doc));
const pos = prim.getAttribute('POSITION');
console.log(
  `${basename(outPath)}: ${(statSync(outPath).size / 1024).toFixed(0)} KiB, ${pos?.getCount()} vertices, ${(prim.getIndices()?.getCount() ?? 0) / 3} triangles, ${skins[0]?.listJoints().length} joints`,
);
