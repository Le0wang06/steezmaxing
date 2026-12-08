// Frame-time probe, on with ?perf=1 (off, it is one URL check at start-up).
//
// Per frame it records the requestAnimationFrame interval, the main-thread time
// up to the render being submitted (split into the game update and the render
// call), GPU time where EXT_disjoint_timer_query_webgl2 is exposed,
// renderer.info (draw calls, triangles, programs, geometries, textures), the JS
// heap where Chrome reports it, shader links and the time the main thread waits
// on them, texture and buffer uploads, and what the game was doing (state,
// rider, next gate, quality level, terrain streaming counters). Long tasks and
// long animation frames come from PerformanceObserver.
//
// It wraps World.render and a few WebGL calls (program link and status, texture
// and buffer uploads) to time them; nothing else in the game changes. Tests and
// the benchmark read it through window.__steez.perf (summary, hitches, frames,
// reset), registered once the game's debug hook exists.

import type { WebGLRenderer } from 'three';
import { countOver, distribution, HITCH_MS, rounded, SEVERE_MS, slope, type Distribution } from './stats.ts';

/** True when the page asked for the probe (`?perf=1`). */
export function perfRequested(search: string): boolean {
  return new URLSearchParams(search).get('perf') === '1';
}

/** What the probe needs from the world: its renderer, its once-per-frame render, and its streaming figures. */
export interface ProbeTarget {
  readonly renderer: WebGLRenderer;
  render(draw?: boolean): void;
  stats(): Record<string, unknown>;
}

const COLUMNS = [
  't',
  'frameMs',
  'beginLagMs',
  'preRenderMs',
  'renderMs',
  'cpuMs',
  'gpuMs',
  'calls',
  'triangles',
  'programs',
  'geometries',
  'textures',
  'heapMB',
  'riding',
  'quality',
  'speedKmh',
  'riderTime',
  'mode',
  'nextGate',
  'compileMs',
  'linked',
  'texUploadMs',
  'texUploads',
  'bufUploadMs',
  'bufUploadKB',
  'physicsRebuilds',
  'farRebuilds',
  'tilesHeld',
  'bakesDone',
] as const;
export type Column = (typeof COLUMNS)[number];

/** Frames held per measured window (over 9 minutes at 120 Hz); later frames are counted but not kept. */
const CAPACITY = 1 << 16;
const QUALITY_CODE: Readonly<Record<string, number>> = { low: 0, medium: 1, high: 2 };
const QUALITY_NAME = ['low', 'medium', 'high'] as const;
const MODE_CODE: Readonly<Record<string, number>> = { ground: 0, air: 1, crashed: 2 };
const MAX_ENTRIES = 4000;

export interface LongEntry {
  /** ms since the window started. */
  readonly start: number;
  readonly duration: number;
  /** Long animation frames: the slowest scripts in it (invoker and function). */
  readonly scripts: readonly string[];
}

export interface Hitch {
  readonly frame: number;
  /** Seconds since the window started. */
  readonly t: number;
  readonly frameMs: number;
  readonly cpuMs: number;
  readonly preRenderMs: number;
  readonly renderMs: number;
  readonly gpuMs: number | null;
  readonly causes: readonly string[];
  readonly newPrograms: readonly string[];
  readonly compileMs: number;
  readonly texUploads: number;
  readonly texUploadMs: number;
  readonly bufUploadKB: number;
  readonly heapDeltaMB: number | null;
  readonly longTasks: readonly LongEntry[];
  readonly rider: { readonly mode: string; readonly speedKmh: number; readonly time: number; readonly nextGate: number };
  readonly quality: string;
}

export interface PerfSummary {
  readonly frames: number;
  readonly ridingFrames: number;
  readonly seconds: number;
  readonly truncated: boolean;
  readonly fps: number;
  readonly frameMs: Distribution;
  readonly cpuMs: Distribution;
  readonly preRenderMs: Distribution;
  readonly renderMs: Distribution;
  readonly gpuMs: Distribution | null;
  readonly framesOver: { readonly ms8_3: number; readonly ms16_7: number; readonly ms25: number; readonly ms50: number };
  readonly drawCalls: Distribution;
  readonly triangles: Distribution;
  readonly programs: { readonly start: number; readonly end: number };
  readonly geometries: { readonly start: number; readonly end: number; readonly max: number };
  readonly textures: { readonly start: number; readonly end: number; readonly max: number };
  readonly heapMB: { readonly start: number; readonly end: number; readonly min: number; readonly max: number; readonly slopeMBPerMin: number } | null;
  readonly gameSpeed: number;
  /**
   * The frame that spans the window's start (for the benchmark, the switch from the loading screen
   * to the first ridden frame: the last load work runs inside it), ms; null when none was recorded.
   */
  readonly startStallMs: number | null;
  readonly longTasks: { readonly count: number; readonly totalMs: number; readonly maxMs: number };
  readonly compile: { readonly linked: number; readonly waitMs: number };
  readonly uploads: { readonly textures: number; readonly textureMs: number; readonly bufferKB: number; readonly bufferMs: number };
  readonly qualityLevels: readonly string[];
}

interface Hook {
  state?: () => unknown;
  rider?: () => unknown;
  race?: () => unknown;
  quality?: () => unknown;
  perf?: unknown;
}

function field(o: unknown, key: string): unknown {
  return typeof o === 'object' && o !== null ? (o as Record<string, unknown>)[key] : undefined;
}

function num(o: unknown, key: string): number {
  const v = field(o, key);
  return typeof v === 'number' && Number.isFinite(v) ? v : Number.NaN;
}

function heapMB(): number {
  const mem = (performance as unknown as { memory?: { usedJSHeapSize?: unknown } }).memory;
  const used = mem?.usedJSHeapSize;
  return typeof used === 'number' ? used / (1024 * 1024) : Number.NaN;
}

function hookObject(): Hook | null {
  const h = (window as unknown as { __steez?: unknown }).__steez;
  return typeof h === 'object' && h !== null ? (h as Hook) : null;
}

class PerfProbe {
  private readonly renderer: WebGLRenderer;
  private readonly target: ProbeTarget;
  private readonly cols = {} as Record<Column, Float64Array>;
  private n = 0;
  private dropped = 0;
  private windowStart = 0;
  private frameBegin = 0;
  private cbStart = 0;
  private renderStart = 0;
  private renderTotal = 0;
  private inFrame = false;
  private lastTs = -1;
  private readonly seenPrograms = new WeakSet<object>();
  /** When each GL program was linked: the frame it was linked in (-1 outside a frame) and ms since the window start. */
  private readonly links = new WeakMap<object, { frame: number; t: number }>();
  private readonly shaderUniforms = new WeakMap<object, string[]>();
  private readonly programUniforms = new WeakMap<object, string[]>();
  private readonly newPrograms = new Map<number, string[]>();
  private readonly longTasks: LongEntry[] = [];
  private readonly loafs: LongEntry[] = [];
  // Accumulators for the WebGL calls made since the frame began.
  private compileMs = 0;
  private linked = 0;
  private texUploadMs = 0;
  private texUploads = 0;
  private bufUploadMs = 0;
  private bufUploadBytes = 0;
  // GPU timer queries (EXT_disjoint_timer_query_webgl2), resolved a few frames later.
  private readonly timer: { ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number }; gl: WebGL2RenderingContext } | null;
  private activeQuery: WebGLQuery | null = null;
  private readonly pendingQueries: Array<{ q: WebGLQuery; frame: number; epoch: number }> = [];
  private epoch = 0;
  private registered = false;

  constructor(target: ProbeTarget) {
    this.target = target;
    this.renderer = target.renderer;
    for (const c of COLUMNS) this.cols[c] = new Float64Array(CAPACITY);
    const gl = this.renderer.getContext();
    const ext = gl instanceof WebGL2RenderingContext ? (gl.getExtension('EXT_disjoint_timer_query_webgl2') as { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null) : null;
    this.timer = ext && gl instanceof WebGL2RenderingContext ? { ext, gl } : null;
    this.wrapGl(gl);
    this.wrapRender();
    this.observe();
    for (const p of this.renderer.info.programs ?? []) this.seenPrograms.add(p);
    this.windowStart = performance.now();
    requestAnimationFrame((ts) => this.begin(ts));
  }

  /** Starts a new measured window: frames, long tasks and hitches before now are dropped. */
  reset(): void {
    this.n = 0;
    this.dropped = 0;
    this.epoch++;
    this.newPrograms.clear();
    this.longTasks.length = 0;
    this.loafs.length = 0;
    this.windowStart = performance.now();
  }

  private begin(ts: number): void {
    requestAnimationFrame((next) => this.begin(next));
    this.cbStart = performance.now();
    this.register();
    // The previous frame lasted until this one began.
    if (this.lastTs >= 0 && this.n > 0) this.set('frameMs', this.n - 1, ts - this.lastTs);
    this.lastTs = ts;
    this.frameBegin = ts;
    this.renderTotal = 0;
    this.inFrame = true;
    this.compileMs = 0;
    this.linked = 0;
    this.texUploadMs = 0;
    this.texUploads = 0;
    this.bufUploadMs = 0;
    this.bufUploadBytes = 0;
    this.pollQueries();
  }

  private set(c: Column, i: number, v: number): void {
    if (i >= 0 && i < CAPACITY) this.cols[c][i] = v;
  }

  private wrapRender(): void {
    const target = this.target;
    const original = target.render.bind(target);
    const probe = this;
    target.render = function render(draw?: boolean): void {
      probe.renderStart = performance.now();
      probe.startQuery();
      original(draw);
      probe.endQuery();
      const end = performance.now();
      probe.renderTotal += end - probe.renderStart;
      if (probe.inFrame) probe.record(end);
    };
  }

  /** Times the WebGL calls behind hitches: program link and status waits, texture and buffer uploads. */
  private wrapGl(gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    const g = gl as unknown as Record<string, unknown>;
    const wrap = (name: string, after: (ms: number, args: unknown[]) => void): void => {
      const fn = g[name];
      if (typeof fn !== 'function') return;
      const original = fn as (...args: unknown[]) => unknown;
      g[name] = function wrapped(...args: unknown[]): unknown {
        const t0 = performance.now();
        const out = original.apply(gl, args);
        after(performance.now() - t0, args);
        return out;
      };
    };
    // Which uniforms each shader declares, so a custom program can be named by what it reads.
    wrap('shaderSource', (_ms, args) => {
      const shader = args[0];
      const src = args[1];
      if (typeof shader !== 'object' || shader === null || typeof src !== 'string') return;
      const names = [...src.matchAll(/^\s*uniform\s+\w+\s+(\w+)/gm)].map((m) => m[1] ?? '').filter((u) => !/^(modelMatrix|modelViewMatrix|projectionMatrix|viewMatrix|normalMatrix|cameraPosition|isOrthographic)$/.test(u));
      this.shaderUniforms.set(shader, names.slice(-8));
    });
    wrap('attachShader', (_ms, args) => {
      const program = args[0];
      const shader = args[1];
      if (typeof program !== 'object' || program === null || typeof shader !== 'object' || shader === null) return;
      const have = this.programUniforms.get(program) ?? [];
      this.programUniforms.set(program, [...have, ...(this.shaderUniforms.get(shader) ?? [])]);
    });
    wrap('linkProgram', (ms, args) => {
      this.linked++;
      this.compileMs += ms;
      const p = args[0];
      if (typeof p === 'object' && p !== null) this.links.set(p, { frame: this.inFrame ? this.n : -1, t: performance.now() - this.windowStart });
    });
    // The first synchronous query on a program (its status, its uniforms and attributes) waits for the
    // driver to finish compiling it; with parallel compile that wait lands here rather than in linkProgram.
    wrap('getProgramParameter', (ms, args) => {
      if (args[1] === gl.LINK_STATUS) this.compileMs += ms;
    });
    wrap('getShaderParameter', (ms, args) => {
      if (args[1] === gl.COMPILE_STATUS) this.compileMs += ms;
    });
    for (const name of ['getActiveUniform', 'getActiveAttrib', 'getUniformLocation', 'getAttribLocation', 'getProgramInfoLog', 'getShaderInfoLog']) {
      wrap(name, (ms) => {
        this.compileMs += ms;
      });
    }
    for (const name of ['texImage2D', 'texSubImage2D', 'texStorage2D', 'texImage3D', 'texSubImage3D', 'texStorage3D', 'compressedTexImage2D']) {
      wrap(name, (ms) => {
        this.texUploads++;
        this.texUploadMs += ms;
      });
    }
    for (const name of ['bufferData', 'bufferSubData']) {
      wrap(name, (ms, args) => {
        this.bufUploadMs += ms;
        const data = args[1];
        if (typeof data === 'number') this.bufUploadBytes += data;
        else if (ArrayBuffer.isView(data)) this.bufUploadBytes += data.byteLength;
        else if (data instanceof ArrayBuffer) this.bufUploadBytes += data.byteLength;
      });
    }
  }

  private observe(): void {
    if (typeof PerformanceObserver === 'undefined') return;
    const types = PerformanceObserver.supportedEntryTypes ?? [];
    if (types.includes('longtask')) {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          if (this.longTasks.length < MAX_ENTRIES) this.longTasks.push({ start: e.startTime - this.windowStart, duration: e.duration, scripts: [] });
        }
      }).observe({ type: 'longtask', buffered: false });
    }
    if (types.includes('long-animation-frame')) {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          if (this.loafs.length >= MAX_ENTRIES) break;
          const raw = field(e, 'scripts');
          const scripts = Array.isArray(raw) ? (raw as unknown[]) : [];
          const named = scripts
            .map((s) => ({
              d: num(s, 'duration'),
              label: `${String(field(s, 'invoker') ?? '')} ${String(field(s, 'sourceFunctionName') ?? '')} ${Math.round(num(s, 'duration'))}ms`.trim(),
            }))
            .sort((a, b) => b.d - a.d)
            .slice(0, 3)
            .map((s) => s.label);
          this.loafs.push({ start: e.startTime - this.windowStart, duration: e.duration, scripts: named });
        }
      }).observe({ type: 'long-animation-frame', buffered: false });
    }
  }

  private startQuery(): void {
    const t = this.timer;
    if (!t || this.activeQuery) return;
    const q = t.gl.createQuery();
    if (!q) return;
    t.gl.beginQuery(t.ext.TIME_ELAPSED_EXT, q);
    this.activeQuery = q;
  }

  private endQuery(): void {
    const t = this.timer;
    const q = this.activeQuery;
    if (!t || !q) return;
    t.gl.endQuery(t.ext.TIME_ELAPSED_EXT);
    this.activeQuery = null;
    this.pendingQueries.push({ q, frame: this.n, epoch: this.epoch });
  }

  private pollQueries(): void {
    const t = this.timer;
    if (!t) return;
    const disjoint = Boolean(t.gl.getParameter(t.ext.GPU_DISJOINT_EXT));
    while (this.pendingQueries.length > 0) {
      const head = this.pendingQueries[0];
      if (!head) break;
      if (!t.gl.getQueryParameter(head.q, t.gl.QUERY_RESULT_AVAILABLE)) break;
      const ns = Number(t.gl.getQueryParameter(head.q, t.gl.QUERY_RESULT));
      if (!disjoint && head.epoch === this.epoch) this.set('gpuMs', head.frame, ns / 1e6);
      t.gl.deleteQuery(head.q);
      this.pendingQueries.shift();
    }
  }

  /** Adds `perf` to the game's debug hook once main.ts has created it. */
  private register(): void {
    if (this.registered) return;
    const hook = hookObject();
    if (!hook) return;
    if (!('perf' in hook)) {
      hook.perf = {
        summary: () => this.summary(),
        hitches: (limitMs?: number) => this.hitches(limitMs ?? HITCH_MS),
        frames: (step?: number) => this.frames(step ?? 1),
        longTasks: () => ({ longTasks: [...this.longTasks], longAnimationFrames: [...this.loafs] }),
        reset: () => this.reset(),
        gpuTimer: () => this.timer !== null,
        programs: () => this.programs(),
      };
    }
    this.registered = true;
  }

  /** Called when the frame's render returns: fills this frame's row. */
  private record(end: number): void {
    this.inFrame = false;
    const i = this.n;
    if (i >= CAPACITY) {
      this.dropped++;
      return;
    }
    const info = this.renderer.info;
    const hook = hookObject();
    const state = hook?.state?.();
    const rider = hook?.rider?.();
    const race = hook?.race?.();
    const quality = field(hook?.quality?.(), 'level');
    const stream = this.target.stats();
    const programs = info.programs ?? [];
    const fresh: string[] = [];
    for (const p of programs) {
      if (this.seenPrograms.has(p)) continue;
      this.seenPrograms.add(p);
      // Only programs linked inside this frame count against it (compile() at load links outside any frame).
      const gl = (p as unknown as { program?: object }).program;
      const link = gl ? this.links.get(gl) : undefined;
      if (link && link.frame === i) fresh.push(p.name || '(unnamed)');
    }
    if (fresh.length) this.newPrograms.set(i, fresh);
    const rows: Array<[Column, number]> = [
      ['t', (this.frameBegin - this.windowStart) / 1000],
      ['frameMs', Number.NaN],
      ['beginLagMs', this.cbStart - this.frameBegin],
      ['preRenderMs', this.renderStart - this.cbStart - (this.renderTotal - (end - this.renderStart))],
      ['renderMs', this.renderTotal],
      ['cpuMs', end - this.cbStart],
      ['gpuMs', Number.NaN],
      ['calls', info.render.calls],
      ['triangles', info.render.triangles],
      ['programs', programs.length],
      ['geometries', info.memory.geometries],
      ['textures', info.memory.textures],
      ['heapMB', heapMB()],
      // A frame that began before the window opened spans the load (see startStallMs), not the ride.
      ['riding', state === 'playing' && this.frameBegin >= this.windowStart ? 1 : 0],
      ['quality', typeof quality === 'string' ? (QUALITY_CODE[quality] ?? Number.NaN) : Number.NaN],
      ['speedKmh', num(rider, 'speedKmh')],
      ['riderTime', num(rider, 'time')],
      ['mode', MODE_CODE[String(field(rider, 'mode'))] ?? Number.NaN],
      ['nextGate', num(race, 'nextGate')],
      ['compileMs', this.compileMs],
      ['linked', this.linked],
      ['texUploadMs', this.texUploadMs],
      ['texUploads', this.texUploads],
      ['bufUploadMs', this.bufUploadMs],
      ['bufUploadKB', this.bufUploadBytes / 1024],
      ['physicsRebuilds', num(stream, 'physicsRebuilds')],
      ['farRebuilds', num(stream, 'farRebuilds')],
      ['tilesHeld', num(stream, 'tilesHeld')],
      ['bakesDone', num(stream, 'bakesDone')],
    ];
    for (const [c, v] of rows) this.set(c, i, v);
    this.n++;
  }

  private col(c: Column): Float64Array {
    return this.cols[c].subarray(0, Math.min(this.n, CAPACITY));
  }

  /** Indices of riding frames whose length is known. */
  private ridingFrames(): number[] {
    const riding = this.col('riding');
    const frame = this.col('frameMs');
    const out: number[] = [];
    for (let i = 0; i < riding.length; i++) if (riding[i] === 1 && Number.isFinite(frame[i] ?? Number.NaN)) out.push(i);
    return out;
  }

  private pick(c: Column, idx: readonly number[]): number[] {
    const src = this.col(c);
    return idx.map((i) => src[i] ?? Number.NaN);
  }

  summary(): PerfSummary {
    const idx = this.ridingFrames();
    const frameMs = this.pick('frameMs', idx);
    const totalMs = frameMs.reduce((a, b) => a + b, 0);
    const gpu = this.pick('gpuMs', idx);
    const heap = this.pick('heapMB', idx);
    const t = this.pick('t', idx);
    const finiteHeap = heap.filter(Number.isFinite);
    // Game speed: game seconds the rider advanced over wall seconds, across consecutive riding frames.
    const riderTime = this.col('riderTime');
    const riding = this.col('riding');
    const frame = this.col('frameMs');
    let game = 0;
    let wall = 0;
    for (let i = 1; i < riding.length; i++) {
      if (riding[i] !== 1 || riding[i - 1] !== 1) continue;
      const dt = (riderTime[i] ?? Number.NaN) - (riderTime[i - 1] ?? Number.NaN);
      const w = frame[i - 1] ?? Number.NaN;
      if (!Number.isFinite(dt) || !Number.isFinite(w)) continue;
      wall += w / 1000;
      // A restart sends the clock back: that frame advanced nothing we can count.
      if (dt >= 0) game += dt;
    }
    const geometries = this.pick('geometries', idx);
    const textures = this.pick('textures', idx);
    const programs = this.pick('programs', idx);
    const levels = new Set<string>();
    for (const q of this.pick('quality', idx)) {
      const name = QUALITY_NAME[q];
      if (name) levels.add(name);
    }
    const sum = (c: Column): number => this.pick(c, idx).reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);
    const tasks = this.longTasks;
    return {
      frames: this.n + this.dropped,
      ridingFrames: idx.length,
      seconds: totalMs / 1000,
      truncated: this.dropped > 0,
      fps: totalMs > 0 ? (idx.length * 1000) / totalMs : 0,
      frameMs: rounded(distribution(frameMs)),
      cpuMs: rounded(distribution(this.pick('cpuMs', idx))),
      preRenderMs: rounded(distribution(this.pick('preRenderMs', idx))),
      renderMs: rounded(distribution(this.pick('renderMs', idx))),
      gpuMs: gpu.some(Number.isFinite) ? rounded(distribution(gpu)) : null,
      framesOver: { ms8_3: countOver(frameMs, 1000 / 120), ms16_7: countOver(frameMs, 1000 / 60), ms25: countOver(frameMs, HITCH_MS), ms50: countOver(frameMs, SEVERE_MS) },
      drawCalls: rounded(distribution(this.pick('calls', idx)), 0),
      triangles: rounded(distribution(this.pick('triangles', idx)), 0),
      programs: { start: programs[0] ?? 0, end: programs[programs.length - 1] ?? 0 },
      geometries: { start: geometries[0] ?? 0, end: geometries[geometries.length - 1] ?? 0, max: Math.max(0, ...geometries) },
      textures: { start: textures[0] ?? 0, end: textures[textures.length - 1] ?? 0, max: Math.max(0, ...textures) },
      heapMB:
        finiteHeap.length > 0
          ? {
              start: Number((finiteHeap[0] ?? 0).toFixed(1)),
              end: Number((finiteHeap[finiteHeap.length - 1] ?? 0).toFixed(1)),
              min: Number(Math.min(...finiteHeap).toFixed(1)),
              max: Number(Math.max(...finiteHeap).toFixed(1)),
              slopeMBPerMin: Number((slope(t, heap) * 60).toFixed(2)),
            }
          : null,
      gameSpeed: wall > 0 ? Number((game / wall).toFixed(3)) : 0,
      startStallMs: this.startStall(),
      longTasks: {
        count: tasks.length,
        totalMs: Math.round(tasks.reduce((a, e) => a + e.duration, 0)),
        maxMs: Math.round(tasks.reduce((a, e) => Math.max(a, e.duration), 0)),
      },
      compile: { linked: sum('linked'), waitMs: Number(sum('compileMs').toFixed(1)) },
      uploads: {
        textures: sum('texUploads'),
        textureMs: Number(sum('texUploadMs').toFixed(1)),
        bufferKB: Math.round(sum('bufUploadKB')),
        bufferMs: Number(sum('bufUploadMs').toFixed(1)),
      },
      qualityLevels: [...levels],
    };
  }

  private startStall(): number | null {
    const t = this.col('t');
    const frame = this.col('frameMs');
    for (let i = 0; i < t.length; i++) {
      if ((t[i] ?? 0) >= 0) return null;
      // The last frame that began before the window: it ends with the window's first frame beginning.
      if ((t[i + 1] ?? Number.NaN) >= 0) return Number((frame[i] ?? Number.NaN).toFixed(1));
    }
    return null;
  }

  /** Every riding frame longer than `limitMs`, with what the probe saw in it and a best guess at the cause. */
  hitches(limitMs: number): Hitch[] {
    const out: Hitch[] = [];
    const c = (col: Column, i: number): number => this.cols[col][i] ?? Number.NaN;
    for (const i of this.ridingFrames()) {
      const frameMs = c('frameMs', i);
      if (!(frameMs > limitMs)) continue;
      const startMs = c('t', i) * 1000;
      const endMs = startMs + frameMs;
      const overlaps = (e: LongEntry): boolean => e.start < endMs && e.start + e.duration > startMs;
      const longTasks = [...this.loafs.filter(overlaps), ...this.longTasks.filter(overlaps)];
      const heapNow = c('heapMB', i);
      const heapBefore = i > 0 ? c('heapMB', i - 1) : Number.NaN;
      const heapAfter = i + 1 < this.n ? c('heapMB', i + 1) : Number.NaN;
      const heapDelta = Number.isFinite(heapAfter) && Number.isFinite(heapBefore) ? heapAfter - heapBefore : Number.NaN;
      const newPrograms = this.newPrograms.get(i) ?? [];
      const cpu = c('cpuMs', i);
      const gpu = c('gpuMs', i);
      const causes: string[] = [];
      if (newPrograms.length > 0 || c('linked', i) > 0) causes.push(`shader compile (${newPrograms.join(', ') || `${c('linked', i)} linked`})`);
      if (c('compileMs', i) > 2) causes.push(`waited ${c('compileMs', i).toFixed(1)} ms on shader compile`);
      if (c('texUploadMs', i) > 1) causes.push(`texture upload ${c('texUploadMs', i).toFixed(1)} ms (${c('texUploads', i)} calls)`);
      if (c('bufUploadMs', i) > 1) causes.push(`buffer upload ${c('bufUploadMs', i).toFixed(1)} ms (${Math.round(c('bufUploadKB', i))} kB)`);
      if (i > 0 && c('physicsRebuilds', i) > c('physicsRebuilds', i - 1)) causes.push('physics heightmap rebuilt');
      if (i > 0 && c('farRebuilds', i) > c('farRebuilds', i - 1)) causes.push('backdrop rebuild started');
      if (i > 0 && c('tilesHeld', i) !== c('tilesHeld', i - 1)) causes.push(`tiles held ${c('tilesHeld', i - 1)} -> ${c('tilesHeld', i)}`);
      if (i > 0 && c('geometries', i) > c('geometries', i - 1)) causes.push(`+${c('geometries', i) - c('geometries', i - 1)} geometries`);
      if (i > 0 && c('textures', i) > c('textures', i - 1)) causes.push(`+${c('textures', i) - c('textures', i - 1)} textures`);
      if (Number.isFinite(heapNow) && Number.isFinite(heapAfter) && heapAfter < heapNow - 1) causes.push(`heap fell ${(heapNow - heapAfter).toFixed(1)} MB (GC)`);
      if (i > 0 && c('quality', i) !== c('quality', i - 1)) causes.push('quality level changed');
      if (Number.isFinite(gpu) && gpu > frameMs * 0.6) causes.push(`GPU ${gpu.toFixed(1)} ms`);
      if (cpu > frameMs * 0.6) causes.push(`main thread ${cpu.toFixed(1)} ms in the frame (update ${c('preRenderMs', i).toFixed(1)}, render ${c('renderMs', i).toFixed(1)})`);
      const outside = longTasks.filter((e) => e.duration > HITCH_MS);
      if (outside.length > 0 && cpu < frameMs * 0.6) causes.push(`long task outside the frame (${outside.map((e) => e.scripts.join('; ') || `${Math.round(e.duration)} ms`).join(' | ')})`);
      if (causes.length === 0) causes.push('no main-thread work seen (GPU, compositor or another process)');
      out.push({
        frame: i,
        t: Number(c('t', i).toFixed(3)),
        frameMs: Number(frameMs.toFixed(2)),
        cpuMs: Number(cpu.toFixed(2)),
        preRenderMs: Number(c('preRenderMs', i).toFixed(2)),
        renderMs: Number(c('renderMs', i).toFixed(2)),
        gpuMs: Number.isFinite(gpu) ? Number(gpu.toFixed(2)) : null,
        causes,
        newPrograms,
        compileMs: Number(c('compileMs', i).toFixed(2)),
        texUploads: c('texUploads', i),
        texUploadMs: Number(c('texUploadMs', i).toFixed(2)),
        bufUploadKB: Math.round(c('bufUploadKB', i)),
        heapDeltaMB: Number.isFinite(heapDelta) ? Number(heapDelta.toFixed(2)) : null,
        longTasks,
        rider: {
          mode: ['ground', 'air', 'crashed'][c('mode', i)] ?? 'none',
          speedKmh: Number(c('speedKmh', i).toFixed(1)),
          time: Number(c('riderTime', i).toFixed(2)),
          nextGate: c('nextGate', i),
        },
        quality: QUALITY_NAME[c('quality', i)] ?? 'unknown',
      });
    }
    return out;
  }

  /** Every live program: its material name, where it was linked, and the start of its cache key (which material and defines). */
  programs(): Array<{ name: string; linkedFrame: number | null; linkedMs: number | null; key: string; uniforms: string[] }> {
    return (this.renderer.info.programs ?? []).map((p) => {
      const gl = (p as unknown as { program?: object }).program;
      const link = gl ? this.links.get(gl) : undefined;
      const key = String((p as unknown as { cacheKey?: unknown }).cacheKey ?? '');
      const uniforms = gl ? [...new Set(this.programUniforms.get(gl) ?? [])].slice(-10) : [];
      return { name: p.name || '(unnamed)', linkedFrame: link ? link.frame : null, linkedMs: link ? Math.round(link.t) : null, key: key.slice(0, 160), uniforms };
    });
  }

  /** The recorded columns as plain arrays, every `step`-th frame (NaN becomes null in JSON). */
  frames(step: number): Record<Column, number[]> {
    const out = {} as Record<Column, number[]>;
    const s = Math.max(1, Math.floor(step));
    for (const c of COLUMNS) {
      const src = this.col(c);
      const arr: number[] = [];
      for (let i = 0; i < src.length; i += s) arr.push(Number((src[i] ?? Number.NaN).toFixed(3)));
      out[c] = arr;
    }
    return out;
  }
}

let probe: PerfProbe | null = null;

/** Starts the probe on this world (once per page). It registers itself as window.__steez.perf. */
export function attachPerfProbe(target: ProbeTarget): void {
  if (probe) return;
  probe = new PerfProbe(target);
}
