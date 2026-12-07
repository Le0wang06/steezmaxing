// Sphere geometry for the globe. Units are kilometres; the Earth is a sphere
// of mean radius (good to about 0.3 % against the ellipsoid, far below what a
// globe view can show). Axes follow Three.js: y is the north pole, and
// latitude 0, longitude 0 faces +z, longitude 90 E faces +x.

export const EARTH_RADIUS_KM = 6371.0088;

export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface LatLon {
  readonly lat: number;
  readonly lon: number;
}

const DEG = Math.PI / 180;

export const vec = (x: number, y: number, z: number): Vec3 => ({ x, y, z });
export const add = (a: Vec3, b: Vec3): Vec3 => vec(a.x + b.x, a.y + b.y, a.z + b.z);
export const sub = (a: Vec3, b: Vec3): Vec3 => vec(a.x - b.x, a.y - b.y, a.z - b.z);
export const scale = (a: Vec3, s: number): Vec3 => vec(a.x * s, a.y * s, a.z * s);
export const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
export const cross = (a: Vec3, b: Vec3): Vec3 => vec(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
export const length = (a: Vec3): number => Math.sqrt(dot(a, a));
export function normalize(a: Vec3): Vec3 {
  const l = length(a);
  return l > 0 ? scale(a, 1 / l) : vec(0, 0, 0);
}

export function wrapLon(lon: number): number {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

export function clampLat(lat: number, limit = 89.9): number {
  return Math.max(-limit, Math.min(limit, lat));
}

/** Point at `radius` km from the centre, above lat/lon (degrees). */
export function latLonToVec(lat: number, lon: number, radius = EARTH_RADIUS_KM): Vec3 {
  const la = lat * DEG;
  const lo = lon * DEG;
  const c = Math.cos(la);
  return vec(radius * c * Math.sin(lo), radius * Math.sin(la), radius * c * Math.cos(lo));
}

export function vecToLatLon(v: Vec3): LatLon {
  const r = length(v);
  if (r === 0) return { lat: 0, lon: 0 };
  const lat = Math.asin(Math.max(-1, Math.min(1, v.y / r))) / DEG;
  const lon = Math.atan2(v.x, v.z) / DEG;
  return { lat, lon };
}

/** Local east / north / up unit vectors at a point on the sphere. */
export function surfaceFrame(lat: number, lon: number): { east: Vec3; north: Vec3; up: Vec3 } {
  const la = lat * DEG;
  const lo = lon * DEG;
  const sl = Math.sin(la);
  const cl = Math.cos(la);
  const so = Math.sin(lo);
  const co = Math.cos(lo);
  return {
    east: vec(co, 0, -so),
    north: vec(-sl * so, cl, -sl * co),
    up: vec(cl * so, sl, cl * co),
  };
}

/** Central angle between two points, radians (haversine, stable for small angles). */
export function centralAngle(a: LatLon, b: LatLon): number {
  const dLat = (b.lat - a.lat) * DEG;
  const dLon = (b.lon - a.lon) * DEG;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function surfaceDistanceKm(a: LatLon, b: LatLon): number {
  return centralAngle(a, b) * EARTH_RADIUS_KM;
}

/** Point a fraction `f` of the way along the great circle from a to b. */
export function interpolateGreatCircle(a: LatLon, b: LatLon, f: number): LatLon {
  const d = centralAngle(a, b);
  if (d < 1e-12) return { lat: a.lat, lon: a.lon };
  const va = latLonToVec(a.lat, a.lon, 1);
  const vb = latLonToVec(b.lat, b.lon, 1);
  const s = Math.sin(d);
  const ka = Math.sin((1 - f) * d) / s;
  const kb = Math.sin(f * d) / s;
  return vecToLatLon(add(scale(va, ka), scale(vb, kb)));
}

/** Initial compass bearing from a to b, radians clockwise from north. */
export function bearing(a: LatLon, b: LatLon): number {
  const la1 = a.lat * DEG;
  const la2 = b.lat * DEG;
  const dLon = (b.lon - a.lon) * DEG;
  return Math.atan2(Math.sin(dLon) * Math.cos(la2), Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(dLon));
}

/** Nearest positive ray parameter where origin + t * dir meets the sphere, or null. `dir` must be unit length. */
export function raySphere(origin: Vec3, dir: Vec3, radius: number): number | null {
  const b = dot(origin, dir);
  const c = dot(origin, origin) - radius * radius;
  const disc = b * b - c;
  if (disc < 0) return null;
  const s = Math.sqrt(disc);
  const t0 = -b - s;
  if (t0 > 0) return t0;
  const t1 = -b + s;
  return t1 > 0 ? t1 : null;
}

/** Shortest signed difference b - a between two angles, radians, in (-PI, PI]. */
export function angleDelta(a: number, b: number): number {
  let d = (b - a) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d <= -Math.PI) d += 2 * Math.PI;
  return d;
}
