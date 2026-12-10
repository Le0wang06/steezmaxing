// The chase camera's own smoothness over a real autopilot race, headless (agent 06). The browser probe
// (src/performance/probe.ts, eyeBeatMm) measures the eye on the display's beat, where frame drops and GPU
// load from other work also show; this replays the same kind of ride with nothing but the camera between
// the physics and the numbers, so a change to the camera is measured on its own.
//
// Real elevation tiles, the course, its kickers and the forest as the game lays them, physics at its
// fixed 120 Hz step, and the frame loop of src/core/game.ts (RiderFrame blends the last two steps) at a
// steady display rate. Every frame records the eye; its distance off the straight line between its
// neighbours (pathDeviation, src/performance/jitter.ts) is the jitter, in mm. Frames are split by what
// the camera was doing, so a pop can be traced to the floor, the sight lift or the springs.
//
// Fetches tiles (cached under .cache/tiles, or STEEZ_TILE_CACHE), so it only runs with CAMERA_JITTER_OUT set:
//   CAMERA_JITTER_OUT=/path/to/dir [CAMERA_JITTER_PEAKS=matterhorn,whistler] [CAMERA_JITTER_HZ=120,144] npx vitest run cameraJitter

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PerspectiveCamera } from 'three';
import { describe, expect, it } from 'vitest';
import { ChaseCamera, setCameraOptions } from '../../src/camera/camera.ts';
import { RiderFrame } from '../../src/core/game.ts';
import { seedFromLonLat } from '../../src/core/rng.ts';
import { placeKickers } from '../../src/environment/kickers.ts';
import { placeTrees } from '../../src/environment/forest.ts';
import { RaceRun } from '../../src/gameplay/run.ts';
import { findMountain, startForMountain } from '../../src/geospatial/mountains.ts';
import { pathDeviation } from '../../src/performance/jitter.ts';
import { Autopilot, timeToLand } from '../../src/physics/autopilot.ts';
import { speedOf } from '../../src/physics/physics.ts';
import { GameSim, SIM_DT } from '../../src/physics/sim.ts';
import { layCourse } from '../../tools/mountain-importer/mountainRide.ts';
import { loadTerrainNode } from '../../tools/mountain-importer/nodeTiles.ts';

const out = process.env['CAMERA_JITTER_OUT'];
const peaks = (process.env['CAMERA_JITTER_PEAKS'] ?? 'matterhorn,whistler').split(',').filter(Boolean);
const rates = (process.env['CAMERA_JITTER_HZ'] ?? '120,144').split(',').map(Number).filter((v) => v > 0);
const RIDE_S = Number(process.env['CAMERA_JITTER_SECONDS'] ?? 90);

/** What the camera was doing on a frame, read from its debug state. */
type Cause = 'air' | 'crash' | 'floor' | 'lift' | 'free';

interface FrameRow {
  t: number;
  kmh: number;
  mode: string;
  cause: Cause;
  eye: [number, number, number];
}

function quantile(a: readonly number[], p: number): number {
  if (a.length === 0) return Number.NaN;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))] as number;
}

/** What the camera was doing this frame: its public debug read-out, or 'free' when it has none. */
function causeOf(chase: ChaseCamera, mode: string): Cause {
  if (mode === 'air') return 'air';
  if (mode === 'crashed') return 'crash';
  const d = (chase as unknown as { debug?: { floor: number; lift: number } }).debug;
  if (!d) return 'free';
  if (d.floor > 1e-4) return 'floor';
  if (d.lift > 1e-4) return 'lift';
  return 'free';
}

describe.skipIf(!out)('chase camera smoothness over a real autopilot race', () => {
  for (const peakId of peaks) {
    for (const hz of rates) {
      it(`measures the eye's path off its neighbours: ${peakId} at ${hz} Hz`, { timeout: 600_000 }, async () => {
        setCameraOptions({ view: 'chase', shake: 1, reducedMotion: false });
        const m = findMountain(peakId);
        if (!m) throw new Error(`unknown mountain ${peakId}`);
        const terrain = await loadTerrainNode(m.center.lon, m.center.lat);
        const near = terrain.near;
        const start = startForMountain(terrain, m);
        const forest = placeTrees(near, m.center.lat, seedFromLonLat(m.center.lon, m.center.lat));
        const { course, index } = layCourse(start.fallLine.points, forest);
        if (!course) throw new Error('no course');
        const kickers = placeKickers(course, near, { blocked: (x, z, r) => index.hits(x, z, r) });
        const sim = new GameSim(near, start, index);
        sim.setKickers(kickers);
        sim.discipline = 'snowboard';
        sim.restart();
        const pilot = new Autopilot();
        pilot.tuning = sim.tuning;
        pilot.setCourse(course, kickers);
        const run = new RaceRun('race', course);
        const camera = new PerspectiveCamera(60, 16 / 9, 0.5, 20000);
        const chase = new ChaseCamera();
        const view = new RiderFrame(sim.rider);
        const dt = 1 / hz;
        let acc = 0;
        const rows: FrameRow[] = [];
        for (let f = 0; f < RIDE_S * hz && !run.finished; f++) {
          acc += dt;
          while (acc >= SIM_DT) {
            const r = sim.rider;
            const px = r.pos.x;
            const pz = r.pos.z;
            view.remember(r);
            const events = sim.step(pilot.read(r, sim.ground));
            for (const e of events) {
              if (e.type === 'land') chase.addTrauma(e.impact * 0.07); // IMPACT_FEEL in src/core/game.ts
              else if (e.type === 'crash') chase.addTrauma(0.75);
            }
            run.step(SIM_DT, px, pz, r.pos.x, r.pos.z);
            acc -= SIM_DT;
          }
          view.build(sim.rider, acc / SIM_DT, dt);
          const r = view.rider;
          const landIn = r.mode === 'air' ? timeToLand(r, sim.ground) : 3;
          chase.update(camera, r, sim.ground, dt, landIn);
          rows.push({ t: f * dt, kmh: speedOf(r) * 3.6, mode: r.mode, cause: causeOf(chase, r.mode), eye: [chase.eye.x, chase.eye.y, chase.eye.z] });
        }
        expect(rows.length).toBeGreaterThan(hz * 20);
        const n = rows.length;
        const t = new Float64Array(n);
        const x = new Float64Array(n);
        const y = new Float64Array(n);
        const z = new Float64Array(n);
        rows.forEach((r, i) => {
          t[i] = r.t;
          [x[i], y[i], z[i]] = r.eye;
        });
        // A frame is compared with its neighbours when all three are in the same mode (a touchdown is an impact, not jitter).
        const ok = (i: number): boolean => i > 0 && i + 1 < n && rows[i - 1]?.mode === rows[i]?.mode && rows[i + 1]?.mode === rows[i]?.mode;
        const dev = pathDeviation({ t, x, y, z }, ok).map((v) => v * 1000);
        const groups: Record<string, number[]> = { all: [], ground: [], 'ground 80+ km/h': [], air: [], floor: [], lift: [], free: [] };
        dev.forEach((v, i) => {
          if (!Number.isFinite(v)) return;
          const r = rows[i] as FrameRow;
          (groups['all'] as number[]).push(v);
          if (r.mode === 'ground') {
            (groups['ground'] as number[]).push(v);
            if (r.kmh >= 80) (groups['ground 80+ km/h'] as number[]).push(v);
          }
          if (r.mode === 'air') (groups['air'] as number[]).push(v);
          if (r.cause === 'floor' || r.cause === 'lift' || r.cause === 'free') (groups[r.cause] as number[]).push(v);
        });
        const lines = [`${peakId} at ${hz} Hz: ${n} frames, ${(n / hz).toFixed(0)} s, top ${Math.max(...rows.map((r) => r.kmh)).toFixed(0)} km/h, finished ${run.finished}`, 'frames          count    p50 mm   p95 mm   p99 mm   max mm   over 5 mm'];
        for (const [name, a] of Object.entries(groups)) {
          if (a.length === 0) continue;
          lines.push(`${name.padEnd(16)}${String(a.length).padStart(6)}  ${quantile(a, 0.5).toFixed(3).padStart(7)}  ${quantile(a, 0.95).toFixed(3).padStart(7)}  ${quantile(a, 0.99).toFixed(3).padStart(7)}  ${Math.max(...a).toFixed(2).padStart(7)}  ${String(a.filter((v) => v > 5).length).padStart(9)}`);
        }
        const dir = out as string;
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, `${peakId}-${hz}.txt`), `${lines.join('\n')}\n`);
        const csv = ['t,kmh,mode,cause,eyeMm', ...rows.map((r, i) => `${r.t.toFixed(4)},${r.kmh.toFixed(1)},${r.mode},${r.cause},${Number.isFinite(dev[i]) ? (dev[i] as number).toFixed(3) : ''}`)];
        writeFileSync(join(dir, `${peakId}-${hz}.csv`), `${csv.join('\n')}\n`);
        console.log(lines.join('\n'));
      });
    }
  }
});
