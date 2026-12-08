// Polite OpenStreetMap queries through the Overpass API, for the importer only (never the game).
//
// - one request at a time, a pause before each network request, a timeout, bounded retries with
//   growing waits (and the server's Retry-After when it sends one);
// - a generic User-Agent that names the tool and nothing else;
// - every answer cached under .cache/osm/ (git-ignored) keyed by the query text, so a re-run, or a
//   re-build of the packages, makes no request at all unless --refresh asks for one;
// - the endpoint is configurable (--endpoint or OVERPASS_URL). The defaults are two public instances the
//   OpenStreetMap wiki lists without a request limit (private.coffee, then VK Maps, tried in turn when
//   one is down) and, only as a last resort, overpass-api.de: that server says it is for the OpenStreetMap
//   community only and discourages apps. Large runs should tell the operators first.
//
// OpenStreetMap data is ODbL 1.0: © OpenStreetMap contributors (https://www.openstreetmap.org/copyright).

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const OSM_CACHE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.cache', 'osm');
/**
 * dresel.systems runs one free instance per world region (no key; it asks for a User-Agent that names the app). An instance
 * only knows its own region, and a wrong-region question comes back as a silent empty answer, so a regional instance is used
 * only for a box that lies wholly inside a conservative box for that region (Europe checked against two mountains and North
 * America against one: the same elements as the other servers gave).
 */
interface Region {
  readonly name: string;
  readonly endpoint: string;
  readonly box: Bbox;
}
export const REGIONS: readonly Region[] = [
  { name: 'Europe', endpoint: 'https://ovp.dresel.systems/api/interpreter', box: { south: 36, west: -11, north: 66, east: 30 } },
  // Continental US, Canada and Alaska; Hawaii and Mexico are left to the general servers.
  { name: 'North America', endpoint: 'https://ovp.dresel.systems/api-na/interpreter', box: { south: 25, west: -168, north: 72, east: -52 } },
];
export function regionalEndpoint(box: Bbox): string | undefined {
  return REGIONS.find((r) => box.south >= r.box.south && box.north <= r.box.north && box.west >= r.box.west && box.east <= r.box.east)?.endpoint;
}

export const DEFAULT_ENDPOINTS = [
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.vk.com/osm/tools/overpass/api/interpreter',
  // Last resort: the community server asks apps to stay away, and this is a one-off offline build of a few dozen small queries.
  'https://overpass-api.de/api/interpreter',
];
export const USER_AGENT = 'steezmaxing-mountain-importer/1.0';
const REQUEST_GAP_MS = 5000;
const CLIENT_TIMEOUT_MS = 150_000;
const SERVER_TIMEOUT_S = 120;
const MAX_ATTEMPTS = 6;

export interface Bbox {
  readonly south: number;
  readonly west: number;
  readonly north: number;
  readonly east: number;
}

export interface OverpassNode {
  readonly lat: number;
  readonly lon: number;
}

export interface OverpassMember {
  readonly type: 'node' | 'way' | 'relation';
  readonly ref: number;
  readonly role: string;
  readonly geometry?: readonly OverpassNode[];
}

export interface OverpassElement {
  readonly type: 'way' | 'relation' | 'node';
  readonly id: number;
  readonly tags?: Readonly<Record<string, string>>;
  readonly geometry?: readonly OverpassNode[];
  readonly members?: readonly OverpassMember[];
}

export interface OverpassResult {
  readonly elements: readonly OverpassElement[];
  /** When OpenStreetMap's database behind this answer was last updated (the server's `timestamp_osm_base`). */
  readonly dataTimestamp: string;
  /** The day this answer was fetched. */
  readonly queried: string;
  readonly cached: boolean;
}

const LIFT_REGEX = '^(cable_car|gondola|mixed_lift|chair_lift|drag_lift|t-bar|j-bar|platter|rope_tow|magic_carpet|zip_line|goods)$';

/** The one query: downhill pistes, lifts and winter sports areas inside a box, with geometry and tags. */
export function buildQuery(box: Bbox): string {
  const b = [box.south, box.west, box.north, box.east].map((v) => v.toFixed(5)).join(',');
  return `[out:json][timeout:${SERVER_TIMEOUT_S}][bbox:${b}];
(
  way["piste:type"="downhill"];
  relation["piste:type"="downhill"];
  way["aerialway"~"${LIFT_REGEX}"];
  way["landuse"="winter_sports"];
  relation["landuse"="winter_sports"];
);
out geom tags;`;
}

let lastRequest = 0;
/** Index of the endpoint that answered last: later queries start there, so a server that is down is asked once per run. */
let preferred = 0;
let preferredFor = '';
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export interface FetchOptions {
  readonly endpoint?: string;
  /** Ignore the cache and ask again. */
  readonly refresh?: boolean;
  readonly cacheDir?: string;
}

interface CacheFile {
  readonly queried: string;
  readonly endpoint: string;
  readonly dataTimestamp: string;
  readonly elements: readonly OverpassElement[];
}

const today = (): string => new Date().toISOString().slice(0, 10);

/** Runs the query for a box, from the cache when it is there. One request at a time, politely. */
export async function fetchOsm(box: Bbox, options: FetchOptions = {}): Promise<OverpassResult> {
  const query = buildQuery(box);
  const dir = options.cacheDir ?? OSM_CACHE_DIR;
  const file = join(dir, `${createHash('sha1').update(query).digest('hex').slice(0, 16)}.json`);
  if (!options.refresh) {
    try {
      const hit = JSON.parse(await readFile(file, 'utf8')) as CacheFile;
      return { elements: hit.elements, dataTimestamp: hit.dataTimestamp, queried: hit.queried, cached: true };
    } catch {
      // Not cached yet.
    }
  }
  const pinned = options.endpoint ?? process.env['OVERPASS_URL'];
  const endpoints = pinned ? [pinned] : regionalEndpoint(box) ? [regionalEndpoint(box)!, ...DEFAULT_ENDPOINTS] : DEFAULT_ENDPOINTS;
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const wait = lastRequest + REQUEST_GAP_MS * attempt - Date.now();
    if (wait > 0) await pause(wait);
    lastRequest = Date.now();
    const start = preferredFor === endpoints.join() ? preferred : 0;
    const slot = (start + attempt - 1) % endpoints.length;
    const endpoint = endpoints[slot]!;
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
      // An overloaded or broken server answers 200 with an XML error page.
      if (raw.trimStart().startsWith('<')) throw new Error(`error page: ${(/<strong[^>]*>Error<\/strong>:([^<]*)/.exec(raw)?.[1] ?? raw.slice(0, 80)).trim()}`);
      const body = JSON.parse(raw) as { elements?: OverpassElement[]; osm3s?: { timestamp_osm_base?: string }; remark?: string };
      if (body.remark && /error|timed out|out of memory/i.test(body.remark)) throw new Error(`Overpass remark: ${body.remark}`);
      if (!Array.isArray(body.elements)) throw new Error('answer has no elements array');
      const out: CacheFile = {
        queried: today(),
        endpoint: new URL(endpoint).host,
        dataTimestamp: body.osm3s?.timestamp_osm_base ?? '',
        elements: body.elements,
      };
      preferred = slot;
      preferredFor = endpoints.join();
      await mkdir(dir, { recursive: true });
      await writeFile(`${file}.part`, JSON.stringify(out));
      await rename(`${file}.part`, file);
      return { elements: out.elements, dataTimestamp: out.dataTimestamp, queried: out.queried, cached: false };
    } catch (err) {
      lastError = err;
      console.warn(`  Overpass attempt ${attempt}/${MAX_ATTEMPTS} (${new URL(endpoint).host}) failed: ${String(err)}`);
      await pause(Math.min(3000 * 2 ** (attempt - 1), 30_000));
    }
  }
  throw new Error(`Overpass query failed after ${MAX_ATTEMPTS} attempts: ${String(lastError)}`);
}
