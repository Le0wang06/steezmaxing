// A frame-time chart as a standalone SVG string: frame time over the ride, the
// main-thread time under it, the 120 Hz, 60 Hz, hitch and severe budget lines,
// and a marker on every hitch. Pure (no DOM), so the benchmark writes it from Node.

import { BUDGET_LINES_MS, HITCH_MS, SEVERE_MS } from './stats.ts';

export interface ChartInput {
  readonly title: string;
  readonly subtitle: string;
  /** Seconds since the start of the measured window, one per frame. */
  readonly t: ArrayLike<number>;
  /** Frame time (begin to next begin), ms. */
  readonly frameMs: ArrayLike<number>;
  /** Main-thread time inside the frame (begin to render submitted), ms. NaN where unknown. */
  readonly cpuMs: ArrayLike<number>;
  /** Hitches to mark: time (s), frame time (ms) and a short cause. */
  readonly hitches: ReadonlyArray<{ readonly t: number; readonly ms: number; readonly cause: string }>;
}

const W = 1200;
const H = 420;
const PAD_L = 56;
const PAD_R = 16;
const PAD_T = 58;
const PAD_B = 40;
/** Frame times above this draw at the top edge (the marker carries the real value). */
const Y_MAX_MS = 60;

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function fmt(v: number): string {
  return (Math.round(v * 10) / 10).toString();
}

/** Per-pixel-column maximum and median of `values` over time, as polyline points (null columns skipped). */
function columns(
  t: ArrayLike<number>,
  values: ArrayLike<number>,
  t0: number,
  t1: number,
  x: (s: number) => number,
  y: (ms: number) => number,
): { max: string; mid: string } {
  const plotW = W - PAD_L - PAD_R;
  const buckets: number[][] = Array.from({ length: plotW }, () => []);
  const span = Math.max(1e-9, t1 - t0);
  const n = Math.min(t.length, values.length);
  for (let i = 0; i < n; i++) {
    const ti = t[i];
    const v = values[i];
    if (ti === undefined || v === undefined || !Number.isFinite(v)) continue;
    const b = Math.min(plotW - 1, Math.max(0, Math.floor(((ti - t0) / span) * plotW)));
    buckets[b]?.push(v);
  }
  const maxPts: string[] = [];
  const midPts: string[] = [];
  buckets.forEach((b, i) => {
    if (b.length === 0) return;
    b.sort((a, c) => a - c);
    const px = fmt(x(t0 + ((i + 0.5) / plotW) * span));
    maxPts.push(`${px},${fmt(y(b[b.length - 1] ?? 0))}`);
    midPts.push(`${px},${fmt(y(b[Math.floor(b.length / 2)] ?? 0))}`);
  });
  return { max: maxPts.join(' '), mid: midPts.join(' ') };
}

export function frameTimeChartSvg(input: ChartInput): string {
  const n = input.t.length;
  const t0 = n > 0 ? (input.t[0] ?? 0) : 0;
  const t1 = n > 0 ? Math.max(t0 + 1, input.t[n - 1] ?? 0) : 1;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;
  const x = (s: number): number => PAD_L + ((s - t0) / (t1 - t0)) * plotW;
  const y = (ms: number): number => PAD_T + plotH - (Math.min(Math.max(ms, 0), Y_MAX_MS) / Y_MAX_MS) * plotH;
  const frame = columns(input.t, input.frameMs, t0, t1, x, y);
  const cpu = columns(input.t, input.cpuMs, t0, t1, x, y);

  const parts: string[] = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="system-ui, -apple-system, sans-serif">`);
  parts.push(`<rect width="${W}" height="${H}" fill="#ffffff"/>`);
  parts.push(`<text x="${PAD_L}" y="24" font-size="16" font-weight="600" fill="#111827">${esc(input.title)}</text>`);
  parts.push(`<text x="${PAD_L}" y="44" font-size="12" fill="#4b5563">${esc(input.subtitle)}</text>`);
  // Axes and grid.
  for (let ms = 0; ms <= Y_MAX_MS; ms += 10) {
    const py = fmt(y(ms));
    parts.push(`<line x1="${PAD_L}" x2="${W - PAD_R}" y1="${py}" y2="${py}" stroke="#eef0f3"/>`);
    parts.push(`<text x="${PAD_L - 6}" y="${py}" font-size="11" fill="#6b7280" text-anchor="end" dominant-baseline="middle">${ms}</text>`);
  }
  const step = t1 - t0 > 120 ? 30 : t1 - t0 > 30 ? 10 : 5;
  for (let s = Math.ceil(t0 / step) * step; s <= t1; s += step) {
    const px = fmt(x(s));
    parts.push(`<line x1="${px}" x2="${px}" y1="${PAD_T}" y2="${PAD_T + plotH}" stroke="#eef0f3"/>`);
    parts.push(`<text x="${px}" y="${PAD_T + plotH + 16}" font-size="11" fill="#6b7280" text-anchor="middle">${s}s</text>`);
  }
  parts.push(`<text x="14" y="${PAD_T + plotH / 2}" font-size="11" fill="#6b7280" transform="rotate(-90 14 ${PAD_T + plotH / 2})" text-anchor="middle">ms</text>`);
  // Budget lines.
  for (const ms of BUDGET_LINES_MS) {
    const py = fmt(y(ms));
    const colour = ms >= SEVERE_MS ? '#dc2626' : ms >= HITCH_MS ? '#ea580c' : '#9ca3af';
    parts.push(`<line x1="${PAD_L}" x2="${W - PAD_R}" y1="${py}" y2="${py}" stroke="${colour}" stroke-dasharray="4 4"/>`);
    parts.push(`<text x="${W - PAD_R - 4}" y="${Number(py) - 3}" font-size="10" fill="${colour}" text-anchor="end">${fmt(ms)} ms</text>`);
  }
  // Series: frame time (worst per column, and median), main-thread time (worst per column).
  if (frame.max) parts.push(`<polyline points="${frame.max}" fill="none" stroke="#93c5fd" stroke-width="1"/>`);
  if (cpu.max) parts.push(`<polyline points="${cpu.max}" fill="none" stroke="#a7f3d0" stroke-width="1"/>`);
  if (frame.mid) parts.push(`<polyline points="${frame.mid}" fill="none" stroke="#1d4ed8" stroke-width="1.5"/>`);
  if (cpu.mid) parts.push(`<polyline points="${cpu.mid}" fill="none" stroke="#047857" stroke-width="1.5"/>`);
  // Hitch markers along the top edge, with the real value.
  for (const h of input.hitches) {
    const px = x(h.t);
    const colour = h.ms > SEVERE_MS ? '#dc2626' : '#ea580c';
    const py = y(h.ms);
    parts.push(`<circle cx="${fmt(px)}" cy="${fmt(py)}" r="3" fill="${colour}"><title>${fmt(h.t)} s: ${fmt(h.ms)} ms (${esc(h.cause)})</title></circle>`);
  }
  // Legend.
  const ly = H - 10;
  const legend: Array<[string, string]> = [
    ['#1d4ed8', 'frame time, median per column'],
    ['#93c5fd', 'frame time, worst per column'],
    ['#047857', 'main thread, median'],
    ['#a7f3d0', 'main thread, worst'],
    ['#ea580c', 'hitch over 25 ms'],
    ['#dc2626', 'over 50 ms'],
  ];
  let lx = PAD_L;
  for (const [colour, label] of legend) {
    parts.push(`<rect x="${lx}" y="${ly - 8}" width="10" height="10" fill="${colour}"/>`);
    parts.push(`<text x="${lx + 14}" y="${ly}" font-size="11" fill="#374151">${esc(label)}</text>`);
    lx += 22 + label.length * 6;
  }
  parts.push('</svg>');
  return parts.join('\n');
}
