// The predictive chase camera in the real game (agent 06): sequences from the autopilot race on a paused clock,
// so the shots are the frames the player sees. For each ride it captures
// - a carve S-turn: from a change of edge at speed, through the next turn and the next change of edge;
// - a medium jump (a kicker under 2.4 m) and the big air (2.4 m and up), from 1.5 s before the lip to 1 s after
//   the landing; the autopilot flips off the jumps that give it the air, so these carry the flips.
// Every shot is kept, and each sequence is also laid out as one sheet of eight (half size) for review. A JSON
// beside them records, frame by frame, the rider's box and the landing spot on screen (src/camera/framing.ts).
// Only runs with CAM_STILLS_DIR set:
//   CAM_STILLS_DIR=/path [CAM_STILLS_PEAKS=whistler,matterhorn] [CAM_STILLS_TAG=after] STEEZ_PORT=5206 npx playwright test camera-stills

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import pngjs from 'pngjs';

const dir = process.env['CAM_STILLS_DIR'];
const peaks = (process.env['CAM_STILLS_PEAKS'] ?? 'whistler,matterhorn').split(',').filter(Boolean);
const tag = process.env['CAM_STILLS_TAG'] ?? 'after';
const FRAMING_MODULE = '/src/camera/framing.ts';
const FPS = 30;

interface Kicker {
  x: number;
  y: number;
  z: number;
  dirX: number;
  dirZ: number;
  height: number;
}

interface Shot {
  file: string;
  t: number;
  kmh: number;
  mode: string;
  lean: number;
  flipDeg: number;
  airTime: number;
  x: number;
  z: number;
  /** The rider's box and the landing spot in normalised device coordinates (NaN when no spot is framed). */
  box: [number, number, number, number];
  land: [number, number];
  fov: number;
  boom: number;
}

async function sample(page: Page): Promise<Omit<Shot, 'file'> | null> {
  return page.evaluate(async (url) => {
    const fr = (await import(/* @vite-ignore */ url)) as { cameraFraming(): Record<string, number> };
    const r = (window as unknown as { __steez: { rider(): Record<string, number | string> | null } }).__steez.rider();
    if (!r) return null;
    const f = fr.cameraFraming();
    return {
      t: r['time'] as number,
      kmh: r['speedKmh'] as number,
      mode: r['mode'] as string,
      lean: r['lean'] as number,
      flipDeg: r['flipDeg'] as number,
      airTime: r['airTime'] as number,
      x: r['x'] as number,
      z: r['z'] as number,
      box: [f['left'] as number, f['right'] as number, f['bottom'] as number, f['top'] as number],
      land: [f['landX'] as number, f['landY'] as number],
      fov: f['fov'] as number,
      boom: f['boom'] as number,
    };
  }, FRAMING_MODULE);
}

/** Lays `files` (equal-sized PNGs) out four to a row at half size into `out`. */
function sheet(files: readonly string[], out: string): void {
  const imgs = files.map((f) => pngjs.PNG.sync.read(readFileSync(f)));
  const first = imgs[0];
  if (!first) return;
  const w = Math.floor(first.width / 2);
  const h = Math.floor(first.height / 2);
  const cols = 4;
  const rows = Math.ceil(imgs.length / cols);
  const png = new pngjs.PNG({ width: w * cols, height: h * rows });
  png.data.fill(255);
  imgs.forEach((img, k) => {
    const ox = (k % cols) * w;
    const oy = Math.floor(k / cols) * h;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        for (let c = 0; c < 4; c++) {
          // A 2x2 box filter.
          const at = (dx: number, dy: number): number => img.data[((2 * y + dy) * img.width + 2 * x + dx) * 4 + c] as number;
          png.data[((oy + y) * png.width + ox + x) * 4 + c] = (at(0, 0) + at(1, 0) + at(0, 1) + at(1, 1)) / 4;
        }
      }
    }
  });
  writeFileSync(out, pngjs.PNG.sync.write(png));
}

/** Eight files spread evenly over `files`. */
function eight(files: readonly string[]): string[] {
  if (files.length <= 8) return [...files];
  return Array.from({ length: 8 }, (_, k) => files[Math.round((k * (files.length - 1)) / 7)] as string);
}

for (const peak of peaks) {
  test(`camera stills: ${peak}`, async ({ page }) => {
    test.skip(!dir, 'set CAM_STILLS_DIR to take camera stills');
    test.setTimeout(30 * 60_000);
    const out = join(dir as string, peak);
    mkdirSync(out, { recursive: true });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.clock.install({ time: new Date('2026-12-09T10:00:00Z') });
    await page.clock.pauseAt(new Date('2026-12-09T10:00:01Z'));
    await page.goto(`/?peak=${peak}&autopilot=1&mode=race&quality=high`);
    for (let k = 0; k < 900; k++) {
      if ((await page.evaluate(() => document.body.dataset['state'])) === 'playing') break;
      await page.clock.runFor(50);
      await page.waitForTimeout(100);
    }
    expect(await page.evaluate(() => document.body.dataset['state'])).toBe('playing');
    await page.addStyleTag({ content: '#hud { display: none !important; }' });
    const kickers = (await page.evaluate(() => (window as unknown as { __steez: { kickers(): Kicker[] } }).__steez.kickers())) as Kicker[];

    const sequences: Record<string, Shot[]> = {};
    let current: { name: string; until: (s: Omit<Shot, 'file'>, k: number) => boolean; shots: Shot[]; frames: number } | null = null;
    let lastLean = 0;
    let sinceLand = -1;
    let wasAir = false;
    const want = new Set(['carve', 'medium-jump', 'big-jump']);
    for (let f = 0; f < 150 * FPS && (want.size > 0 || current); f++) {
      await page.clock.runFor(Math.round(((f + 1) * 1000) / FPS) - Math.round((f * 1000) / FPS));
      const s = await sample(page);
      if (!s) continue;
      if (s.mode === 'air') wasAir = true;
      if (wasAir && s.mode === 'ground') {
        sinceLand = 0;
        wasAir = false;
      } else if (sinceLand >= 0) sinceLand++;
      if (!current) {
        // A change of edge at speed starts the S-turn.
        if (want.has('carve') && s.mode === 'ground' && s.kmh > 45 && Math.sign(s.lean) !== Math.sign(lastLean) && Math.abs(lastLean) > 0.25) {
          current = { name: 'carve', until: (_q, k) => k >= 3 * FPS, shots: [], frames: 0 };
        } else {
          // 1.5 s before a kicker's lip, by the rider's speed along it.
          for (const k of kickers) {
            const name = k.height >= 2.4 ? 'big-jump' : 'medium-jump';
            if (!want.has(name)) continue;
            const along = s.x * k.dirX + s.z * k.dirZ - (k.x * k.dirX + k.z * k.dirZ);
            const across = Math.abs((s.x - k.x) * k.dirZ - (s.z - k.z) * k.dirX);
            if (s.mode === 'ground' && across < 8 && along < 0 && along > -(s.kmh / 3.6) * 1.5) {
              sinceLand = -1;
              current = { name, until: (q) => sinceLand >= FPS && q.mode === 'ground', shots: [], frames: 0 };
              break;
            }
          }
        }
      }
      lastLean = s.lean;
      if (!current) continue;
      // Every second frame of a jump, every third of the carve.
      const every = current.name === 'carve' ? 3 : 2;
      if (current.frames % every === 0) {
        const file = join(out, `${tag}-${current.name}-${String(current.shots.length).padStart(3, '0')}.png`);
        await page.screenshot({ path: file });
        current.shots.push({ file, ...s });
      }
      current.frames++;
      if (current.until(s, current.frames)) {
        const done = current;
        current = null;
        // A jump the rider never left the snow on (a missed line) is not kept.
        if (done.name !== 'carve' && !done.shots.some((q) => q.mode === 'air')) continue;
        want.delete(done.name);
        sequences[done.name] = done.shots;
        sheet(eight(done.shots.map((q) => q.file)), join(out, `${tag}-${done.name}-sheet.png`));
      }
    }
    writeFileSync(join(out, `${tag}-shots.json`), JSON.stringify(sequences, null, 1));
    const summary = Object.entries(sequences).map(([name, shots]) => {
      const air = shots.filter((q) => q.mode === 'air');
      const flip = Math.max(0, ...shots.map((q) => Math.abs(q.flipDeg)));
      const spotSeen = air.filter((q) => Number.isFinite(q.land[1]));
      const spotIn = spotSeen.filter((q) => Math.abs(q.land[0]) <= 1 && Math.abs(q.land[1]) <= 1);
      return `${name}: ${shots.length} shots, ${air.length} in the air, top flip ${flip.toFixed(0)} deg, landing spot framed on ${spotSeen.length} and inside the frame on ${spotIn.length}`;
    });
    console.log(`CAMSTILLS ${peak}: ${summary.join('; ')}; missing ${[...want].join(' ') || 'none'}`);
    expect(errors).toEqual([]);
  });
}
