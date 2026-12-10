// node tools/terrain/fetch-pistes.ts [id ...] [--all] [--refresh] [--endpoint <url>]
//
// Bakes public/trails/<id>.json for each curated mountain (src/terrain/pisteData.ts): the OpenStreetMap
// downhill pistes, terrain parks and lifts inside the window the game loads, in the game's metres, piste
// lines turned downhill on the game's own (refined) ground. The game reads these files; it never asks
// OpenStreetMap anything at runtime.
//
// Polite to Overpass: one request at a time with at least 5 s between them, a timeout, bounded retries with
// growing waits (and the server's Retry-After), a generic User-Agent naming the tool and nothing else, and every
// answer cached under .cache/osm-trails/ (git-ignored), so a re-run asks nothing unless --refresh says so. The
// endpoints are the importer's (tools/mountain-importer/overpass.ts): a regional instance where the box lies
// inside one, then the public instances the OpenStreetMap wiki lists.
//
// By default only mountains whose data package (public/mountains/<id>.json) found pistes or lifts in the same
// window are asked (the rest have none mapped); --all asks for every curated mountain.
//
// OpenStreetMap data is ODbL 1.0: © OpenStreetMap contributors (https://www.openstreetmap.org/copyright).

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { MOUNTAIN_DATA } from '../../src/geospatial/mountainData.ts';
import { validatePisteFile } from '../../src/terrain/pisteData.ts';
import { windowBbox } from '../mountain-importer/osmPackage.ts';
import { DEFAULT_ENDPOINTS, regionalEndpoint, type Bbox, type OverpassElement } from '../mountain-importer/overpass.ts';
import { bakeElements, bakeQuery, pisteFile } from './pisteBake.ts';
import { loadGameTerrain } from './tiles.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const TRAILS_DIR = join(ROOT, 'public', 'trails');
const CACHE_DIR = join(ROOT, '.cache', 'osm-trails');
const USER_AGENT = 'steezmaxing-trail-baker/1.0';
const REQUEST_GAP_MS = 5000;
const CLIENT_TIMEOUT_MS = 150_000;
const MAX_ATTEMPTS = 6;

const args = process.argv.slice(2);
const flag = (name: string): boolean => args.includes(`--${name}`);
const endpointAt = args.indexOf('--endpoint');
const pinned = endpointAt >= 0 ? args[endpointAt + 1] : process.env['OVERPASS_URL'];
const ids = new Set(args.filter((a, i) => !a.startsWith('--') && (endpointAt < 0 || i !== endpointAt + 1)));
const today = new Date().toISOString().slice(0, 10);

interface Answer {
  readonly queried: string;
  readonly dataTimestamp: string;
  readonly elements: readonly OverpassElement[];
  readonly cached: boolean;
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
let lastRequest = 0;

async function ask(box: Bbox): Promise<Answer> {
  const query = bakeQuery(box);
  const file = join(CACHE_DIR, `${createHash('sha1').update(query).digest('hex').slice(0, 16)}.json`);
  if (!flag('refresh') && existsSync(file)) {
    const hit = JSON.parse(await readFile(file, 'utf8')) as Omit<Answer, 'cached'>;
    return { ...hit, cached: true };
  }
  const regional = regionalEndpoint(box);
  const endpoints = pinned ? [pinned] : regional ? [regional, ...DEFAULT_ENDPOINTS] : DEFAULT_ENDPOINTS;
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const wait = lastRequest + REQUEST_GAP_MS * attempt - Date.now();
    if (wait > 0) await pause(wait);
    lastRequest = Date.now();
    const endpoint = endpoints[(attempt - 1) % endpoints.length]!;
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'User-Agent': USER_AGENT, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: `data=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(CLIENT_TIMEOUT_MS),
      });
      if (!res.ok) {
        const asked = Number(res.headers.get('retry-after'));
        if (Number.isFinite(asked) && asked > 0) await pause(Math.min(asked, 120) * 1000);
        throw new Error(`HTTP ${res.status}`);
      }
      const raw = await res.text();
      if (raw.trimStart().startsWith('<')) throw new Error('the server answered with an error page');
      const body = JSON.parse(raw) as { elements?: OverpassElement[]; osm3s?: { timestamp_osm_base?: string }; remark?: string };
      if (body.remark && /error|timed out|out of memory/i.test(body.remark)) throw new Error(`Overpass remark: ${body.remark}`);
      if (!Array.isArray(body.elements)) throw new Error('the answer has no elements array');
      const out = { queried: today, dataTimestamp: body.osm3s?.timestamp_osm_base ?? '', elements: body.elements };
      await mkdir(CACHE_DIR, { recursive: true });
      await writeFile(`${file}.part`, JSON.stringify(out));
      await rename(`${file}.part`, file);
      return { ...out, cached: false };
    } catch (err) {
      lastError = err;
      console.warn(`  attempt ${attempt}/${MAX_ATTEMPTS} (${new URL(endpoint).host}) failed: ${String(err)}`);
      await pause(Math.min(3000 * 2 ** (attempt - 1), 30_000));
    }
  }
  throw new Error(`Overpass query failed after ${MAX_ATTEMPTS} attempts: ${String(lastError)}`);
}

async function hasPackageData(id: string): Promise<boolean> {
  try {
    const pkg = JSON.parse(await readFile(join(ROOT, 'public', 'mountains', `${id}.json`), 'utf8')) as { stats?: { pistes?: number; lifts?: number } };
    return (pkg.stats?.pistes ?? 0) > 0 || (pkg.stats?.lifts ?? 0) > 0;
  } catch {
    return false;
  }
}

await mkdir(TRAILS_DIR, { recursive: true });
const failed: string[] = [];
for (const m of MOUNTAIN_DATA) {
  if (ids.size > 0 && !ids.has(m.id)) continue;
  if (ids.size === 0 && !flag('all') && !(await hasPackageData(m.id))) continue;
  process.stdout.write(`${m.id.padEnd(18)} `);
  const terrain = await loadGameTerrain(m.center.lon, m.center.lat);
  const near = terrain.near;
  const bounds = { minX: near.originX, maxX: near.originX + near.extent, minZ: near.originZ, maxZ: near.originZ + near.extent };
  let answer: Answer;
  try {
    answer = await ask(windowBbox(terrain.layout, bounds));
  } catch (err) {
    // One unreachable server must not cost the other mountains: say so, go on, re-run later (answers are cached).
    console.log(`FAILED ${String(err)}`);
    failed.push(m.id);
    continue;
  }
  const { runs, lifts } = bakeElements(answer.elements, terrain.layout, bounds, near);
  const target = join(TRAILS_DIR, `${m.id}.json`);
  if (!runs.some((r) => !r.area)) {
    console.log(`${answer.cached ? 'cache' : 'fetch'}  no piste lines: no file (the game lays its generated lines)`);
    await rm(target, { force: true });
    continue;
  }
  const file = pisteFile({ id: m.id, frame: m.center, generated: today, query: bakeQuery(windowBbox(terrain.layout, bounds)), queried: answer.queried, dataTimestamp: answer.dataTimestamp, runs, lifts });
  const problems = validatePisteFile(file);
  if (problems.length > 0) throw new Error(`${m.id}: ${problems.join('; ')}`);
  const json = JSON.stringify(file);
  await writeFile(target, json);
  const named = new Set(runs.filter((r) => r.name && !r.area).map((r) => r.name)).size;
  const parks = runs.filter((r) => r.park).length;
  console.log(`${answer.cached ? 'cache' : 'fetch'}  ${String(runs.filter((r) => !r.area).length).padStart(3)} lines (${named} names)  ${String(runs.filter((r) => r.area).length).padStart(2)} areas  ${parks} park  ${String(lifts.length).padStart(2)} lifts  ${(json.length / 1024).toFixed(1)} kB (gzip ${(gzipSync(json).length / 1024).toFixed(1)})`);
}

const files = (await readdir(TRAILS_DIR)).filter((f) => f.endsWith('.json'));
let bytes = 0;
let gz = 0;
for (const f of files) {
  const raw = await readFile(join(TRAILS_DIR, f));
  bytes += raw.length;
  gz += gzipSync(raw).length;
}
console.log(`\n${files.length} files in ${TRAILS_DIR}: ${(bytes / 1024).toFixed(0)} kB, gzip ${(gz / 1024).toFixed(0)} kB`);
if (failed.length) {
  console.error(`${failed.length} mountains got no answer: ${failed.join(', ')}. Run again; answers already fetched are cached.`);
  process.exitCode = 1;
}
