// Main-thread time the terrain spends per frame, by kind of work, so hitches
// can be found and blamed. The streamer opens a frame in update(), adds the
// time of each piece of work to a span, and closes the frame; work that runs
// between frames (worker replies landing) is carried into the next frame,
// since that is the frame it delays.
//
// Allocation-free while recording: fixed typed arrays, a fixed histogram and
// a fixed list of the worst frames. Reading the report allocates.

/** Kinds of main-thread terrain work. */
export const TERRAIN_SPANS = [
  /** Choosing tiles, node levels and requests (the per-frame bookkeeping). */
  'plan',
  /** Worker replies landing: tiles into the field, bakes kept, corridors re-cleared. */
  'reply',
  /** Asking the worker for fetches and bakes (posting the messages). */
  'request',
  /** Creating a tile's textures (with their upload) and material. */
  'attach',
  /** Pointing pooled node meshes at a tile's bake for a changed level of detail. */
  'nodes',
  /** Creating a tile's forest meshes. */
  'trees',
  /** Dropping far tiles: freeing their geometry, textures and forests. */
  'drop',
  /** Moving the physics heightmap under the rider. */
  'physics',
  /** The zoom-10 backdrop and its coverage mask. */
  'far',
] as const;

export type TerrainSpan = (typeof TERRAIN_SPANS)[number];

const SPAN_COUNT = TERRAIN_SPANS.length;
/** Histogram bucket upper edges, ms; the last bucket is everything above the final edge. */
export const PROBE_BUCKETS_MS = [0.25, 0.5, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 25, 50] as const;
const WORST_KEPT = 24;

export interface ProbeFrame {
  /** performance.now() when the frame's update started. */
  readonly t: number;
  readonly totalMs: number;
  readonly spans: Readonly<Record<TerrainSpan, number>>;
  /** What happened in that frame. */
  readonly attached: number;
  readonly nodesFilled: number;
  readonly treesBuilt: number;
  readonly physicsSwaps: number;
}

export interface ProbeReport {
  readonly frames: number;
  /** Frames whose terrain work went over 1.5 ms (the budget) and over 4 ms. */
  readonly overBudget: number;
  readonly over4ms: number;
  readonly maxMs: number;
  readonly p50Ms: number;
  readonly p99Ms: number;
  /** Total and worst single-frame ms per span over the whole session. */
  readonly spanTotalMs: Readonly<Record<TerrainSpan, number>>;
  readonly spanMaxMs: Readonly<Record<TerrainSpan, number>>;
  readonly histogram: ReadonlyArray<{ readonly upToMs: number; readonly frames: number }>;
  /** The slowest frames, slowest first. */
  readonly worst: readonly ProbeFrame[];
}

export class TerrainProbe {
  private frames = 0;
  private readonly hist = new Float64Array(PROBE_BUCKETS_MS.length + 1);
  private readonly spanTotal = new Float64Array(SPAN_COUNT);
  private readonly spanMax = new Float64Array(SPAN_COUNT);
  private readonly cur = new Float64Array(SPAN_COUNT);
  /** Time recorded between frames, carried into the next one. */
  private readonly carry = new Float64Array(SPAN_COUNT);
  private open = false;
  private frameT = 0;
  private counts = { attached: 0, nodesFilled: 0, treesBuilt: 0, physicsSwaps: 0 };
  // Worst frames: totals and their records (records allocate only when a frame enters the list).
  private readonly worstTotal = new Float64Array(WORST_KEPT);
  private readonly worst: Array<ProbeFrame | null> = new Array<ProbeFrame | null>(WORST_KEPT).fill(null);
  private overBudget = 0;
  private over4 = 0;
  private maxMs = 0;
  /** Optional per-frame log for measurement runs: [t, total, ...spans] per frame, a ring. */
  private logData: Float64Array | null = null;
  private logCap = 0;
  private logLen = 0;
  private logHead = 0;

  /** Keeps every frame's record (the last `capacity` frames) for a measurement run. */
  enableLog(capacity: number): void {
    if (!Number.isInteger(capacity) || capacity <= 0) throw new Error(`Probe log capacity must be a positive integer, got ${capacity}`);
    this.logCap = capacity;
    this.logData = new Float64Array(capacity * (SPAN_COUNT + 2));
    this.logLen = 0;
    this.logHead = 0;
  }

  /** The logged frames, oldest first: empty unless enableLog() was called. */
  log(): ProbeFrame[] {
    const d = this.logData;
    if (!d) return [];
    const out: ProbeFrame[] = [];
    const w = SPAN_COUNT + 2;
    for (let n = 0; n < this.logLen; n++) {
      const r = ((this.logHead - this.logLen + n + this.logCap) % this.logCap) * w;
      const spans = {} as Record<TerrainSpan, number>;
      TERRAIN_SPANS.forEach((sp, k) => (spans[sp] = round3(d[r + 2 + k] ?? 0)));
      out.push({ t: round3(d[r] ?? 0), totalMs: round3(d[r + 1] ?? 0), spans, attached: 0, nodesFilled: 0, treesBuilt: 0, physicsSwaps: 0 });
    }
    return out;
  }

  /** Starts a frame (update()). */
  begin(t: number): void {
    this.open = true;
    this.frameT = t;
    for (let k = 0; k < SPAN_COUNT; k++) {
      this.cur[k] = this.carry[k] ?? 0;
      this.carry[k] = 0;
    }
    this.counts.attached = 0;
    this.counts.nodesFilled = 0;
    this.counts.treesBuilt = 0;
    this.counts.physicsSwaps = 0;
  }

  /** Adds `ms` of work to a span: to the open frame, or to the next frame when none is open. */
  add(span: TerrainSpan, ms: number): void {
    const k = TERRAIN_SPANS.indexOf(span);
    if (this.open) this.cur[k] = (this.cur[k] ?? 0) + ms;
    else this.carry[k] = (this.carry[k] ?? 0) + ms;
  }

  count(what: 'attached' | 'nodesFilled' | 'treesBuilt' | 'physicsSwaps', n = 1): void {
    this.counts[what] += n;
  }

  /** Closes the frame and files it. */
  end(): void {
    if (!this.open) return;
    this.open = false;
    let total = 0;
    for (let k = 0; k < SPAN_COUNT; k++) {
      const v = this.cur[k] ?? 0;
      total += v;
      this.spanTotal[k] = (this.spanTotal[k] ?? 0) + v;
      if (v > (this.spanMax[k] ?? 0)) this.spanMax[k] = v;
    }
    this.frames++;
    const d = this.logData;
    if (d) {
      const r = this.logHead * (SPAN_COUNT + 2);
      d[r] = this.frameT;
      d[r + 1] = total;
      for (let k = 0; k < SPAN_COUNT; k++) d[r + 2 + k] = this.cur[k] ?? 0;
      this.logHead = (this.logHead + 1) % this.logCap;
      if (this.logLen < this.logCap) this.logLen++;
    }
    let b = 0;
    while (b < PROBE_BUCKETS_MS.length && total > (PROBE_BUCKETS_MS[b] ?? Infinity)) b++;
    this.hist[b] = (this.hist[b] ?? 0) + 1;
    if (total > 1.5) this.overBudget++;
    if (total > 4) this.over4++;
    if (total > this.maxMs) this.maxMs = total;
    // Replace the least-slow kept frame when this one is slower.
    let slot = 0;
    for (let k = 1; k < WORST_KEPT; k++) if ((this.worstTotal[k] ?? 0) < (this.worstTotal[slot] ?? 0)) slot = k;
    if (total > (this.worstTotal[slot] ?? 0)) {
      this.worstTotal[slot] = total;
      this.worst[slot] = this.snapshot(total);
    }
  }

  private snapshot(total: number): ProbeFrame {
    const spans = {} as Record<TerrainSpan, number>;
    TERRAIN_SPANS.forEach((s, k) => (spans[s] = round3(this.cur[k] ?? 0)));
    return { t: round3(this.frameT), totalMs: round3(total), spans, ...this.counts };
  }

  /** Forgets everything recorded (a new measurement starts). */
  reset(): void {
    this.frames = 0;
    this.hist.fill(0);
    this.spanTotal.fill(0);
    this.spanMax.fill(0);
    this.worstTotal.fill(0);
    this.worst.fill(null);
    this.overBudget = 0;
    this.over4 = 0;
    this.maxMs = 0;
  }

  report(): ProbeReport {
    const spanTotalMs = {} as Record<TerrainSpan, number>;
    const spanMaxMs = {} as Record<TerrainSpan, number>;
    TERRAIN_SPANS.forEach((s, k) => {
      spanTotalMs[s] = round3(this.spanTotal[k] ?? 0);
      spanMaxMs[s] = round3(this.spanMax[k] ?? 0);
    });
    const histogram = Array.from(this.hist, (frames, k) => ({ upToMs: PROBE_BUCKETS_MS[k] ?? 1e9, frames }));
    return {
      frames: this.frames,
      overBudget: this.overBudget,
      over4ms: this.over4,
      maxMs: round3(this.maxMs),
      p50Ms: this.quantile(0.5),
      p99Ms: this.quantile(0.99),
      spanTotalMs,
      spanMaxMs,
      histogram,
      worst: this.worst.filter((f): f is ProbeFrame => f !== null).sort((a, b) => b.totalMs - a.totalMs),
    };
  }

  /** Upper bucket edge holding quantile q (a histogram bound, not an exact value). */
  private quantile(q: number): number {
    const target = q * this.frames;
    let seen = 0;
    for (let k = 0; k < this.hist.length; k++) {
      seen += this.hist[k] ?? 0;
      if (seen >= target && this.frames > 0) return PROBE_BUCKETS_MS[k] ?? 1e9;
    }
    return 0;
  }
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}
