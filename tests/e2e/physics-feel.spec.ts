// A ride on real key presses, the way a player rides: S-turns, an ollie, a tuck, then a brake to a stop,
// on Mount Hood in free ride. The page clock is paused and stepped one frame (1/30 s) at a time, so the
// ride is the same every run. Every frame logs the speed, the turn radius of the travel line and the lean
// that turn needs (atan(v^2 / g R), what the physics balances an edge against; the test hook does not
// expose the edge itself), and the checks hold the physics to what a rider would feel.
//
// With PHYS_RECORD_DIR set it also saves every frame as a PNG and the log as ride.csv there:
//   PHYS_RECORD_DIR=/path/to/frames STEEZ_PORT=5204 npx playwright test physics-feel
// then encode: ffmpeg -framerate 30 -i /path/to/frames/%05d.png -pix_fmt yuv420p ride.mp4

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const dir = process.env['PHYS_RECORD_DIR'];
const FPS = 30;
const G = 9.81;

interface RiderView {
  x: number;
  y: number;
  z: number;
  mode: string;
  speedKmh: number;
  time: number;
}

/** The ride: which keys are held from each time (seconds since the ride started) until the next entry. */
const SCRIPT: ReadonlyArray<{ from: number; keys: readonly string[]; part: string }> = [
  { from: 0, keys: [], part: 'run-in' },
  { from: 2, keys: ['KeyD'], part: 'turn right' },
  { from: 3.4, keys: ['KeyA'], part: 'turn left' },
  { from: 4.8, keys: ['KeyD'], part: 'turn right' },
  { from: 6.2, keys: ['KeyA'], part: 'turn left' },
  { from: 7.6, keys: ['Space'], part: 'ollie charge' },
  { from: 8.2, keys: [], part: 'ollie' },
  { from: 9.6, keys: ['KeyW'], part: 'tuck' },
  { from: 11.4, keys: ['KeyS'], part: 'brake' },
  { from: 22, keys: [], part: 'end' },
];

interface Sample {
  t: number;
  part: string;
  keys: string;
  speedKmh: number;
  mode: string;
  x: number;
  y: number;
  z: number;
  /** Signed radius of the travel line (m, + turning right, Infinity straight), from the positions 0.2 s either side. */
  radius: number;
  /** The lean that turn needs at this speed, degrees (signed like the radius). */
  leanDeg: number;
}

function scriptAt(t: number): (typeof SCRIPT)[number] {
  let at = SCRIPT[0]!;
  for (const s of SCRIPT) if (t >= s.from) at = s;
  return at;
}

async function rider(page: Page): Promise<RiderView> {
  const r = await page.evaluate(() => (window as unknown as { __steez: { rider(): RiderView | null } }).__steez.rider());
  if (!r) throw new Error('no rider');
  return r;
}

/** Signed radius (m) of the circle through three horizontal points: + when the path bends right (heading increasing). */
function radiusThrough(a: Sample, b: Sample, c: Sample): number {
  const abx = b.x - a.x;
  const abz = b.z - a.z;
  const bcx = c.x - b.x;
  const bcz = c.z - b.z;
  const acx = c.x - a.x;
  const acz = c.z - a.z;
  const cross = abx * bcz - abz * bcx;
  if (Math.abs(cross) < 1e-6) return Number.POSITIVE_INFINITY;
  return (Math.hypot(abx, abz) * Math.hypot(bcx, bcz) * Math.hypot(acx, acz)) / (2 * cross);
}

function median(values: number[]): number {
  const sorted = [...values].sort((p, q) => p - q);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
}

test.use({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
test.setTimeout(10 * 60_000);

test('S-turns, an ollie, a tuck and a brake to a stop feel like riding', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  if (dir) mkdirSync(dir, { recursive: true });
  await page.clock.install({ time: new Date('2026-12-08T10:00:00Z') });
  await page.clock.pauseAt(new Date('2026-12-08T10:00:01Z'));
  await page.goto('/?peak=mount-hood&mode=free&discipline=snowboard');
  // Tiles load over the real network; nudge the paused clock until the ride starts.
  for (let k = 0; k < 600; k++) {
    if ((await page.evaluate(() => document.body.dataset['state'])) === 'playing') break;
    await page.clock.runFor(50);
    await page.waitForTimeout(100);
  }
  expect(await page.evaluate(() => document.body.dataset['state'])).toBe('playing');

  const t0 = (await rider(page)).time;
  const end = SCRIPT[SCRIPT.length - 1]!.from;
  const samples: Sample[] = [];
  let held: readonly string[] = [];
  for (let f = 0; ; f++) {
    const r = await rider(page);
    const t = r.time - t0;
    if (t >= end) break;
    const now = scriptAt(t);
    if (now.keys.join() !== held.join()) {
      for (const k of held) if (!now.keys.includes(k)) await page.keyboard.up(k);
      for (const k of now.keys) if (!held.includes(k)) await page.keyboard.down(k);
      held = now.keys;
    }
    samples.push({ t, part: now.part, keys: now.keys.join('+'), speedKmh: r.speedKmh, mode: r.mode, x: r.x, y: r.y, z: r.z, radius: Number.NaN, leanDeg: Number.NaN });
    if (dir) await page.screenshot({ path: join(dir, `${String(f).padStart(5, '0')}.png`) });
    await page.clock.runFor(Math.round(((f + 1) * 1000) / FPS) - Math.round((f * 1000) / FPS));
    if (f > end * FPS * 3) throw new Error('the ride clock is not advancing');
  }
  for (const k of held) await page.keyboard.up(k);

  // Radius and lean from the positions 0.2 s either side of each frame.
  const span = Math.round(0.2 * FPS);
  for (let k = span; k + span < samples.length; k++) {
    const s = samples[k]!;
    s.radius = radiusThrough(samples[k - span]!, s, samples[k + span]!);
    const v = s.speedKmh / 3.6;
    s.leanDeg = Number.isFinite(s.radius) ? (Math.sign(s.radius) * Math.atan((v * v) / (G * Math.abs(s.radius))) * 180) / Math.PI : 0;
  }
  if (dir) {
    const rows = samples.map((s) =>
      [s.t.toFixed(3), s.part, s.keys, s.speedKmh.toFixed(2), s.mode, s.radius.toFixed(1), s.leanDeg.toFixed(1), s.x.toFixed(2), s.y.toFixed(2), s.z.toFixed(2)].join(','),
    );
    writeFileSync(join(dir, 'ride.csv'), ['t,part,keys,speed_kmh,mode,radius_m,lean_deg,x,y,z', ...rows].join('\n') + '\n');
  }

  // One line per part: speed in and out, the median turn radius and lean, and the lateral g that turn pulls.
  const parts = SCRIPT.slice(0, -1).map((s, i) => {
    const to = SCRIPT[i + 1]!.from;
    const own = samples.filter((p) => p.t >= s.from && p.t < to);
    const settled = own.filter((p) => p.t >= s.from + 0.5 && p.mode === 'ground' && Number.isFinite(p.radius));
    const r = median(settled.map((p) => p.radius));
    const vMid = median(settled.map((p) => p.speedKmh / 3.6));
    return {
      part: s.part,
      from: s.from,
      inKmh: own[0]?.speedKmh ?? Number.NaN,
      outKmh: own[own.length - 1]?.speedKmh ?? Number.NaN,
      radius: r,
      leanDeg: median(settled.map((p) => p.leanDeg)),
      lateralG: Number.isFinite(r) ? (vMid * vMid) / (G * Math.abs(r)) : 0,
      modes: [...new Set(own.map((p) => p.mode))].join('/'),
    };
  });
  console.log('part          from   in km/h  out km/h  radius m  lean deg  lateral g  modes');
  for (const p of parts) {
    console.log(
      `${p.part.padEnd(13)} ${p.from.toFixed(1).padStart(4)} ${p.inKmh.toFixed(1).padStart(9)} ${p.outKmh.toFixed(1).padStart(9)} ${p.radius.toFixed(1).padStart(9)} ${p.leanDeg.toFixed(0).padStart(9)} ${p.lateralG.toFixed(2).padStart(10)}  ${p.modes}`,
    );
  }

  // Never down, and no page errors.
  expect(samples.some((s) => s.mode === 'crashed')).toBe(false);
  expect(errors).toEqual([]);

  // The run-in picks up speed down the fall line.
  const runIn = parts.find((p) => p.part === 'run-in')!;
  expect(runIn.outKmh).toBeGreaterThan(runIn.inKmh + 5);

  // S-turns: each holds a carved arc the way it is steered (right bends + , left bends -), the arc tightens with
  // the edge (tens of metres, not hundreds), and the turn pulls real lateral g without the rider stopping.
  const turns = parts.filter((p) => p.part.startsWith('turn'));
  expect(turns).toHaveLength(4);
  for (const t of turns) {
    expect(Math.sign(t.radius)).toBe(t.part === 'turn right' ? 1 : -1);
    expect(Math.abs(t.radius)).toBeGreaterThan(3);
    expect(Math.abs(t.radius)).toBeLessThan(80);
    expect(t.lateralG).toBeGreaterThan(0.2);
    expect(t.outKmh).toBeGreaterThan(10);
  }

  // The tuck gains speed.
  const tuck = parts.find((p) => p.part === 'tuck')!;
  expect(tuck.outKmh).toBeGreaterThan(tuck.inKmh);

  // The ollie: charged on Space, it pops on release and lands again on its feet.
  const pop = samples.filter((s) => s.t >= 8.2 && s.t < 8.8);
  expect(pop.some((s) => s.mode === 'air')).toBe(true);
  const ollie = samples.filter((s) => s.t >= 8.2 && s.t < 9.6);
  expect(ollie[ollie.length - 1]?.mode).toBe('ground');

  // The brake: a heelside hockey stop brings the rider to a stop from about 95 km/h on Mount Hood's steep top
  // within the 10.6 s it is held. The pitch there is about 45 degrees, where 0.9 g of brake nets only about 0.2 g
  // against gravity, so it takes about 8.5 s (since the realism pass's lower drag; on a 30 degree plane the physics
  // stops from 97 km/h in about 5 s).
  const brake = samples.filter((s) => s.t >= 11.4 && s.t < 22);
  const stopAt = brake.find((s) => s.speedKmh < 2);
  expect(stopAt, `slowest while braking: ${Math.min(...brake.map((s) => s.speedKmh)).toFixed(1)} km/h`).toBeDefined();
  console.log(`brake: ${brake[0]?.speedKmh.toFixed(1)} km/h to under 2 km/h in ${((stopAt?.t ?? Number.NaN) - 11.4).toFixed(2)} s`);
});
