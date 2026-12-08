/** Small seeded PRNG (mulberry32): same seed, same sequence, in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Stable 32-bit seed from a lat/lon pair, so a spot always grows the same forest. */
export function seedFromLonLat(lon: number, lat: number): number {
  const a = Math.round(lon * 1e4) | 0;
  const b = Math.round(lat * 1e4) | 0;
  return (Math.imul(a, 73856093) ^ Math.imul(b, 19349663)) >>> 0;
}
