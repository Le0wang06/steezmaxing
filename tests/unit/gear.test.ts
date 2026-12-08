// The modelled gear (public/models/gear.glb) as the game decodes it: every
// piece present, skinned onto the rider's real bones with valid weights, and
// fitted to the body it rides on (soles on the bindings' sole points, the
// helmet on the head, the poles in the hands, the bindings on the topsheet).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Box3, Vector3, type BufferGeometry } from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { STANCE } from '../../src/character/animator.ts';
import { jointPositions, slimBody } from '../../src/character/physique.ts';
import { Rig } from '../../src/character/rig.ts';
import { buildRider } from '../../src/character/riderBuild.ts';
import { gripFrame } from '../../src/character/skiAnimator.ts';
import { PHYS } from '../../src/physics/physics.ts';
import { BOARD } from '../../src/character/board.ts';
import { gearFromGltf, type GearAsset } from '../../src/character/gearAsset.ts';
import { loadRiderFixture } from './riderFixture.ts';

const FILE = join(import.meta.dirname, '..', '..', 'public', 'models', 'gear.glb');
const SKINNED = ['helmet', 'goggles', 'lens', 'glove_l', 'glove_r', 'boot_l', 'boot_r', 'skiboot_l', 'skiboot_r', 'ski_l', 'ski_r', 'pole_l', 'pole_r'];

let gear: GearAsset;
let rig: Rig;
let boneNames: readonly string[];

beforeAll(async () => {
  await MeshoptDecoder.ready;
  const bytes = readFileSync(FILE);
  const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const gltf = await new Promise<GLTF>((resolve, reject) => new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parse(data, '', resolve, reject));
  const { body, bones } = await loadRiderFixture();
  boneNames = body.boneNames;
  rig = new Rig(bones);
  gear = gearFromGltf(gltf, boneNames);
});

function box(g: BufferGeometry): Box3 {
  g.computeBoundingBox();
  if (!g.boundingBox) throw new Error('no bounds');
  return g.boundingBox.clone();
}

/** Bones a piece's vertices are weighted to (weight over 1%). */
function bonesOf(g: BufferGeometry): Set<string> {
  const si = g.getAttribute('skinIndex');
  const sw = g.getAttribute('skinWeight');
  const out = new Set<string>();
  for (let i = 0; i < si.count; i++) for (let k = 0; k < 4; k++) if (sw.getComponent(i, k) > 0.01) out.add(boneNames[si.getComponent(i, k)] ?? '?');
  return out;
}

describe('modelled gear', () => {
  it('is small enough to load with the rider', () => {
    expect(readFileSync(FILE).byteLength).toBeLessThan(400 * 1024);
  });

  it('skins every body piece onto real bones with weights that sum to 1', () => {
    for (const piece of SKINNED) {
      const g = gear.geometry(piece, piece === 'lens' ? 'lens' : 'gear');
      const si = g.getAttribute('skinIndex');
      const sw = g.getAttribute('skinWeight');
      expect(si, piece).toBeDefined();
      expect(g.getAttribute('position').count, piece).toBeGreaterThan(100);
      for (let i = 0; i < si.count; i++) {
        let sum = 0;
        for (let k = 0; k < 4; k++) {
          sum += sw.getComponent(i, k);
          expect(si.getComponent(i, k)).toBeLessThan(boneNames.length);
        }
        expect(Math.abs(sum - 1), `${piece} vertex ${i}`).toBeLessThan(0.01);
      }
      for (const v of g.getAttribute('position').array) expect(Number.isFinite(v)).toBe(true);
      if (piece === 'lens') continue;
      // Finish per vertex: roughness between lacquer and felt, ambient occlusion baked.
      const pbr = g.getAttribute('_pbr');
      expect(pbr?.itemSize, piece).toBe(4);
      expect(g.getAttribute('color')?.itemSize, piece).toBe(3);
      let ao = 0;
      for (let i = 0; i < pbr.count; i++) {
        expect(pbr.getComponent(i, 0)).toBeGreaterThan(0.2);
        expect(pbr.getComponent(i, 0)).toBeLessThanOrEqual(1);
        ao += pbr.getComponent(i, 3);
      }
      expect(ao / pbr.count, `${piece} mean AO`).toBeGreaterThan(0.3);
      expect(ao / pbr.count, `${piece} mean AO`).toBeLessThan(0.99);
    }
    expect([...bonesOf(gear.geometry('helmet', 'gear'))]).toEqual(['Head']);
    expect([...bonesOf(gear.geometry('lens', 'lens'))]).toEqual(['Head']);
    expect([...bonesOf(gear.geometry('pole_r', 'gear'))]).toEqual(['hand_r']);
    expect([...bonesOf(gear.geometry('ski_l', 'gear'))]).toEqual(['foot_l']);
    // Gloves bend with every finger joint, and the gauntlet rides the forearm.
    const glove = bonesOf(gear.geometry('glove_l', 'gear'));
    for (const b of ['lowerarm_l', 'hand_l', 'index_03_l', 'middle_02_l', 'pinky_01_l', 'thumb_03_l']) expect(glove.has(b), b).toBe(true);
    expect([...glove].every((b) => b.endsWith('_l'))).toBe(true);
    expect([...bonesOf(gear.geometry('boot_r', 'gear'))].sort()).toEqual(['calf_r', 'foot_r']);
  });

  it('sits the helmet and goggles on the head and the gloves on the hands', () => {
    const head = rig.bindP[rig.index('Head')] as Vector3;
    const helmet = box(gear.geometry('helmet', 'gear'));
    const centre = helmet.getCenter(new Vector3());
    expect(Math.abs(centre.x)).toBeLessThan(0.005);
    expect(helmet.min.y).toBeGreaterThan(head.y - 0.02);
    expect(helmet.max.y).toBeGreaterThan(1.8);
    expect(helmet.max.y).toBeLessThan(1.9);
    const lens = box(gear.geometry('lens', 'lens'));
    expect(lens.max.z).toBeGreaterThan(helmet.max.z - 0.03);
    for (const s of ['l', 'r'] as const) {
      const g = box(gear.geometry(`glove_${s}`, 'gear'));
      expect(g.containsPoint(rig.bindP[rig.index(`hand_${s}`)] as Vector3), s).toBe(true);
      expect(g.containsPoint(rig.bindP[rig.index(`middle_03_${s}`)] as Vector3), s).toBe(true);
    }
  });

  it('puts each boot sole on its sole point, so the animator holds it on the binding', async () => {
    const { body, bones } = await loadRiderFixture();
    const slim = slimBody(body, jointPositions(new Rig(bones).bindP));
    for (const [discipline, prefix] of [
      ['snowboard', 'boot'],
      ['ski', 'skiboot'],
    ] as const) {
      const soles = buildRider(slim, discipline).soles;
      for (const [s, side] of [
        ['l', 'lead'],
        ['r', 'rear'],
      ] as const) {
        const sole = soles[side].soleBind;
        const b = box(gear.geometry(`${prefix}_${s}`, 'gear'));
        expect(Math.abs(b.min.y - sole.y), `${prefix}_${s} sole height`).toBeLessThan(0.006);
        const c = b.getCenter(new Vector3());
        expect(Math.abs(c.x - sole.x), `${prefix}_${s} sole x`).toBeLessThan(0.015);
        expect(Math.abs(c.z - sole.z), `${prefix}_${s} sole z`).toBeLessThan(0.03);
      }
    }
  });

  it('puts the pole grips in the hands and the board bindings on the topsheet', () => {
    for (const s of ['l', 'r'] as const) {
      const grip = gripFrame(rig, s).grip;
      const pole = gear.geometry(`pole_${s}`, 'gear');
      const pos = pole.getAttribute('position');
      let nearest = Infinity;
      for (let i = 0; i < pos.count; i++) nearest = Math.min(nearest, grip.distanceTo(new Vector3().fromBufferAttribute(pos, i)));
      expect(nearest, `pole_${s}`).toBeLessThan(0.02);
    }
    const board = box(gear.geometry('board', 'boardTop'));
    expect(board.max.x - board.min.x).toBeCloseTo(BOARD.length, 2);
    expect(PHYS.sidecutRadius).toBeGreaterThan(0);
    for (const [name, x] of [
      ['binding_lead', STANCE.halfWidth],
      ['binding_rear', -STANCE.halfWidth],
    ] as const) {
      const b = box(gear.geometry(name, 'gear'));
      expect(Math.abs(b.getCenter(new Vector3()).x - x), name).toBeLessThan(0.06);
      // Baseplate on the topsheet (13 mm thick at the centre), highback up the calf.
      expect(b.min.y, name).toBeGreaterThan(BOARD.thickCentre - 0.002);
      expect(b.min.y, name).toBeLessThan(BOARD.thickCentre + 0.004);
      expect(b.max.y, name).toBeGreaterThan(0.2);
    }
  });
});
