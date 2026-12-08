// Types and the pure helpers the curated-mountain list and its generator share.
// Kept apart from the data (mountainData.ts) so tools/mountain-importer/curate-mountains.ts can
// import them before that file exists.

export const GROUP_ORDER = [
  'Alps',
  'Pyrenees and Northern Europe',
  'Caucasus and Middle East',
  'Himalaya and Karakoram',
  'Japan',
  'Rockies and Canada',
  'Pacific coast and Alaska',
  'Andes',
  'New Zealand and Australia',
  'Volcanoes and surprises',
] as const;

export type MountainGroup = (typeof GROUP_ORDER)[number];

export interface MountainStart {
  readonly lat: number;
  readonly lon: number;
  /** Compass bearing the rider faces at the start, degrees (0 = north, 90 = east). */
  readonly headingDeg: number;
  /** Vertical metres of the race course from the start (at most 2000). */
  readonly verticalM: number;
  readonly slopeDeg: number;
  /** Length of the traced fall line, metres. */
  readonly lineM: number;
  readonly maxSlopeDeg: number;
}

/**
 * What the mountain's data package holds (public/mountains/<id>.json, see mountainPackage.ts), so a menu can
 * say "9 lifts, 41 pistes" without fetching it. Written by `npm run build:packages`; absent on a mountain
 * with no package.
 */
export interface MountainOsmSummary {
  readonly pistes: number;
  readonly pisteKm: number;
  readonly lifts: number;
  readonly liftKm: number;
}

export interface MountainData {
  readonly id: string;
  readonly name: string;
  /** The place line shown under the name. */
  readonly region: string;
  readonly group: MountainGroup;
  /** ISO 3166-1 alpha-2, or '' (Antarctica). */
  readonly country: string;
  /** A ski area (its high peak is the reference summit) or a mountain ridden for itself. */
  readonly kind: 'peak' | 'area';
  /** Words the search also matches: the ski town, the old name. */
  readonly aliases: readonly string[];
  /** The reference summit, from Wikidata. */
  readonly summit: { readonly lat: number; readonly lon: number; readonly elevM: number };
  readonly start: MountainStart;
  /** Middle of the 8.5 km square of terrain the game loads for this mountain. */
  readonly center: { readonly lat: number; readonly lon: number };
  /** Where the summit coordinates and height come from. */
  readonly source: string;
  readonly note?: string;
  /** Summary of the OpenStreetMap pistes and lifts in this mountain's package; absent when it has none. */
  readonly osm?: MountainOsmSummary;
}

/** Compass degrees (0 = north, clockwise) for a physics heading (radians from +x east towards +z south). */
export function compassDeg(heading: number): number {
  const deg = (Math.atan2(Math.cos(heading), -Math.sin(heading)) * 180) / Math.PI;
  return (deg + 360) % 360;
}
