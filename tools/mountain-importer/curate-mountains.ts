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
// printed with the reason. The start search itself is startPipeline.ts, shared with
// import-mountain.ts. Wikidata is asked politely: one request at a time, a pause between
// requests, a generic User-Agent (no person named). Tiles come from the
// git-ignored on-disk cache (tools/mountain-importer/nodeTiles.ts).

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MountainData } from '../../src/geospatial/mountainTypes.ts';
import { MOUNTAIN_DATA } from '../../src/geospatial/mountainData.ts';
import { writeMountainData, MOUNTAIN_DATA_PATH } from './mountainDataFile.ts';
import { settleStart } from './startPipeline.ts';
import { LEFT_OUT, SEEDS, type Seed } from './mountain-seeds.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const WD_CACHE = join(ROOT, '.cache', 'wikidata.json');
const API = 'https://www.wikidata.org/w/api.php';
const USER_AGENT = 'steezmaxing-data-build/0.1 (open-source browser game; offline data build)';
const REQUEST_GAP_MS = 2000;
const MATCH_RADIUS_KM = 12;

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

interface Outcome {
  readonly seed: Seed;
  readonly data: MountainData | null;
  readonly reason: string;
}

async function curate(seed: Seed, hit: WdHit): Promise<Outcome> {
  const settled = await settleStart({ lon: hit.lon, lat: hit.lat, elevM: hit.elevM });
  if (!settled.ok) return { seed, data: null, reason: settled.reason };
  if (!settled.strong) process.stdout.write('[no strong start, relaxed] ');
  const data: MountainData = {
    id: seed.id,
    name: seed.name,
    region: seed.region,
    group: seed.group,
    country: seed.country,
    kind: seed.kind,
    aliases: seed.aliases,
    summit: settled.summit,
    start: settled.start,
    center: settled.center,
    source: `Wikidata ${hit.qid} (CC0)${settled.snapped && settled.snapM > 150 ? `; its coordinate was ${Math.round(settled.snapM)} m from the highest tile ground, so the summit position is that ground` : ''}; tiles: AWS Terrain Tiles`,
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
  // Keep the `osm` summaries build-packages.ts added to mountains this run curates again.
  const before = new Map(MOUNTAIN_DATA.map((m) => [m.id, m.osm] as const));
  const kept = outcomes.flatMap((o) => (o.data ? [{ ...o.data, ...(before.get(o.data.id) ? { osm: before.get(o.data.id)! } : {}) }] : []));
  await writeMountainData(kept);
  console.log(`\nWrote ${kept.length} mountains to ${MOUNTAIN_DATA_PATH}`);
  const dropped = outcomes.filter((o) => !o.data);
  if (dropped.length) {
    console.log(`Dropped ${dropped.length}:`);
    for (const o of dropped) console.log(`  ${o.seed.id}: ${o.reason}`);
  }
}
