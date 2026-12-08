// Turns the raw gear Blender exports (tools/character/blender/build_gear.py) into the
// game's public/models/gear.glb: colours and surface finish per vertex from
// each part's material name, skin weights on the rider's own bones, then
// quantized and meshopt-compressed.
//
//   node tools/character/export-gear-reference.ts /tmp/gear/reference.json
//   Blender -b --factory-startup --python tools/character/blender/build_gear.py -- /tmp/gear/reference.json /tmp/gear/raw.glb
//   node tools/character/build-gear-model.ts /tmp/gear/raw.glb /tmp/gear/reference.json public/models/gear.glb
//
// Output: one node per piece (helmet, goggles, glove_l, boot_l, skiboot_l,
// ski_l, pole_l, board, binding_lead, ...). Each piece's mesh has a primitive
// per draw group, named by its material: 'gear' (vertex colour, finish, AO),
// 'lens', 'boardTop', 'boardBase' (the board's own textured materials). The
// skinned pieces carry _JOINTS (indices into the root extras' `joints` names)
// and _WEIGHTS; board-frame pieces (board, bindings) carry neither. Vertex
// attributes:
//   COLOR_0   linear rgb (gear)
//   _PBR      roughness, metalness, clearcoat, baked ambient occlusion (gear)
//   TEXCOORD_0  board textures and the ski topsheet atlas (src/character/gearLook.ts),
//               v up as three.js canvas textures expect

import { readFileSync, statSync } from 'node:fs';
import { Document, NodeIO, type Accessor, type Material, type Node, type TypedArray } from '@gltf-transform/core';
import { EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { quantize, reorder, simplify, weld } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';

type V3 = [number, number, number];

const [rawPath, refPath, outPath] = process.argv.slice(2);
if (!rawPath || !refPath || !outPath) {
  console.error('usage: node tools/character/build-gear-model.ts <raw.glb> <reference.json> <out.glb>');
  process.exit(2);
}

interface Reference {
  readonly joints: Readonly<Record<string, V3>>;
}
const ref = JSON.parse(readFileSync(refPath, 'utf8')) as Reference;
function joint(name: string): V3 {
  const j = ref.joints[name];
  if (!j || j.length !== 3) throw new Error(`reference has no joint ${name}`);
  return j;
}

// ---------------------------------------------------------------- finishes

interface Finish {
  /** sRGB hex. */
  readonly color: string;
  readonly rough: number;
  readonly metal?: number;
  readonly coat?: number;
}

/** The colourway of src/character/riderLook.ts, per Blender material name. */
const MUSTARD = '#e3a933';
const SLATE = '#2b323c';
const FINISHES: Readonly<Record<string, Finish>> = {
  helmet_shell: { color: '#30353c', rough: 0.4, coat: 0.6 },
  helmet_rim: { color: '#1b1d21', rough: 0.55 },
  helmet_liner: { color: '#2a2d31', rough: 0.95 },
  helmet_vent: { color: '#0e0f11', rough: 0.8 },
  helmet_pad: { color: '#1d1f22', rough: 0.95 },
  helmet_clip: { color: MUSTARD, rough: 0.45, coat: 0.3 },
  goggle_frame: { color: '#202328', rough: 0.55, coat: 0.15 },
  goggle_foam: { color: '#141518', rough: 1 },
  goggle_strap: { color: MUSTARD, rough: 0.85 },
  goggle_strap_edge: { color: '#2a2622', rough: 0.85 },
  goggle_slider: { color: '#bfc4ca', rough: 0.3, metal: 0.9 },
  glove_shell: { color: '#1c1e21', rough: 0.62 },
  glove_leather: { color: '#4b4440', rough: 0.78 },
  glove_cuff: { color: '#25282c', rough: 0.7 },
  glove_lining: { color: '#101113', rough: 1 },
  glove_pad: { color: '#30343a', rough: 0.55 },
  glove_strap: { color: '#121315', rough: 0.75 },
  glove_tab: { color: MUSTARD, rough: 0.6 },
  boot_upper: { color: '#2e2622', rough: 0.68 },
  boot_rubber: { color: '#17181a', rough: 0.7 },
  boot_panel: { color: SLATE, rough: 0.68 },
  boot_collar: { color: '#1d1f22', rough: 0.85 },
  boot_outsole: { color: '#1a1b1d', rough: 0.9 },
  boot_midsole: { color: '#a19c94', rough: 0.8 },
  boot_tongue: { color: SLATE, rough: 0.75 },
  boot_lace: { color: '#b98c55', rough: 0.85 },
  boot_metal: { color: '#9ea3a9', rough: 0.35, metal: 1 },
  boot_boa: { color: '#141517', rough: 0.4, coat: 0.5 },
  boot_boa_ring: { color: MUSTARD, rough: 0.4, coat: 0.4 },
  skiboot_shell: { color: '#ecebe7', rough: 0.22, coat: 0.7 },
  skiboot_cuff: { color: SLATE, rough: 0.28, coat: 0.6 },
  skiboot_liner: { color: '#1d1f22', rough: 0.9 },
  skiboot_sole: { color: '#1d1f22', rough: 0.85 },
  skiboot_metal: { color: '#b7bcc2', rough: 0.3, metal: 1 },
  skiboot_buckle: { color: MUSTARD, rough: 0.35, metal: 0.6, coat: 0.3 },
  skiboot_strap: { color: '#121315', rough: 0.8 },
  binding_base: { color: '#2a2f36', rough: 0.5, coat: 0.12 },
  binding_pedal: { color: '#1a1c1f', rough: 0.85 },
  binding_frame: { color: '#2a2f36', rough: 0.5, coat: 0.12 },
  binding_highback: { color: '#23272d', rough: 0.5, coat: 0.12 },
  binding_highback_pad: { color: '#3a3f46', rough: 0.9 },
  binding_strap: { color: '#1b1d21', rough: 0.6 },
  binding_toestrap: { color: '#1b1d21', rough: 0.55 },
  binding_ratchet: { color: MUSTARD, rough: 0.35, metal: 0.7 },
  board_edge: { color: '#b9bcc0', rough: 0.25, metal: 0.85 },
  board_sidewall: { color: '#d9dce1', rough: 0.45 },
  board_top_edge: { color: '#18243b', rough: 0.4, coat: 0.3 },
  ski_top: { color: '#ffffff', rough: 0.24, coat: 0.6 },
  ski_base: { color: '#15171b', rough: 0.5 },
  ski_edge: { color: '#b9bcc0', rough: 0.25, metal: 0.85 },
  ski_sidewall: { color: '#d9dce1', rough: 0.4 },
  skibinding_plate: { color: '#5b636e', rough: 0.45, metal: 0.4 },
  skibinding_body: { color: '#2a2f36', rough: 0.45, coat: 0.2 },
  skibinding_accent: { color: '#ecebe7', rough: 0.35, coat: 0.4 },
  skibinding_metal: { color: '#b7bcc2', rough: 0.3, metal: 1 },
  skibinding_lever: { color: MUSTARD, rough: 0.4, coat: 0.3 },
  pole_grip_cap: { color: MUSTARD, rough: 0.5 },
  pole_grip: { color: '#1b1d21', rough: 0.75 },
  pole_shaft: { color: '#c4c9d0', rough: 0.3, metal: 1 },
  pole_basket: { color: MUSTARD, rough: 0.55 },
  pole_tip: { color: '#9ea3a9', rough: 0.35, metal: 1 },
  pole_strap: { color: '#1b1d21', rough: 0.8 },
};

/** Material names drawn by other materials than the gear one. */
const GROUP_OF: Readonly<Record<string, string>> = { goggle_lens: 'lens', board_top: 'boardTop', board_base: 'boardBase' };
/** The plain white strip of the gear atlas, for parts with no texture of their own. */
const PLAIN_UV = [0.5, 0.06] as const;

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
function linear(hex: string): V3 {
  const n = Number.parseInt(hex.slice(1), 16);
  return [srgbToLinear(((n >> 16) & 255) / 255), srgbToLinear(((n >> 8) & 255) / 255), srgbToLinear((n & 255) / 255)];
}

// ---------------------------------------------------------------- skinning

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function unit(a: V3): V3 {
  const l = Math.hypot(a[0], a[1], a[2]);
  if (l < 1e-9) throw new Error('zero-length axis');
  return [a[0] / l, a[1] / l, a[2] / l];
}
function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

type Weights = Array<[string, number]>;
type Skinner = (p: V3, part: number) => Weights;

/**
 * A chain of bones with a soft hand-over at each joint: `bones[k + 1]` takes
 * over from `bones[k]` across `joints[k]` along `dirs[k]`, over +-`widths[k]`.
 */
function chain(bones: readonly string[], joints: readonly V3[], dirs: readonly V3[], widths: readonly number[], centres: readonly number[] = []): (p: V3) => Weights {
  return (p) => {
    const out: Weights = [];
    let carry = 1;
    for (let k = 0; k < bones.length; k++) {
      const j = joints[k];
      if (!j) {
        out.push([bones[k] as string, carry]);
        break;
      }
      const c = centres[k] ?? 0;
      const w = widths[k] as number;
      const t = smoothstep(c - w, c + w, dot(sub(p, j), dirs[k] as V3));
      out.push([bones[k] as string, carry * (1 - t)]);
      carry *= t;
    }
    return out;
  };
}

const FINGERS = ['index', 'middle', 'ring', 'pinky', 'thumb'] as const;

function gloveSkinner(s: 'l' | 'r'): Skinner {
  const hand = joint(`hand_${s}`);
  const handX = unit(sub(joint(`middle_01_${s}`), hand));
  // The gauntlet rides the forearm; the hand takes over across the wrist.
  const wrist = chain([`lowerarm_${s}`, `hand_${s}`], [hand], [handX], [0.025], [-0.045]);
  const fingers = FINGERS.map((f) => {
    const j = [1, 2, 3].map((i) => joint(`${f}_0${i}_${s}`));
    const [j1, j2, j3] = j as [V3, V3, V3];
    return chain(
      [`hand_${s}`, `${f}_01_${s}`, `${f}_02_${s}`, `${f}_03_${s}`],
      [j1, j2, j3],
      [unit(sub(j2, j1)), unit(sub(j3, j1)), unit(sub(j3, j2))],
      [0.009, 0.006, 0.005],
    );
  });
  return (p, part) => {
    if (part >= 1 && part <= 5) return (fingers[part - 1] as (p: V3) => Weights)(p);
    if (part === 6 || part === 7) return [[`hand_${s}`, 1]];
    return wrist(p);
  };
}

/** Boots: the sole and foot stay on the foot bone (the animator holds it on the binding), the shaft follows the shin. */
function bootSkinner(s: 'l' | 'r', from: number, to: number): Skinner {
  const foot = joint(`foot_${s}`);
  const up = unit(sub(joint(`calf_${s}`), foot));
  const c = chain([`foot_${s}`, `calf_${s}`], [foot], [up], [(to - from) / 2], [(to + from) / 2]);
  return (p) => c(p);
}

const rigid =
  (bone: string): Skinner =>
  () => [[bone, 1]];

/** Skinning per piece; pieces not listed are in the board frame and not skinned. */
const SKIN: Readonly<Record<string, Skinner>> = {
  helmet: rigid('Head'),
  goggles: rigid('Head'),
  lens: rigid('Head'),
  glove_l: gloveSkinner('l'),
  glove_r: gloveSkinner('r'),
  boot_l: bootSkinner('l', 0.02, 0.13),
  boot_r: bootSkinner('r', 0.02, 0.13),
  skiboot_l: bootSkinner('l', 0.05, 0.12),
  skiboot_r: bootSkinner('r', 0.05, 0.12),
  ski_l: rigid('foot_l'),
  ski_r: rigid('foot_r'),
  pole_l: rigid('hand_l'),
  pole_r: rigid('hand_r'),
};
const BOARD_FRAME = new Set(['board', 'binding_lead', 'binding_rear']);

/** The four largest weights, as bytes summing to exactly 255. */
function pack(w: Weights, jointIndex: (name: string) => number): { j: number[]; w: number[] } {
  const merged = new Map<string, number>();
  for (const [n, v] of w) if (v > 1e-6) merged.set(n, (merged.get(n) ?? 0) + v);
  const top = [...merged].sort((a, b) => b[1] - a[1]).slice(0, 4);
  const sum = top.reduce((a, [, v]) => a + v, 0);
  if (!(sum > 0)) throw new Error('vertex has no skin weight');
  const bytes = top.map(([, v]) => Math.round((v / sum) * 255));
  bytes[0] = (bytes[0] as number) + 255 - bytes.reduce((a, b) => a + b, 0);
  const j = top.map(([n]) => jointIndex(n));
  while (j.length < 4) {
    j.push(0);
    bytes.push(0);
  }
  return { j, w: bytes };
}

// ---------------------------------------------------------------- build

interface Accum {
  pos: number[];
  nor: number[];
  uv: number[];
  col: number[];
  pbr: number[];
  jnt: number[];
  wgt: number[];
  idx: number[];
}
const accum = (): Accum => ({ pos: [], nor: [], uv: [], col: [], pbr: [], jnt: [], wgt: [], idx: [] });

function read(a: Accessor | null, name: string): Float32Array {
  if (!a) throw new Error(`primitive has no ${name}`);
  const n = a.getCount();
  const size = a.getElementSize();
  const out = new Float32Array(n * size);
  const el: number[] = [];
  for (let i = 0; i < n; i++) out.set(a.getElement(i, el), i * size);
  return out;
}

function isIdentity(node: Node): boolean {
  const m = node.getMatrix();
  return m.every((v, i) => Math.abs(v - (i % 5 === 0 ? 1 : 0)) < 1e-6);
}

await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization]).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
const raw = await io.read(rawPath);

const out = new Document();
const buffer = out.createBuffer();
const scene = out.createScene('gear');
const materials = new Map<string, Material>();
const materialFor = (group: string): Material => {
  let m = materials.get(group);
  if (!m) {
    m = out.createMaterial(group);
    materials.set(group, m);
  }
  return m;
};
const jointNames: string[] = [];
const jointIndex = (name: string): number => {
  joint(name);
  let i = jointNames.indexOf(name);
  if (i < 0) i = jointNames.push(name) - 1;
  return i;
};

const unknown = new Set<string>();
const report: string[] = [];
const seen = new Set<string>();
for (const node of raw.getRoot().listNodes()) {
  const mesh = node.getMesh();
  if (!mesh) continue;
  const name = node.getName();
  if (!isIdentity(node)) throw new Error(`${name} has a node transform; apply it in Blender`);
  const skin = SKIN[name];
  if (!skin && !BOARD_FRAME.has(name)) throw new Error(`no skinning rule for ${name}`);
  seen.add(name);
  const groups = new Map<string, Accum>();
  let aoSum = 0;
  let aoMin = 1;
  let count = 0;
  for (const prim of mesh.listPrimitives()) {
    const matName = prim.getMaterial()?.getName() ?? '';
    const group = GROUP_OF[matName] ?? 'gear';
    const finish = FINISHES[matName];
    if (group === 'gear' && !finish) {
      unknown.add(matName);
      continue;
    }
    const pos = read(prim.getAttribute('POSITION'), 'POSITION');
    const nor = read(prim.getAttribute('NORMAL'), 'NORMAL');
    const uv = read(prim.getAttribute('TEXCOORD_0'), 'TEXCOORD_0');
    const part = read(prim.getAttribute('TEXCOORD_1'), 'TEXCOORD_1');
    const index = prim.getIndices();
    if (!index) throw new Error(`${name}/${matName} is not indexed`);
    let a = groups.get(group);
    if (!a) {
      a = accum();
      groups.set(group, a);
    }
    const base = a.pos.length / 3;
    const color = finish ? linear(finish.color) : null;
    const textured = group !== 'gear' || matName === 'ski_top';
    const n = pos.length / 3;
    for (let i = 0; i < n; i++) {
      const p: V3 = [pos[i * 3] as number, pos[i * 3 + 1] as number, pos[i * 3 + 2] as number];
      a.pos.push(...p);
      a.nor.push(nor[i * 3] as number, nor[i * 3 + 1] as number, nor[i * 3 + 2] as number);
      // Back to Blender's (and three.js canvas textures') v-up convention: the glTF exporter flipped it.
      if (textured) a.uv.push(uv[i * 2] as number, 1 - (uv[i * 2 + 1] as number));
      else a.uv.push(...PLAIN_UV);
      // TEXCOORD_1: u = baked AO (1 when not baked), v = part id / 100. Blender flips v on export.
      const ao = Math.min(1, Math.max(0, part[i * 2] as number));
      const partId = Math.round((1 - (part[i * 2 + 1] as number)) * 100);
      aoSum += ao;
      aoMin = Math.min(aoMin, ao);
      count++;
      if (finish && color) {
        a.col.push(...color);
        a.pbr.push(finish.rough, finish.metal ?? 0, finish.coat ?? 0, ao);
      }
      if (skin) {
        const packed = pack(skin(p, partId), jointIndex);
        a.jnt.push(...packed.j);
        a.wgt.push(...packed.w);
      }
    }
    const idx = index.getArray();
    if (!idx) throw new Error(`${name}/${matName} has no index data`);
    for (const k of idx) a.idx.push(k + base);
  }
  const outMesh = out.createMesh(name);
  for (const [group, a] of groups) {
    const prim = out.createPrimitive().setMaterial(materialFor(group));
    const acc = (type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4', array: TypedArray, normalized = false): Accessor =>
      out.createAccessor().setType(type).setArray(array).setNormalized(normalized).setBuffer(buffer);
    prim.setAttribute('POSITION', acc('VEC3', new Float32Array(a.pos)));
    prim.setAttribute('NORMAL', acc('VEC3', new Float32Array(a.nor)));
    if (group !== 'lens') prim.setAttribute('TEXCOORD_0', acc('VEC2', new Float32Array(a.uv)));
    if (group === 'gear') {
      prim.setAttribute('COLOR_0', acc('VEC3', new Uint16Array(a.col.map((v) => Math.round(v * 65535))), true));
      prim.setAttribute('_PBR', acc('VEC4', new Uint8Array(a.pbr.map((v) => Math.round(v * 255))), true));
    }
    if (skin) {
      prim.setAttribute('_JOINTS', acc('VEC4', new Uint8Array(a.jnt)));
      prim.setAttribute('_WEIGHTS', acc('VEC4', new Uint8Array(a.wgt), true));
    }
    prim.setIndices(acc('SCALAR', a.pos.length / 3 > 65535 ? new Uint32Array(a.idx) : new Uint16Array(a.idx)));
    outMesh.addPrimitive(prim);
  }
  scene.addChild(out.createNode(name).setMesh(outMesh));
  report.push(`${name.padEnd(13)} groups ${[...groups.keys()].join(',').padEnd(26)} AO mean ${(aoSum / Math.max(1, count)).toFixed(2)} min ${aoMin.toFixed(2)}`);
}
if (unknown.size) throw new Error(`no finish for materials: ${[...unknown].sort().join(', ')}`);
for (const need of [...Object.keys(SKIN), ...BOARD_FRAME]) if (!seen.has(need)) throw new Error(`raw glb has no ${need}`);
out.getRoot().setExtras({ joints: jointNames, source: 'tools/character/blender/build_gear.py' });

// Simplify only where it cannot be seen: an error under 0.04% of each mesh's size.
const before = out.getRoot().listMeshes().reduce((n, m) => n + m.listPrimitives().reduce((k, p) => k + (p.getIndices()?.getCount() ?? 0) / 3, 0), 0);
await MeshoptSimplifier.ready;
await out.transform(weld(), simplify({ simplifier: MeshoptSimplifier, ratio: 0, error: 0.0004, lockBorder: true }));
const after = out.getRoot().listMeshes().reduce((n, m) => n + m.listPrimitives().reduce((k, p) => k + (p.getIndices()?.getCount() ?? 0) / 3, 0), 0);
console.log(`simplify: ${before} -> ${after} triangles`);

await out.transform(
  reorder({ encoder: MeshoptEncoder, target: 'size' }),
  quantize({ quantizePosition: 14, quantizeNormal: 8, quantizeTexcoord: 12, quantizeColor: 12, quantizationVolume: 'scene' }),
);
out.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER });
await io.write(outPath, out);

const triangles = (name: string): number =>
  out
    .getRoot()
    .listNodes()
    .find((n) => n.getName() === name)
    ?.getMesh()
    ?.listPrimitives()
    .reduce((k, p) => k + (p.getIndices()?.getCount() ?? 0) / 3, 0) ?? 0;
for (const line of report) console.log(`${line}  ${triangles(line.split(' ')[0] ?? '')} triangles`);
console.log(`joints ${jointNames.length}: ${jointNames.join(' ')}`);
console.log(`wrote ${outPath}: ${(statSync(outPath).size / 1024).toFixed(1)} KiB (raw ${(statSync(rawPath).size / 1024).toFixed(1)} KiB)`);
