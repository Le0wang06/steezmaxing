// Camera flights: zoom and pan together along the optimal path of van Wijk
// and Nuij, "Smooth and efficient zooming and panning" (InfoVis 2003). The
// path lives in (u, w): u is distance along the ground, w the width of ground
// in view. When a flight must only ever descend (the drop-in), the path
// parameter rho is lowered until the path no longer zooms out first.

import { EARTH_RADIUS_KM, angleDelta, interpolateGreatCircle, latLonToVec, length, surfaceDistanceKm, surfaceFrame, add, scale, type LatLon, type Vec3 } from './geo.ts';

/** Orbit camera: looks at a ground target from `distance` km away. */
export interface CameraPose {
  readonly lat: number;
  readonly lon: number;
  /** Height of the target above sea level, km (the camera orbits that point). */
  readonly targetHeight: number;
  /** Camera to target, km. */
  readonly distance: number;
  /** 0 looks straight down; positive tilts toward the horizon. Radians. */
  readonly pitch: number;
  /** Compass direction the camera faces, radians clockwise from north. */
  readonly heading: number;
}

export interface ZoomPath {
  /** Path length in van Wijk's units (log-width-ish). */
  readonly length: number;
  /** Ground distance and view width at path position s in [0, length]. */
  at(s: number): { u: number; w: number };
}

export const DEFAULT_RHO = Math.SQRT2;

/** The optimal zoom-and-pan path from (0, w0) to (u1, w1). */
export function vanWijkPath(u1: number, w0: number, w1: number, rho = DEFAULT_RHO): ZoomPath {
  if (!(w0 > 0 && w1 > 0)) throw new Error('View widths must be positive');
  const rho2 = rho * rho;
  if (u1 < 1e-9 * Math.max(w0, w1)) {
    const k = Math.log(w1 / w0) / rho;
    const S = Math.abs(k);
    return { length: S, at: (s) => ({ u: S > 0 ? (u1 * s) / S : 0, w: w0 * Math.exp(Math.sign(k) * rho * s) }) };
  }
  const b = (wi: number, sign: 1 | -1): number => (w1 * w1 - w0 * w0 + sign * rho2 * rho2 * u1 * u1) / (2 * wi * rho2 * u1);
  const r = (bi: number): number => Math.log(Math.sqrt(bi * bi + 1) - bi);
  const r0 = r(b(w0, 1));
  const r1 = r(b(w1, -1));
  const S = (r1 - r0) / rho;
  const coshR0 = Math.cosh(r0);
  const sinhR0 = Math.sinh(r0);
  return {
    length: S,
    at: (s) => ({
      u: (w0 / rho2) * (coshR0 * Math.tanh(rho * s + r0) - sinhR0),
      w: (w0 * coshR0) / Math.cosh(rho * s + r0),
    }),
  };
}

/**
 * The largest rho (up to `rho`) for which the path changes width monotonically.
 * From the closed form: w(s) never turns around when rho^2 * u1 <= sqrt(|w1^2 - w0^2|).
 */
export function monotonicRho(u1: number, w0: number, w1: number, rho = DEFAULT_RHO): number {
  if (u1 <= 0) return rho;
  const limit = Math.sqrt(Math.sqrt(Math.abs(w1 * w1 - w0 * w0)) / u1);
  return Math.max(1e-3, Math.min(rho, limit));
}

export function easeInOut(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c < 0.5 ? 4 * c * c * c : 1 - (-2 * c + 2) ** 3 / 2;
}

const smootherstep = (t: number): number => {
  const c = Math.max(0, Math.min(1, t));
  return c * c * c * (c * (c * 6 - 15) + 10);
};

export interface Flight {
  readonly from: CameraPose;
  readonly to: CameraPose;
  /** Milliseconds. */
  readonly duration: number;
  /** Pose at normalised time t in [0, 1] (eased internally). */
  sample(t: number): CameraPose;
}

export interface FlightOptions {
  readonly fovY: number;
  /** Never zoom out on the way (the drop-in); also never zoom in on the way out. */
  readonly monotonic?: boolean;
  readonly rho?: number;
  /** Milliseconds per unit of path length, and clamps. */
  readonly msPerUnit?: number;
  readonly minMs?: number;
  readonly maxMs?: number;
  /** Upper bound on distance along the way (keeps the far side of the world in frame). */
  readonly maxDistance?: number;
}

export function planFlight(from: CameraPose, to: CameraPose, options: FlightOptions): Flight {
  const k = 2 * Math.tan(options.fovY / 2);
  const w0 = from.distance * k;
  const w1 = to.distance * k;
  const a: LatLon = { lat: from.lat, lon: from.lon };
  const b: LatLon = { lat: to.lat, lon: to.lon };
  const u1 = surfaceDistanceKm(a, b);
  let rho = options.rho ?? DEFAULT_RHO;
  if (options.monotonic) rho = monotonicRho(u1, w0, w1, rho);
  const path = vanWijkPath(u1, w0, w1, rho);
  const duration = Math.max(options.minMs ?? 1200, Math.min(options.maxMs ?? 6500, path.length * (options.msPerUnit ?? 750)));
  const maxDistance = options.maxDistance ?? Infinity;
  const dHeading = angleDelta(from.heading, to.heading);
  const zoomSpan = Math.log(to.distance / from.distance);
  return {
    from,
    to,
    duration,
    sample(t: number): CameraPose {
      if (t <= 0) return from;
      if (t >= 1) return to;
      const e = easeInOut(t);
      const { u, w } = path.at(e * path.length);
      const where = u1 > 0 ? interpolateGreatCircle(a, b, Math.max(0, Math.min(1, u / u1))) : a;
      const distance = Math.min(maxDistance, w / k);
      // Tilt follows how far the zoom has come (in log space), so it lands with the descent.
      const zoomed = Math.abs(zoomSpan) > 1e-6 ? Math.log(distance / from.distance) / zoomSpan : e;
      const z = Math.max(0, Math.min(1, zoomed));
      const p = smootherstep(z);
      // The orbit point settles onto the summit early, while the camera is still far
      // above it, so the descent stays monotonic near the end.
      const h = smootherstep(Math.min(1, z / 0.6));
      return {
        lat: where.lat,
        lon: where.lon,
        targetHeight: from.targetHeight + (to.targetHeight - from.targetHeight) * h,
        distance,
        pitch: from.pitch + (to.pitch - from.pitch) * p,
        heading: from.heading + dHeading * p,
      };
    },
  };
}

/** Camera position (km, Earth-centred) for a pose, plus the frame it looks along. */
export function poseToCamera(pose: CameraPose): { position: Vec3; target: Vec3; up: Vec3 } {
  const { east, north, up } = surfaceFrame(pose.lat, pose.lon);
  const target = latLonToVec(pose.lat, pose.lon, EARTH_RADIUS_KM + pose.targetHeight);
  const forward = add(scale(north, Math.cos(pose.heading)), scale(east, Math.sin(pose.heading)));
  const offset = add(scale(up, Math.cos(pose.pitch)), scale(forward, -Math.sin(pose.pitch)));
  const position = add(target, scale(offset, pose.distance));
  const camUp = add(scale(forward, Math.cos(pose.pitch)), scale(up, Math.sin(pose.pitch)));
  return { position, target, up: camUp };
}

/** Camera height above sea level for a pose, km. */
export function poseAltitude(pose: CameraPose): number {
  return length(poseToCamera(pose).position) - EARTH_RADIUS_KM;
}
