// npm run curate:mountains [-- id id ...]
// Builds src/geospatial/mountainData.ts from tools/mountain-importer/mountain-seeds.ts.
//
// For each seed it
//   1. finds the Wikidata entity (CC0) whose coordinates sit within a few km of
//      the seed and that has an elevation, and takes its coordinates, height and id;
//   2. loads the terrain around that summit and searches the ground near it for the
//      best start (a long continuous fall line, rideable slopes, room for gates);
//   3. moves the terrain window to the middle of the start-to-finish line, so the
//      whole race fits inside the 8.5 km the game loads first, and re-checks the
//      start there.
// A mountain whose start fails (too short, too steep, all water) is left out and
// printed with the reason. Wikidata is asked politely: one request at a time,
// a pause between requests, an identifying User-Agent. Tiles come from the
// git-ignored on-disk cache (tools/mountain-importer/nodeTiles.ts).

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCourse } from '../../src/gameplay/course.ts';
import { compassDeg, type MountainData } from '../../src/geospatial/mountainTypes.ts';
import { courseEnd, courseVertical, refineStart, searchStart, startAt, assessFallLine } from '../../src/geospatial/startSearch.ts';
import { findSummit } from '../../src/geospatial/startPoint.ts';
import { lonLatToWorld, worldToLonLat } from '../../src/geospatial/terrainSpec.ts';
import { loadTerrainNode } from './nodeTiles.ts';
import { LEFT_OUT, SEEDS, type Seed } from './mountain-seeds.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'src', 'config', 'mountainData.ts');
const WD_CACHE = join(ROOT, '.cache', 'wikidata.json');
const API = 'https://www.wikidata.org/w/api.php';
const USER_AGENT = 'steezmaxing-data-build/0.1 (open-source browser game; offline data build)';
const REQUEST_GAP_MS = 2000;
const MATCH_RADIUS_KM = 12;
const MIN_VERTICAL_M = 600;

const MOUNTAINISH = /mountain|peak|summit|volcano|massif|hill|dome|spire|horn|stratovolcano|range/i;
const NOT_A_MOUNTAIN = /tramway|cable car|gondola|lift|station|hut|refuge|hotel|resort|pass\b|railway|restaurant|ski area|ski resort/i;

interface WdHit {
  readonly qid: string;
  readonly label: string;
  readonly lat: number;
  readonly lon: number;
  readonly elevM: number;
}

type WdCache = Record<string, WdHit | null>;

let lastRequest = 0;
async function wd(params: Record<string, string>): Promise<any> {
  const wait = lastRequest + REQUEST_GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastRequest = Date.now();
  const url = `${API}?${new URLSearchParams({ ...params, format: 'json', origin: '*' })}`;
  for (let attempt = 1; attempt <= 7; attempt++) {
    const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(30_000) });
    if (res.ok) return res.json();
    // Honour Retry-After when the service sends it; otherwise back off for longer each time.
    const asked = Number(res.headers.get('retry-after'));
    const pause = Number.isFinite(asked) && asked > 0 ? asked * 1000 : 6000 * 2 ** (attempt - 1);
    console.warn(`  Wikidata HTTP ${res.status}, attempt ${attempt}, waiting ${(pause / 1000).toFixed(0)} s`);
    await new Promise((r) => setTimeout(r, Math.min(pause, 120_000)));
  }
  throw new Error('Wikidata API failed');
}

const km = (aLat: number, aLon: number, bLat: number, bLon: number): number =>
  Math.hypot((aLat - bLat) * 111.2, (aLon - bLon) * 111.2 * Math.cos((aLat * Math.PI) / 180));

function claimValue(entity: any, prop: string): any {
  const claims: any[] = entity?.claims?.[prop] ?? [];
  // Prefer the preferred rank, then any normal-rank statement.
  const best = claims.find((c) => c.rank === 'preferred') ?? claims.find((c) => c.rank === 'normal');
  return best?.mainsnak?.datavalue?.value;
}

async function resolveSeed(seed: Seed): Promise<WdHit | null> {
  // A seed may pin the entity by id when a name search is ambiguous.
  const found = seed.qid
    ? { search: [{ id: seed.qid, description: 'mountain' }] }
    : await wd({ action: 'wbsearchentities', search: seed.search, language: 'en', type: 'item', limit: '12' });
  // The one-line description screens out lifts, huts, passes and hotels that share a mountain's name.
  const ids: string[] = (found.search ?? [])
    .filter((s: any) => MOUNTAINISH.test(String(s.description ?? '')) && !NOT_A_MOUNTAIN.test(String(s.description ?? '')))
    .map((s: any) => s.id);
  if (ids.length === 0) return null;
  const got = await wd({ action: 'wbgetentities', ids: ids.join('|'), props: 'claims|labels', languages: 'en' });
  let best: (WdHit & { d: number }) | null = null;
  for (const id of ids) {
    const e = got.entities?.[id];
    const c = claimValue(e, 'P625');
    const h = claimValue(e, 'P2044');
    if (!c || !h) continue;
    const elevM = Number(h.amount);
    if (!Number.isFinite(elevM) || elevM < 100 || elevM > 9000) continue;
    const d = km(seed.lat, seed.lon, c.latitude, c.longitude);
    if (d > MATCH_RADIUS_KM) continue;
    if (!best || d < best.d) best = { qid: id, label: e.labels?.en?.value ?? id, lat: c.latitude, lon: c.longitude, elevM, d };
  }
  if (!best) return null;
  return { qid: best.qid, label: best.label, lat: best.lat, lon: best.lon, elevM: best.elevM };
}

async function readCache(): Promise<WdCache> {
  try {
    return JSON.parse(await readFile(WD_CACHE, 'utf8')) as WdCache;
  } catch {
    return {};
  }
}

const round5 = (v: number): number => Math.round(v * 1e5) / 1e5;
const round4 = (v: number): number => Math.round(v * 1e4) / 1e4;

interface Outcome {
  readonly seed: Seed;
  readonly data: MountainData | null;
  readonly reason: string;
}

async function curate(seed: Seed, hit: WdHit): Promise<Outcome> {
  // Pass 1: the window around the summit.
  const t1 = await loadTerrainNode(hit.lon, hit.lat);
  // Wikidata coordinates are often rounded to an arc-minute (a kilometre or more off a summit): snap to the
  // highest tile ground within 1.5 km when that is within the checked tolerance of the listed height.
  const found = findSummit(t1.near, t1.layout.spotX, t1.layout.spotZ, 1500);
  const gap = found.height - hit.elevM;
  const snapped = gap >= -200 && gap <= 45;
  const summit = snapped ? found : findSummit(t1.near, t1.layout.spotX, t1.layout.spotZ, 300);
  const summitPos = worldToLonLat(t1.layout, summit.x, summit.z);
  const snapM = Math.hypot(summit.x - t1.layout.spotX, summit.z - t1.layout.spotZ);
  // A strong start (STRONG_START) first; a mountain with none keeps the best start it has.
  const strongPick = searchStart(t1.near, summit, { radiusM: 2500 });
  const strong = strongPick !== null;
  const pick = strongPick ?? searchStart(t1.near, summit, { radiusM: 2500, strong: false });
  if (!strong) process.stdout.write('[no strong start, relaxed] ');
  if (!pick) return { seed, data: null, reason: 'no start with a long enough fall line and room for gates' };
  const here = pick.spot;
  let startLonLat = worldToLonLat(t1.layout, here.x, here.z);
  startLonLat = { lon: round5(startLonLat.lon), lat: round5(startLonLat.lat) };

  // Pass 2 and 3: centre the window on the middle of the race line and re-check the start there.
  let line = here.fallLine;
  let end = courseEnd(line);
  let centre = worldToLonLat(t1.layout, (here.x + end.x) / 2, (here.z + end.z) / 2);
  let used = { lon: round4(centre.lon), lat: round4(centre.lat) };
  let final: { startX: number; startZ: number; layout: Awaited<ReturnType<typeof loadTerrainNode>>['layout']; near: Awaited<ReturnType<typeof loadTerrainNode>>['near'] } | null = null;
  for (let pass = 0; pass < 3; pass++) {
    const t = await loadTerrainNode(round4(centre.lon), round4(centre.lat));
    used = { lon: round4(centre.lon), lat: round4(centre.lat) };
    const at = lonLatToWorld(t.layout, startLonLat.lon, startLonLat.lat);
    if (!t.near.contains(at.x, at.z, 200)) return { seed, data: null, reason: 'start fell outside the recentred window' };
    // Settle on a start in this window whose race line survives a few metres of nudging.
    const settled = refineStart(t.near, { x: at.x, z: at.z, height: summit.height }, at.x, at.z, strong) ?? (strong ? refineStart(t.near, { x: at.x, z: at.z, height: summit.height }, at.x, at.z, false) : null);
    if (!settled) return { seed, data: null, reason: 'no stable start in the recentred window' };
    const moved = worldToLonLat(t.layout, settled.spot.x, settled.spot.z);
    startLonLat = { lon: round5(moved.lon), lat: round5(moved.lat) };
    const again = lonLatToWorld(t.layout, startLonLat.lon, startLonLat.lat);
    line = startAt(t.near, again.x, again.z).fallLine;
    end = courseEnd(line);
    const mid = { x: (again.x + end.x) / 2, z: (again.z + end.z) / 2 };
    final = { startX: again.x, startZ: again.z, layout: t.layout, near: t.near };
    // Settled when the line's middle is already near the window's centre.
    if (Math.hypot(mid.x, mid.z) < 400) break;
    centre = worldToLonLat(t.layout, mid.x, mid.z);
  }
  if (!final) return { seed, data: null, reason: 'no window' };
  const spot = startAt(final.near, final.startX, final.startZ);
  const quality = assessFallLine(final.near, spot.fallLine);
  const course = buildCourse(spot.fallLine.points);
  const verticalM = Math.round(courseVertical(spot.fallLine));
  if (!course || course.gates.length < 3) return { seed, data: null, reason: 'no race course fits the final fall line' };
  if (verticalM < MIN_VERTICAL_M) return { seed, data: null, reason: `only ${verticalM} m of vertical` };
  const data: MountainData = {
    id: seed.id,
    name: seed.name,
    region: seed.region,
    group: seed.group,
    country: seed.country,
    kind: seed.kind,
    aliases: seed.aliases,
    summit: snapped ? { lat: round5(summitPos.lat), lon: round5(summitPos.lon), elevM: Math.round(hit.elevM) } : { lat: round5(hit.lat), lon: round5(hit.lon), elevM: Math.round(hit.elevM) },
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
    source: `Wikidata ${hit.qid} (CC0)${snapped && snapM > 150 ? `; its coordinate was ${Math.round(snapM)} m from the highest tile ground, so the summit position is that ground` : ''}; tiles: AWS Terrain Tiles`,
    ...(seed.note ? { note: seed.note } : {}),
  };
  return { seed, data, reason: '' };
}

const only = new Set(process.argv.slice(2));
const seeds = SEEDS.filter((s) => (only.size === 0 && !(s.id in LEFT_OUT)) || only.has(s.id));
const cache = await readCache();
await mkdir(dirname(WD_CACHE), { recursive: true });
const outcomes: Outcome[] = [];
for (const seed of seeds) {
  process.stdout.write(`${seed.id.padEnd(18)} `);
  try {
    let hit = cache[seed.id];
    if (hit === undefined) {
      hit = await resolveSeed(seed);
      cache[seed.id] = hit;
      await writeFile(WD_CACHE, JSON.stringify(cache, null, 1));
    }
    if (!hit) {
      console.log('NO WIKIDATA MATCH');
      outcomes.push({ seed, data: null, reason: `no Wikidata entity named "${seed.search}" with coordinates within ${MATCH_RADIUS_KM} km and an elevation` });
      continue;
    }
    const o = await curate(seed, hit);
    outcomes.push(o);
    console.log(o.data ? `${hit.qid} ${hit.label} ${hit.elevM} m -> start ${o.data.start.verticalM} m vertical, ${o.data.start.slopeDeg} deg, heading ${o.data.start.headingDeg}` : `DROPPED: ${o.reason}`);
  } catch (err) {
    console.log(`ERROR ${String(err)}`);
    outcomes.push({ seed, data: null, reason: `error: ${String(err)}` });
  }
}

if (only.size === 0) {
  const kept = outcomes.flatMap((o) => (o.data ? [o.data] : []));
  const body = kept.map((d) => `  ${JSON.stringify(d)},`).join('\n');
  const text = `// Generated by tools/mountain-importer/curate-mountains.ts from tools/mountain-importer/mountain-seeds.ts: do not edit by hand.
// Summit coordinates and heights come from Wikidata (CC0); each start and terrain centre was
// searched on real elevation tiles and is verified by \`npm run check:mountains\`.

import type { MountainData } from './mountains.ts';

export const MOUNTAIN_DATA: readonly MountainData[] = [
${body}
];
`;
  await writeFile(OUT, text);
  console.log(`\nWrote ${kept.length} mountains to ${OUT}`);
  const dropped = outcomes.filter((o) => !o.data);
  if (dropped.length) {
    console.log(`Dropped ${dropped.length}:`);
    for (const o of dropped) console.log(`  ${o.seed.id}: ${o.reason}`);
  }
}
