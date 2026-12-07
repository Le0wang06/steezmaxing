// The skinned base body as plain typed arrays, so the clothing builder and the
// tests can work on it without WebGL. Bind-pose coordinates: metres, y up, the
// character faces +z and its left hand points to +x (a T-pose).

export interface BodyData {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  /** Four joint indices per vertex. */
  readonly skinIndex: ArrayLike<number>;
  /** Four weights per vertex (sum 1). */
  readonly skinWeight: ArrayLike<number>;
  readonly index: ArrayLike<number>;
  /** Joint names by joint index. */
  readonly boneNames: readonly string[];
}

/** Body regions used to decide which garment covers a vertex. */
export type BodyRegion = 'head' | 'neck' | 'torso' | 'pelvis' | 'upperArm' | 'foreArm' | 'hand' | 'thigh' | 'calf' | 'foot';

export const REGIONS: readonly BodyRegion[] = ['head', 'neck', 'torso', 'pelvis', 'upperArm', 'foreArm', 'hand', 'thigh', 'calf', 'foot'];

export function regionOfBone(name: string): BodyRegion {
  if (name === 'Head') return 'head';
  if (name.startsWith('neck')) return 'neck';
  if (name.startsWith('spine') || name.startsWith('clavicle')) return 'torso';
  if (name === 'pelvis' || name === 'root') return 'pelvis';
  if (name.startsWith('upperarm')) return 'upperArm';
  if (name.startsWith('lowerarm')) return 'foreArm';
  if (/^(hand|index|middle|ring|pinky|thumb)_/.test(name)) return 'hand';
  if (name.startsWith('thigh')) return 'thigh';
  if (name.startsWith('calf')) return 'calf';
  if (name.startsWith('foot') || name.startsWith('ball')) return 'foot';
  throw new Error(`Unknown bone ${name}`);
}

/** Per-vertex weight in each region (rows of REGIONS.length). */
export function regionWeights(body: BodyData): Float32Array {
  const regionIdx = body.boneNames.map((n) => REGIONS.indexOf(regionOfBone(n)));
  const count = body.positions.length / 3;
  const out = new Float32Array(count * REGIONS.length);
  for (let v = 0; v < count; v++) {
    for (let k = 0; k < 4; k++) {
      const w = body.skinWeight[v * 4 + k] ?? 0;
      if (w <= 0) continue;
      const r = regionIdx[body.skinIndex[v * 4 + k] ?? 0];
      if (r === undefined || r < 0) throw new Error(`Vertex ${v} uses an unknown joint`);
      out[v * REGIONS.length + r] = (out[v * REGIONS.length + r] ?? 0) + w;
    }
  }
  return out;
}
