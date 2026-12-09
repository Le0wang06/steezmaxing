// The rider on screen: the modelled outfit, face and gear (public/models/gear.glb)
// skinned to the skeleton that comes with them, on the board or on skis with
// poles, posed every frame by that discipline's procedural animator, with the
// jacket's hem and hood swinging on springs.
//
// Draw calls: face 1, clothes 1, gear 1 (helmet, goggles, gloves, boots and
// highbacks; for the skier the ski boots, skis, bindings and poles instead of
// boots and highbacks), lens 1; then for the snowboarder the board's topsheet
// 1, base 1, and its edges, sidewalls and bindings 1.

import { Bone, Group, Matrix4, Mesh, Quaternion, Skeleton, SkinnedMesh, Vector3, type BufferGeometry, type Material, type Texture, type WebGLRenderer } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RiderAnimator } from './animator.ts';
import type { GearAnimator, GearContact, GroundSampler } from './animatorCore.ts';
import { ClothSwing, hemTent } from './clothSwing.ts';
import { Rig } from './rig.ts';
import { SkiAnimator } from './skiAnimator.ts';
import type { Discipline } from '../core/discipline.ts';
import type { RiderState } from '../physics/physics.ts';
import { createBoardMaterials } from './board.ts';
import type { BoneSpec, GearAsset, GearGroup } from './gearAsset.ts';
import { createGearAtlas, createGearMaterial } from './gearLook.ts';
import type { RiderAsset } from './riderAsset.ts';
import { createFabricMaterial, createLensMaterial, createRiderEnvironment, createSkinMaterial, type FabricMaterial } from './riderLook.ts';

/** Clothes merged into one draw: the same for both disciplines. */
const CLOTHES = ['pants', 'jacket', 'gaiter'] as const;

/** Modelled pieces skinned to the skeleton, by discipline. */
const GEAR: Readonly<Record<Discipline, readonly string[]>> = {
  snowboard: ['helmet', 'goggles', 'glove_l', 'glove_r', 'boot_l', 'boot_r', 'highback_lead', 'highback_rear'],
  ski: ['helmet', 'goggles', 'glove_l', 'glove_r', 'skiboot_l', 'skiboot_r', 'ski_l', 'ski_r', 'pole_l', 'pole_r'],
};

/** Board-frame pieces drawn with the gear material: the board's edges and sidewalls, and both bindings. */
const BOARD_GEAR = ['board', 'binding_lead', 'binding_rear'] as const;

/** Bones the jacket's hem and hood hang from (their swing is in these bones' bind frames). */
const HEM_BONE = 'pelvis';
const HOOD_BONE = 'spine_03';
const THIGHS = ['thigh_l', 'thigh_r'] as const;

/** Merges modelled pieces of one draw group into a new geometry (the asset's own stay untouched). */
function mergePieces(gear: GearAsset, pieces: readonly string[], group: GearGroup): BufferGeometry {
  const merged = mergeGeometries(pieces.map((p) => gear.geometry(p, group)));
  if (!merged) throw new Error(`Could not merge ${pieces.join(', ')}`);
  return merged;
}

/** A fresh skeleton in its bind pose under an armature group, bones in the spec's order. */
export function buildArmature(spec: readonly BoneSpec[]): { armature: Group; bones: Bone[] } {
  const armature = new Group();
  armature.name = 'armature';
  const bones = spec.map((b) => {
    const bone = new Bone();
    bone.name = b.name;
    bone.position.fromArray(b.t);
    bone.quaternion.fromArray(b.q);
    return bone;
  });
  spec.forEach((b, i) => (b.parent >= 0 ? (bones[b.parent] as Bone) : armature).add(bones[i] as Bone));
  armature.updateMatrixWorld(true);
  return { armature, bones };
}

export class RiderModel {
  readonly root = new Group();
  readonly discipline: Discipline;
  readonly animator: GearAnimator;
  /** The board group (snowboard only; the skis ride on the skeleton). */
  readonly board: Group | null = null;
  private readonly boardAnimator: RiderAnimator | null = null;
  private readonly armature: Group;
  private readonly skeleton: Skeleton;
  private readonly rig: Rig;
  private readonly fabric: FabricMaterial;
  private readonly swing = new ClothSwing();
  private readonly hemBone: number;
  private readonly hoodBone: number;
  private readonly thighBones: readonly [number, number];
  private readonly meshes: Mesh[] = [];
  private readonly materials: Material[] = [];
  private readonly textures: Texture[] = [];
  private readonly anchorHem = new Vector3();
  private readonly anchorHood = new Vector3();
  private readonly frameHem = new Quaternion();
  private readonly frameHood = new Quaternion();
  private readonly frameThigh = new Quaternion();

  constructor(asset: RiderAsset, renderer: WebGLRenderer, sunDir: Vector3, discipline: Discipline = 'snowboard') {
    this.root.name = 'rider';
    this.discipline = discipline;
    const { armature, bones } = buildArmature(asset.gear.skeleton);
    this.armature = armature;
    // Bind pose: the armature is at the origin, so each bone's inverse is its own bind transform.
    this.skeleton = new Skeleton(bones);

    const env = createRiderEnvironment(renderer, sunDir);
    this.textures.push(env);

    this.addSkinned(asset.gear.geometry('face', 'skin').clone(), createSkinMaterial(asset.skinMap));
    this.fabric = createFabricMaterial(env, asset.fabricHeight);
    this.addSkinned(mergePieces(asset.gear, CLOTHES, 'fabric'), this.fabric.material);

    // The modelled gear: everything skinned in one draw, the lens in its own.
    const atlas = createGearAtlas();
    this.textures.push(atlas);
    const gearMat = createGearMaterial(env, atlas);
    this.addSkinned(mergePieces(asset.gear, GEAR[discipline], 'gear'), gearMat);
    this.addSkinned(asset.gear.geometry('lens', 'lens').clone(), createLensMaterial(env));

    this.root.add(this.armature);
    this.rig = new Rig(bones);
    this.hemBone = this.rig.index(HEM_BONE);
    this.hoodBone = this.rig.index(HOOD_BONE);
    this.thighBones = [this.rig.index(THIGHS[0]), this.rig.index(THIGHS[1])];
    const soles = asset.gear.soles[discipline];
    const lead = { soleBind: soles.lead.clone() };
    const rear = { soleBind: soles.rear.clone() };

    if (discipline === 'ski') {
      this.animator = new SkiAnimator(this.rig, { left: lead, right: rear });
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
      this.boardAnimator = new RiderAnimator(this.rig, { lead, rear });
      this.animator = this.boardAnimator;
    }
  }

  private track(mesh: Mesh, material: Material): void {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    // Bones move far from the bind pose (wipeouts, grabs): skip culling on stale bounds.
    mesh.frustumCulled = false;
    this.meshes.push(mesh);
    this.materials.push(material);
  }

  private addSkinned(geo: BufferGeometry, material: Material): void {
    const mesh = new SkinnedMesh(geo, material);
    this.armature.add(mesh);
    // Bound at the origin with the skeleton in its bind pose: geometry is in bind space.
    mesh.bind(this.skeleton, new Matrix4());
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
    this.updateSwing(dt);
  }

  /** The jacket's hem and hood: springs off the pelvis and the chest, in their bind frames. */
  private updateSwing(dt: number): void {
    const rig = this.rig;
    const hem = this.hemBone;
    const hood = this.hoodBone;
    // The rider group only moves, never turns: model space is world space shifted by its position.
    this.anchorHem.copy(rig.modelP[hem] as Vector3).add(this.root.position);
    this.anchorHood.copy(rig.modelP[hood] as Vector3).add(this.root.position);
    rig.deltaOf(hem, this.frameHem);
    rig.deltaOf(hood, this.frameHood);
    this.swing.update(this.anchorHem, this.frameHem, this.anchorHood, this.frameHood, dt);
    this.fabric.swing.uHem.value.copy(this.swing.hem);
    this.fabric.swing.uHood.value.copy(this.swing.hood);
    this.fabric.swing.uFlare.value = this.swing.flare;
    // The tent is kinematic: it follows the pose even when time stands still (dt = 0).
    hemTent(this.frameHem, rig.deltaOf(this.thighBones[0], this.frameThigh), this.fabric.swing.uTentL.value);
    hemTent(this.frameHem, rig.deltaOf(this.thighBones[1], this.frameThigh), this.fabric.swing.uTentR.value);
  }

  reset(): void {
    this.animator.reset();
    this.swing.reset();
  }

  dispose(): void {
    this.root.removeFromParent();
    for (const m of this.meshes) m.geometry.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
    this.skeleton.dispose();
  }
}
