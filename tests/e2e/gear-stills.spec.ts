// Before-and-after stills of the rider's gear at 1920 x 1080: close-ups of every board and ski
// pose from the studio, turntables of the gear alone, and the chase camera in a real autopilot
// run on a paused clock (deterministic frames). Only runs with GSTILLS_DIR set:
//   GSTILLS_DIR=/path GSTILLS_TAG=before STEEZ_PORT=5187 npx playwright test gear-stills
// GSTILLS_ONLY=board,ski,turntable,dressed,quarter,chase picks the groups (default: all six).

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const dir = process.env['GSTILLS_DIR'];
const tag = process.env['GSTILLS_TAG'] ?? 'after';
const only = (process.env['GSTILLS_ONLY'] ?? 'board,ski,turntable,dressed,quarter,chase').split(',');

const BOARD_POSES = ['ride', 'heelside', 'toeside', 'tuck', 'brake', 'charge', 'grab', 'method', 'landing', 'wipeout', 'getup'];
const SKI_POSES = ['neutral', 'carveLeft', 'carveRight', 'tuck', 'plough', 'hockey', 'plant', 'charge', 'pop', 'air', 'safety', 'mute', 'tail', 'landing', 'wipeout', 'getup'];
/** Seconds into the ride for the chase stills; 13.83 s is frame 00415 of a 30 fps ski recording. */
const CHASE_TIMES = [3, 6, 9, 12, 13.5, 13.83, 14.17, 16];

test.skip(!dir, 'set GSTILLS_DIR to take the gear stills');
test.use({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
test.setTimeout(20 * 60_000);

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

async function studio(page: Page, query: string, file: string): Promise<void> {
  await page.goto(`/studio.html?${query}`);
  await page.waitForFunction(() => (window as unknown as { __studio?: { ready: boolean } }).__studio?.ready === true, null, { timeout: 60_000 });
  await page.screenshot({ path: join(dir as string, `${tag}-${file}.png`) });
  // A shot with &bench=N also reports the rider's median draw time (studio.ts bench).
  const ms = await page.evaluate(() => (window as unknown as { __studio: { benchMs?: number } }).__studio.benchMs);
  if (typeof ms === 'number') console.log(`bench ${file}: ${ms.toFixed(3)} ms`);
}

test('board poses', async ({ page }) => {
  test.skip(!only.includes('board'));
  mkdirSync(dir as string, { recursive: true });
  const errors = watchErrors(page);
  for (const pose of BOARD_POSES) await studio(page, `pose=${pose}`, `board-${pose}`);
  expect(errors).toEqual([]);
});

test('ski poses', async ({ page }) => {
  test.skip(!only.includes('ski'));
  mkdirSync(dir as string, { recursive: true });
  const errors = watchErrors(page);
  for (const pose of SKI_POSES) await studio(page, `discipline=ski&pose=${pose}`, `ski-${pose}`);
  expect(errors).toEqual([]);
});

test('turntables of the gear alone', async ({ page }) => {
  test.skip(!only.includes('turntable'));
  mkdirSync(dir as string, { recursive: true });
  const errors = watchErrors(page);
  for (const [discipline, pose] of [
    ['snowboard', 'ride'],
    ['ski', 'neutral'],
  ] as const) {
    for (let a = 0; a < 360; a += 45) {
      await studio(page, `discipline=${discipline}&pose=${pose}&gear=1&orbit=${a}&dist=2.6&ty=0.85&lift=0.3`, `turn-${discipline}-${String(a).padStart(3, '0')}`);
    }
    // Close-ups of the gear alone, then dressed to check the fit against the clothes. Head and hand
    // close-ups use a long lens from 1.6 m: the game camera's 0.5 m near plane cut into them from closer.
    for (const [gear, prefix] of [
      ['&gear=1', 'turn'],
      ['', 'fit'],
    ] as const) {
      const at = `discipline=${discipline}&pose=${pose}${gear}`;
      await studio(page, `${at}&focus=head&orbit=70&dist=1.6&lift=0.13&fov=15`, `${prefix}-${discipline}-head`);
      await studio(page, `${at}&focus=head&orbit=200&dist=1.6&lift=0.27&fov=15`, `${prefix}-${discipline}-head-back`);
      await studio(page, `${at}&focus=handL&orbit=40&dist=1.6&lift=0.44&fov=14`, `${prefix}-${discipline}-hand`);
      await studio(page, `${at}&focus=hands&orbit=100&dist=1.6&lift=0.2`, `${prefix}-${discipline}-hands`);
      await studio(page, `${at}&focus=feet&orbit=45&dist=1.1&lift=0.4`, `${prefix}-${discipline}-feet`);
      await studio(page, `${at}&focus=feet&orbit=160&dist=1.1&lift=0.3`, `${prefix}-${discipline}-feet-back`);
    }
  }
  expect(errors).toEqual([]);
});

test('turntables of the dressed rider', async ({ page }) => {
  test.skip(!only.includes('dressed'));
  mkdirSync(dir as string, { recursive: true });
  const errors = watchErrors(page);
  for (const [discipline, pose] of [
    ['snowboard', 'ride'],
    ['ski', 'neutral'],
  ] as const) {
    for (let a = 0; a < 360; a += 45) {
      await studio(page, `discipline=${discipline}&pose=${pose}&orbit=${a}&dist=3&ty=0.9&lift=0.25&fov=38`, `dressed-${discipline}-${String(a).padStart(3, '0')}`);
    }
    await studio(page, `discipline=${discipline}&pose=${pose}&focus=head&orbit=60&dist=1.6&lift=0.1&fov=17`, `dressed-${discipline}-head`);
    await studio(page, `discipline=${discipline}&pose=${pose}&focus=hands&orbit=100&dist=1.8&lift=0.2&fov=28`, `dressed-${discipline}-hands`);
  }
  expect(errors).toEqual([]);
});

/**
 * Studio poses from behind and above, as the chase camera sees them once it frames the rider at about a
 * quarter of the frame height (1080 p, 62 degree field of view, 5.4 m back, 1.7 m up).
 */
const QUARTER: ReadonlyArray<readonly [string, string]> = [
  ['snowboard', 'heelside'],
  ['snowboard', 'toeside'],
  ['snowboard', 'tuck'],
  ['snowboard', 'grab'],
  ['snowboard', 'method'],
  ['snowboard', 'landing'],
  ['ski', 'carveRight'],
  ['ski', 'mute'],
];

test('quarter-frame chase stills', async ({ page }) => {
  test.skip(!only.includes('quarter'));
  mkdirSync(dir as string, { recursive: true });
  const errors = watchErrors(page);
  for (const [discipline, pose] of QUARTER) {
    await studio(page, `discipline=${discipline}&pose=${pose}&orbit=250&dist=5.4&lift=1.7&ty=0.7&fov=62`, `quarter-${discipline}-${pose}`);
  }
  expect(errors).toEqual([]);
});

/** GSTILLS_SHOTS="name:query;name:query" takes any other studio shots (studio.ts lists the parameters). */
test('named studio shots', async ({ page }) => {
  const shots = (process.env['GSTILLS_SHOTS'] ?? '').split(';').filter((s) => s.includes(':'));
  test.skip(shots.length === 0, 'set GSTILLS_SHOTS');
  mkdirSync(dir as string, { recursive: true });
  const errors = watchErrors(page);
  for (const shot of shots) {
    const at = shot.indexOf(':');
    await studio(page, shot.slice(at + 1), shot.slice(0, at));
  }
  expect(errors).toEqual([]);
});

for (const discipline of ['snowboard', 'ski']) {
  test(`chase camera: ${discipline}`, async ({ page }) => {
    test.skip(!only.includes('chase'));
    mkdirSync(dir as string, { recursive: true });
    const errors = watchErrors(page);
    await page.clock.install({ time: new Date('2026-12-07T10:00:00Z') });
    await page.clock.pauseAt(new Date('2026-12-07T10:00:01Z'));
    await page.goto(`/?peak=mount-hood&autopilot=1&quality=high&discipline=${discipline}`);
    for (let k = 0; k < 600; k++) {
      if ((await page.evaluate(() => document.body.dataset['state'])) === 'playing') break;
      await page.clock.runFor(50);
      await page.waitForTimeout(100);
    }
    expect(await page.evaluate(() => document.body.dataset['state'])).toBe('playing');
    // Advance in 1000/30 ms frames, as the recorder does, so the stills match recorded frame numbers.
    let frame = 0;
    for (const t of CHASE_TIMES) {
      const target = Math.round(t * 30);
      while (frame < target) {
        await page.clock.runFor(Math.round(((frame + 1) * 1000) / 30) - Math.round((frame * 1000) / 30));
        frame++;
      }
      await page.screenshot({ path: join(dir as string, `${tag}-chase-${discipline}-${String(frame).padStart(5, '0')}.png`) });
    }
    expect(errors).toEqual([]);
  });
}
