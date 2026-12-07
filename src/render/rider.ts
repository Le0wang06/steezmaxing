// The rider on screen: the CC0 base body dressed in skinned garments, on a
// modelled board or on skis with poles, posed every frame by that
// discipline's procedural animator.
//
// Draw calls: skin (face) 1, soft goods 1, helmet and goggle frame 1, lens 1;
// then board 3 and bindings 1 for the snowboarder, or skis, bindings and poles
// 1 for the skier.

import {
  BufferAttribute,
  BufferGeometry,
  Group,
  Uint16BufferAttribute,
  Vector3,
  type Bone,
  type Material,
  type Mesh,
  type Object3D,
  type SkinnedMesh as SkinnedMeshType,
  type Texture,
  type WebGLRenderer,
} from 'three';
import { SkinnedMesh } from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { RiderAnimator } from '../character/animator.ts';
import type { GearAnimator, GearContact, GroundSampler } from '../character/animatorCore.ts';
import type { GarmentGeometry } from '../character/outfit.ts';
import { Rig } from '../character/rig.ts';
import { SkiAnimator } from '../character/skiAnimator.ts';
import type { Discipline } from '../game/discipline.ts';
import type { RiderState } from '../game/physics.ts';
import { buildBoard, createBoardMaterials } from './board.ts';
import { buildLensPatch } from './goggleLens.ts';
import type { RiderAsset } from './riderAsset.ts';
import { buildSkiGear, createSkiGearMaterial } from './skiGear.ts';
import {
  createFabricMaterial,
  createHardGoodsMaterial,
  createLensMaterial,
  createRiderEnvironment,
  createSkinMaterial,
  KIND,
  PALETTE,
} from './riderLook.ts';
import { Color } from 'three';

/** Soft goods merged into one draw, by discipline: everything but the boots is shared. */
const SOFT: Readonly<Record<Discipline, readonly (keyof typeof KIND)[]>> = {
  snowboard: ['boots', 'pants', 'jacket', 'gloves', 'gaiter'],
  ski: ['skiBoots', 'pants', 'jacket', 'gloves', 'gaiter'],
};

function garment(build: readonly GarmentGeometry[], name: string): GarmentGeometry {
  const g = build.find((x) => x.name === name);
  if (!g) throw new Error(`Outfit has no ${name}`);
  return g;
}

/** Concatenates garments into one geometry with skinning, AO and the garment kind per vertex. */
function mergeGarments(parts: readonly GarmentGeometry[], kinds: readonly number[], colors?: (g: GarmentGeometry, i: number, out: Color) => void): BufferGeometry {
  let vertices = 0;
  let indices = 0;
  for (const p of parts) {
    vertices += p.positions.length / 3;
    indices += p.index.length;
  }
  const pos = new Float32Array(vertices * 3);
  const nor = new Float32Array(vertices * 3);
  const si = new Uint16Array(vertices * 4);
  const sw = new Float32Array(vertices * 4);
  const ao = new Float32Array(vertices);
  const kind = new Float32Array(vertices);
  const col = colors ? new Float32Array(vertices * 3) : null;
  const idx = new Uint32Array(indices);
  const c = new Color();
  let v = 0;
  let k = 0;
  parts.forEach((p, n) => {
    const count = p.positions.length / 3;
    pos.set(p.positions, v * 3);
    nor.set(p.normals, v * 3);
    si.set(p.skinIndex, v * 4);
    sw.set(p.skinWeight, v * 4);
    ao.set(p.ao, v);
    kind.fill(kinds[n] ?? 0, v, v + count);
    if (col && colors) {
      for (let i = 0; i < count; i++) {
        colors(p, i, c);
        col.set([c.r, c.g, c.b], (v + i) * 3);
      }
    }
    for (let i = 0; i < p.index.length; i++) idx[k + i] = (p.index[i] ?? 0) + v;
    v += count;
    k += p.index.length;
  });
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(pos, 3));
  geo.setAttribute('normal', new BufferAttribute(nor, 3));
  geo.setAttribute('skinIndex', new Uint16BufferAttribute(si, 4));
  geo.setAttribute('skinWeight', new BufferAttribute(sw, 4));
  geo.setAttribute('aAo', new BufferAttribute(ao, 1));
  geo.setAttribute('aKind', new BufferAttribute(kind, 1));
  if (col) geo.setAttribute('color', new BufferAttribute(col, 3));
  geo.setIndex(new BufferAttribute(idx, 1));
  return geo;
}

function at(p: GarmentGeometry, i: number): { x: number; y: number; z: number } {
  return { x: p.positions[i * 3] ?? 0, y: p.positions[i * 3 + 1] ?? 0, z: p.positions[i * 3 + 2] ?? 0 };
}

export class RiderModel {
  readonly root = new Group();
  readonly discipline: Discipline;
  readonly animator: GearAnimator;
  /** The board group (snowboard only; the skis ride on the skeleton). */
  readonly board: Group | null = null;
  private readonly boardAnimator: RiderAnimator | null = null;
  private readonly armature: Object3D;
  private readonly meshes: Mesh[] = [];
  private readonly materials: Material[] = [];
  private readonly textures: Texture[] = [];

  constructor(asset: RiderAsset, renderer: WebGLRenderer, sunDir: Vector3, discipline: Discipline = 'snowboard') {
    this.root.name = 'rider';
    this.discipline = discipline;
    const build = asset.build(discipline);
    this.armature = cloneSkinned(asset.scene);
    let body: SkinnedMeshType | null = null;
    this.armature.traverse((o) => {
      if (!body && (o as SkinnedMeshType).isSkinnedMesh) body = o as SkinnedMeshType;
    });
    if (!body) throw new Error('Rider clone has no skinned mesh');
    const bodyMesh: SkinnedMeshType = body;
    const skeleton = bodyMesh.skeleton;
    const bones: Bone[] = skeleton.bones;

    const env = createRiderEnvironment(renderer, sunDir);
    this.textures.push(env);

    // Face: only the body triangles between the gaiter and the goggles.
    const skinGeo = bodyMesh.geometry.clone();
    // The slimmed body (physique.ts), so the face meets the gaiter and helmet built on it.
    skinGeo.setAttribute('position', new BufferAttribute(asset.body.positions, 3));
    skinGeo.setAttribute('normal', new BufferAttribute(asset.body.normals, 3));
    skinGeo.setIndex(new BufferAttribute(build.skinIndex, 1));
    bodyMesh.geometry = skinGeo;
    const skin = createSkinMaterial(asset.skinMap);
    bodyMesh.material = skin;
    this.track(bodyMesh, skin);

    // Soft goods in one draw call.
    const soft = mergeGarments(
      SOFT[discipline].map((n) => garment(build.garments, n)),
      SOFT[discipline].map((n) => KIND[n]),
    );
    const fabric = createFabricMaterial(env);
    this.addSkinned(soft, fabric, skeleton, bodyMesh);

    // Helmet and goggle frame in one draw; the lens is its own smooth patch over the band.
    const helmet = garment(build.garments, 'helmet');
    const goggles = garment(build.garments, 'goggles');
    const shell = new Color(PALETTE.helmet);
    const frame = new Color(PALETTE.goggleFrame);
    const strap = new Color(PALETTE.mustard);
    const hard = mergeGarments([helmet, goggles], [0, 1], (g, i, out) => {
      if (g === helmet) out.copy(shell);
      else out.copy(at(g, i).z < 0.03 ? strap : frame);
    });
    this.addSkinned(hard, createHardGoodsMaterial(env), skeleton, bodyMesh);
    const rig = new Rig(bones);
    const lens = buildLensPatch(goggles, rig.index('Head'));
    if (lens) this.addSkinned(lens, createLensMaterial(env), skeleton, bodyMesh);

    this.root.add(this.armature);

    if (discipline === 'ski') {
      const soles = { left: build.soles.lead, right: build.soles.rear };
      const gearMat = createSkiGearMaterial(env);
      for (const t of [gearMat.map, gearMat.roughnessMap]) if (t) this.textures.push(t);
      this.addSkinned(buildSkiGear(rig, soles), gearMat, skeleton, bodyMesh);
      this.animator = new SkiAnimator(rig, soles);
    } else {
      const boardMats = createBoardMaterials(env);
      const board = buildBoard(boardMats);
      board.traverse((o) => {
        const m = o as Mesh;
        if (m.isMesh) this.meshes.push(m);
      });
      this.materials.push(boardMats.top, boardMats.base, boardMats.side, boardMats.binding);
      for (const t of [boardMats.top.map, boardMats.base.map]) if (t) this.textures.push(t);
      this.root.add(board);
      this.board = board;
      this.boardAnimator = new RiderAnimator(rig, build.soles);
      this.animator = this.boardAnimator;
    }
  }

  private track(mesh: Mesh, material: Material | Material[]): void {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    // Bones move far from the bind pose (wipeouts, grabs): skip culling on stale bounds.
    mesh.frustumCulled = false;
    this.meshes.push(mesh);
    for (const m of Array.isArray(material) ? material : [material]) this.materials.push(m);
  }

  private addSkinned(geo: BufferGeometry, material: Material | Material[], skeleton: SkinnedMeshType['skeleton'], body: SkinnedMeshType): void {
    const mesh = new SkinnedMesh(geo, material);
    body.parent?.add(mesh);
    mesh.bind(skeleton, body.bindMatrix);
    this.track(mesh, material);
  }

  /** Where the board or each ski meets the snow, relative to the rider position (valid after update). */
  get contacts(): readonly GearContact[] {
    return this.animator.contacts;
  }

  update(s: RiderState, smoothedNormal: Vector3, dt: number, ground: GroundSampler, timeToLand: number): void {
    this.root.position.set(s.pos.x, s.pos.y, s.pos.z);
    this.animator.update(s, smoothedNormal, dt, ground, timeToLand);
    if (this.board && this.boardAnimator) {
      this.board.position.copy(this.boardAnimator.boardPos);
      this.board.quaternion.copy(this.boardAnimator.boardQ);
    }
  }

  reset(): void {
    this.animator.reset();
  }

  dispose(): void {
    this.root.removeFromParent();
    for (const m of this.meshes) m.geometry.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
  }
}
