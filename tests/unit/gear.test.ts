// The modelled rider (public/models/gear.glb and its two textures) as the game
// decodes it: every piece present, skinned onto the skeleton that ships with
// it (the base body's own) with valid weights, small enough to download, and
// fitted to the body it rides on: the clothes over the skin, the soles on the
// bindings' sole points, the beanie and goggles on the head, the poles in the hands, the
// bindings on the topsheet and the highbacks behind the boots.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { Box3, Quaternion, Vector3, type BufferGeometry } from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { RiderAnimator, STANCE } from '../../src/character/animator.ts';
import { curlFingers, fingerBones } from '../../src/character/animatorCore.ts';
import { buildArmature } from '../../src/character/rider.ts';
import type { BodyData } from '../../src/character/bodyData.ts';
import { jointPositions, slimBody } from '../../src/character/physique.ts';
import { Rig } from '../../src/character/rig.ts';
import { buildRider } from '../../src/character/riderBuild.ts';
import { KIND } from '../../src/character/riderLook.ts';
import { gripFrame } from '../../src/character/skiAnimator.ts';
import { PHYS } from '../../src/physics/physics.ts';
import { BOARD, edgeHalfWidth } from '../../src/character/board.ts';
import { createRider } from '../../src/physics/physics.ts';
import { gearFromGltf, type GearAsset } from '../../src/character/gearAsset.ts';
import { loadRiderFixture } from './riderFixture.ts';

const MODELS = join(import.meta.dirname, '..', '..', 'public', 'models');
const FILE = join(MODELS, 'gear.glb');
const SKINNED = ['goggles', 'lens', 'glove_l', 'glove_r', 'boot_l', 'boot_r', 'highback_lead', 'highback_rear', 'skiboot_l', 'skiboot_r', 'ski_l', 'ski_r', 'pole_l', 'pole_r'];
const CLOTHES = ['pants', 'jacket', 'gaiter', 'beanie'] as const;

let gear: GearAsset;
let rig: Rig;
let boneNames: readonly string[];
let slim: BodyData;

beforeAll(async () => {
  await MeshoptDecoder.ready;
  const bytes = readFileSync(FILE);
  const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const gltf = await new Promise<GLTF>((resolve, reject) => new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parse(data, '', resolve, reject));
  const { body, bones } = await loadRiderFixture();
  boneNames = body.boneNames;
  rig = new Rig(bones);
  slim = slimBody(body, jointPositions(rig.bindP));
  gear = gearFromGltf(gltf);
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

function expectSkinned(piece: string, g: BufferGeometry): void {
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
}

describe('modelled rider', () => {
  it('downloads in under 600 kB gzipped: the model, the face and the fold map', () => {
    const files = ['gear.glb', 'face.webp', 'fabric-height.webp'].map((f) => readFileSync(join(MODELS, f)));
    const gz = files.reduce((n, b) => n + gzipSync(b, { level: 9 }).byteLength, 0);
    expect(gz).toBeLessThan(600 * 1024);
    expect(files[0]?.byteLength).toBeLessThan(520 * 1024);
  });

  it('ships the base body skeleton and the soles the boots were modelled on', () => {
    expect(gear.skeleton.map((b) => b.name)).toEqual([...boneNames]);
    gear.skeleton.forEach((b, i) => {
      const bone = rig.bones[i];
      if (!bone) throw new Error(`no bone ${i}`);
      expect(b.parent, b.name).toBe(rig.parent[i]);
      for (let k = 0; k < 3; k++) expect(Math.abs((b.t[k] ?? 0) - bone.position.getComponent(k)), b.name).toBeLessThan(1e-5);
      expect(Math.abs(Math.abs(bone.quaternion.dot(new Quaternion(...b.q))) - 1), b.name).toBeLessThan(1e-6);
    });
    for (const d of ['snowboard', 'ski'] as const) {
      const ref = buildRider(slim, d).soles;
      expect(gear.soles[d].lead.distanceTo(ref.lead.soleBind), d).toBeLessThan(0.001);
      expect(gear.soles[d].rear.distanceTo(ref.rear.soleBind), d).toBeLessThan(0.001);
    }
  });

  it('skins every gear piece onto real bones with weights that sum to 1', () => {
    for (const piece of SKINNED) {
      const g = gear.geometry(piece, piece === 'lens' ? 'lens' : 'gear');
      expectSkinned(piece, g);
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
    expect([...bonesOf(gear.geometry('goggles', 'gear'))]).toEqual(['Head']);
    expect([...bonesOf(gear.geometry('lens', 'lens'))]).toEqual(['Head']);
    expect([...bonesOf(gear.geometry('pole_r', 'gear'))]).toEqual(['hand_r']);
    expect([...bonesOf(gear.geometry('ski_l', 'gear'))]).toEqual(['foot_l']);
    // Gloves bend with every finger joint, and the gauntlet rides the forearm.
    const glove = bonesOf(gear.geometry('glove_l', 'gear'));
    for (const b of ['lowerarm_l', 'hand_l', 'index_03_l', 'middle_02_l', 'pinky_01_l', 'thumb_03_l']) expect(glove.has(b), b).toBe(true);
    expect([...glove].every((b) => b.endsWith('_l'))).toBe(true);
    expect([...bonesOf(gear.geometry('boot_r', 'gear'))].sort()).toEqual(['calf_r', 'foot_r']);
    // Highbacks hinge on the heel and lean with the shin, as the boots do.
    expect([...bonesOf(gear.geometry('highback_lead', 'gear'))].sort()).toEqual(['calf_l', 'foot_l']);
    expect([...bonesOf(gear.geometry('highback_rear', 'gear'))].sort()).toEqual(['calf_r', 'foot_r']);
  });

  it('skins the clothes to the bones each garment may follow, with their kind, AO and swing weights', () => {
    const allowed: Record<(typeof CLOTHES)[number], RegExp> = {
      pants: /^(pelvis|thigh_[lr]|calf_[lr]|foot_[lr])$/,
      jacket: /^(pelvis|spine_0[123]|neck_01|clavicle_[lr]|upperarm_[lr]|lowerarm_[lr]|hand_[lr])$/,
      gaiter: /^(spine_03|neck_01|Head)$/,
      beanie: /^Head$/,
    };
    for (const piece of CLOTHES) {
      const g = gear.geometry(piece, 'fabric');
      expectSkinned(piece, g);
      const bones = bonesOf(g);
      for (const b of bones) expect(b, `${piece} follows ${b}`).toMatch(allowed[piece]);
      const cloth = g.getAttribute('_cloth');
      const uv = g.getAttribute('uv');
      expect(cloth?.itemSize, piece).toBe(4);
      let ao = 0;
      let hemMax = 0;
      let hoodMax = 0;
      for (let i = 0; i < cloth.count; i++) {
        ao += cloth.getComponent(i, 0);
        hemMax = Math.max(hemMax, cloth.getComponent(i, 1));
        hoodMax = Math.max(hoodMax, cloth.getComponent(i, 2));
        expect(Math.round(cloth.getComponent(i, 3) * 4), `${piece} kind`).toBe(KIND[piece]);
        for (let k = 0; k < 2; k++) {
          expect(uv.getComponent(i, k)).toBeGreaterThanOrEqual(0);
          expect(uv.getComponent(i, k)).toBeLessThanOrEqual(1);
        }
      }
      expect(ao / cloth.count, `${piece} mean AO`).toBeGreaterThan(0.3);
      expect(ao / cloth.count, `${piece} mean AO`).toBeLessThan(0.99);
      // Only the jacket swings: its hem and its hood.
      expect(hemMax, `${piece} hem swing`).toBeCloseTo(piece === 'jacket' ? 1 : 0, 1);
      expect(hoodMax > 0.5, `${piece} hood swing`).toBe(piece === 'jacket');
    }
    // Sleeves follow the arms, legs the legs, and the hood stays off the head.
    const jacket = bonesOf(gear.geometry('jacket', 'fabric'));
    for (const b of ['spine_02', 'upperarm_l', 'lowerarm_r', 'clavicle_l']) expect(jacket.has(b), b).toBe(true);
    const pants = bonesOf(gear.geometry('pants', 'fabric'));
    for (const b of ['pelvis', 'thigh_l', 'calf_r']) expect(pants.has(b), b).toBe(true);
    // The face keeps the body's own weights: the head and the neck.
    const face = gear.geometry('face', 'skin');
    expectSkinned('face', face);
    expect(bonesOf(face).has('Head')).toBe(true);
  });

  it('dresses the body: cloth over the skin everywhere it covers, close enough to hang from it', () => {
    const clothes = CLOTHES.filter((p) => p !== 'beanie').map((p) => gear.geometry(p, 'fabric').getAttribute('position'));
    const pts: Vector3[] = [];
    for (const a of clothes) for (let i = 0; i < a.count; i += 2) pts.push(new Vector3().fromBufferAttribute(a, i));
    const p = new Vector3();
    const n = new Vector3();
    let checked = 0;
    let outside = 0;
    let farthest = 0;
    const count = slim.positions.length / 3;
    for (let v = 0; v < count; v += 3) {
      p.fromArray(slim.positions, v * 3);
      const ax = Math.abs(p.x);
      // Skin the clothes cover: below the chin, above the boots, short of the wrists.
      if (p.y < 0.3 || p.y > 1.5 || ax > 0.5) continue;
      n.fromArray(slim.normals, v * 3);
      let best = Infinity;
      let bestPt: Vector3 | null = null;
      for (const q of pts) {
        const d = q.distanceToSquared(p);
        if (d < best) {
          best = d;
          bestPt = q;
        }
      }
      if (!bestPt) continue;
      checked++;
      farthest = Math.max(farthest, Math.sqrt(best));
      if (bestPt.clone().sub(p).dot(n) > 0) outside++;
    }
    expect(checked).toBeGreaterThan(500);
    expect(outside / checked).toBeGreaterThan(0.97);
    expect(farthest).toBeLessThan(0.16);
  });

  it('tucks each glove thumb along the hand when relaxed and wraps it across the curled fingers in a fist', () => {
    // On the skeleton the game builds from the model, not the shared fixture the animators pose.
    const hand = new Rig(buildArmature(gear.skeleton).bones);
    const fingers = fingerBones(hand);
    const at = (s: 'l' | 'r', b: string): Vector3 => (hand.modelP[hand.index(`${b}_${s}`)] as Vector3).clone();
    /** Closest approach (bone lines, sampled) of segment a-b to segment c-d. */
    const gap = (a: Vector3, b: Vector3, c: Vector3, d: Vector3): number => {
      let best = Infinity;
      for (let i = 0; i <= 20; i++) for (let j = 0; j <= 20; j++) best = Math.min(best, a.clone().lerp(b, i / 20).distanceTo(c.clone().lerp(d, j / 20)));
      return best;
    };
    const pose = (fist: number, s: 'l' | 'r') => {
      hand.clear();
      curlFingers(hand, fingers, fist);
      hand.fk();
      const along = at(s, 'middle_01').sub(at(s, 'hand')).normalize();
      const thumb = at(s, 'thumb_04_leaf').sub(at(s, 'thumb_01'));
      // The thumb's last segment against the curled index and middle fingers' middle and outer phalanges.
      let toFingers = Infinity;
      for (const f of ['index', 'middle'])
        for (const [p, q] of [
          ['02', '03'],
          ['03', '04_leaf'],
        ])
          toFingers = Math.min(toFingers, gap(at(s, 'thumb_03'), at(s, 'thumb_04_leaf'), at(s, `${f}_${p}`), at(s, `${f}_${q}`)));
      return { tip: at(s, 'thumb_04_leaf'), splay: thumb.angleTo(along), toFingers };
    };
    for (const s of ['l', 'r'] as const) {
      const pinky = hand.bindP[hand.index(`pinky_01_${s}`)] as Vector3;
      const root = hand.bindP[hand.index(`thumb_01_${s}`)] as Vector3;
      const bindSplay = (hand.bindP[hand.index(`thumb_04_leaf_${s}`)] as Vector3).clone().sub(root).angleTo((hand.bindP[hand.index(`middle_01_${s}`)] as Vector3).clone().sub(hand.bindP[hand.index(`hand_${s}`)] as Vector3));
      const open = pose(0, s);
      const fist = pose(1, s);
      // Relaxed, it lies along the hand instead of splaying out of the palm as the bind pose does.
      // The palms face down in the bind pose: how far the tip hangs out of the palm below the index knuckle.
      const knuckleY = (hand.bindP[hand.index(`index_01_${s}`)] as Vector3).y;
      const bindHang = knuckleY - (hand.bindP[hand.index(`thumb_04_leaf_${s}`)] as Vector3).y;
      expect(bindSplay, s).toBeGreaterThan(0.5);
      expect(bindHang, s).toBeGreaterThan(0.07);
      expect(knuckleY - open.tip.y, s).toBeLessThan(0.045);
      expect(open.splay, s).toBeLessThan(bindSplay);
      // In a fist its last segment lies across the curled fingers, close but not through them, swung towards the little finger.
      expect(fist.toFingers, s).toBeLessThan(0.025);
      expect(fist.toFingers, s).toBeGreaterThan(0.01);
      const acrossKnuckles = pinky.clone().sub(hand.bindP[hand.index(`index_01_${s}`)] as Vector3).normalize();
      expect(fist.tip.clone().sub(open.tip).dot(acrossKnuckles), s).toBeGreaterThan(0.015);
    }
  });

  it('sits the beanie and goggles on the head and the gloves on the hands', () => {
    const head = rig.bindP[rig.index('Head')] as Vector3;
    const beanie = box(gear.geometry('beanie', 'fabric'));
    const centre = beanie.getCenter(new Vector3());
    expect(Math.abs(centre.x)).toBeLessThan(0.005);
    expect(beanie.min.y).toBeGreaterThan(head.y - 0.02);
    expect(beanie.max.y).toBeGreaterThan(1.82);
    expect(beanie.max.y).toBeLessThan(1.9);
    // The knit covers the scalp: every body vertex above the rim at the back and sides lies inside it.
    const knit = gear.geometry('beanie', 'fabric').getAttribute('position');
    const kp: Vector3[] = [];
    for (let i = 0; i < knit.count; i++) kp.push(new Vector3().fromBufferAttribute(knit, i));
    const c = new Vector3(0, 1.7, -0.005);
    const q = new Vector3();
    let scalp = 0;
    let poking = 0;
    for (let v = 0; v < slim.positions.length / 3; v++) {
      q.fromArray(slim.positions, v * 3);
      if (q.y < 1.78 || Math.abs(q.x) > 0.14) continue;
      scalp++;
      // Nearest knit vertex in the same direction from the head's centre: is the skin inside it?
      const dir = q.clone().sub(c).normalize();
      let best = -1;
      let reach = 0;
      for (const k of kp) {
        const d = k.clone().sub(c);
        const cos = d.dot(dir) / d.length();
        if (cos > best) {
          best = cos;
          reach = d.length();
        }
      }
      if (q.distanceTo(c) > reach - 0.002) poking++;
    }
    expect(scalp).toBeGreaterThan(20);
    expect(poking).toBe(0);
    const lens = box(gear.geometry('lens', 'lens'));
    expect(lens.max.z).toBeGreaterThan(beanie.max.z - 0.03);
    for (const s of ['l', 'r'] as const) {
      const g = box(gear.geometry(`glove_${s}`, 'gear'));
      expect(g.containsPoint(rig.bindP[rig.index(`hand_${s}`)] as Vector3), s).toBe(true);
      expect(g.containsPoint(rig.bindP[rig.index(`middle_03_${s}`)] as Vector3), s).toBe(true);
    }
  });

  it('puts each boot sole on its sole point, so the animator holds it on the binding', () => {
    for (const [discipline, prefix] of [
      ['snowboard', 'boot'],
      ['ski', 'skiboot'],
    ] as const) {
      const soles = gear.soles[discipline];
      for (const [s, side] of [
        ['l', 'lead'],
        ['r', 'rear'],
      ] as const) {
        const sole = soles[side];
        const b = box(gear.geometry(`${prefix}_${s}`, 'gear'));
        expect(Math.abs(b.min.y - sole.y), `${prefix}_${s} sole height`).toBeLessThan(0.006);
        const c = b.getCenter(new Vector3());
        expect(Math.abs(c.x - sole.x), `${prefix}_${s} sole x`).toBeLessThan(0.015);
        expect(Math.abs(c.z - sole.z), `${prefix}_${s} sole z`).toBeLessThan(0.03);
      }
    }
  });

  it('puts the pole grips in the hands, the bindings on the topsheet and the highbacks behind the boots', () => {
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
      // Baseplate on the topsheet (13 mm thick at the centre), straps over the boot.
      expect(b.min.y, name).toBeGreaterThan(BOARD.thickCentre - 0.002);
      expect(b.min.y, name).toBeLessThan(BOARD.thickCentre + 0.004);
      expect(b.max.y, name).toBeGreaterThan(0.08);
    }
    for (const [side, s] of [
      ['lead', 'l'],
      ['rear', 'r'],
    ] as const) {
      const hb = box(gear.geometry(`highback_${side}`, 'gear'));
      const boot = box(gear.geometry(`boot_${s}`, 'gear'));
      const sole = gear.soles.snowboard[side];
      expect(hb.max.y - sole.y, side).toBeGreaterThan(0.25);
      expect(hb.min.z, side).toBeLessThan(boot.min.z + 0.01);
      expect(Math.abs(hb.getCenter(new Vector3()).x - sole.x), side).toBeLessThan(0.03);
    }
  });

  it('closes each grab fist on the board edge, hanging over it with the fingers wrapping under', () => {
    for (const [grab, s, x, edge] of [
      ['melon', 'l', 0.05, -1],
      ['indy', 'r', -0.04, 1],
      ['melon', 'l', 0.05, -1],
      ['method', 'l', 0.04, -1],
    ] as const) {
      const { bones } = buildArmature(gear.skeleton);
      const fresh = new Rig(bones);
      const soles = gear.soles.snowboard;
      const anim = new RiderAnimator(fresh, { lead: { soleBind: soles.lead }, rear: { soleBind: soles.rear } });
      const st = createRider(0, 0, 0, 0);
      st.mode = 'air';
      st.airTime = 0.6;
      st.grab = grab;
      st.grabTime = 1;
      anim.update(st, new Vector3(0, 1, 0), 1 / 60, { heightAt: () => -5 }, 3);
      const hand = fresh.index(`hand_${s}`);
      const g = gripFrame(fresh, s);
      const delta = fresh.deltaOf(hand, new Quaternion());
      const fist = g.grip.clone().sub(fresh.bindP[hand] as Vector3).applyQuaternion(delta).add(fresh.modelP[hand] as Vector3);
      const onEdge = new Vector3(x, BOARD.thickCentre / 2, edge * edgeHalfWidth(x)).applyQuaternion(anim.boardQ).add(anim.boardPos);
      expect(fist.distanceTo(onEdge), `${grab} fist to edge`).toBeLessThan(0.015);
      const boardUp = new Vector3(0, 1, 0).applyQuaternion(anim.boardQ);
      expect(g.finger.clone().applyQuaternion(delta).dot(boardUp), `${grab} fingers down over the edge`).toBeLessThan(-0.9);
      if (grab === 'indy') {
        // A real indy: knees up to the chest, the back fairly upright and the head up, not a dive.
        const torso = (fresh.modelP[fresh.index('neck_01')] as Vector3).clone().sub(fresh.modelP[fresh.index('pelvis')] as Vector3);
        const face = new Vector3(0, 0, 1).applyQuaternion(fresh.deltaOf(fresh.index('Head'), new Quaternion()));
        const knee = Math.min(...(['l', 'r'] as const).map((k) => (fresh.modelP[fresh.index(`calf_${k}`)] as Vector3).distanceTo(fresh.modelP[fresh.index('spine_03')] as Vector3)));
        expect(Math.acos(torso.y / torso.length()), 'indy back from vertical').toBeLessThan(1.0);
        expect(Math.asin(face.y), 'indy face pitch').toBeGreaterThan(-0.2);
        expect(knee, 'indy knee to chest').toBeLessThan(0.25);
      }
    }
  });
});
