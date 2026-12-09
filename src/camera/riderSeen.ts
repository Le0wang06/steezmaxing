// The rider's mode as the camera last drew it: what the controls fall back on when the game does not
// hand them the rider (InputSource.read() takes no arguments in the phase 2 contract). The camera notes
// it every frame from the frame view, so it trails the physics by at most the steps of one frame (one
// 120 Hz step at 60 Hz). Controls.read(rider) with the physics rider is exact and is used when given.

import type { RiderMode } from '../physics/physics.ts';

let mode: RiderMode = 'ground';

/** Called by the camera once a frame with the rider it drew. */
export function noteRiderMode(m: RiderMode): void {
  mode = m;
}

/** The rider's mode as last drawn ('ground' before the first frame). */
export function seenRiderMode(): RiderMode {
  return mode;
}
