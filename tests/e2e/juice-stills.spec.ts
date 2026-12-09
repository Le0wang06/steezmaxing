// Stills of the landing moment and live earning (agent 08/09, src/ui/hud.ts and src/effects/landingFeel.ts):
// the earning stack mid-air, a perfect landing with its pill and grade word, and a sketchy landing.
// The autopilot rides the bench course (?course=bench) by default; JUICE_QUERY='peak=whistler&mode=race' takes
// the Whistler big air instead, whose flip clears 1,500 points (the slow-motion landing; the test logs the game
// clock's rate just after it). A ride in Manual mode, with keys, is where sketchy landings and a bail come from;
// a keyboard ride of the bench tables on Auto is the third. Skipped unless STILLS_DIR is set:
//   STILLS_DIR=/some/dir STEEZ_PORT=5208 npx playwright test juice-stills
//   JUICE_QUERY='peak=whistler&mode=race' [JUICE_REDUCED=1] STILLS_DIR=/some/dir STEEZ_PORT=5208 npx playwright test juice-stills -g "perfect landing and"
// Every landing callout seen is logged, so a run says what it met even when a shot is missing.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const OUT = process.env['STILLS_DIR'] ?? '';
// The autopilot ride for the first test; JUICE_QUERY=peak=whistler&mode=race takes the Whistler big air.
const AUTO_QUERY = process.env['JUICE_QUERY'] ?? 'course=bench';

test.skip(OUT === '', 'set STILLS_DIR to take stills');
test.use({ viewport: { width: 1600, height: 900 } });
// JUICE_REDUCED=1 rides with the system's reduced-motion preference on: no slow-motion, lighter shake.
const REDUCED = process.env['JUICE_REDUCED'] === '1';

interface Seen {
  grade: string;
  text: string;
  word: string;
}

async function landings(page: Page): Promise<Seen[]> {
  return page.evaluate(() => (window as unknown as { __juice: Seen[] }).__juice);
}

async function record(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const seen: { grade: string; text: string; word: string }[] = [];
    (window as unknown as { __juice: typeof seen }).__juice = seen;
    const watch = (): void => {
      const box = document.getElementById('hud-callouts');
      if (!box) {
        requestAnimationFrame(watch);
        return;
      }
      new MutationObserver((list) => {
        for (const m of list)
          for (const n of m.addedNodes) {
            if (!(n instanceof HTMLElement) || !n.classList.contains('callout')) continue;
            seen.push({ grade: n.dataset['grade'] ?? n.className, text: n.querySelector('.callout-text')?.textContent ?? '', word: n.querySelector('.callout-word')?.textContent ?? '' });
          }
      }).observe(box, { childList: true });
    };
    watch();
  });
}

const riderMode = (page: Page): Promise<string> => page.evaluate(() => (window as unknown as { __steez: { rider(): { mode: string } | null } }).__steez.rider()?.mode ?? 'none');

test('juice: mid-air earning, a perfect landing and its grade word', async ({ page }) => {
  test.setTimeout(420_000);
  mkdirSync(OUT, { recursive: true });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await record(page);
  if (REDUCED) await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/?${AUTO_QUERY}&autopilot=1&quality=medium`);
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 120_000 });
  const shots = new Set<string>();
  const shot = async (name: string): Promise<void> => {
    if (shots.has(name)) return;
    shots.add(name);
    await page.screenshot({ path: join(OUT, `juice-${name}.png`) });
  };
  const started = Date.now();
  // A perfect landing over 1,500 points is the slow-motion one; the newest callout is the first child.
  const bigPerfect = (): Promise<boolean> =>
    page.evaluate(() => {
      const c = document.querySelector<HTMLElement>('#hud-callouts .callout');
      if (c?.dataset['grade'] !== 'perfect') return false;
      return Number((c.querySelector('.ct-points')?.textContent ?? '0').replace(/[^\d]/g, '')) > 1500;
    });
  while (Date.now() - started < 330_000 && !(shots.has('air-2') && shots.has('perfect') && shots.has('big-word'))) {
    const mode = await riderMode(page);
    if (mode === 'air' && (await page.locator('.hud-earn:not([hidden]) .earn-pill:not([hidden])').count()) >= 1) await shot(shots.has('air') ? 'air-2' : 'air');
    if (!shots.has('big-slowmo') && (await bigPerfect())) {
      // Game seconds per wall second just after the big landing, sampled in the page: under 1 is the slow-motion.
      const rates = await page.evaluate(async () => {
        const s = (window as unknown as { __steez: { rider(): { time: number } } }).__steez;
        const out: number[] = [];
        let wall = performance.now();
        let game = s.rider().time;
        for (let k = 0; k < 12; k++) {
          await new Promise((done) => setTimeout(done, 60));
          const w = performance.now();
          const g = s.rider().time;
          out.push(Number(((g - game) / ((w - wall) / 1000)).toFixed(2)));
          wall = w;
          game = g;
        }
        return out;
      });
      console.log('big landing clock rates (game s per wall s, every 60 ms):', JSON.stringify(rates));
      await shot('big-slowmo');
    }
    const word = page.locator('#hud-callouts .callout:first-child[data-grade="perfect"] .callout-word[data-shown="true"]');
    if ((await word.count()) > 0) {
      if (await bigPerfect()) await shot('big-word');
      else await shot('perfect');
    }
    await page.waitForTimeout(40);
  }
  console.log('landings seen:', JSON.stringify(await landings(page)));
  expect(shots.has('air')).toBe(true);
  expect(errors).toEqual([]);
});

test('juice: a sketchy landing and a bail on Manual', async ({ page }) => {
  test.setTimeout(300_000);
  mkdirSync(OUT, { recursive: true });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await record(page);
  // Manual landing mode: no correction, so half-finished spins come down sketchy or as a crash.
  await page.addInitScript(() => localStorage.setItem('steez:settings:v1', JSON.stringify({ landingMode: 'manual', mode: 'free' })));
  await page.goto('/?peak=mount-hood&mode=free&quality=medium');
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 120_000 });
  await page.waitForTimeout(2500);
  const shots = new Set<string>();
  // Shoot the newest callout while it is fresh: a sketchy landing, and the bank line under a crash.
  const catchShots = async (): Promise<void> => {
    const fresh = await page.evaluate(() => {
      const c = document.querySelector<HTMLElement>('#hud-callouts .callout');
      return { sketchy: c?.dataset['grade'] === 'sketchy', bail: c?.querySelector('.callout-bank') !== null && c !== null };
    });
    if (!shots.has('sketchy') && fresh.sketchy) {
      await page.waitForTimeout(120);
      shots.add('sketchy');
      await page.screenshot({ path: join(OUT, 'juice-sketchy.png') });
    }
    if (!shots.has('bail') && fresh.bail) {
      await page.waitForTimeout(120);
      shots.add('bail');
      await page.screenshot({ path: join(OUT, 'juice-bail.png') });
    }
  };
  for (let attempt = 0; attempt < 14 && !(shots.has('sketchy') && shots.has('bail')); attempt++) {
    // Wait for the rider to be back on the snow, catching a bail's callout while it is still fresh.
    const until = Date.now() + 20_000;
    while ((await riderMode(page)) !== 'ground' && Date.now() < until) {
      await catchShots();
      await page.waitForTimeout(40);
    }
    await page.waitForTimeout(300);
    // Pop with a spin wound up, and let it go at different lengths so some land short.
    await page.keyboard.down('Space');
    await page.keyboard.down(attempt % 2 ? 'a' : 'd');
    await page.waitForTimeout(260 + 70 * (attempt % 4));
    await page.keyboard.up('Space');
    if (shots.has('sketchy')) {
      // Once a sketchy landing is in hand, keep spinning into the snow: a board that comes down across the
      // slope is a crash, which is the bail we still need.
      for (let k = 0; k < 80 && (await riderMode(page)) === 'air'; k++) await page.waitForTimeout(25);
    } else await page.waitForTimeout(80 + 40 * (attempt % 3));
    await page.keyboard.up(attempt % 2 ? 'a' : 'd');
    for (let k = 0; k < 60; k++) {
      await catchShots();
      await page.waitForTimeout(40);
    }
    // A crash leaves the rider down: R rides again only from pause or results, so just wait for recovery.
  }
  console.log('landings seen:', JSON.stringify(await landings(page)));
  expect(shots.size).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test('juice: a big spin off the bench medium table on Auto (slow-motion and a big grade word)', async ({ page }) => {
  test.setTimeout(420_000);
  mkdirSync(OUT, { recursive: true });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await record(page);
  await page.addInitScript(() => localStorage.setItem('steez:settings:v1', JSON.stringify({ landingMode: 'auto', mode: 'free' })));
  await page.goto('/?course=bench&quality=medium');
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 120_000 });
  interface R {
    x: number;
    z: number;
    mode: string;
    time: number;
    airTime: number;
    speedKmh: number;
  }
  const rider = (): Promise<R> => page.evaluate(() => (window as unknown as { __steez: { rider(): R } }).__steez.rider());
  // The bench line is x = 0 except the S-turn (src/terrain/benchCourse.ts benchLineX).
  const lineX = (z: number): number => (z <= 900 || z >= 1200 ? 0 : 90 * Math.sin((Math.PI * (z - 900)) / 300));
  const held = new Set<string>();
  const hold = async (key: string, on: boolean): Promise<void> => {
    if (on === held.has(key)) return;
    if (on) {
      held.add(key);
      await page.keyboard.down(key);
    } else {
      held.delete(key);
      await page.keyboard.up(key);
    }
  };
  const shots = new Set<string>();
  const started = Date.now();
  let spinning = false;
  let lastX = 0;
  let lastZ = 0;
  let lastLog = 0;
  const clock: { wall: number; game: number }[] = [];
  let r0 = await rider();
  while (Date.now() - started < 330_000 && !shots.has('big-word') && r0.z < 2400) {
    const r = await rider();
    r0 = r;
    if (Date.now() - lastLog > 5000) {
      lastLog = Date.now();
      console.log(`z ${r.z.toFixed(0)} x ${r.x.toFixed(1)} ${r.mode} ${r.speedKmh.toFixed(0)} km/h`);
    }
    const inPark = (r.z > 1540 && r.z < 1760) || (r.z > 1880 && r.z < 2160);
    if (r.mode === 'ground') {
      // Aim at the line 15 m ahead: turn toward it by which side of the travel direction it lies on.
      const fx = r.x - lastX;
      const fz = r.z - lastZ;
      const fl = Math.hypot(fx, fz);
      const dx = lineX(r.z + 15) - r.x;
      const dz = 15;
      // Right of travel is (-fz, fx) with x east and z south.
      const side = fl > 1e-3 ? (dx * -fz + dz * fx) / (fl * Math.hypot(dx, dz)) : 0;
      await hold('d', side > 0.08);
      await hold('a', side < -0.08);
      // Brake into the tables to about their design speed (docs/BENCH_COURSE.md: 12 to 18 m/s).
      await hold('s', r.z > 1540 && r.z < 1760 && r.speedKmh > 52);
    }
    lastX = r.x;
    lastZ = r.z;
    if (r.mode === 'air' && r.airTime > 0.05 && !spinning && inPark) {
      // Off a lip: hold a spin and a grab through the air; Auto takes the spin to the tier the air allows.
      spinning = true;
      await hold('a', false);
      await hold('s', false);
      await hold('d', true);
      await hold('j', true);
    }
    if (spinning && r.mode === 'air' && !shots.has('big-air') && (await page.locator('.hud-earn:not([hidden]) .earn-pill:not([hidden])').count()) >= 2) {
      shots.add('big-air');
      await page.screenshot({ path: join(OUT, 'juice-big-air.png') });
    }
    if (spinning && r.mode !== 'air') {
      spinning = false;
      await hold('d', false);
      await hold('j', false);
    }
    const top = await page.evaluate(() => {
      const c = document.querySelector<HTMLElement>('#hud-callouts .callout');
      const pts = Number((c?.querySelector('.ct-points')?.textContent ?? '0').replace(/[^\d]/g, ''));
      return { grade: c?.dataset['grade'] ?? '', points: pts, word: c?.querySelector<HTMLElement>('.callout-word')?.dataset['shown'] === 'true' };
    });
    if (top.grade === 'perfect' && top.points > 1500) {
      clock.push({ wall: Date.now(), game: r.time });
      if (!shots.has('big-land')) {
        shots.add('big-land');
        await page.screenshot({ path: join(OUT, 'juice-big-land.png') });
      }
      if (top.word && !shots.has('big-word')) {
        shots.add('big-word');
        await page.screenshot({ path: join(OUT, 'juice-big-word.png') });
      }
    }
    await page.waitForTimeout(30);
  }
  // Game seconds per wall second between samples just after the big landing (the slow-motion reads below 1).
  const rates: number[] = [];
  for (let k = 1; k < clock.length; k++) {
    const a = clock[k - 1];
    const b = clock[k];
    if (a && b && b.wall > a.wall) rates.push((b.game - a.game) / ((b.wall - a.wall) / 1000));
  }
  console.log('big landing clock rates:', JSON.stringify(rates.map((x) => Number(x.toFixed(2)))));
  console.log('landings seen:', JSON.stringify(await landings(page)));
  expect(errors).toEqual([]);
});
