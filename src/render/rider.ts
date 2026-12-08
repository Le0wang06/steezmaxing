// The rider on screen: the CC0 base body dressed in skinned garments and the
// gear modelled in Blender (public/models/gear.glb), on the board or on skis
// with poles, posed every frame by that discipline's procedural animator.
//
// Draw calls: skin (face) 1, clothes 1, gear 1 (helmet, goggles, gloves and
// boots; for the skier also the skis, bindings and poles), lens 1; then for
// the snowboarder the board's topsheet 1, base 1, and its edges, sidewalls
// and bindings 1.

import { BufferAttribute, BufferGeometry, Group, Mesh, Uint16BufferAttribute, Vector3, type Bone, type Material, type Object3D, type SkinnedMesh as SkinnedMeshType, type Texture, type WebGLRenderer } from 'three';
import { SkinnedMesh } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { RiderAnimator } from '../character/animator.ts';
import type { GearAnimator, GearContact, GroundSampler } from '../character/animatorCore.ts';
import type { GarmentGeometry } from '../character/outfit.ts';
import { Rig } from '../character/rig.ts';
import { SkiAnimator } from '../character/skiAnimator.ts';
import type { Discipline } from '../game/discipline.ts';
import type { RiderState } from '../game/physics.ts';
import { createBoardMaterials } from './board.ts';
import type { GearAsset, GearGroup } from './gearAsset.ts';
import { createGearAtlas, createGearMaterial } from './gearLook.ts';
import type { RiderAsset } from './riderAsset.ts';
import { createFabricMaterial, createLensMaterial, createRiderEnvironment, createSkinMaterial, KIND } from './riderLook.ts';

/** Clothes merged into one draw: the same for both disciplines (the boots and gloves are modelled gear). */
const SOFT: readonly (keyof typeof KIND)[] = ['pants', 'jacket', 'gaiter'];

/** Modelled pieces skinned to the skeleton, by discipline. */
const GEAR: Readonly<Record<Discipline, readonly string[]>> = {
  snowboard: ['helmet', 'goggles', 'glove_l', 'glove_r', 'boot_l', 'boot_r'],
  ski: ['helmet', 'goggles', 'glove_l', 'glove_r', 'skiboot_l', 'skiboot_r', 'ski_l', 'ski_r', 'pole_l', 'pole_r'],
};

/** Board-frame pieces drawn with the gear material: the board's edges and sidewalls, and both bindings. */
const BOARD_GEAR = ['board', 'binding_lead', 'binding_rear'] as const;

function garment(build: readonly GarmentGeometry[], name: string): GarmentGeometry {
  const g = build.find((x) => x.name === name);
  if (!g) throw new Error(`Outfit has no ${name}`);
  return g;
}

/** Concatenates garments into one geometry with skinning, AO and the garment kind per vertex. */
function mergeGarments(parts: readonly GarmentGeometry[], kinds: readonly number[]): BufferGeometry {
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
  const idx = new Uint32Array(indices);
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
  geo.setIndex(new BufferAttribute(idx, 1));
  return geo;
}

/** Merges modelled pieces of one draw group into a new geometry (the asset's own stay untouched). */
function mergePieces(gear: GearAsset, pieces: readonly string[], group: GearGroup): BufferGeometry {
  const merged = mergeGeometries(pieces.map((p) => gear.geometry(p, group)));
  if (!merged) throw new Error(`Could not merge ${pieces.join(', ')}`);
  return merged;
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

    // Clothes in one draw call.
    const soft = mergeGarments(
      SOFT.map((n) => garment(build.garments, n)),
      SOFT.map((n) => KIND[n]),
    );
    this.addSkinned(soft, createFabricMaterial(env), skeleton, bodyMesh);

    // The modelled gear: everything skinned in one draw, the lens in its own.
    const atlas = createGearAtlas();
    this.textures.push(atlas);
    const gearMat = createGearMaterial(env, atlas);
    this.addSkinned(mergePieces(asset.gear, GEAR[discipline], 'gear'), gearMat, skeleton, bodyMesh);
    this.addSkinned(asset.gear.geometry('lens', 'lens').clone(), createLensMaterial(env), skeleton, bodyMesh);

    this.root.add(this.armature);
    const rig = new Rig(bones);

    if (discipline === 'ski') {
      this.animator = new SkiAnimator(rig, { left: build.soles.lead, right: build.soles.rear });
    } else {
      const mats = createBoardMaterials(env);
      for (const t of [mats.top.map, mats.base.map]) if (t) this.textures.push(t);
      const board = new Group();
      board.name = 'board';
      const parts: Array<[BufferGeometry, Material]> = [
        [asset.gear.geometry('board', 'boardTop').clone(), mats.top],
        [asset.gear.geometry('board', 'boardBase').clone(), mats.base],
        [mergePieces(asset.gear, BOARD_GEAR, 'gear'), gearMat],
      ];
      for (const [geo, mat] of parts) {
        const mesh = new Mesh(geo, mat);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        board.add(mesh);
        this.meshes.push(mesh);
        if (mat !== gearMat) this.materials.push(mat);
      }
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
