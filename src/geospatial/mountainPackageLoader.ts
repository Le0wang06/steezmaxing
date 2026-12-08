// Fetches a mountain's data package (public/mountains/<id>.json) when that mountain loads.
//
// Nothing imports this file statically: the game reaches it with `await import('./geospatial/mountainPackageLoader.ts')`
// when a mountain loads, so it and the package code stay out of the main chunk, and the packages themselves are
// plain files the browser fetches (never bundled). A mountain with no package, a missing file or a package this
// build cannot read gives `null`: the game rides the terrain as before.

import { validateMountainPackage, type MountainPackage } from './mountainPackage.ts';

const FETCH_TIMEOUT_MS = 15_000;
const cache = new Map<string, Promise<MountainPackage | null>>();

export interface PackageIndexEntry {
  readonly id: string;
  readonly name: string;
  readonly pistes: number;
  readonly lifts: number;
  readonly areas: number;
  readonly bytes: number;
  readonly gzipBytes: number;
}

export interface PackageIndex {
  readonly schema: number;
  readonly generated: string;
  readonly attribution: readonly string[];
  readonly mountains: readonly PackageIndexEntry[];
}

/** Ids are slugs; anything else never reaches a URL. */
export function isPackageId(id: string): boolean {
  return /^[a-z0-9][a-z0-9-]*$/.test(id);
}

export function packageUrl(id: string, baseUrl: string = import.meta.env.BASE_URL): string {
  return `${baseUrl}mountains/${id}.json`;
}

async function fetchPackage(id: string, signal: AbortSignal | undefined, baseUrl: string): Promise<MountainPackage | null> {
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const res = await fetch(packageUrl(id, baseUrl), { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Mountain package ${id}: HTTP ${res.status}`);
  // A dev server answers an unknown path with index.html: that is "no package", not a broken one.
  if (!(res.headers.get('content-type') ?? '').includes('json')) return null;
  const parsed: unknown = await res.json();
  const problems = validateMountainPackage(parsed);
  if (problems.length > 0) throw new Error(`Mountain package ${id} is not usable: ${problems.slice(0, 3).join('; ')}`);
  return parsed as MountainPackage;
}

/**
 * The package for a mountain id, fetched once per page. Null when the mountain has none.
 * Rejects on a network failure or a package that fails validation; a rejected load is not cached, so a retry asks again.
 */
export function loadMountainPackage(id: string, signal?: AbortSignal, baseUrl: string = import.meta.env.BASE_URL): Promise<MountainPackage | null> {
  if (!isPackageId(id)) return Promise.resolve(null);
  let hit = cache.get(id);
  if (!hit) {
    hit = fetchPackage(id, signal, baseUrl);
    cache.set(id, hit);
    hit.catch(() => cache.delete(id));
  }
  return hit;
}

/** public/mountains/index.json: which mountains have a package and how big each is. Null when there is none. */
export async function loadPackageIndex(signal?: AbortSignal, baseUrl: string = import.meta.env.BASE_URL): Promise<PackageIndex | null> {
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const res = await fetch(`${baseUrl}mountains/index.json`, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!res.ok || !(res.headers.get('content-type') ?? '').includes('json')) return null;
  return (await res.json()) as PackageIndex;
}
