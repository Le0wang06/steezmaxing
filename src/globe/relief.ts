// Relief around a point, sampled from terrarium elevation tiles: the height
// at the point, the highest and lowest ground within a radius, and whether
// the spot is worth riding. Pure: the caller supplies decoded tiles, so the
// same code runs in the browser (pin drops) and in Node (the data build).

import { TILE_SIZE, lonLatToGlobalPixel, metersPerPixel, wrapTileX, type TileXY } from '../geospatial/tileMath.ts';

/** Decoded heights (metres, row-major 256 x 256) for a tile, or undefined when not loaded. */
export type HeightTileGetter = (zoom: number, x: number, y: number) => Float32Array | undefined;

export interface ReliefSample {
  /** Ground height at the point, metres. */
  readonly elevation: number;
  readonly min: number;
  readonly max: number;
  /** max - min within the radius, metres. */
  readonly vertical: number;
  /** Highest sample within the radius. */
  readonly top: { readonly lat: number; readonly lon: number; readonly elevation: number };
  /** Share of samples within the radius at or below sea level (0..1). */
  readonly waterFraction: number;
  readonly radiusM: number;
}

export type DropVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'water' | 'flat' | 'polar'; readonly message: string };

/** The game builds terrain between these latitudes (see validateLonLat). */
export const MAX_RIDE_LAT = 84;
/** Less vertical than this within the radius is not worth a ride. */
export const MIN_VERTICAL_M = 150;
export const DEFAULT_RADIUS_M = 3000;
export const RELIEF_ZOOM = 11;

/** Every tile that holds a pixel within `radiusM` of the point. */
export function tilesForRadius(lat: number, lon: number, radiusM: number, zoom: number): TileXY[] {
  const { px, py } = lonLatToGlobalPixel(lon, lat, zoom);
  const r = radiusM / metersPerPixel(lat, zoom) + 1;
  const n = 2 ** zoom;
  const tiles: TileXY[] = [];
  const ty0 = Math.max(0, Math.floor((py - r) / TILE_SIZE));
  const ty1 = Math.min(n - 1, Math.floor((py + r) / TILE_SIZE));
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = Math.floor((px - r) / TILE_SIZE); tx <= Math.floor((px + r) / TILE_SIZE); tx++) {
      const x = wrapTileX(tx, zoom);
      if (!tiles.some((t) => t.x === x && t.y === ty)) tiles.push({ x, y: ty });
    }
  }
  return tiles;
}

function pixelHeight(get: HeightTileGetter, zoom: number, gx: number, gy: number): number {
  const n = 2 ** zoom;
  const cy = Math.min(n * TILE_SIZE - 1, Math.max(0, gy));
  const tx = wrapTileX(Math.floor(gx / TILE_SIZE), zoom);
  const ty = Math.floor(cy / TILE_SIZE);
  const tile = get(zoom, tx, ty);
  if (!tile) throw new Error(`Elevation tile ${zoom}/${tx}/${ty} is not loaded`);
  const ix = ((gx % TILE_SIZE) + TILE_SIZE) % TILE_SIZE;
  const iy = cy - ty * TILE_SIZE;
  return tile[iy * TILE_SIZE + ix] ?? 0;
}

/** Bilinear height at fractional global pixel coordinates (pixel centres at k + 0.5). */
export function heightAtGlobalPixel(get: HeightTileGetter, zoom: number, px: number, py: number): number {
  const fx = px - 0.5;
  const fy = py - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const ax = fx - x0;
  const ay = fy - y0;
  const h00 = pixelHeight(get, zoom, x0, y0);
  const h10 = pixelHeight(get, zoom, x0 + 1, y0);
  const h01 = pixelHeight(get, zoom, x0, y0 + 1);
  const h11 = pixelHeight(get, zoom, x0 + 1, y0 + 1);
  return (h00 * (1 - ax) + h10 * ax) * (1 - ay) + (h01 * (1 - ax) + h11 * ax) * ay;
}

export function heightAt(get: HeightTileGetter, zoom: number, lat: number, lon: number): number {
  const { px, py } = lonLatToGlobalPixel(lon, lat, zoom);
  return heightAtGlobalPixel(get, zoom, px, py);
}

/** Samples the relief around a point. Throws if a needed tile is missing (load tilesForRadius first). */
export function sampleRelief(
  lat: number,
  lon: number,
  get: HeightTileGetter,
  radiusM = DEFAULT_RADIUS_M,
  zoom = RELIEF_ZOOM,
): ReliefSample {
  const { px, py } = lonLatToGlobalPixel(lon, lat, zoom);
  const mpp = metersPerPixel(lat, zoom);
  const r = radiusM / mpp;
  const r2 = r * r;
  let min = Infinity;
  let max = -Infinity;
  let topX = px;
  let topY = py;
  let water = 0;
  let count = 0;
  for (let gy = Math.floor(py - r); gy <= Math.ceil(py + r); gy++) {
    for (let gx = Math.floor(px - r); gx <= Math.ceil(px + r); gx++) {
      const dx = gx + 0.5 - px;
      const dy = gy + 0.5 - py;
      if (dx * dx + dy * dy > r2) continue;
      const h = pixelHeight(get, zoom, gx, gy);
      count++;
      if (h <= 0) water++;
      if (h < min) min = h;
      if (h > max) {
        max = h;
        topX = gx + 0.5;
        topY = gy + 0.5;
      }
    }
  }
  const elevation = heightAtGlobalPixel(get, zoom, px, py);
  if (count === 0) {
    min = elevation;
    max = elevation;
  }
  const size = TILE_SIZE * 2 ** zoom;
  const topLon = (topX / size) * 360 - 180;
  const topLat = (Math.atan(Math.sinh(Math.PI - (2 * Math.PI * topY) / size)) * 180) / Math.PI;
  return {
    elevation,
    min,
    max,
    vertical: max - min,
    top: { lat: topLat, lon: topLon, elevation: max },
    waterFraction: count ? water / count : elevation <= 0 ? 1 : 0,
    radiusM,
  };
}

/** Whether a sampled spot can be ridden, with a friendly reason when not. */
export function judgeDrop(lat: number, sample: ReliefSample): DropVerdict {
  if (Math.abs(lat) > MAX_RIDE_LAT) {
    return { ok: false, reason: 'polar', message: 'Too close to the pole: the elevation data stops at 84 degrees.' };
  }
  if (sample.elevation <= 0 || sample.waterFraction > 0.6) {
    return { ok: false, reason: 'water', message: 'That is open water. Pick a spot on land with some mountains.' };
  }
  if (sample.vertical < MIN_VERTICAL_M) {
    const km = sample.radiusM / 1000;
    return {
      ok: false,
      reason: 'flat',
      message: `Too flat to ride: only ${Math.round(sample.vertical)} m of vertical within ${km} km. Try a mountain range.`,
    };
  }
  return { ok: true };
}
