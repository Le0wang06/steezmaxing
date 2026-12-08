// Before-and-after stills for the visual quality pass: race gates, the far
// view, rock faces, trees, snow close up, tracks at chase-camera distance,
// rider close-ups from the studio, and globe-style drops at fixed spots around
// the world (with the brightness of each start measured). Only runs with
// QSTILLS_DIR set:
//   QSTILLS_DIR=/path QSTILLS_TAG=before STEEZ_PORT=5187 npx playwright test quality-stills
// QSTILLS_ONLY=world,studio,drops picks the groups (default: all three).
// Every view is placed from the start spot, the course or the terrain, so it
// lands on the same ground whatever the renderer does.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type Page } from '@playwright/test';
import pngjs from 'pngjs';

const dir = process.env['QSTILLS_DIR'];
const tag = process.env['QSTILLS_TAG'] ?? 'after';
const only = (process.env['QSTILLS_ONLY'] ?? 'world,studio,drops').split(',');
const settleMs = Number(process.env['QSTILLS_SETTLE_MS'] ?? 2500);
/** QSTILLS_DROPS=piz-morteratsch,vail and QSTILLS_VIEWS=race-gate,snow narrow a run while iterating. */
const dropFilter = process.env['QSTILLS_DROPS']?.split(',') ?? null;
const viewFilter = process.env['QSTILLS_VIEWS']?.split(',') ?? null;

type V3 = [number, number, number];

interface Hook {
  start(): { x: number; y: number; z: number; heading: number; fallLine: V3[] } | null;
  heightAt(x: number, z: number): number | null;
  nearestTree(x: number, z: number): [number, number, number, number] | null;
  view(pos: V3 | null, target?: V3): void;
  course(): { gates: Array<{ x: number; z: number; streamed: number | null }>; finish: { x: number; z: number; streamed: number | null }; line: Array<[number, number]> } | null;
  stampTrail(s: { x: number; z: number; dirX: number; dirZ: number; width: number; depth: number }): void;
  followTrail(x: number, z: number): void;
  clearTrails(): void;
  sun?(): { azimuthDeg: number; elevationDeg: number; fallLineDeg: number | null } | null;
}

test.skip(!dir, 'set QSTILLS_DIR to take the quality stills');
test.use({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
test.setTimeout(20 * 60_000);

async function call<T>(page: Page, fn: (h: Hook, arg: unknown) => T, arg?: unknown): Promise<T> {
  return page.evaluate(
    ([src, a]) => new Function('h', 'a', `return (${src})(h, a)`)((window as unknown as { __steez: Hook }).__steez, a),
    [fn.toString(), arg] as const,
  ) as Promise<T>;
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  return errors;
}

/** Mean luminance (0..255) of the whole frame and of its lower two thirds (the snow, not the sky). */
function luma(png: Buffer): { all: number; ground: number } {
  const img = pngjs.PNG.sync.read(png);
  let all = 0;
  let ground = 0;
  let nGround = 0;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const i = (y * img.width + x) * 4;
      const l = 0.2126 * (img.data[i] ?? 0) + 0.7152 * (img.data[i + 1] ?? 0) + 0.0722 * (img.data[i + 2] ?? 0);
      all += l;
      if (y > img.height / 3) {
        ground += l;
        nGround++;
      }
    }
  }
  return { all: all / (img.width * img.height), ground: ground / Math.max(1, nGround) };
}

async function shoot(page: Page, name: string, pos: V3, target: V3): Promise<void> {
  if (viewFilter && !viewFilter.includes(name)) return;
  await call(page, (h, a) => {
    const { p, t } = a as { p: V3; t: V3 };
    h.view(p, t);
  }, { p: pos, t: target });
  await page.waitForTimeout(settleMs);
  await page.screenshot({ path: join(dir as string, `${tag}-${name}.png`) });
  console.log(`STILL ${tag}-${name}`);
}

test('world: gates, far view, rock, trees, snow and tracks at chase distance', async ({ page }) => {
  test.skip(!only.includes('world'));
  const out = dir as string;
  mkdirSync(out, { recursive: true });
  const errors = collectErrors(page);
  await page.goto('/?peak=mount-hood&mode=race&quality=high');
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 120_000 });
  await page.addStyleTag({ content: '#hud { display: none !important; }' });
  const start = await call(page, (h) => h.start());
  const course = await call(page, (h) => h.course());
  if (!start || !course) throw new Error('No start or course');
  const ground = async (x: number, z: number): Promise<number> =>
    (await call(page, (h, a) => h.heightAt((a as number[])[0] ?? 0, (a as number[])[1] ?? 0), [x, z])) ?? start.y;
  const dir2 = (ax: number, az: number, bx: number, bz: number): [number, number] => {
    const l = Math.hypot(bx - ax, bz - az) || 1;
    return [(bx - ax) / l, (bz - az) / l];
  };

  // Race: from behind the start down to the first gates.
  const g0 = course.gates[0];
  const g1 = course.gates[1] ?? g0;
  const g4 = course.gates[Math.min(4, course.gates.length - 1)] ?? g0;
  if (!g0 || !g1 || !g4) throw new Error('Course has no gates');
  {
    const [ex, ez] = dir2(start.x, start.z, g0.x, g0.z);
    const cx = start.x - ex * 8;
    const cz = start.z - ez * 8;
    await shoot(page, 'race-start', [cx, (await ground(cx, cz)) + 3.2, cz], [g0.x, (await ground(g0.x, g0.z)) + 1.2, g0.z]);
  }
  {
    // A gate up close, from up the line, as a rider sees it coming.
    const [ex, ez] = dir2(g0.x, g0.z, g1.x, g1.z);
    const cx = g1.x - ex * 20;
    const cz = g1.z - ez * 20;
    await shoot(page, 'race-gate', [cx, (await ground(cx, cz)) + 2.8, cz], [g1.x, (await ground(g1.x, g1.z)) + 1.3, g1.z]);
  }
  {
    // Down the course from high above the start: where the see-through walls showed on far slopes.
    const [ex, ez] = dir2(start.x, start.z, g4.x, g4.z);
    const cx = start.x - ex * 20;
    const cz = start.z - ez * 20;
    await shoot(page, 'race-far', [cx, (await ground(cx, cz)) + 35, cz], [g4.x, await ground(g4.x, g4.z), g4.z]);
  }
  {
    const f = course.finish;
    const last = course.gates[course.gates.length - 1] ?? g0;
    const [ex, ez] = dir2(last.x, last.z, f.x, f.z);
    const cx = f.x - ex * 45;
    const cz = f.z - ez * 45;
    await shoot(page, 'race-finish', [cx, (await ground(cx, cz)) + 5, cz], [f.x, (await ground(f.x, f.z)) + 3, f.z]);
  }

  // Far view: across to distant peaks.
  const dx = Math.cos(start.heading);
  const dz = Math.sin(start.heading);
  {
    const a = start.heading + 0.7;
    await shoot(page, 'far', [start.x - dx * 15, start.y + 30, start.z - dz * 15], [start.x + Math.cos(a) * 8000, start.y - 700, start.z + Math.sin(a) * 8000]);
  }

  // Rock face: the steepest ground within 1.2 km of the start, seen from 45 m out in front of it.
  {
    let best: { x: number; z: number; slope: number; nx: number; nz: number } | null = null;
    const pts: number[][] = [];
    for (let i = -24; i <= 24; i++) for (let j = -24; j <= 24; j++) pts.push([start.x + i * 50, start.z + j * 50]);
    const slopes = await call(page, (h, a) => {
      const res: number[][] = [];
      for (const [x, z] of a as number[][]) {
        const c = h.heightAt(x ?? 0, z ?? 0);
        const ex = h.heightAt((x ?? 0) + 8, z ?? 0);
        const ez = h.heightAt(x ?? 0, (z ?? 0) + 8);
        if (c === null || ex === null || ez === null) continue;
        res.push([x ?? 0, z ?? 0, (ex - c) / 8, (ez - c) / 8, c]);
      }
      return res;
    }, pts);
    for (const [x, z, gx, gz] of slopes) {
      const s = Math.hypot(gx ?? 0, gz ?? 0);
      if (!best || s > best.slope) best = { x: x ?? 0, z: z ?? 0, slope: s, nx: -(gx ?? 0) / (s || 1), nz: -(gz ?? 0) / (s || 1) };
    }
    if (best) {
      // The face looks downhill (-gradient): stand out that way, a little above it.
      const cx = best.x + best.nx * 45;
      const cz = best.z + best.nz * 45;
      const gy = await ground(best.x, best.z);
      console.log(`ROCK at ${best.x.toFixed(0)},${best.z.toFixed(0)} slope ${((Math.atan(best.slope) * 180) / Math.PI).toFixed(0)} deg`);
      await shoot(page, 'rock', [cx, Math.max(await ground(cx, cz), gy - 25) + 8, cz], [best.x, gy + 4, best.z]);
      // And a wider look at the same face.
      // Kept well above the ground where it stands (out there the slope can rise again).
      const wx = best.x + best.nx * 160;
      const wz = best.z + best.nz * 160;
      await shoot(page, 'rock-wide', [wx, Math.max(gy + 40, (await ground(wx, wz)) + 35), wz], [best.x, gy, best.z]);
    }
  }

  // Trees: the nearest tree to the bottom of the fall line, from uphill, and a near pair.
  {
    const fl = start.fallLine;
    const last = fl[fl.length - 1] ?? [start.x, start.y, start.z];
    const tree = await call(page, (h, a) => h.nearestTree((a as number[])[0] ?? 0, (a as number[])[1] ?? 0), [last[0], last[2]]);
    if (tree) {
      const [ex, ez] = dir2(start.x, start.z, last[0], last[2]);
      const cx = tree[0] - ex * 26 + ez * 6;
      const cz = tree[2] - ez * 26 - ex * 6;
      await shoot(page, 'trees', [cx, (await ground(cx, cz)) + 3.5, cz], [tree[0], tree[1] + tree[3] * 0.4, tree[2]]);
      const nx = tree[0] - ex * 9 + ez * 2;
      const nz = tree[2] - ez * 9 - ex * 2;
      await shoot(page, 'tree-near', [nx, (await ground(nx, nz)) + 1.8, nz], [tree[0], tree[1] + tree[3] * 0.45, tree[2]]);
    }
  }

  // Snow close up, on the course a little below the start, looking down the slope.
  {
    const fl = start.fallLine;
    const p = fl[Math.min(fl.length - 1, 6)] ?? [start.x, start.y, start.z];
    const q = fl[Math.min(fl.length - 1, 9)] ?? p;
    const [ex, ez] = dir2(p[0], p[2], q[0], q[2]);
    await shoot(page, 'snow', [p[0], (await ground(p[0], p[2])) + 1.5, p[2]], [p[0] + ex * 7, await ground(p[0] + ex * 7, p[2] + ez * 7), p[2] + ez * 7]);
    // Sideways across the slope (towards the sun's side shows the sparkle and wind texture).
    await shoot(page, 'snow-across', [p[0], (await ground(p[0], p[2])) + 1.5, p[2]], [p[0] - ez * 9 + ex * 3, await ground(p[0] - ez * 9 + ex * 3, p[2] + ex * 9 + ez * 3), p[2] + ex * 9 + ez * 3]);
  }

  // Tracks seen from the chase camera's distance (7 m back, 2.6 m up): a pair of skis and a board.
  {
    const fl = start.fallLine;
    const i = Math.floor(fl.length * 0.3);
    const p = fl[i] ?? [start.x, start.y, start.z];
    const q = fl[Math.min(fl.length - 1, i + 4)] ?? p;
    const [ex, ez] = dir2(p[0], p[2], q[0], q[2]);
    const o = { x: p[0], z: p[2], ex, ez };
    const track = (path: (u: number) => number, length: number, width: number, depth: number, offset: number) => {
      const res: Array<{ x: number; z: number; dirX: number; dirZ: number; width: number; depth: number }> = [];
      for (let u = 0; u < length; u += 0.2) {
        const v = path(u) + offset;
        const v2 = path(u + 0.2) + offset;
        const ddx = o.ex * 0.2 - o.ez * (v2 - v);
        const ddz = o.ez * 0.2 + o.ex * (v2 - v);
        const dl = Math.hypot(ddx, ddz);
        res.push({ x: o.x + o.ex * u - o.ez * v, z: o.z + o.ez * u + o.ex * v, dirX: ddx / dl, dirZ: ddz / dl, width, depth });
      }
      return res;
    };
    const shots = [
      // The physics' ski stamps: 8 cm wide, 22 cm apart (src/effects/trailStamps.ts), about 5 cm deep.
      { name: 'tracks-ski-chase', stamps: [...track((u) => 2.2 * Math.sin(u * 0.15), 40, 0.08, 0.05, -0.11), ...track((u) => 2.2 * Math.sin(u * 0.15), 40, 0.08, 0.05, 0.11)] },
      { name: 'tracks-board-chase', stamps: track((u) => 4 * Math.sin(u * 0.2), 40, 0.2, 0.06, 0) },
    ];
    // Stop the game first (view() does): a running rider recentres the map on itself and carries these stamps away.
    await call(page, (h, a) => {
      const p0 = a as V3;
      h.view(p0, [p0[0] + 1, p0[1], p0[2]]);
    }, [o.x, start.y + 50, o.z] as V3);
    for (const shot of shots) {
      if (viewFilter && !viewFilter.includes(shot.name)) continue;
      await call(page, (h, a) => h.followTrail((a as number[])[0] ?? 0, (a as number[])[1] ?? 0), [o.x + o.ex * 15, o.z + o.ez * 15]);
      // Let the map recentre on a rendered frame first.
      await page.waitForTimeout(250);
      await call(page, (h) => h.clearTrails());
      for (let k = 0; k < shot.stamps.length; k += 120) {
        await call(page, (h, a) => {
          for (const s of a as Parameters<Hook['stampTrail']>[0][]) h.stampTrail(s);
        }, shot.stamps.slice(k, k + 120));
      }
      // Standing 7 m behind a point 9 m down the track, like the chase camera behind a rider.
      const rx = o.x + o.ex * 9 - o.ez * 2.2 * Math.sin(9 * 0.15);
      const rz = o.z + o.ez * 9 + o.ex * 2.2 * Math.sin(9 * 0.15);
      const cx = rx - o.ex * 7;
      const cz = rz - o.ez * 7;
      await shoot(page, shot.name, [cx, (await ground(cx, cz)) + 2.6, cz], [rx + o.ex * 6, (await ground(rx + o.ex * 6, rz + o.ez * 6)) + 0.4, rz + o.ez * 6]);
    }
  }
  if (errors.length) throw new Error(errors.join('\n'));
});

/** Rider close-ups from the dev studio, at 1920 x 1080. */
const STUDIO: Array<{ name: string; query: string }> = [
  { name: 'board-ride', query: 'pose=ride' },
  { name: 'board-toeside', query: 'pose=toeside' },
  { name: 'board-method', query: 'pose=method' },
  { name: 'board-nose', query: 'pose=ride&view=nose' },
  { name: 'ski-neutral', query: 'discipline=ski&pose=neutral' },
  { name: 'ski-carve', query: 'discipline=ski&pose=carveRight' },
  { name: 'ski-tuck', query: 'discipline=ski&pose=tuck' },
  { name: 'ski-tuck-front', query: 'discipline=ski&pose=tuck&view=front' },
  { name: 'ski-wipeout', query: 'discipline=ski&pose=wipeout' },
  { name: 'ski-wipeout-front', query: 'discipline=ski&pose=wipeout&view=front' },
  { name: 'ski-front', query: 'discipline=ski&pose=neutral&view=front' },
];

test('studio: rider close-ups on board and skis', async ({ page }) => {
  test.skip(!only.includes('studio'));
  const out = dir as string;
  mkdirSync(out, { recursive: true });
  const errors = collectErrors(page);
  for (const s of STUDIO.filter((x) => !viewFilter || viewFilter.includes(x.name))) {
    await page.goto(`/studio.html?${s.query}`);
    await page.waitForFunction(() => (window as unknown as { __studio?: { ready: boolean } }).__studio?.ready === true, null, { timeout: 60_000 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(out, `${tag}-studio-${s.name}.png`) });
    console.log(`STILL ${tag}-studio-${s.name}`);
  }
  if (errors.length) throw new Error(errors.join('\n'));
});

/** Globe-style drops: the required Piz Morteratsch spot plus ski areas picked at random (seeded) from public/globe/mountains.json. */
const DROPS: Array<{ name: string; lat: number; lon: number }> = [
  { name: 'piz-morteratsch', lat: 46.42, lon: 9.92 },
  { name: 'kiroro', lat: 43.0584, lon: 141.0239 },
  { name: 'bukovel', lat: 48.3686, lon: 24.3684 },
  { name: 'takamagahara', lat: 36.7229, lon: 138.5355 },
  { name: 'pipay', lat: 45.2415, lon: 6.0336 },
  { name: 'vail', lat: 39.6126, lon: -106.3758 },
  { name: 'togakushi', lat: 36.7372, lon: 138.129 },
  { name: 'ontake', lat: 35.8941, lon: 137.5014 },
  { name: 'fukui-izumi', lat: 35.9563, lon: 136.6679 },
  { name: 'attitash', lat: 44.0644, lon: -71.2196 },
];

test('drops: the chase view at the start of globe-style drops', async ({ page }) => {
  test.skip(!only.includes('drops'));
  const out = dir as string;
  mkdirSync(out, { recursive: true });
  const errors = collectErrors(page);
  const rows: unknown[] = [];
  for (const d of DROPS.filter((x) => !dropFilter || dropFilter.includes(x.name))) {
    // The globe's steez:spawn starts a ride exactly like a lat/lon in the URL (src/main.ts).
    await page.goto(`/?lat=${d.lat}&lon=${d.lon}&mode=race&quality=high`);
    await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 180_000 });
    await page.addStyleTag({ content: '#hud { display: none !important; }' });
    await page.waitForTimeout(1200);
    const png = await page.screenshot({ path: join(out, `${tag}-drop-${d.name}.png`) });
    const l = luma(png);
    const sun = await call(page, (h) => (h.sun ? h.sun() : null));
    const row = { name: d.name, lat: d.lat, lon: d.lon, lumaAll: Number(l.all.toFixed(1)), lumaGround: Number(l.ground.toFixed(1)), sun };
    rows.push(row);
    console.log(`DROP ${JSON.stringify(row)}`);
  }
  writeFileSync(join(out, `${tag}-drops.json`), JSON.stringify(rows, null, 2));
  if (errors.length) throw new Error(errors.join('\n'));
});
