import { expect, test, type Page } from '@playwright/test';

// Where the game, world and rider meet: the course on the streamed world, its
// cleared corridor, the tracks the rider presses, and when the ride is ready.

interface CourseView {
  gates: { x: number; z: number; streamed: number | null; start: number | null }[];
  finish: { x: number; z: number; streamed: number | null; start: number | null };
  line: [number, number][];
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

/** Calls a debug hook on window.__steez with JSON-able arguments. */
async function hook<T>(page: Page, name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    ([n, a]) => (window as unknown as { __steez: Record<string, (...x: unknown[]) => unknown> }).__steez[n as string]?.(...(a as unknown[])),
    [name, args] as const,
  ) as Promise<T>;
}

test('ride-ready fires once the streamed world is in and the rider is on it', async ({ page }) => {
  const errors = collectErrors(page);
  await page.addInitScript(() => {
    const seen: unknown[] = [];
    (window as unknown as { __ready: unknown[] }).__ready = seen;
    window.addEventListener('steez:ride-ready', () => {
      const s = (window as unknown as { __steez: Record<string, (...a: unknown[]) => unknown> }).__steez;
      const r = s['rider']?.() as { x: number; y: number; z: number; mode: string } | null;
      const stream = s['stream']?.() as { tilesDrawn: number };
      seen.push({ state: s['state']?.(), mode: r?.mode, ground: r ? s['heightAt']?.(r.x, r.z) : null, y: r?.y, tilesDrawn: stream.tilesDrawn });
    });
  });
  await page.goto('/?peak=mount-hood&autopilot=1');
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 90_000 });
  const ready = await page.evaluate(() => (window as unknown as { __ready: { state: string; mode: string; ground: number; y: number; tilesDrawn: number }[] }).__ready);
  expect(ready).toHaveLength(1);
  const first = ready[0];
  expect(first?.state).toBe('playing');
  expect(first?.mode).toBe('ground');
  expect(first?.tilesDrawn).toBeGreaterThan(0);
  expect(Math.abs((first?.y ?? 0) - (first?.ground ?? Infinity))).toBeLessThan(0.5);
  expect(errors).toEqual([]);
});

test('the race course stands on the streamed terrain with its corridor cleared of trees', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('/?peak=mount-hood&autopilot=1');
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 90_000 });
  const course = await hook<CourseView | null>(page, 'course');
  expect(course).not.toBeNull();
  if (!course) return;
  expect(course.gates.length).toBeGreaterThan(5);
  for (const g of [...course.gates, course.finish]) {
    expect(g.streamed).not.toBeNull();
    // Streamed window and start heightmap are the same triangles where they overlap.
    expect(Math.abs((g.streamed ?? 0) - (g.start ?? Infinity))).toBeLessThan(0.01);
  }
  // No tree within 15 m of the centre line (the corridor is 22 m each side).
  const samples = course.line.filter((_, i) => i % 5 === 0);
  let trees = 0;
  for (const [x, z] of samples) if (await hook<boolean>(page, 'treeAt', x, z, 15)) trees++;
  expect(trees).toBe(0);
  // Control: the same probe does see a tree that stands.
  const mid = course.line[Math.floor(course.line.length / 2)] ?? [0, 0];
  const tree = await hook<[number, number, number, number] | null>(page, 'nearestTree', mid[0], mid[1]);
  expect(tree).not.toBeNull();
  if (tree) expect(await hook<boolean>(page, 'treeAt', tree[0], tree[2], 2)).toBe(true);
  expect(errors).toEqual([]);
});

test('tracks: pressed grooves on high, the ribbon on low, switching mid-run', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('/?peak=mount-hood&autopilot=1&quality=low');
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 90_000 });
  await page.waitForTimeout(1500);
  const low = await hook<{ grooves: boolean; stamps: number }>(page, 'tracks');
  expect(low.grooves).toBe(false);
  expect(low.stamps).toBe(0);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('steez:quality', { detail: 'high' })));
  await page.waitForFunction(
    () => ((window as unknown as { __steez: { tracks(): { stamps: number } } }).__steez.tracks().stamps ?? 0) > 50,
    null,
    { timeout: 20_000 },
  );
  const high = await hook<{ grooves: boolean; stamps: number }>(page, 'tracks');
  expect(high.grooves).toBe(true);
  expect(errors).toEqual([]);
});

interface GlobeDebug {
  mode: string;
  lat: number;
  lon: number;
  mountains: number;
  selection: { name: string; ok: boolean } | null;
}

type GlobeWindow = Window & { __steezGlobe?: { debug(): GlobeDebug }; __globeEvents?: { type: string; detail: unknown }[] };

test('menu to the globe, drop in on Whistler, race there, then pause and World map back over it', async ({ page }) => {
  test.setTimeout(300_000);
  const errors = collectErrors(page);
  await page.addInitScript(() => {
    const log: { type: string; detail: unknown }[] = [];
    (window as unknown as GlobeWindow).__globeEvents = log;
    for (const type of ['steez:open-globe', 'steez:spawn', 'steez:ride-ready']) {
      window.addEventListener(type, (e) => log.push({ type, detail: (e as CustomEvent<unknown>).detail }));
    }
  });
  const globeEvents = (type: string): Promise<unknown[]> =>
    page.evaluate((t) => (window as unknown as GlobeWindow).__globeEvents!.filter((e) => e.type === t).map((e) => e.detail), type);
  const globeMode = (): Promise<string | undefined> => page.evaluate(() => (window as unknown as GlobeWindow).__steezGlobe?.debug().mode);
  const appState = (): Promise<string | undefined> => page.evaluate(() => document.body.dataset['state']);

  await page.goto('/');
  await page.locator('input[name="mode"][value="race"]').check({ force: true });
  await page.locator('#menu-globe').click();
  // The menu is gone the moment the globe is asked for, before its chunk arrives.
  await expect(page.locator('#menu')).toBeHidden();
  expect(await page.evaluate(() => document.body.dataset['globe'])).toBeTruthy();
  await page.waitForFunction(() => {
    const d = (window as unknown as GlobeWindow).__steezGlobe?.debug();
    return !!d && d.mode === 'browsing' && d.mountains > 1000;
  }, null, { timeout: 60_000 });

  const search = page.getByRole('combobox', { name: /search/i });
  await search.fill('Whistler');
  await expect(page.getByRole('option').first()).toContainText('Whistler');
  await search.press('Enter');
  await page.waitForFunction(() => (window as unknown as GlobeWindow).__steezGlobe!.debug().selection?.ok === true, null, { timeout: 30_000 });
  await page.waitForFunction(() => (window as unknown as GlobeWindow).__steezGlobe!.debug().mode === 'browsing', null, { timeout: 15_000 });
  await page.getByRole('button', { name: 'Drop in' }).click();

  // The ride builds under the globe; ride-ready fades it out into a playing race.
  await page.waitForFunction(() => (window as unknown as GlobeWindow).__steezGlobe!.debug().mode === 'closed', null, { timeout: 180_000 });
  await expect(page.locator('#globe')).toBeHidden();
  expect(await appState()).toBe('playing');
  expect(await page.evaluate(() => document.body.dataset['globe'])).toBeUndefined();
  const spawns = (await globeEvents('steez:spawn')) as { lat: number; lon: number; name: string }[];
  expect(spawns).toHaveLength(1);
  const spawn = spawns[0]!;
  expect(spawn.name).toContain('Whistler');
  expect(await globeEvents('steez:ride-ready')).toEqual([{ lat: spawn.lat, lon: spawn.lon, name: spawn.name }]);
  const course = await hook<{ gates: unknown[] } | null>(page, 'course');
  expect(course?.gates.length ?? 0).toBeGreaterThan(0);
  await expect(page.locator('#hud')).toBeVisible();
  await expect(page.locator('#hud')).toHaveAttribute('data-mode', 'race');

  // The game's keys are back: Escape pauses.
  await page.keyboard.press('Escape');
  await expect(page.locator('#pause')).toBeVisible();
  expect(await appState()).toBe('paused');

  // World map: a separate pause item; Quit is still there.
  await expect(page.locator('#pause-quit')).toBeVisible();
  await page.locator('#pause-globe').click();
  await expect(page.locator('#pause')).toBeHidden();
  const opens = (await globeEvents('steez:open-globe')) as { lat?: number; lon?: number }[];
  expect(opens).toHaveLength(2);
  expect(opens[1]).toEqual({ lat: spawn.lat, lon: spawn.lon });
  // It starts low over the spot, then pulls back to orbit above it.
  await page.waitForFunction(() => (window as unknown as GlobeWindow).__steezGlobe?.debug().mode === 'browsing', null, { timeout: 30_000 });
  const over = await page.evaluate(() => (window as unknown as GlobeWindow).__steezGlobe!.debug());
  expect(Math.abs(over.lon - spawn.lon)).toBeLessThan(1);
  await expect(page.locator('#globe')).toBeVisible();

  // The globe's keys never reach the game: R would restart and P would resume a paused run.
  await page.locator('#globe .gl-canvas').focus();
  await page.keyboard.press('KeyR');
  await page.keyboard.press('KeyP');
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    for (const code of ['KeyR', 'KeyP', 'Escape', 'Space']) window.dispatchEvent(new KeyboardEvent('keydown', { code, key: code === 'Space' ? ' ' : code }));
  });
  await page.waitForTimeout(300);
  expect(await appState()).toBe('paused');
  expect(await globeMode()).toBe('browsing');
  await expect(page.locator('#pause')).toBeHidden();

  // Back returns to the paused run, and the keys work again.
  await page.locator('#globe .gl-back').click();
  await expect(page.locator('#globe')).toBeHidden();
  await expect(page.locator('#pause')).toBeVisible();
  await page.keyboard.press('KeyP');
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 5_000 });
  expect(errors, errors.join('\n')).toEqual([]);
});

interface RiderView {
  discipline: string;
  model: string;
  drop: number;
}

const WHISTLER = { lat: 50.0596, lon: -122.9473 };

test('skis: the menu switch rides a globe spawn on skis, tracks press grooves, bests stay per discipline, a restart swaps to the board', async ({ page }) => {
  test.setTimeout(240_000);
  const errors = collectErrors(page);
  await page.goto('/?quality=high');
  await page.locator('input[name="mode"][value="race"]').check({ force: true });
  await page.locator('#menu input[name="discipline"][value="ski"]').check({ force: true });
  // A ride from the globe's spawn event, in the menu's discipline (no URL parameter).
  await page.evaluate((w) => window.dispatchEvent(new CustomEvent('steez:spawn', { detail: { ...w, name: 'Whistler from the globe' } })), WHISTLER);
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 90_000 });
  const first = await hook<RiderView>(page, 'rider');
  expect(first.discipline).toBe('ski');
  expect(first.model).toBe('ski');
  const course = await hook<{ gates: unknown[] } | null>(page, 'course');
  expect(course?.gates.length ?? 0).toBeGreaterThan(0);

  // Ski tracks go into the world's grooves on high.
  await hook(page, 'clearTrails');
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(1200);
  await page.keyboard.up('KeyW');
  for (const key of ['KeyA', 'KeyD', 'KeyA']) {
    await page.keyboard.down(key);
    await page.waitForTimeout(600);
    await page.keyboard.up(key);
  }
  const high = await hook<{ grooves: boolean; stamps: number }>(page, 'tracks');
  expect(high.grooves).toBe(true);
  expect(high.stamps).toBeGreaterThan(50);
  // Low quality: the grooves go off and the ribbon takes the stamps instead.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('steez:quality', { detail: 'low' })));
  await page.waitForTimeout(800);
  const low = await hook<{ grooves: boolean; stamps: number }>(page, 'tracks');
  expect(low.grooves).toBe(false);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('steez:quality', { detail: 'high' })));

  // A finished ski race is saved under ski, and the results say so.
  await hook(page, 'finishRace');
  await expect(page.locator('#results')).toBeVisible({ timeout: 5_000 });
  await expect(page.locator('#results-where')).toContainText('Whistler from the globe · Ski');
  const keys = (): Promise<string[]> => page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('steez:bests:v1') ?? '{}')));
  const afterSki = await keys();
  expect(afterSki.filter((k) => k.endsWith('/ski'))).toHaveLength(1);
  expect(afterSki.filter((k) => k.endsWith('/snowboard'))).toHaveLength(0);

  // Switching to the board mid-session takes effect at the restart: model, physics and bests.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('steez:discipline', { detail: 'snowboard' })));
  expect((await hook<RiderView>(page, 'rider')).model).toBe('ski');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 10_000 });
  const board = await hook<RiderView>(page, 'rider');
  expect(board.discipline).toBe('snowboard');
  expect(board.model).toBe('snowboard');
  await hook(page, 'finishRace');
  await expect(page.locator('#results-where')).toContainText('· Snowboard');
  const afterBoard = await keys();
  const ski = afterSki.find((k) => k.endsWith('/ski'))!;
  expect(afterBoard).toContain(ski);
  expect(afterBoard).toContain(ski.replace(/\/ski$/, '/snowboard'));
  expect(errors, errors.join('\n')).toEqual([]);
});

test('race gates work on skis: the autopilot on skis takes the first gate', async ({ page }) => {
  test.setTimeout(150_000);
  const errors = collectErrors(page);
  await page.goto('/?peak=mount-hood&autopilot=1&mode=race&discipline=ski');
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 90_000 });
  expect((await hook<RiderView>(page, 'rider')).model).toBe('ski');
  await page.waitForFunction(
    () => (((window as unknown as { __steez: { race(): { gates: string[] } | null } }).__steez.race()?.gates ?? []) as string[]).some((g) => g !== 'pending'),
    null,
    { timeout: 60_000 },
  );
  const race = await hook<{ gates: string[]; mode: string }>(page, 'race');
  expect(race.mode).toBe('race');
  expect(errors, errors.join('\n')).toEqual([]);
});
