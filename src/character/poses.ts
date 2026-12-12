// The rider's pose library: one record per pose, blended linearly by weight.
// A pose says where the hips go, how the spine and head turn, where the hands
// reach and how the board is tweaked. The feet are not in it: they stay locked
// to the bindings through leg IK, whatever the blend.
//
// Frames (all metres and radians):
// - body frame: origin at the board centre, x towards the nose, y up (tilted
//   by the rider's lean), z towards the toe edge, which the rider faces.
// - chest frame: the body frame turned with the chest; hand targets are offsets
//   from each shoulder in it.
// - board frame: x along the board, y out of the topsheet, z to the toe edge.
// Rotations: pitch is about x (+ bends towards the toes), yaw about y
// (+ opens the chest towards the nose), roll about z (+ tips the head towards
// the nose). Board tweak roll + puts the toe edge down (heel edge up).
//
// docs/MOVEMENT.md describes every pose and when it is used.

export type V3 = readonly [number, number, number];
export type V2 = readonly [number, number];

export interface Pose {
  /** Pelvis joint position in the body frame. */
  readonly hip: V3;
  /** Pelvis rotation [pitch, yaw, roll]. */
  readonly hipRot: V3;
  /** Spine rotation over the pelvis [pitch, yaw, roll], spread over three vertebrae. */
  readonly chest: V3;
  /** Neck and head [pitch, yaw] on top of the look-at. */
  readonly head: readonly [number, number];
  /** Hand targets from each shoulder, chest frame. Lead is the left hand (towards the nose). */
  readonly lead: V3;
  readonly rear: V3;
  /** 0..1, how much each hand goes to its grab on the board instead. */
  readonly leadGrab: number;
  readonly rearGrab: number;
  /** Where each fist closes on the board: [x along the board (m), edge (+1 toe, -1 heel)]. */
  readonly leadGrabAt: V2;
  readonly rearGrabAt: V2;
  /** Elbow pole direction, chest frame (x is mirrored for the rear arm). */
  readonly elbow: V3;
  /** 0 = relaxed open hand, 1 = fist. */
  readonly fist: number;
  /** Board tweak [roll, pitch, yaw] against the physics board. */
  readonly board: V3;
  /** Knee pole: + drives the knees towards the toe edge more. */
  readonly knees: number;
}

export const POSE_NAMES = [
  'ride',
  'heelside',
  'toeside',
  'tuck',
  'brake',
  'charge',
  'pop',
  'air',
  'indy',
  'melon',
  'method',
  'mute',
  'stalefish',
  'tailGrab',
  'noseGrab',
  'flipTuck',
  'layout',
  'landing',
  'stomp',
  'wipeout',
  'getup',
] as const;

export type PoseName = (typeof POSE_NAMES)[number];

const ELBOW: V3 = [0.25, -0.45, -1];

export const POSES: Readonly<Record<PoseName, Pose>> = {
  // Relaxed athletic stance: knees soft, chest open a little to the nose, arms low and loose. Hand
  // targets sit well inside the arm's 0.49 m reach, so the elbows stay bent like a rider's, never
  // locked straight like a mannequin's (the same for the edges, the brake and the landing).
  ride: {
    // A relaxed athletic stance: knees soft, the chest opened a little more to the nose, the hands
    // carried out wide of the hips, over the edges, rather than hanging by the thighs.
    hip: [0.0, 0.78, 0.03],
    hipRot: [0.22, 0.28, 0],
    chest: [0.12, 0.22, 0],
    head: [0.05, 0],
    lead: [0.33, -0.22, 0.23],
    rear: [-0.35, -0.27, 0.07],
    leadGrab: 0,
    rearGrab: 0,
    leadGrabAt: [0, 0],
    rearGrabAt: [0, 0],
    elbow: ELBOW,
    fist: 0.35,
    board: [0, 0, 0],
    knees: 0.35,
  },
  // Heel edge: hips stacked over the heel edge, chest up and open, hands out in front for balance.
  heelside: {
    hip: [0.0, 0.82, -0.18],
    hipRot: [0.2, 0.3, 0],
    chest: [0.04, 0.22, 0],
    head: [0.05, 0.05],
    lead: [0.27, -0.19, 0.33],
    rear: [-0.32, -0.32, 0.07],
    leadGrab: 0,
    rearGrab: 0,
    leadGrabAt: [0, 0],
    rearGrabAt: [0, 0],
    elbow: [0.25, -0.5, -0.6],
    fist: 0.4,
    board: [0, 0, 0],
    knees: 0.25,
  },
  // Toe edge: tall through the hips, knees soft over the toes (never down on the board), chest upright, leading hand low.
  toeside: {
    hip: [0.0, 0.86, 0.015],
    hipRot: [0.06, 0.26, 0],
    chest: [0.0, 0.2, 0],
    head: [0.08, 0.05],
    lead: [0.18, -0.34, 0.29],
    rear: [-0.37, -0.21, -0.13],
    leadGrab: 0,
    rearGrab: 0,
    leadGrabAt: [0, 0],
    rearGrabAt: [0, 0],
    elbow: ELBOW,
    fist: 0.3,
    board: [0, 0, 0],
    knees: 0.22,
  },
  // Speed tuck: deep knees, chest flat, hands tucked in front of the knees.
  tuck: {
    hip: [0.0, 0.62, -0.02],
    hipRot: [0.75, 0.12, 0],
    chest: [0.45, 0.1, 0],
    head: [-0.75, 0.1],
    lead: [0.18, -0.34, 0.3],
    rear: [-0.1, -0.36, 0.3],
    leadGrab: 0,
    rearGrab: 0,
    leadGrabAt: [0, 0],
    rearGrabAt: [0, 0],
    elbow: [0.4, -0.8, -0.4],
    fist: 0.8,
    board: [0, 0, 0],
    knees: 0.4,
  },
  // Heelside hockey stop: weight back and low, arms out front for balance.
  brake: {
    hip: [0.0, 0.7, -0.16],
    hipRot: [0.4, 0.2, 0],
    chest: [0.3, 0.18, 0],
    head: [-0.1, 0.25],
    lead: [0.3, -0.2, 0.32],
    rear: [-0.26, -0.22, 0.3],
    leadGrab: 0,
    rearGrab: 0,
    leadGrabAt: [0, 0],
    rearGrabAt: [0, 0],
    elbow: [0.3, -0.5, -0.6],
    fist: 0.3,
    board: [0, 0, 0],
    knees: 0.2,
  },
  // Ollie charge: compressed, chest over the knees, arms swung back.
  charge: {
    hip: [0.0, 0.6, 0.0],
    hipRot: [0.55, 0.22, 0],
    chest: [0.3, 0.14, 0],
    head: [-0.35, 0],
    lead: [0.12, -0.42, -0.12],
    rear: [-0.1, -0.42, -0.16],
    leadGrab: 0,
    rearGrab: 0,
    leadGrabAt: [0, 0],
    rearGrabAt: [0, 0],
    elbow: [0.2, -0.3, -1],
    fist: 0.6,
    board: [0, 0, 0],
    knees: 0.35,
  },
  // Pop: legs extend, arms swing up and forward.
  pop: {
    hip: [0.0, 0.96, 0.03],
    hipRot: [0.06, 0.26, 0],
    chest: [-0.08, 0.15, 0],
    head: [0.05, 0],
    lead: [0.3, -0.12, 0.28],
    rear: [-0.35, -0.08, 0.18],
    leadGrab: 0,
    rearGrab: 0,
    leadGrabAt: [0, 0],
    rearGrabAt: [0, 0],
    elbow: [0.3, -0.6, -0.8],
    fist: 0.4,
    board: [0, 0, 0],
    knees: 0.3,
  },
  // In the air: knees pulled up, arms out wide.
  air: {
    hip: [0.0, 0.7, 0.02],
    hipRot: [0.35, 0.24, 0],
    chest: [0.15, 0.12, 0],
    head: [-0.1, 0],
    lead: [0.42, -0.18, 0.12],
    rear: [-0.42, -0.2, 0.06],
    leadGrab: 0,
    rearGrab: 0,
    leadGrabAt: [0, 0],
    rearGrabAt: [0, 0],
    elbow: [0.3, -0.7, -0.6],
    fist: 0.35,
    board: [0, 0, 0],
    knees: 0.35,
  },
  // Indy: knees pulled up to the chest with the hips behind the board, back fairly upright, head
  // up spotting the landing; the rear hand reaches down to the toe edge between the feet, lead arm
  // out for style.
  indy: {
    hip: [0.0, 0.36, -0.14],
    hipRot: [0.4, 0.2, 0],
    chest: [0.25, 0.05, -0.05],
    head: [-0.3, 0.1],
    lead: [0.31, 0.22, -0.23],
    rear: [-0.1, -0.5, 0.2],
    leadGrab: 0,
    rearGrab: 1,
    leadGrabAt: [0, 0],
    rearGrabAt: [-0.04, 1],
    elbow: [0.3, -0.6, -0.7],
    fist: 1,
    board: [-0.12, 0, 0],
    knees: 0.5,
  },
  // Melon: lead hand behind the lead leg onto the heel edge, rear arm up.
  melon: {
    hip: [0.0, 0.42, -0.02],
    hipRot: [0.7, 0.36, 0],
    chest: [0.45, 0.2, 0.08],
    head: [-0.2, 0.0],
    lead: [0.1, -0.5, -0.1],
    rear: [-0.38, 0.08, 0.1],
    leadGrab: 1,
    rearGrab: 0,
    leadGrabAt: [0.05, -1],
    rearGrabAt: [0, 0],
    elbow: [0.4, -0.6, -0.6],
    fist: 1,
    board: [0.22, -0.12, -0.26],
    knees: 0.3,
  },
  // Method: knees folded deep, lead hand on the heel edge, the board pulled up behind and turned
  // base-out, back arched, rear arm high.
  method: {
    hip: [0.0, 0.36, 0.16],
    hipRot: [-0.12, 0.45, 0],
    chest: [-0.34, 0.32, 0.12],
    head: [-0.1, 0.45],
    lead: [0.1, -0.5, -0.2],
    rear: [-0.32, 0.4, -0.06],
    leadGrab: 1,
    rearGrab: 0,
    leadGrabAt: [0.04, -1],
    rearGrabAt: [0, 0],
    elbow: [0.4, -0.3, -0.8],
    fist: 1,
    board: [1.3, 0.22, 0.12],
    knees: 0.6,
  },
  // Mute: the lead hand crosses in front of the knees to the toe edge just inside the lead foot,
  // knees up, the chest turned a little to the tail, the rear arm out and back for style.
  mute: {
    hip: [0.0, 0.38, -0.12],
    hipRot: [0.45, 0.12, 0],
    chest: [0.32, -0.08, 0.06],
    head: [-0.15, 0.2],
    lead: [0.14, -0.5, 0.26],
    rear: [-0.44, 0.06, 0.06],
    leadGrab: 1,
    rearGrab: 0,
    leadGrabAt: [0.13, 1],
    rearGrabAt: [0, 0],
    elbow: [0.3, -0.6, -0.7],
    fist: 1,
    board: [-0.14, 0, 0],
    knees: 0.5,
  },
  // Stalefish: the rear hand goes round behind the rear leg to the heel edge between the feet, the
  // chest opened to the nose, the lead arm out front, the board tweaked heel edge up a little.
  stalefish: {
    hip: [0.0, 0.4, 0.0],
    hipRot: [0.55, 0.32, 0],
    chest: [0.36, 0.32, -0.08],
    head: [-0.2, -0.12],
    lead: [0.44, 0.06, 0.14],
    rear: [-0.1, -0.5, -0.12],
    leadGrab: 0,
    rearGrab: 1,
    leadGrabAt: [0, 0],
    rearGrabAt: [-0.12, -1],
    elbow: [0.4, -0.6, -0.6],
    fist: 1,
    board: [0.2, 0, 0],
    knees: 0.4,
  },
  // Tail grab: the rear hand on the tail, the tail pulled up so the nose points at the sky, the
  // lead arm up and out to balance.
  tailGrab: {
    hip: [-0.06, 0.42, -0.06],
    hipRot: [0.5, 0.2, 0],
    chest: [0.36, 0.05, -0.22],
    head: [-0.15, 0.12],
    lead: [0.46, 0.08, 0.14],
    rear: [-0.3, -0.5, 0.1],
    leadGrab: 0,
    rearGrab: 1,
    leadGrabAt: [0, 0],
    rearGrabAt: [-0.56, 1],
    elbow: [0.35, -0.6, -0.7],
    fist: 1,
    board: [0, -0.34, 0],
    knees: 0.45,
  },
  // Nose grab: the lead hand on the nose, the nose pulled up, the rear arm out behind.
  noseGrab: {
    hip: [0.06, 0.42, -0.06],
    hipRot: [0.5, 0.2, 0],
    chest: [0.4, 0.15, 0.22],
    head: [-0.15, -0.05],
    lead: [0.3, -0.5, 0.1],
    rear: [-0.46, 0.06, 0.12],
    leadGrab: 1,
    rearGrab: 0,
    leadGrabAt: [0.56, 1],
    rearGrabAt: [0, 0],
    elbow: [0.35, -0.6, -0.7],
    fist: 1,
    board: [0, 0.34, 0],
    knees: 0.45,
  },
  // Flip tuck: as tight as a body folds. Knees pulled to the chest with the board right under the
  // hips, chest down over the knees, head up; the rear hand reaches the toe edge between the feet
  // (the board comes up to meet it), the lead arm wraps round in front of the knees.
  flipTuck: {
    hip: [0.0, 0.34, -0.08],
    hipRot: [0.55, 0.18, 0],
    chest: [0.55, 0.06, 0],
    head: [-0.55, 0.05],
    lead: [0.16, -0.36, 0.34],
    rear: [-0.08, -0.5, 0.26],
    leadGrab: 0,
    rearGrab: 1,
    leadGrabAt: [0, 0],
    rearGrabAt: [-0.06, 1],
    elbow: [0.35, -0.7, -0.5],
    fist: 1,
    board: [-0.08, 0, 0],
    knees: 0.5,
  },
  // Layout: opened right out through a flip. Legs long under the hips, chest proud and arched a
  // little, arms spread wide at shoulder height, hands open.
  layout: {
    hip: [0.0, 0.9, 0.02],
    hipRot: [0.04, 0.2, 0],
    chest: [-0.22, 0.1, 0],
    head: [0.05, 0],
    lead: [0.44, 0.1, 0.08],
    rear: [-0.44, 0.08, 0.04],
    leadGrab: 0,
    rearGrab: 0,
    leadGrabAt: [0, 0],
    rearGrabAt: [0, 0],
    elbow: [0.2, -0.5, -0.8],
    fist: 0.25,
    board: [0, 0, 0],
    knees: 0.22,
  },
  // Landing: absorb deep, chest over the knees, arms forward and out.
  landing: {
    hip: [0.0, 0.6, 0.02],
    hipRot: [0.5, 0.22, 0],
    chest: [0.25, 0.15, 0],
    head: [-0.2, 0],
    lead: [0.32, -0.26, 0.24],
    rear: [-0.28, -0.27, 0.18],
    leadGrab: 0,
    rearGrab: 0,
    leadGrabAt: [0, 0],
    rearGrabAt: [0, 0],
    elbow: [0.3, -0.6, -0.7],
    fist: 0.5,
    board: [0, 0, 0],
    knees: 0.35,
  },
  // Stomp: the landing after a flip. Folded deep to soak it up, chest over the knees, head up and
  // looking down the hill, both arms forward and low to hold the board on the snow.
  stomp: {
    hip: [0.0, 0.5, 0.02],
    hipRot: [0.62, 0.22, 0],
    chest: [0.36, 0.14, 0],
    head: [-0.5, 0],
    lead: [0.34, -0.3, 0.3],
    rear: [-0.28, -0.32, 0.26],
    leadGrab: 0,
    rearGrab: 0,
    leadGrabAt: [0, 0],
    rearGrabAt: [0, 0],
    elbow: [0.3, -0.6, -0.7],
    fist: 0.6,
    board: [0, 0, 0],
    knees: 0.4,
  },
  // Wipeout: slammed onto the heel side, board on its heel edge, sitting back, hands in the snow.
  wipeout: {
    hip: [0.0, 0.22, -0.52],
    hipRot: [-0.55, 0.15, 0.1],
    chest: [-0.45, 0.1, 0.1],
    head: [0.35, 0.2],
    lead: [0.3, -0.45, -0.25],
    rear: [-0.32, -0.42, -0.25],
    leadGrab: 0,
    rearGrab: 0,
    leadGrabAt: [0, 0],
    rearGrabAt: [0, 0],
    elbow: [0.5, 0.2, 1],
    fist: 0.1,
    board: [-0.9, 0, 0.1],
    knees: 0.8,
  },
  // Get-up: weight forward over the board, lead hand pushing off the snow.
  getup: {
    hip: [0.0, 0.55, -0.12],
    hipRot: [0.85, 0.3, 0],
    chest: [0.45, 0.25, 0],
    head: [-0.3, 0.1],
    lead: [0.3, -0.62, 0.3],
    rear: [-0.2, -0.45, 0.1],
    leadGrab: 0,
    rearGrab: 0,
    leadGrabAt: [0, 0],
    rearGrabAt: [0, 0],
    elbow: [0.3, -0.5, -0.8],
    fist: 0.2,
    board: [0, 0, 0],
    knees: 0.4,
  },
};

export type PoseWeights = Record<PoseName, number>;

export function zeroWeights(): PoseWeights {
  const w = {} as PoseWeights;
  for (const name of POSE_NAMES) w[name] = 0;
  return w;
}

interface MutablePose {
  hip: [number, number, number];
  hipRot: [number, number, number];
  chest: [number, number, number];
  head: [number, number];
  lead: [number, number, number];
  rear: [number, number, number];
  leadGrab: number;
  rearGrab: number;
  leadGrabAt: [number, number];
  rearGrabAt: [number, number];
  elbow: [number, number, number];
  fist: number;
  board: [number, number, number];
  knees: number;
}

export function emptyPose(): MutablePose {
  return {
    hip: [0, 0, 0],
    hipRot: [0, 0, 0],
    chest: [0, 0, 0],
    head: [0, 0],
    lead: [0, 0, 0],
    rear: [0, 0, 0],
    leadGrab: 0,
    rearGrab: 0,
    leadGrabAt: [0, 0],
    rearGrabAt: [0, 0],
    elbow: [0, 0, 0],
    fist: 0,
    board: [0, 0, 0],
    knees: 0,
  };
}

function addScaled(out: number[], v: readonly number[], w: number): void {
  for (let k = 0; k < out.length; k++) out[k] = (out[k] ?? 0) + (v[k] ?? 0) * w;
}

/**
 * Weighted blend of the library. Grab points blend with the grab weight
 * itself, so a pose that does not grab cannot drag a hand to the origin.
 */
export function blendPoses(weights: PoseWeights, out: MutablePose = emptyPose()): MutablePose {
  const fresh = emptyPose();
  Object.assign(out, fresh);
  let leadGrabSum = 0;
  let rearGrabSum = 0;
  for (const name of POSE_NAMES) {
    const w = weights[name];
    if (w <= 0) continue;
    const p = POSES[name];
    addScaled(out.hip, p.hip, w);
    addScaled(out.hipRot, p.hipRot, w);
    addScaled(out.chest, p.chest, w);
    addScaled(out.head, p.head, w);
    addScaled(out.lead, p.lead, w);
    addScaled(out.rear, p.rear, w);
    addScaled(out.elbow, p.elbow, w);
    addScaled(out.board, p.board, w);
    out.fist += p.fist * w;
    out.knees += p.knees * w;
    out.leadGrab += p.leadGrab * w;
    out.rearGrab += p.rearGrab * w;
    addScaled(out.leadGrabAt, p.leadGrabAt, w * p.leadGrab);
    addScaled(out.rearGrabAt, p.rearGrabAt, w * p.rearGrab);
    leadGrabSum += w * p.leadGrab;
    rearGrabSum += w * p.rearGrab;
  }
  if (leadGrabSum > 0) for (let k = 0; k < 2; k++) out.leadGrabAt[k] = (out.leadGrabAt[k] ?? 0) / leadGrabSum;
  if (rearGrabSum > 0) for (let k = 0; k < 2; k++) out.rearGrabAt[k] = (out.rearGrabAt[k] ?? 0) / rearGrabSum;
  return out;
}

export type BlendedPose = MutablePose;
