// Solid things besides the snow that can stand between the chase camera and the rider: rocks, and anything
// else drawn near the camera that the rider's ground (CameraGround) does not carry. The camera keeps its
// sight line to the rider clear of their tops, as it does of the snow, and keeps its eye clear of them.
//
// Whoever draws such things registers one query (setSightOccluders); the rendering side registers the rocks
// drawn round the camera (src/rendering/rockSight.ts). With none registered the camera sees the snow only.

/** The tops of solid things near the camera, as a height field. */
export interface SightOccluders {
  /**
   * The highest top of anything solid over (x, z) besides the snow (m, world y), or -Infinity where there is
   * nothing. Called a few dozen times a frame: it must be cheap and must not allocate.
   */
  topAt(x: number, z: number): number;
}

let current: SightOccluders | null = null;

/** Registers the occluders the camera keeps clear of (null: none). Returns the one it replaced. */
export function setSightOccluders(o: SightOccluders | null): SightOccluders | null {
  const before = current;
  current = o;
  return before;
}

/** The occluders in force, or null. */
export function sightOccluders(): SightOccluders | null {
  return current;
}
