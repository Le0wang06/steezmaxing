// The chase camera's framing in the real game (agent 06): the rider's height on screen, measured from the
// rider's projected box (src/camera/framing.ts), frame by frame on a paused clock at 30 frames per second.
//
// 1. Always runs: the autopilot race on Whistler, the ride the Riders Republic study used. On the snow the rider
//    fills at least FILL_SNOW of the frame height at every speed, and at least FILL_AIR in the air.
// 2. With FRAMING_DIR set, the study's moments as stills, at the same race times as the study sheets (carve
//    S-turns from 2 s, the roll-off air from 8.3 s, high speed from 12 s, the straight from 30 s), with the
//    framing and the frame's luma (mean, 99th percentile, by thirds of the frame) beside each still, and a haze
//    A/B at the straight: the frame with the mid-ground haze off (HAZE_AB=fog: the whole height fog), to
//    measure what the haze adds to the mid-ground.
// 3. With FRAMING_DIR set, a straight tuck down the fall line in free ride, stills at 110 and 130 km/h.
//
//   FRAMING_DIR=/path FRAMING_TAG=after CI=1 STEEZ_PORT=5206 npx playwright test camera-framing
//
// FRAMING_PEAK (whistler) and FRAMING_QUALITY (high) pick the ride for 2 and 3. Writes <tag>-<moment>-<n>.png,
// <tag>-moments.json (framing and luma per still, the haze A/B) and <tag>-race.csv / <tag>-tuck.csv (one row a
// frame). The framing is read through the dev server's own module URL, the instance the game uses.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import pngjs from 'pngjs';

const dir = process.env['FRAMING_DIR'];
const tag = process.env['FRAMING_TAG'] ?? 'after';
const peak = process.env['FRAMING_PEAK'] ?? 'whistler';
const quality = process.env['FRAMING_QUALITY'] ?? 'high';
const FRAMING_MODULE = '/src/camera/framing.ts';
const UNIFORMS_MODULE = '/src/rendering/sceneUniforms.ts';
const CAMERA_MODULE = '/src/camera/camera.ts';
const FPS = 30;

/** The rider's height on screen, as a share of the frame height: at least this on the snow, at every speed. */
const FILL_SNOW = 0.38; // slimmer draped outfit reads ~0.39 at worst; RR is 0.28-0.52
/** And at least this in the air. */
const FILL_AIR = 0.22;
/** The landing squat: frames this long after a touchdown (s) are reported apart. */
const LANDING_S = 0.25;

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
  view: string;
  /** The camera's lifts over its boom (m): applied, and wanted by the sight line, the sight line ahead and the eye's sphere. */
  lift: number;
  sightLift: number;
  aheadLift: number;
  sphereLift: number;
  floor: number;
  fill: number;
  pullIn: number;
  poseShare: number;
  lagY: number;
  lagH: number;
  elevation: number;
  left: number;
  right: number;
  bottom: number;
  top: number;
}

async function sample(page: Page): Promise<Sample | null> {
  return page.evaluate(async ([url, camUrl]) => {
    const fr = (await import(/* @vite-ignore */ url)) as { cameraFraming(): Record<string, number | string> };
    const cam = (await import(/* @vite-ignore */ camUrl)) as { chaseDebug(): Record<string, number> | null };
    const d = cam.chaseDebug();
    const r = (window as unknown as { __steez: { rider(): { time: number; speedKmh: number; mode: string } | null } }).__steez.rider();
    if (!r) return null;
    const f = fr.cameraFraming();
    return {
      t: r.time,
      kmh: r.speedKmh,
      mode: r.mode,
      share: f['share'],
      distance: f['distance'],
      boom: f['boom'],
      above: f['above'],
      fov: f['fov'],
      crouch: f['crouch'],
      view: f['view'],
      lift: d?.['lift'] ?? 0,
      sightLift: d?.['sightLift'] ?? 0,
      aheadLift: d?.['aheadLift'] ?? 0,
      sphereLift: d?.['sphereLift'] ?? 0,
      floor: d?.['floor'] ?? 0,
      fill: d?.['fill'] ?? 1,
      pullIn: d?.['pullIn'] ?? 0,
      poseShare: d?.['poseShare'] ?? 0,
      lagY: d?.['lagY'] ?? 0,
      lagH: d?.['lagH'] ?? 0,
      elevation: d?.['elevation'] ?? 0,
      left: f['left'],
      right: f['right'],
      bottom: f['bottom'],
      top: f['top'],
    } as Sample;
  }, [FRAMING_MODULE, CAMERA_MODULE] as const);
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
  // Let the first streamed tiles land (real time; the game clock stays paused).
  for (let k = 0; k < 10; k++) await page.waitForTimeout(150);
}

function toCsv(rows: Sample[]): string {
  const head = 't,kmh,mode,share,px1080,distance,boom,above,fov,crouch,lift,sightLift,aheadLift,sphereLift,floor,fill,pullIn,poseShare,lagY,lagH,elevation,bottom,top';
  return `${[head, ...rows.map((r) => [r.t.toFixed(3), r.kmh.toFixed(2), r.mode, r.share.toFixed(4), (r.share * 1080).toFixed(1), r.distance.toFixed(3), r.boom.toFixed(3), r.above.toFixed(3), r.fov.toFixed(2), r.crouch.toFixed(2), r.lift.toFixed(2), r.sightLift.toFixed(2), r.aheadLift.toFixed(2), r.sphereLift.toFixed(2), r.floor.toFixed(2), r.fill.toFixed(3), r.pullIn.toFixed(2), r.poseShare.toFixed(4), r.lagY.toFixed(2), r.lagH.toFixed(2), r.elevation.toFixed(2), r.bottom.toFixed(2), r.top.toFixed(2)].join(','))].join('\n')}\n`;
}

/** Steps the paused clock one 30 fps frame. */
async function frame(page: Page, f: number): Promise<void> {
  await page.clock.runFor(Math.round(((f + 1) * 1000) / FPS) - Math.round((f * 1000) / FPS));
}

/** Luma statistics of a screenshot: Rec. 709 luma of the encoded sRGB levels (0..255). */
interface Luma {
  mean: number;
  p50: number;
  p90: number;
  p99: number;
  /** Mean luma of the top, middle and bottom thirds of the frame. */
  thirds: [number, number, number];
}

function lumaOf(png: pngjs.PNG): Float32Array {
  const out = new Float32Array(png.width * png.height);
  for (let i = 0; i < out.length; i++) {
    out[i] = 0.2126 * (png.data[i * 4] as number) + 0.7152 * (png.data[i * 4 + 1] as number) + 0.0722 * (png.data[i * 4 + 2] as number);
  }
  return out;
}

function lumaStats(png: pngjs.PNG): Luma {
  const y = lumaOf(png);
  const sorted = Float32Array.from(y).sort();
  const at = (p: number): number => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] as number;
  const third = (k: number): number => {
    const r0 = Math.floor((k * png.height) / 3);
    const r1 = Math.floor(((k + 1) * png.height) / 3);
    let s = 0;
    for (let i = r0 * png.width; i < r1 * png.width; i++) s += y[i] as number;
    return s / ((r1 - r0) * png.width);
  };
  let sum = 0;
  for (const v of y) sum += v;
  return { mean: sum / y.length, p50: at(0.5), p90: at(0.9), p99: at(0.99), thirds: [third(0), third(1), third(2)] };
}

const round = (v: number, d = 1): number => Number(v.toFixed(d));

/** The study's moments: race times (s) of six stills each, as the comparison sheets laid them out. */
const MOMENTS: Record<string, readonly number[]> = {
  carve: [2.04, 2.87, 3.7, 4.54, 5.37, 6.2],
  kicker: [8.3, 8.87, 9.43, 9.99, 10.57, 11.13],
  speed: [12.04, 12.44, 12.84, 13.24, 13.64, 14.04],
  straight: [30.02, 30.3, 30.57, 30.82, 31.1, 31.37],
};

test.describe('chase camera framing', () => {
  test.use({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });

  test('Whistler race: the rider fills the frame on the snow and in the air', async ({ page }) => {
    test.setTimeout(15 * 60_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await startRide(page, 'peak=whistler&mode=race&quality=medium&autopilot=1&discipline=snowboard');
    const rows: Sample[] = [];
    for (let f = 0; f < 22 * FPS; f++) {
      await frame(page, f);
      const s = await sample(page);
      if (s && s.view === 'chase') rows.push(s);
    }
    mkdirSync('test-results', { recursive: true });
    writeFileSync(join('test-results', 'camera-framing-whistler.csv'), toCsv(rows));
    // On the snow from walking pace up (the first few frames start from rest), and in the air past the take-off.
    // The landing's squat (crouch to 1 in one step, the rider's box a third shorter) is the rider's and passes in
    // a quarter of a second: the frames within LANDING_S of a touchdown are reported, not held to FILL_SNOW.
    let airUntil = -Infinity;
    const landing = new Set<Sample>();
    for (const r of rows) {
      if (r.mode === 'air') airUntil = r.t;
      else if (r.t - airUntil < LANDING_S) landing.add(r);
    }
    const snow = rows.filter((r) => r.mode === 'ground' && r.kmh >= 10 && !landing.has(r));
    const air = rows.filter((r) => r.mode === 'air');
    const low = (xs: Sample[]): Sample | undefined => xs.reduce<Sample | undefined>((m, r) => (!m || r.share < m.share ? r : m), undefined);
    const bands = [[10, 30], [30, 60], [60, 90], [90, 200]].map(([a, b]) => {
      const xs = snow.filter((r) => r.kmh >= (a as number) && r.kmh < (b as number));
      return `${a}-${b} km/h: ${xs.length} frames, min ${(low(xs)?.share ?? Number.NaN).toFixed(3)}`;
    });
    console.log(`FILL landing squats ${landing.size} frames, min ${(low([...landing])?.share ?? Number.NaN).toFixed(3)}`);
    console.log(`FILL snow ${bands.join('; ')}; air ${air.length} frames, min ${(low(air)?.share ?? Number.NaN).toFixed(3)}; top ${Math.max(...rows.map((r) => r.kmh)).toFixed(0)} km/h`);
    expect(snow.length).toBeGreaterThan(10 * FPS);
    expect(Math.max(...snow.map((r) => r.kmh))).toBeGreaterThan(80);
    const lowSnow = low(snow) as Sample;
    expect(lowSnow.share, `snow at ${lowSnow.t.toFixed(2)} s, ${lowSnow.kmh.toFixed(0)} km/h`).toBeGreaterThanOrEqual(FILL_SNOW);
    if (air.length > 0) {
      const lowAir = low(air) as Sample;
      expect(lowAir.share, `air at ${lowAir.t.toFixed(2)} s`).toBeGreaterThanOrEqual(FILL_AIR);
    }
    // Never cropped: the rider's box stays inside the frame.
    for (const r of rows) {
      expect(r.top, `top at ${r.t.toFixed(2)} s`).toBeLessThanOrEqual(1);
      expect(r.bottom, `bottom at ${r.t.toFixed(2)} s`).toBeGreaterThanOrEqual(-1);
    }
    expect(errors).toEqual([]);
  });

  test('study moments: stills, framing and luma', async ({ page }) => {
    test.skip(!dir, 'set FRAMING_DIR to take the study stills');
    test.setTimeout(40 * 60_000);
    const out = dir as string;
    mkdirSync(out, { recursive: true });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await startRide(page, `peak=${peak}&mode=race&quality=${quality}&autopilot=1&discipline=snowboard`);
    const shots: Array<{ moment: string; n: number; file: string; framing: Sample; luma: Luma }> = [];
    const queue = Object.entries(MOMENTS)
      .flatMap(([moment, times]) => times.map((t, n) => ({ moment, n, t })))
      .sort((a, b) => a.t - b.t);
    const end = (queue.at(-1)?.t ?? 0) + 0.2;
    const rows: Sample[] = [];
    let haze: { kind: string; lift: number; pixels: number; darkLift: number; darkPixels: number; thirdsOn: number[]; thirdsOff: number[] } | null = null;
    for (let f = 0; f < end * FPS + 60 && queue.length > 0; f++) {
      await frame(page, f);
      const s = await sample(page);
      if (!s) continue;
      rows.push(s);
      while (queue.length > 0 && s.t >= (queue[0]?.t ?? Infinity)) {
        const q = queue.shift() as { moment: string; n: number; t: number };
        const file = join(out, `${tag}-${q.moment}-${q.n}.png`);
        const buf = await page.screenshot({ path: file });
        shots.push({ moment: q.moment, n: q.n, file, framing: s, luma: lumaStats(pngjs.PNG.sync.read(buf)) });
        if (q.moment === 'straight' && q.n === 0) {
          // The haze A/B: this frame (haze on), the next with the height fog off, the one after with it on again.
          // The rider and the near snow move between frames; the mid-ground (hundreds of metres off) does not.
          // So the haze is measured only where the two haze-on frames agree (still pixels), as the haze-off
          // frame's difference from their mean, over the pixels the haze changed by at least two levels.
          // HAZE_AB=fog takes the whole height fog away instead of only the mid-ground haze.
          const which = process.env['HAZE_AB'] === 'fog' ? 'fog' : 'mid';
          type Haze = { sceneUniforms: { uFog: { value: { w: number } }; uMidHaze?: { value: { x: number } } } };
          const set = async (v: number): Promise<void> =>
            page.evaluate(
              async ([url, value, kind]) => {
                const u = ((await import(/* @vite-ignore */ url as string)) as Haze).sceneUniforms;
                if (kind === 'fog') u.uFog.value.w = value as number;
                else if (u.uMidHaze) u.uMidHaze.value.x = value as number;
              },
              [UNIFORMS_MODULE, v, which] as const,
            );
          const base = await page.evaluate(
            async ([url, kind]) => {
              const u = ((await import(/* @vite-ignore */ url as string)) as Haze).sceneUniforms;
              return kind === 'fog' ? u.uFog.value.w : (u.uMidHaze?.value.x ?? 0);
            },
            [UNIFORMS_MODULE, which] as const,
          );
          await set(0);
          await frame(page, ++f);
          const off = pngjs.PNG.sync.read(await page.screenshot({ path: join(out, `${tag}-haze-off.png`) }));
          await set(base);
          await frame(page, ++f);
          const on = pngjs.PNG.sync.read(await page.screenshot({ path: join(out, `${tag}-haze-on.png`) }));
          const yBefore = lumaOf(pngjs.PNG.sync.read(buf));
          const yOff = lumaOf(off);
          const yOn = lumaOf(on);
          // darkLift: the same over the dark mid-ground (trees, rock, shade; under 150 without the haze), which
          // the haze is there to lift: sunlit snow is about as bright as the haze, so it barely moves.
          let lift = 0;
          let pixels = 0;
          let darkLift = 0;
          let darkPixels = 0;
          for (let i = 0; i < yOff.length; i++) {
            const a = yBefore[i] as number;
            const c = yOn[i] as number;
            if (Math.abs(a - c) > 1.5) continue;
            const d = (a + c) / 2 - (yOff[i] as number);
            if (Math.abs(d) >= 2) {
              lift += d;
              pixels++;
              if ((yOff[i] as number) < 150) {
                darkLift += d;
                darkPixels++;
              }
            }
          }
          haze = { kind: which, lift: pixels > 0 ? lift / pixels : 0, pixels, darkLift: darkPixels > 0 ? darkLift / darkPixels : 0, darkPixels, thirdsOn: lumaStats(on).thirds.map((v) => round(v)), thirdsOff: lumaStats(off).thirds.map((v) => round(v)) };
        }
      }
    }
    writeFileSync(join(out, `${tag}-race.csv`), toCsv(rows));
    const summary = shots.map((s) => ({
      moment: s.moment,
      n: s.n,
      file: s.file,
      t: round(s.framing.t, 2),
      kmh: round(s.framing.kmh),
      mode: s.framing.mode,
      share: round(s.framing.share, 3),
      fov: round(s.framing.fov),
      distance: round(s.framing.distance, 2),
      luma: { mean: round(s.luma.mean), p50: round(s.luma.p50), p90: round(s.luma.p90), p99: round(s.luma.p99), thirds: s.luma.thirds.map((v) => round(v)) },
    }));
    writeFileSync(join(out, `${tag}-moments.json`), JSON.stringify({ shots: summary, haze }, null, 1));
    for (const s of summary) console.log(`${s.moment}-${s.n} t ${s.t} ${s.kmh} km/h ${s.mode} share ${s.share} fov ${s.fov} | luma mean ${s.luma.mean} p99 ${s.luma.p99} thirds ${s.luma.thirds.join('/')}`);
    console.log(`haze: mid-ground lift ${haze?.lift.toFixed(1)} levels over ${haze?.pixels} px; thirds on ${haze?.thirdsOn.join('/')}, off ${haze?.thirdsOff.join('/')}`);
    expect(queue).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('straight tuck: stills at 110 and 130 km/h', async ({ page }) => {
    test.skip(!dir, 'set FRAMING_DIR to take the tuck stills');
    test.setTimeout(20 * 60_000);
    const out = dir as string;
    mkdirSync(out, { recursive: true });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await startRide(page, `peak=${peak}&mode=free&quality=${quality}&discipline=snowboard`);
    await page.keyboard.down('KeyW');
    const rows: Sample[] = [];
    const fast: Record<string, Sample & { luma: Luma }> = {};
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
        const buf = await page.screenshot({ path: join(out, `${tag}-tuck-${still}.png`) });
        fast[still] = { ...s, luma: lumaStats(pngjs.PNG.sync.read(buf)) };
      }
    }
    await page.keyboard.up('KeyW');
    writeFileSync(join(out, `${tag}-tuck.csv`), toCsv(rows));
    writeFileSync(join(out, `${tag}-stills-tuck.json`), JSON.stringify(fast, null, 1));
    console.log(`FRAMING tuck ${rows.length} frames, top ${Math.max(...rows.map((r) => r.kmh)).toFixed(0)} km/h, stills ${Object.keys(fast).join(' ')}, missing ${[...want].join(' ') || 'none'}`);
    for (const [k, s] of Object.entries(fast)) console.log(`${k}: share ${s.share.toFixed(3)} fov ${s.fov.toFixed(1)} crouch ${s.crouch.toFixed(2)} luma mean ${s.luma.mean.toFixed(1)} p99 ${s.luma.p99.toFixed(1)}`);
    expect(errors).toEqual([]);
  });
});
