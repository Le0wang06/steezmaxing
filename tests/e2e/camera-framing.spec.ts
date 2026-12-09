// The chase camera's framing in the real game (agent 06): the rider's height on screen and the camera's
// distance, frame by frame, on a paused clock at 30 frames per second, with stills at set speeds, in the
// air and just after a landing. Two rides:
// - an autopilot race (stills at 30 and 90 km/h, in the air, on landing);
// - a straight tuck down the fall line in free ride, the fastest the game goes (stills at 110 and 130 km/h).
// Only runs with FRAMING_DIR set:
//   FRAMING_DIR=/path FRAMING_TAG=after STEEZ_PORT=5206 npx playwright test camera-framing
// FRAMING_PEAK (matterhorn), FRAMING_SECONDS (race seconds, 90) and FRAMING_DISCIPLINE (snowboard) pick the ride.
// Writes <tag>-<ride>.csv (one row a frame), <tag>-<still>.png and <tag>-stills.json (the rider's box on each still).
// The framing is read through the dev server's own module URL, the instance the game uses.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const dir = process.env['FRAMING_DIR'];
const tag = process.env['FRAMING_TAG'] ?? 'after';
const peak = process.env['FRAMING_PEAK'] ?? 'matterhorn';
const seconds = Number(process.env['FRAMING_SECONDS'] ?? 90);
const discipline = process.env['FRAMING_DISCIPLINE'] ?? 'snowboard';
const FRAMING_MODULE = '/src/camera/framing.ts';
const FPS = 30;

interface Sample {
  t: number;
  kmh: number;
  mode: string;
  share: number;
  distance: number;
  boom: number;
  above: number;
  fov: number;
  crouch: number;
  left: number;
  right: number;
  bottom: number;
  top: number;
}

async function sample(page: Page): Promise<Sample | null> {
  return page.evaluate(async (url) => {
    const fr = (await import(/* @vite-ignore */ url)) as { cameraFraming(): Record<string, number | string> };
    const r = (window as unknown as { __steez: { rider(): { time: number; speedKmh: number; mode: string } | null } }).__steez.rider();
    if (!r) return null;
    const f = fr.cameraFraming();
    return { t: r.time, kmh: r.speedKmh, mode: r.mode, share: f['share'], distance: f['distance'], boom: f['boom'], above: f['above'], fov: f['fov'], crouch: f['crouch'], left: f['left'], right: f['right'], bottom: f['bottom'], top: f['top'] } as Sample;
  }, FRAMING_MODULE);
}

async function startRide(page: Page, query: string): Promise<void> {
  await page.clock.install({ time: new Date('2026-12-07T10:00:00Z') });
  await page.clock.pauseAt(new Date('2026-12-07T10:00:01Z'));
  await page.goto(`/?${query}`);
  for (let k = 0; k < 900; k++) {
    if ((await page.evaluate(() => document.body.dataset['state'])) === 'playing') break;
    await page.clock.runFor(50);
    await page.waitForTimeout(100);
  }
  expect(await page.evaluate(() => document.body.dataset['state'])).toBe('playing');
  await page.addStyleTag({ content: '#hud { display: none !important; }' });
}

function toCsv(rows: Sample[]): string {
  const head = 't,kmh,mode,share,px1080,distance,boom,above,fov,crouch';
  return `${[head, ...rows.map((r) => [r.t.toFixed(3), r.kmh.toFixed(2), r.mode, r.share.toFixed(4), (r.share * 1080).toFixed(1), r.distance.toFixed(3), r.boom.toFixed(3), r.above.toFixed(3), r.fov.toFixed(2), r.crouch.toFixed(2)].join(','))].join('\n')}\n`;
}

/** Steps the paused clock one 30 fps frame. */
async function frame(page: Page, f: number): Promise<void> {
  await page.clock.runFor(Math.round(((f + 1) * 1000) / FPS) - Math.round((f * 1000) / FPS));
}

test.describe('chase camera framing', () => {
  test.skip(!dir, 'set FRAMING_DIR to measure the framing');
  test.use({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  test.setTimeout(40 * 60_000);

  const stills: Record<string, Sample> = {};

  test('autopilot race: size against speed, stills at 30 and 90 km/h, in the air and on landing', async ({ page }) => {
    const out = dir as string;
    mkdirSync(out, { recursive: true });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await startRide(page, `peak=${peak}&mode=race&quality=high&autopilot=1&discipline=${discipline}`);
    const rows: Sample[] = [];
    const want = new Set(['30kmh', '90kmh', 'air', 'landing']);
    let airFrames = 0;
    let sinceLand = -1;
    for (let f = 0; f < seconds * FPS; f++) {
      await frame(page, f);
      const s = await sample(page);
      if (!s) continue;
      rows.push(s);
      let still: string | null = null;
      if (s.mode === 'air') {
        airFrames++;
        sinceLand = -1;
        if (airFrames === 15) still = 'air';
      } else {
        if (airFrames >= 15) sinceLand = 0;
        else if (sinceLand >= 0) sinceLand++;
        airFrames = 0;
        if (sinceLand === 3) still = 'landing';
        else if (s.kmh >= 30 && want.has('30kmh')) still = '30kmh';
        else if (s.kmh >= 90 && want.has('90kmh')) still = '90kmh';
      }
      if (still && want.has(still)) {
        want.delete(still);
        stills[still] = s;
        await page.screenshot({ path: join(out, `${tag}-${still}.png`) });
      }
    }
    writeFileSync(join(out, `${tag}-race.csv`), toCsv(rows));
    writeFileSync(join(out, `${tag}-stills-race.json`), JSON.stringify(stills, null, 1));
    console.log(`FRAMING race ${rows.length} frames, top ${Math.max(...rows.map((r) => r.kmh)).toFixed(0)} km/h, stills ${Object.keys(stills).join(' ')}, missing ${[...want].join(' ') || 'none'}`);
    expect(errors).toEqual([]);
  });

  test('straight tuck: stills at 110 and 130 km/h', async ({ page }) => {
    const out = dir as string;
    mkdirSync(out, { recursive: true });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await startRide(page, `peak=${peak}&mode=free&quality=high&discipline=${discipline}`);
    await page.keyboard.down('KeyW');
    const rows: Sample[] = [];
    const fast: Record<string, Sample> = {};
    const want = new Set(['110kmh', '130kmh']);
    for (let f = 0; f < 40 * FPS && want.size > 0; f++) {
      await frame(page, f);
      const s = await sample(page);
      if (!s) continue;
      rows.push(s);
      if (s.mode !== 'ground') continue;
      const still = s.kmh >= 130 ? '130kmh' : s.kmh >= 110 ? '110kmh' : null;
      if (still && want.has(still)) {
        want.delete(still);
        fast[still] = s;
        await page.screenshot({ path: join(out, `${tag}-${still}.png`) });
      }
    }
    await page.keyboard.up('KeyW');
    writeFileSync(join(out, `${tag}-tuck.csv`), toCsv(rows));
    writeFileSync(join(out, `${tag}-stills-tuck.json`), JSON.stringify(fast, null, 1));
    console.log(`FRAMING tuck ${rows.length} frames, top ${Math.max(...rows.map((r) => r.kmh)).toFixed(0)} km/h, stills ${Object.keys(fast).join(' ')}, missing ${[...want].join(' ') || 'none'}`);
    expect(errors).toEqual([]);
  });
});
