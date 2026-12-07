// Local search over the mountain list: accent- and case-insensitive, ranked by
// how well the name matches, then by how prominent the mountain is.

import { searchKey, type Mountain } from './data.ts';

export interface SearchHit {
  readonly mountain: Mountain;
  readonly score: number;
}

/**
 * Edit distance counting a swap of two neighbouring letters as one edit
 * (optimal string alignment), with an early exit once it exceeds `max`.
 */
export function boundedLevenshtein(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min((prev[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, (prev2[j - 2] ?? 0) + 1);
      row.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = row;
  }
  return prev[b.length] ?? max + 1;
}

/** How well `key` (already a search key) matches the query; 0 means no match. */
export function matchScore(query: string, key: string): number {
  if (!query) return 0;
  if (key === query) return 1000;
  // Whole words beat bare prefixes: "fuji" is Mount Fuji before Fujiten.
  if (key.startsWith(`${query} `)) return 900;
  if (` ${key} `.includes(` ${query} `)) return 850;
  if (key.startsWith(query)) return 800;
  const words = key.split(' ');
  if (words.some((w) => w.startsWith(query))) return 650;
  const qWords = query.split(' ').filter(Boolean);
  if (qWords.length > 1 && qWords.every((q) => words.some((w) => w.startsWith(q)))) return 550;
  if (key.includes(query)) return 400;
  // One typo in a word of five letters or more ("whistlr", "kitzbuhel").
  if (qWords.length === 1 && query.length >= 5) {
    for (const w of words) {
      const stem = w.slice(0, query.length);
      if (boundedLevenshtein(query, w, 1) <= 1 || (w.length > query.length && boundedLevenshtein(query, stem, 1) <= 1)) return 250;
    }
  }
  return 0;
}

export function searchMountains(query: string, list: readonly Mountain[], limit = 8): SearchHit[] {
  const q = searchKey(query);
  if (!q) return [];
  const hits: SearchHit[] = [];
  for (const m of list) {
    let s = matchScore(q, m.key);
    // A ski town or range a featured mountain belongs to finds it too, a little behind a name match.
    if (m.aliases) for (const a of m.aliases) s = Math.max(s, Math.round(matchScore(q, a) * 0.95));
    // Prominence breaks ties within a match tier and never jumps a tier.
    if (s > 0) hits.push({ mountain: m, score: s * 100_000 + Math.min(99_999, m.priority) });
  }
  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, limit);
}
