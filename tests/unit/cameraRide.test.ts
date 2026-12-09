// The chase camera over a real autopilot race, headless: real elevation tiles, the course, its kickers
// and the forest laid as the game lays them, the physics at its fixed 120 Hz step, and the camera
// updated at 60 frames per second. Every frame records the rider's height on screen (src/camera/framing.ts)
// and the camera's distance against speed. Fetches tiles, so it only runs with CAMERA_RIDE_OUT set:
//   CAMERA_RIDE_OUT=/path/to/dir [CAMERA_RIDE_PEAK=matterhorn] npx vitest run cameraRide
// It writes <peak>-<discipline>.csv and prints a table of the rider's size by speed.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PerspectiveCamera } from 'three';
import { describe, expect, it } from 'vitest';
import { ChaseCamera } from '../../src/camera/camera.ts';
import { cameraFraming } from '../../src/camera/framing.ts';
import type { Discipline } from '../../src/core/discipline.ts';
import { placeKickers } from '../../src/environment/kickers.ts';
import { placeTrees } from '../../src/environment/forest.ts';
import { RaceRun } from '../../src/gameplay/run.ts';
import { findMountain, startForMountain } from '../../src/geospatial/mountains.ts';
import { seedFromLonLat } from '../../src/core/rng.ts';
import { Autopilot, timeToLand } from '../../src/physics/autopilot.ts';
import { speedOf } from '../../src/physics/physics.ts';
import { GameSim, SIM_DT } from '../../src/physics/sim.ts';
import { layCourse } from '../../tools/mountain-importer/mountainRide.ts';
import { loadTerrainNode } from '../../tools/mountain-importer/nodeTiles.ts';

const out = process.env['CAMERA_RIDE_OUT'];
const peakId = process.env['CAMERA_RIDE_PEAK'] ?? 'matterhorn';
const FRAME_HEIGHT_PX = 1080;

interface Row {
  t: number;
  kmh: number;
  mode: string;
  share: number;
  distance: number;
  boom: number;
  above: number;
  fov: number;
  crouch: number;
}

describe.skipIf(!out)('chase camera over a real autopilot race', () => {
  for (const discipline of ['snowboard', 'ski'] as Discipline[]) {
    it(`records the rider's size on screen against speed: ${peakId}, ${discipline}`, { timeout: 600_000 }, async () => {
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
      sim.discipline = discipline;
      sim.restart();
      const pilot = new Autopilot();
      pilot.tuning = sim.tuning;
      pilot.setCourse(course, kickers);
      const run = new RaceRun('race', course);
      const camera = new PerspectiveCamera(60, 16 / 9, 0.5, 20000);
      const chase = new ChaseCamera();
      chase.reset(sim.rider);
      const rows: Row[] = [];
      const steps = Math.round(240 / SIM_DT);
      for (let k = 0; k < steps && !run.finished; k++) {
        const r = sim.rider;
        const px = r.pos.x;
        const pz = r.pos.z;
        const events = sim.step(pilot.read(r, sim.ground));
        for (const e of events) {
          if (e.type === 'land') chase.addTrauma(e.impact * 0.07); // IMPACT_FEEL in src/core/game.ts
          else if (e.type === 'crash') chase.addTrauma(0.75);
        }
        run.step(SIM_DT, px, pz, r.pos.x, r.pos.z);
        // One camera frame per two physics steps: 60 frames per second.
        if (k % 2 !== 1) continue;
        const landIn = r.mode === 'air' ? timeToLand(r, sim.ground) : 3;
        chase.update(camera, r, sim.ground, 2 * SIM_DT, landIn);
        const f = cameraFraming();
        rows.push({ t: r.time, kmh: speedOf(r) * 3.6, mode: r.mode, share: f.share, distance: f.distance, boom: f.boom, above: f.above, fov: camera.fov, crouch: r.crouch });
      }
      expect(rows.length).toBeGreaterThan(600);
      const dir = out as string;
      mkdirSync(dir, { recursive: true });
      const csv = ['t,kmh,mode,share,px1080,distance,boom,above,fov,crouch', ...rows.map((r) => [r.t.toFixed(3), r.kmh.toFixed(2), r.mode, r.share.toFixed(4), (r.share * FRAME_HEIGHT_PX).toFixed(1), r.distance.toFixed(3), r.boom.toFixed(3), r.above.toFixed(3), r.fov.toFixed(2), r.crouch.toFixed(2)].join(','))];
      writeFileSync(join(dir, `${peakId}-${discipline}.csv`), `${csv.join('\n')}\n`);
      // A table by speed band (ground only, then the air).
      const lines: string[] = [`${peakId} ${discipline}: ${rows.length} frames, finished ${run.finished}, top ${Math.max(...rows.map((r) => r.kmh)).toFixed(0)} km/h`];
      lines.push('band km/h   frames  px1080 p5/median/p95   distance m median  above m median');
      const q = (a: number[], p: number): number => {
        const s = [...a].sort((x, y) => x - y);
        return s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))] ?? NaN;
      };
      for (let b = 0; b < 140; b += 10) {
        const band = rows.filter((r) => r.mode === 'ground' && r.kmh >= b && r.kmh < b + 10);
        if (band.length < 5) continue;
        const px = band.map((r) => r.share * FRAME_HEIGHT_PX);
        lines.push(`${String(b).padStart(3)}-${String(b + 10).padEnd(3)}      ${String(band.length).padStart(5)}  ${q(px, 0.05).toFixed(0).padStart(4)} / ${q(px, 0.5).toFixed(0).padStart(4)} / ${q(px, 0.95).toFixed(0).padStart(4)}       ${q(band.map((r) => r.distance), 0.5).toFixed(1).padStart(5)}        ${q(band.map((r) => r.above), 0.5).toFixed(1).padStart(5)}`);
      }
      const air = rows.filter((r) => r.mode === 'air');
      if (air.length > 0) {
        const px = air.map((r) => r.share * FRAME_HEIGHT_PX);
        lines.push(`air          ${String(air.length).padStart(5)}  ${q(px, 0.05).toFixed(0).padStart(4)} / ${q(px, 0.5).toFixed(0).padStart(4)} / ${q(px, 0.95).toFixed(0).padStart(4)}       ${q(air.map((r) => r.distance), 0.5).toFixed(1).padStart(5)}        ${q(air.map((r) => r.above), 0.5).toFixed(1).padStart(5)}`);
      }
      writeFileSync(join(dir, `${peakId}-${discipline}.txt`), `${lines.join('\n')}\n`);
      console.log(lines.join('\n'));
    });
  }
});
