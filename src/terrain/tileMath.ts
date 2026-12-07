// Web-mercator ("slippy map") tile math.
//
// Global pixel coordinates at a zoom level run from 0 to 256 * 2^zoom in both
// axes. x grows east, y grows south. A pixel with integer index k covers
// [k, k + 1), so its centre sits at k + 0.5.

export const TILE_SIZE = 256;
export const EARTH_CIRCUMFERENCE_M = 40_075_016.686;
export const MAX_MERCATOR_LAT = 85.05112878;

export interface LonLat {
  readonly lon: number;
  readonly lat: number;
}

export interface PixelXY {
  readonly px: number;
  readonly py: number;
}

export interface TileXY {
  readonly x: number;
  readonly y: number;
}

const DEG = Math.PI / 180;

export function worldPixelSize(zoom: number): number {
  return TILE_SIZE * 2 ** zoom;
}

export function lonLatToGlobalPixel(lon: number, lat: number, zoom: number): PixelXY {
  const size = worldPixelSize(zoom);
  const clampedLat = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat));
  const latRad = clampedLat * DEG;
  const px = ((lon + 180) / 360) * size;
  const py = (0.5 - Math.log(Math.tan(Math.PI / 4 + latRad / 2)) / (2 * Math.PI)) * size;
  return { px, py };
}

export function globalPixelToLonLat(px: number, py: number, zoom: number): LonLat {
  const size = worldPixelSize(zoom);
  const lon = (px / size) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * py) / size;
  const lat = Math.atan(Math.sinh(n)) / DEG;
  return { lon, lat };
}

/** Fractional tile coordinates (the integer part is the tile index). */
export function lonLatToTile(lon: number, lat: number, zoom: number): { x: number; y: number } {
  const { px, py } = lonLatToGlobalPixel(lon, lat, zoom);
  return { x: px / TILE_SIZE, y: py / TILE_SIZE };
}

/** Ground metres covered by one pixel at this latitude and zoom (mercator is conformal, so x and y match). */
export function metersPerPixel(lat: number, zoom: number): number {
  return (EARTH_CIRCUMFERENCE_M * Math.cos(lat * DEG)) / worldPixelSize(zoom);
}

export function tileUrl(zoom: number, x: number, y: number): string {
  return `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${zoom}/${x}/${y}.png`;
}

export function tileKey(zoom: number, x: number, y: number): string {
  return `${zoom}/${x}/${y}`;
}

/** Wraps a tile column across the antimeridian. */
export function wrapTileX(x: number, zoom: number): number {
  const n = 2 ** zoom;
  return ((x % n) + n) % n;
}

/**
 * Tiles needed to cover a window of sampled pixels. The window samples pixel
 * columns x0, x0 + stride, ... (count of them) and the same for rows.
 */
export function tilesForWindow(
  x0: number,
  y0: number,
  count: number,
  stride: number,
  zoom: number,
): TileXY[] {
  const n = 2 ** zoom;
  const lastX = x0 + (count - 1) * stride;
  const lastY = y0 + (count - 1) * stride;
  const tx0 = Math.floor(x0 / TILE_SIZE);
  const tx1 = Math.floor(lastX / TILE_SIZE);
  const ty0 = Math.max(0, Math.floor(y0 / TILE_SIZE));
  const ty1 = Math.min(n - 1, Math.floor(lastY / TILE_SIZE));
  const tiles: TileXY[] = [];
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      tiles.push({ x: wrapTileX(tx, zoom), y: ty });
    }
  }
  return tiles;
}
