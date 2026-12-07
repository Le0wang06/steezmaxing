// A thin forward-kinematics layer over a three.js skeleton. The animator says
// where some bones point in model space (the armature's space); every other
// bone keeps its bind-pose rotation relative to its parent. One FK pass gives
// every joint's model position and rotation, and write() turns that into the
// local transforms three.js skins with.

import { Quaternion, Vector3, type Bone } from 'three';

export class Rig {
  readonly bones: readonly Bone[];
  readonly parent: Int16Array;
  readonly bindLocalQ: Quaternion[];
  readonly bindLocalP: Vector3[];
  /** Bind pose in model space. */
  readonly bindQ: Quaternion[];
  readonly bindP: Vector3[];
  /** This frame's model-space pose (valid after fk()). */
  readonly modelQ: Quaternion[];
  readonly modelP: Vector3[];
  /** Explicit model-space rotations, if set this frame. */
  private readonly drive: Array<Quaternion | null>;
  private readonly driveStore: Quaternion[];
  /** Extra local rotation after the bind local rotation (finger curl). */
  readonly extraLocal: Quaternion[];
  private readonly posOverride: Array<Vector3 | null>;
  private readonly posStore: Vector3[];
  private readonly byName = new Map<string, number>();

  constructor(bones: readonly Bone[]) {
    this.bones = bones;
    const n = bones.length;
    this.parent = new Int16Array(n).fill(-1);
    bones.forEach((b, i) => this.byName.set(b.name, i));
    bones.forEach((b, i) => {
      const p = b.parent && (b.parent as Bone).isBone ? bones.indexOf(b.parent as Bone) : -1;
      if (p >= i) throw new Error(`Bone ${b.name} comes before its parent`);
      this.parent[i] = p;
    });
    this.bindLocalQ = bones.map((b) => b.quaternion.clone());
    this.bindLocalP = bones.map((b) => b.position.clone());
    this.bindQ = bones.map(() => new Quaternion());
    this.bindP = bones.map(() => new Vector3());
    this.modelQ = bones.map(() => new Quaternion());
    this.modelP = bones.map(() => new Vector3());
    this.drive = bones.map(() => null);
    this.driveStore = bones.map(() => new Quaternion());
    this.extraLocal = bones.map(() => new Quaternion());
    this.posOverride = bones.map(() => null);
    this.posStore = bones.map(() => new Vector3());
    this.fk();
    for (let i = 0; i < n; i++) {
      this.bindQ[i]?.copy(this.modelQ[i] as Quaternion);
      this.bindP[i]?.copy(this.modelP[i] as Vector3);
    }
  }

  index(name: string): number {
    const i = this.byName.get(name);
    if (i === undefined) throw new Error(`Rig has no bone ${name}`);
    return i;
  }

  /** Forgets this frame's driven rotations and positions (back to bind-relative). */
  clear(): void {
    this.drive.fill(null);
    this.posOverride.fill(null);
    for (const q of this.extraLocal) q.identity();
  }

  /** Drives bone i to model-space rotation `delta x bind rotation`. */
  setDelta(i: number, delta: Quaternion): void {
    const q = this.driveStore[i] as Quaternion;
    q.multiplyQuaternions(delta, this.bindQ[i] as Quaternion);
    this.drive[i] = q;
  }

  /** Drives bone i to an absolute model-space rotation. */
  setModelRotation(i: number, q: Quaternion): void {
    this.drive[i] = (this.driveStore[i] as Quaternion).copy(q);
  }

  setModelPosition(i: number, p: Vector3): void {
    this.posOverride[i] = (this.posStore[i] as Vector3).copy(p);
  }

  /** Model-space rotation of bone i relative to its bind rotation (valid after fk()). */
  deltaOf(i: number, out: Quaternion): Quaternion {
    return out.copy(this.modelQ[i] as Quaternion).multiply(tmpQ.copy(this.bindQ[i] as Quaternion).invert());
  }

  fk(): void {
    for (let i = 0; i < this.bones.length; i++) {
      const p = this.parent[i] ?? -1;
      const q = this.modelQ[i] as Quaternion;
      const pos = this.modelP[i] as Vector3;
      const parentQ = p >= 0 ? (this.modelQ[p] as Quaternion) : IDENTITY;
      const parentP = p >= 0 ? (this.modelP[p] as Vector3) : ORIGIN;
      const driven = this.drive[i];
      if (driven) q.copy(driven);
      else q.copy(parentQ).multiply(this.bindLocalQ[i] as Quaternion).multiply(this.extraLocal[i] as Quaternion);
      const override = this.posOverride[i];
      if (override) pos.copy(override);
      else pos.copy(this.bindLocalP[i] as Vector3).applyQuaternion(parentQ).add(parentP);
    }
  }

  /** Writes the FK result into the bones' local transforms. */
  write(): void {
    for (let i = 0; i < this.bones.length; i++) {
      const bone = this.bones[i] as Bone;
      const p = this.parent[i] ?? -1;
      const parentInv = tmpQ.copy(p >= 0 ? (this.modelQ[p] as Quaternion) : IDENTITY).invert();
      bone.quaternion.copy(parentInv).multiply(this.modelQ[i] as Quaternion);
      if (this.posOverride[i]) {
        const parentP = p >= 0 ? (this.modelP[p] as Vector3) : ORIGIN;
        bone.position.copy(this.modelP[i] as Vector3).sub(parentP).applyQuaternion(parentInv);
      } else {
        bone.position.copy(this.bindLocalP[i] as Vector3);
      }
    }
  }
}

const IDENTITY = new Quaternion();
const ORIGIN = new Vector3();
const tmpQ = new Quaternion();
