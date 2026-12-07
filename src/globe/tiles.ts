// Level of detail on the sphere: a web-mercator quadtree (the same z/x/y grid
// the imagery and elevation tiles use), refined where a tile's texels would
// look bigger than about one screen pixel, and culled behind the horizon or
// outside the view. Tiles coarser than `minZoom` are left to the base globe.

import { EARTH_RADIUS_KM, centralAngle, latLonToVec, length, sub, type LatLon, type Vec3 } from './geo.ts';

export interface TileId {
  readonly z: number;
  readonly x: number;
  readonly y: number;
}

export interface TileBounds {
  readonly north: number;
  readonly south: number;
  readonly west: number;
  readonly east: number;
}

export interface BoundingSphere {
  readonly center: Vec3;
  readonly radius: number;
  /** Largest central angle from the tile's middle to its edge, radians (0 when unknown). */
  readonly angularRadius?: number;
}

export interface TileView {
  /** Camera position, km from the Earth's centre. */
  readonly camera: Vec3;
  /** Vertical field of view, radians. */
  readonly fovY: number;
  /** Drawing-buffer height in pixels. */
  readonly viewportHeight: number;
  /** Frustum test; tiles failing it are skipped. Defaults to always visible. */
  readonly inView?: (sphere: BoundingSphere) => boolean;
}

export interface TileSelectOptions {
  readonly minZoom: number;
  readonly maxZoom: number;
  /** Refine while one texel (1/256 of a tile) covers more screen pixels than this. */
  readonly texelPixels: number;
  /** Hard cap; the texel budget is loosened until the selection fits. */
  readonly maxTiles: number;
  /** Highest terrain allowance for bounds and horizon tests, km. */
  readonly maxElevationKm: number;
}

export const DEFAULT_TILE_OPTIONS: TileSelectOptions = {
  minZoom: 5,
  maxZoom: 14,
  texelPixels: 1.25,
  maxTiles: 200,
  maxElevationKm: 9,
};

const TEXELS = 256;

export function tileLat(y: number, z: number): number {
  const n = Math.PI - (2 * Math.PI * y) / 2 ** z;
  return (Math.atan(Math.sinh(n)) * 180) / Math.PI;
}

export function tileLon(x: number, z: number): number {
  return (x / 2 ** z) * 360 - 180;
}

export function tileBounds(t: TileId): TileBounds {
  return { north: tileLat(t.y, t.z), south: tileLat(t.y + 1, t.z), west: tileLon(t.x, t.z), east: tileLon(t.x + 1, t.z) };
}

/** Tile containing a point. */
export function tileAt(lat: number, lon: number, z: number): TileId {
  const n = 2 ** z;
  const la = Math.max(-85.0511, Math.min(85.0511, lat)) * (Math.PI / 180);
  const x = Math.min(n - 1, Math.max(0, Math.floor(((lon + 180) / 360) * n)));
  const y = Math.min(n - 1, Math.max(0, Math.floor(((1 - Math.log(Math.tan(la) + 1 / Math.cos(la)) / Math.PI) / 2) * n)));
  return { z, x, y };
}

export function tileId(t: TileId): string {
  return `${t.z}/${t.x}/${t.y}`;
}

export function parentOf(t: TileId, levels = 1): TileId {
  return { z: t.z - levels, x: t.x >> levels, y: t.y >> levels };
}

export function childrenOf(t: TileId): TileId[] {
  const z = t.z + 1;
  const x = t.x * 2;
  const y = t.y * 2;
  return [
    { z, x, y },
    { z, x: x + 1, y },
    { z, x, y: y + 1 },
    { z, x: x + 1, y: y + 1 },
  ];
}

export function isAncestor(a: TileId, b: TileId): boolean {
  if (a.z >= b.z) return false;
  const d = b.z - a.z;
  return b.x >> d === a.x && b.y >> d === a.y;
}

/** Bounding sphere of a tile from the sea floor allowance up to `maxElevationKm`. */
export function tileBoundingSphere(t: TileId, maxElevationKm: number): BoundingSphere {
  const b = tileBounds(t);
  const lats = [b.north, (b.north + b.south) / 2, b.south];
  const lons = [b.west, (b.west + b.east) / 2, b.east];
  const pts: Vec3[] = [];
  for (const la of lats) for (const lo of lons) {
    pts.push(latLonToVec(la, lo, EARTH_RADIUS_KM - 0.5));
    pts.push(latLonToVec(la, lo, EARTH_RADIUS_KM + maxElevationKm));
  }
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const p of pts) {
    cx += p.x;
    cy += p.y;
    cz += p.z;
  }
  const center = { x: cx / pts.length, y: cy / pts.length, z: cz / pts.length };
  let radius = 0;
  for (const p of pts) radius = Math.max(radius, length(sub(p, center)));
  // Tiles spanning a large arc bulge beyond their sampled points; pad by the sagitta.
  const arc = ((b.east - b.west) * Math.PI) / 180;
  radius += EARTH_RADIUS_KM * (1 - Math.cos(Math.min(Math.PI / 2, arc / 4)));
  const mid = { lat: lats[1] ?? 0, lon: lons[1] ?? 0 };
  let angularRadius = 0;
  for (const la of lats) for (const lo of lons) angularRadius = Math.max(angularRadius, centralAngle(mid, { lat: la, lon: lo }));
  return { center, radius, angularRadius };
}

/** True when some part of the sphere can be above the camera's horizon. */
export function aboveHorizon(camera: Vec3, sphere: BoundingSphere, maxElevationKm: number): boolean {
  const d = length(camera);
  if (d <= EARTH_RADIUS_KM + maxElevationKm) return true;
  const cl = length(sphere.center);
  if (cl < 1e-6) return true;
  const cosG = (camera.x * sphere.center.x + camera.y * sphere.center.y + camera.z * sphere.center.z) / (d * cl);
  const gamma = Math.acos(Math.max(-1, Math.min(1, cosG)));
  const alpha = Math.min(Math.PI, sphere.angularRadius ?? sphere.radius / EARTH_RADIUS_KM);
  const horizon = Math.acos(EARTH_RADIUS_KM / d) + Math.acos(EARTH_RADIUS_KM / (EARTH_RADIUS_KM + maxElevationKm));
  return gamma - alpha < horizon;
}

/** Ground width of one texel at the tile's widest latitude, km. */
export function texelSizeKm(t: TileId): number {
  const b = tileBounds(t);
  const widest = b.south <= 0 && b.north >= 0 ? 0 : Math.min(Math.abs(b.north), Math.abs(b.south));
  return ((2 * Math.PI * EARTH_RADIUS_KM * Math.cos((widest * Math.PI) / 180)) / 2 ** t.z) / TEXELS;
}

/** Tiles to draw this frame, nearest first. Coarser than minZoom is left to the base globe. */
export function selectTiles(view: TileView, options: TileSelectOptions = DEFAULT_TILE_OPTIONS): TileId[] {
  const focal = view.viewportHeight / (2 * Math.tan(view.fovY / 2));
  let budget = options.texelPixels;
  let last: { id: TileId; dist: number }[] = [];
  for (let attempt = 0; attempt < 24; attempt++) {
    const out: { id: TileId; dist: number }[] = [];
    let overflow = false;
    const visit = (t: TileId): void => {
      if (overflow) return;
      const sphere = tileBoundingSphere(t, options.maxElevationKm);
      if (t.z > 0 && !aboveHorizon(view.camera, sphere, options.maxElevationKm)) return;
      if (t.z > 1 && view.inView && !view.inView(sphere)) return;
      const dist = Math.max(1e-3, length(sub(view.camera, sphere.center)) - sphere.radius);
      const pixels = (texelSizeKm(t) / dist) * focal;
      const refine = pixels > budget && t.z < options.maxZoom;
      if (refine) {
        for (const c of childrenOf(t)) visit(c);
        return;
      }
      if (t.z >= options.minZoom) {
        out.push({ id: t, dist });
        if (out.length > options.maxTiles) overflow = true;
      }
    };
    visit({ z: 0, x: 0, y: 0 });
    if (!overflow) return out.sort((a, b) => a.dist - b.dist).map((o) => o.id);
    last = out;
    budget *= 1.5;
  }
  // Unreachable in practice (a coarse enough budget always fits); keep the nearest tiles.
  return last.sort((a, b) => a.dist - b.dist).slice(0, options.maxTiles).map((o) => o.id);
}

/** The deepest zoom that `selectTiles` would pick right under the camera (for status and tests). */
export function zoomUnder(view: TileView, at: LatLon, options: TileSelectOptions = DEFAULT_TILE_OPTIONS): number {
  let best = -1;
  for (const t of selectTiles(view, options)) {
    const b = tileBounds(t);
    if (at.lat <= b.north && at.lat >= b.south && at.lon >= b.west && at.lon <= b.east) best = Math.max(best, t.z);
  }
  return best;
}
