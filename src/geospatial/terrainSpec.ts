// Which tiles a spot needs, and how they stitch into the near (ridable) and
// far (backdrop) heightmaps. Pure: runs in the browser and in Node scripts.

import { Heightmap } from '../terrain/heightmap.ts';
import type { TileField } from '../terrain/tileField.ts';
import {
  TILE_SIZE,
  globalPixelToLonLat,
  lonLatToGlobalPixel,
  metersPerPixel,
  tileKey,
  tilesForWindow,
  wrapTileX,
  type TileXY,
} from './tileMath.ts';

/**
 * Near terrain: zoom 13 is about 13 m per pixel at 46 degrees N, close to the
 * native resolution of the SRTM-derived data in the Alps, and 641 x 641
 * samples cover about 8.5 km, enough for 1000+ m of vertical below most
 * summits. That is ~410k vertices: fine for a GPU at 60 fps.
 */
export const NEAR_ZOOM = 13;
export const NEAR_SAMPLES = 641;

/** Far backdrop: zoom 10, every 2nd pixel, about 50 km across at 46 degrees N. */
export const FAR_ZOOM = 10;
export const FAR_SAMPLES = 241;
export const FAR_STRIDE = 2;

export interface WindowSpec {
  readonly zoom: number;
  /** Global pixel index (at `zoom`) of the first sampled column and row. */
  readonly x0: number;
  readonly y0: number;
  readonly count: number;
  readonly stride: number;
}

export interface TileRequest extends TileXY {
  readonly zoom: number;
}

export interface TerrainLayout {
  readonly lon: number;
  readonly lat: number;
  readonly near: WindowSpec;
  readonly far: WindowSpec;
  /** Metres per near-zoom pixel at this latitude. */
  readonly nearSpacing: number;
  /** World position (metres) of the requested lon/lat; the world origin is the centre near sample. */
  readonly spotX: number;
  readonly spotZ: number;
  /** Global near-zoom pixel index of the centre sample. */
  readonly centerPx: number;
  readonly centerPy: number;
}

export interface Terrain {
  readonly layout: TerrainLayout;
  readonly near: Heightmap;
  readonly far: Heightmap;
  /** The decoded tiles behind near and far, when loaded in a browser (the streamer starts from them). */
  readonly field?: TileField;
}

export function validateLonLat(lon: number, lat: number): string | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return 'Latitude and longitude must be numbers.';
  if (lat < -84 || lat > 84) return 'Latitude must be between -84 and 84.';
  if (lon < -180 || lon > 180) return 'Longitude must be between -180 and 180.';
  return null;
}

export function layoutFor(lon: number, lat: number): TerrainLayout {
  const problem = validateLonLat(lon, lat);
  if (problem) throw new Error(problem);
  const nearPx = lonLatToGlobalPixel(lon, lat, NEAR_ZOOM);
  const centerPx = Math.floor(nearPx.px);
  const centerPy = Math.floor(nearPx.py);
  const half = (NEAR_SAMPLES - 1) / 2;
  const near: WindowSpec = {
    zoom: NEAR_ZOOM,
    x0: centerPx - half,
    y0: centerPy - half,
    count: NEAR_SAMPLES,
    stride: 1,
  };
  const farPx = lonLatToGlobalPixel(lon, lat, FAR_ZOOM);
  const farHalf = ((FAR_SAMPLES - 1) / 2) * FAR_STRIDE;
  const far: WindowSpec = {
    zoom: FAR_ZOOM,
    x0: Math.floor(farPx.px) - farHalf,
    y0: Math.floor(farPx.py) - farHalf,
    count: FAR_SAMPLES,
    stride: FAR_STRIDE,
  };
  const nearSpacing = metersPerPixel(lat, NEAR_ZOOM);
  return {
    lon,
    lat,
    near,
    far,
    nearSpacing,
    spotX: (nearPx.px - (centerPx + 0.5)) * nearSpacing,
    spotZ: (nearPx.py - (centerPy + 0.5)) * nearSpacing,
    centerPx,
    centerPy,
  };
}

/** World position (metres, x east, z south, origin at the centre sample) of a lon/lat inside a layout's near window. */
export function lonLatToWorld(layout: TerrainLayout, lon: number, lat: number): { x: number; z: number } {
  const px = lonLatToGlobalPixel(lon, lat, NEAR_ZOOM);
  return { x: (px.px - (layout.centerPx + 0.5)) * layout.nearSpacing, z: (px.py - (layout.centerPy + 0.5)) * layout.nearSpacing };
}

/** The lon/lat of a world position in a layout's near window (the inverse of lonLatToWorld). */
export function worldToLonLat(layout: TerrainLayout, x: number, z: number): { lon: number; lat: number } {
  return globalPixelToLonLat(x / layout.nearSpacing + layout.centerPx + 0.5, z / layout.nearSpacing + layout.centerPy + 0.5, NEAR_ZOOM);
}

export function tilesForLayout(layout: TerrainLayout): TileRequest[] {
  const out: TileRequest[] = [];
  for (const spec of [layout.near, layout.far]) {
    for (const t of tilesForWindow(spec.x0, spec.y0, spec.count, spec.stride, spec.zoom)) {
      out.push({ zoom: spec.zoom, x: t.x, y: t.y });
    }
  }
  return out;
}

export type TileLookup = (zoom: number, x: number, y: number) => Float32Array | undefined;

/** Copies the sampled pixels of a window out of decoded 256x256 tiles. */
export function stitchWindow(spec: WindowSpec, lookup: TileLookup): Float32Array {
  const { count, stride, zoom } = spec;
  const out = new Float32Array(count * count);
  const maxRow = TILE_SIZE * 2 ** zoom - 1;
  for (let j = 0; j < count; j++) {
    const gy = Math.max(0, Math.min(maxRow, spec.y0 + j * stride));
    const ty = Math.floor(gy / TILE_SIZE);
    const py = gy - ty * TILE_SIZE;
    for (let i = 0; i < count; i++) {
      const gx = spec.x0 + i * stride;
      const txRaw = Math.floor(gx / TILE_SIZE);
      const px = gx - txRaw * TILE_SIZE;
      const tile = lookup(zoom, wrapTileX(txRaw, zoom), ty);
      if (!tile) throw new Error(`Missing tile ${tileKey(zoom, wrapTileX(txRaw, zoom), ty)} while stitching`);
      out[j * count + i] = tile[py * TILE_SIZE + px] ?? 0;
    }
  }
  return out;
}

export function buildTerrain(layout: TerrainLayout, lookup: TileLookup): Terrain {
  const near = new Heightmap(layout.near.count, layout.nearSpacing, stitchWindow(layout.near, lookup));
  // Far samples land in the same world frame: convert their pixel centres to near-zoom pixel units.
  const scale = 2 ** (NEAR_ZOOM - FAR_ZOOM);
  const farSpacing = layout.far.stride * scale * layout.nearSpacing;
  const farOriginX = ((layout.far.x0 + 0.5) * scale - (layout.centerPx + 0.5)) * layout.nearSpacing;
  const farOriginZ = ((layout.far.y0 + 0.5) * scale - (layout.centerPy + 0.5)) * layout.nearSpacing;
  const far = new Heightmap(layout.far.count, farSpacing, stitchWindow(layout.far, lookup), farOriginX, farOriginZ);
  return { layout, near, far };
}
