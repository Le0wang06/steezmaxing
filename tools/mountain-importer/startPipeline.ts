// The part of the curate pipeline that turns "a summit near here" into a verified start and a
// terrain window centred on its race line. curate-mountains.ts (the 55 curated mountains) and
// import-mountain.ts (any coordinate) both call it, so a curated mountain and an imported one
// get the same start, the same window and the same rounding.
//
//   1. load the near terrain around the point and find the summit (the highest tile ground);
//   2. search the ground near it for the best start (a strong start first, a relaxed one only if
//      the mountain has none);
//   3. move the terrain window to the middle of the start-to-finish line, re-check the start there
//      and repeat until the line's middle is near the window's centre.

import { buildCourse } from '../../src/gameplay/course.ts';
import { compassDeg, type MountainStart } from '../../src/geospatial/mountainTypes.ts';
import { courseEnd, courseVertical, refineStart, searchStart, startAt, assessFallLine } from '../../src/geospatial/startSearch.ts';
import { findSummit } from '../../src/geospatial/startPoint.ts';
import { lonLatToWorld, worldToLonLat, type Terrain } from '../../src/geospatial/terrainSpec.ts';
import { loadTerrainNode } from './nodeTiles.ts';

export const MIN_VERTICAL_M = 600;

const round5 = (v: number): number => Math.round(v * 1e5) / 1e5;
const round4 = (v: number): number => Math.round(v * 1e4) / 1e4;

export interface SettleInput {
  /** Where to look: a summit's coordinates (curated) or any point (import). */
  readonly lon: number;
  readonly lat: number;
  /**
   * The listed summit height (Wikidata). When given, the summit snaps to the highest tile ground within
   * 1.5 km if that is within -200..+45 m of it. When absent the summit is the highest tile ground within `summitRadiusM`.
   */
  readonly elevM?: number;
  readonly summitRadiusM?: number;
}

export interface Settled {
  readonly ok: true;
  readonly summit: { readonly lat: number; readonly lon: number; readonly elevM: number };
  /** True when the summit position is the highest tile ground and not the listed coordinate. */
  readonly snapped: boolean;
  /** Metres between the listed coordinate and the highest tile ground. */
  readonly snapM: number;
  readonly start: MountainStart;
  readonly center: { readonly lat: number; readonly lon: number };
  /** False when no start met the strong-start rule and a relaxed one was taken. */
  readonly strong: boolean;
  /** The terrain window centred on `center`, the one the start was settled in. */
  readonly terrain: Terrain;
}

export interface NotSettled {
  readonly ok: false;
  readonly reason: string;
}

export async function settleStart(input: SettleInput): Promise<Settled | NotSettled> {
  // Pass 1: the window around the point.
  const t1 = await loadTerrainNode(input.lon, input.lat);
  let summit;
  let snapped: boolean;
  let elevM: number;
  if (input.elevM !== undefined) {
    // Wikidata coordinates are often rounded to an arc-minute (a kilometre or more off a summit): snap to the
    // highest tile ground within 1.5 km when that is within the checked tolerance of the listed height.
    const found = findSummit(t1.near, t1.layout.spotX, t1.layout.spotZ, 1500);
    const gap = found.height - input.elevM;
    snapped = gap >= -200 && gap <= 45;
    summit = snapped ? found : findSummit(t1.near, t1.layout.spotX, t1.layout.spotZ, 300);
    elevM = Math.round(input.elevM);
  } else {
    summit = findSummit(t1.near, t1.layout.spotX, t1.layout.spotZ, input.summitRadiusM ?? 2500);
    snapped = true;
    elevM = Math.round(summit.height);
  }
  const summitPos = worldToLonLat(t1.layout, summit.x, summit.z);
  const snapM = Math.hypot(summit.x - t1.layout.spotX, summit.z - t1.layout.spotZ);
  // A strong start (STRONG_START) first; a mountain with none keeps the best start it has.
  const strongPick = searchStart(t1.near, summit, { radiusM: 2500 });
  const strong = strongPick !== null;
  const pick = strongPick ?? searchStart(t1.near, summit, { radiusM: 2500, strong: false });
  if (!pick) return { ok: false, reason: 'no start with a long enough fall line and room for gates' };
  const here = pick.spot;
  let startLonLat = worldToLonLat(t1.layout, here.x, here.z);
  startLonLat = { lon: round5(startLonLat.lon), lat: round5(startLonLat.lat) };

  // Pass 2 and 3: centre the window on the middle of the race line and re-check the start there.
  let line = here.fallLine;
  let end = courseEnd(line);
  let centre = worldToLonLat(t1.layout, (here.x + end.x) / 2, (here.z + end.z) / 2);
  let used = { lon: round4(centre.lon), lat: round4(centre.lat) };
  let final: { startX: number; startZ: number; terrain: Terrain } | null = null;
  for (let pass = 0; pass < 3; pass++) {
    const t = await loadTerrainNode(round4(centre.lon), round4(centre.lat));
    used = { lon: round4(centre.lon), lat: round4(centre.lat) };
    const at = lonLatToWorld(t.layout, startLonLat.lon, startLonLat.lat);
    if (!t.near.contains(at.x, at.z, 200)) return { ok: false, reason: 'start fell outside the recentred window' };
    // Settle on a start in this window whose race line survives a few metres of nudging.
    const from = { x: at.x, z: at.z, height: summit.height };
    const settled = refineStart(t.near, from, at.x, at.z, strong) ?? (strong ? refineStart(t.near, from, at.x, at.z, false) : null);
    if (!settled) return { ok: false, reason: 'no stable start in the recentred window' };
    const moved = worldToLonLat(t.layout, settled.spot.x, settled.spot.z);
    startLonLat = { lon: round5(moved.lon), lat: round5(moved.lat) };
    const again = lonLatToWorld(t.layout, startLonLat.lon, startLonLat.lat);
    line = startAt(t.near, again.x, again.z).fallLine;
    end = courseEnd(line);
    const mid = { x: (again.x + end.x) / 2, z: (again.z + end.z) / 2 };
    final = { startX: again.x, startZ: again.z, terrain: t };
    // Settled when the line's middle is already near the window's centre.
    if (Math.hypot(mid.x, mid.z) < 400) break;
    centre = worldToLonLat(t.layout, mid.x, mid.z);
  }
  if (!final) return { ok: false, reason: 'no window' };
  const spot = startAt(final.terrain.near, final.startX, final.startZ);
  const quality = assessFallLine(final.terrain.near, spot.fallLine);
  const course = buildCourse(spot.fallLine.points);
  const verticalM = Math.round(courseVertical(spot.fallLine));
  if (!course || course.gates.length < 3) return { ok: false, reason: 'no race course fits the final fall line' };
  if (verticalM < MIN_VERTICAL_M) return { ok: false, reason: `only ${verticalM} m of vertical` };
  return {
    ok: true,
    summit: snapped
      ? { lat: round5(summitPos.lat), lon: round5(summitPos.lon), elevM }
      : { lat: round5(input.lat), lon: round5(input.lon), elevM },
    snapped,
    snapM,
    start: {
      lat: startLonLat.lat,
      lon: startLonLat.lon,
      headingDeg: Math.round(compassDeg(spot.heading)),
      verticalM,
      slopeDeg: Math.round(spot.slopeDeg),
      lineM: Math.round(spot.fallLine.length),
      maxSlopeDeg: Math.round(quality.maxSlopeDeg),
    },
    center: { lat: used.lat, lon: used.lon },
    strong,
    terrain: final.terrain,
  };
}
