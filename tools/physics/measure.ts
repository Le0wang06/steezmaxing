// node tools/physics/measure.ts [--root <dir>] [--label <name>] [--realism <0..1>] [--json <file>] [--mountains [all|id,id]]
// node tools/physics/measure.ts --baseline <commit>   (measures that commit's physics: it is extracted to a temp folder)
//
// Prints the physics measurement tables (see harness.ts) as Markdown. --realism rides a tree that
// has the setting at that realism (default: the tree's own default). --mountains also rides the
// autopilot over the curated race courses on the cached tiles and counts terrain hops, early
// kicker take-offs and hard landings. --json writes every number to a file for docs/PHYSICS.md.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Discipline } from '../../src/core/discipline.ts';
import { MOUNTAINS, startForMountain } from '../../src/geospatial/mountains.ts';
import { placeTrees } from '../../src/environment/forest.ts';
import { kickerFrame, placeKickers } from '../../src/environment/kickers.ts';
import type { Heightmap } from '../../src/terrain/heightmap.ts';
import { seedFromLonLat } from '../../src/core/rng.ts';
import { RaceRun } from '../../src/gameplay/run.ts';
import type { RiderEvent } from '../../src/physics/physics.ts';
import { layCourse } from '../mountain-importer/mountainRide.ts';
import { loadTerrainNode } from '../mountain-importer/nodeTiles.ts';
import { atRealism, coast, DT, edgeToEdge, flipSweep, KMH, kickerRun, landing, loadApi, ollie, rough, sTurn, stop, straight, turn, type PhysicsApi } from './harness.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..', '..');
const args = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

let root = arg('--root') ?? repo;
let label = arg('--label') ?? 'current';
const baseline = arg('--baseline');
if (baseline) {
  root = mkdtempSync(join(tmpdir(), 'steez-physics-'));
  mkdirSync(root, { recursive: true });
  const tar = execFileSync('git', ['-C', repo, 'archive', baseline, 'src']);
  execFileSync('tar', ['-x', '-C', root], { input: tar });
  label = `baseline ${baseline}`;
}
const realismArg = arg('--realism');
const api = await loadApi(root, label, realismArg === undefined ? null : Number(realismArg));
const hasRealism = typeof (api.physics as { tuningFor?: unknown }).tuningFor === 'function';
const out: Record<string, unknown> = { label, realism: api.realism };
const disciplines: Discipline[] = ['snowboard', 'ski'];
const f = (v: number, d = 1): string => (Number.isFinite(v) ? v.toFixed(d) : '-');

function table(title: string, head: string[], rows: string[][]): void {
  console.log(`\n### ${title}\n`);
  console.log(`| ${head.join(' | ')} |`);
  console.log(`| ${head.map(() => '---').join(' | ')} |`);
  for (const r of rows) console.log(`| ${r.join(' | ')} |`);
}

console.log(`# Physics measurements: ${label}\n\nFixed step ${f(1 / DT, 0)} Hz. Synthetic ground; speeds in km/h.`);

// 1. Straight runs.
const slopes = [10, 20, 30, 40];
const straightRows: string[][] = [];
const straightOut: unknown[] = [];
for (const d of disciplines) {
  for (const deg of slopes) {
    const up = straight(api, d, deg, false);
    const tk = straight(api, d, deg, true);
    straightOut.push({ discipline: d, up, tuck: tk });
    straightRows.push([d, `${deg}`, f(up.topKmh), f(tk.topKmh), `${up.settled && tk.settled ? 'yes' : 'no'}`, f(tk.t50), f(tk.d50, 0)]);
  }
  const c = coast(api, d, 50);
  straightRows.push([d, '0 (coast from 50)', '-', '-', '-', `stops in ${f(c.time)} s`, `${f(c.dist, 0)} m`]);
}
out['straight'] = straightOut;
table('Straight down the fall line (from 2 m/s, about 2000 m altitude, 150 s)', ['gear', 'slope deg', 'top upright', 'top tuck', 'settled', 't to 50 km/h tucked (s)', 'metres to 50'], straightRows);

// 2. Turns.
const turnRows: string[][] = [];
const turnOut: unknown[] = [];
for (const d of disciplines) {
  for (const kmh of [20, 36, 54, 72, 90]) {
    for (const st of [0.25, 0.5, 1]) {
      const t = turn(api, d, kmh, st);
      turnOut.push({ discipline: d, ...t });
      turnRows.push([d, f(kmh, 0), f(st, 2), f(t.edgeDeg, 0), f(t.radius), f(t.latG, 2), f(t.skid, 2), f(t.lossKmhPerS), f(t.response, 2)]);
    }
  }
}
out['turns'] = turnOut;
table('Turn on flat snow, steer held (measured 0.6 to 0.9 s after the press)', ['gear', 'km/h', 'steer', 'edge deg', 'radius m', 'lateral g', 'skid', 'km/h lost per s', 'response s'], turnRows);

const e2eRows = disciplines.map((d) => {
  const e = edgeToEdge(api, d);
  out[`edgeToEdge_${d}`] = e;
  return [d, f(e.maxEdgeDeg, 0), f(e.toFlat, 2), f(e.toEdge, 2)];
});
table('Edge to edge at 40 km/h on 15 degrees (full steer one way, then the other)', ['gear', 'edge deg', 's to flat', 's to 90% other edge'], e2eRows);

const sRows: string[][] = [];
const sOut: unknown[] = [];
for (const d of disciplines) {
  for (const st of [0.5, 1]) {
    const r = sTurn(api, d, st);
    sOut.push({ discipline: d, ...r });
    sRows.push([d, f(st, 1), f(r.swingDeg, 0), f(r.meanKmh), f(r.endKmh), f(r.straightEndKmh), f(r.carveShare * 100, 0), f(r.meanSkid, 2), f(r.peakG, 2)]);
  }
}
out['sTurns'] = sOut;
table('S-turns: steer stepped either way every 1.2 s on 20 degrees from 40 km/h, 10 s', ['gear', 'steer', 'swing deg', 'mean km/h', 'end km/h', 'end km/h straight', 'carving %', 'mean skid', 'peak g'], sRows);

// 3. Braking.
const stopRows: string[][] = [];
const stopOut: unknown[] = [];
for (const d of disciplines) {
  for (const deg of [0, 20]) {
    for (const kmh of [20, 36, 54, 72, 90]) {
      const r = stop(api, d, kmh, deg);
      stopOut.push({ discipline: d, deg, kmh, ...r });
      stopRows.push([d, f(deg, 0), f(kmh, 0), f(r.dist), f(r.time, 2), f(r.g, 2)]);
    }
  }
}
out['stops'] = stopOut;
table('Braking (S held from the start)', ['gear', 'slope deg', 'from km/h', 'metres', 'seconds', 'mean g'], stopRows);

// 4. Air.
const ollieRows = disciplines.flatMap((d) =>
  [0.08, 0.5].map((c) => {
    const o = ollie(api, d, c);
    out[`ollie_${d}_${c}`] = o;
    return [d, c === 0.08 ? 'tap' : 'full charge', f(o.height, 2), f(o.air, 2)];
  }),
);
table('Ollie on flat snow at 30 km/h', ['gear', 'press', 'height m', 'air s'], ollieRows);

const kRows: string[][] = [];
const kOut: unknown[] = [];
for (const d of disciplines) {
  for (const rough of [false, true]) {
    for (const kmh of [36, 50, 65]) {
      const r = kickerRun(api, d, kmh, rough);
      kOut.push({ discipline: d, ...r });
      kRows.push([d, r.underlay, f(kmh, 0), `${r.takeoffs}`, f(r.firstBeforeLip, 2), f(r.air, 2), f(r.flown), f(r.impact), r.clean ? 'yes' : 'no', f(r.pathErr, 3), f(r.landErr, 2)]);
    }
  }
}
out['kickers'] = kOut;
table('A 1.0 m kicker on 20 degrees, ridden straight (speed at the ramp foot)', ['gear', 'ground', 'km/h', 'take-offs', 'first take-off m before lip', 'air s', 'flown m', 'impact m/s', 'clean', 'max height err vs projectile m', 'landing err m'], kRows);

const lRows: string[][] = [];
const lOut: unknown[] = [];
for (const [kmh, descent] of [
  [54, 30],
  [72, 40],
] as const) {
  for (const deg of [0, 10, 20, 30, 40]) {
    const r = landing(api, 'snowboard', kmh, descent, deg);
    lOut.push(r);
    lRows.push([f(kmh, 0), f(descent, 0), f(deg, 0), f(r.impact, 2), f(r.efh, 2), r.outcome, f(r.kept, 2)]);
  }
}
out['landings'] = lOut;
table('Landing by slope: board lined up, coming down at a fixed speed and descent angle', ['km/h', 'descent deg', 'landing slope deg', 'impact m/s', 'equivalent fall height m', 'outcome', 'speed kept'], lRows);

// 4b. What the realism setting changes (trees that have it).
if (hasRealism) {
  const zRows: string[][] = [];
  const zOut: unknown[] = [];
  for (const r of [0, 0.25, 0.5, 0.75, 1]) {
    const a = atRealism(api, r);
    const pop = ollie(a, 'snowboard', 0.6);
    const top = straight(a, 'snowboard', 30, true, 60);
    const l1 = landing(a, 'snowboard', 72, 40, 20);
    const l2 = landing(a, 'snowboard', 72, 40, 10);
    const l3 = landing(a, 'snowboard', 90, 35, 0);
    zOut.push({ realism: r, ollie: pop, top: top.topKmh, landings: [l1, l2, l3] });
    zRows.push([f(r, 2), f(pop.height, 2), f(pop.air, 2), f(top.topKmh, 0), `${l1.outcome} ${f(l1.impact)}`, `${l2.outcome} ${f(l2.impact)}`, `${l3.outcome} ${f(l3.impact)}`]);
  }
  out['realism'] = zOut;
  table(
    'The realism setting (0 arcade, 1 realistic): snowboard',
    ['realism', 'full ollie m', 'ollie air s', 'top tuck km/h on 30 deg (60 s)', '72 km/h at 40 deg onto 20 deg', 'onto 10 deg', '90 km/h at 35 deg onto flat'],
    zRows,
  );
}

// 4c. Mobility: what the edges and the pop give a player to move with.
const mobRows: string[][] = [];
const mobOut: unknown[] = [];
for (const d of disciplines) {
  const e = edgeToEdge(api, d);
  const radii = [30, 60, 90].map((kmh) => turn(api, d, kmh, 1));
  const tap = ollie(api, d, 0.08);
  const full = ollie(api, d, 0.5);
  mobOut.push({ discipline: d, edgeToEdge: e, radii, tap, full });
  mobRows.push([d, f(e.toFlat, 2), f(e.toEdge, 2), ...radii.map((r) => `${f(r.radius)} (${f(r.response, 2)} s)`), `${f(tap.height, 2)} m / ${f(tap.air, 2)} s`, `${f(full.height, 2)} m / ${f(full.air, 2)} s`]);
}
out['mobility'] = mobOut;
table(
  'Mobility: edge to edge at 40 km/h on 15 deg, tightest radius on flat snow (full steer; response time), ollie at 30 km/h',
  ['gear', 'edge to flat s', 'to 90% other edge s', 'radius at 30 km/h m', 'at 60', 'at 90', 'ollie tap', 'ollie full'],
  mobRows,
);

// 4d. Flips by realism (trees with the tricks model): one back flip on 25 deg thrown at 6 m/s, two on 30 deg at 8.6 m/s.
if (hasRealism && flipSweep(api, 'snowboard', 1, 'wind-up', 25, 6) !== null) {
  const fRows: string[][] = [];
  const fOut: unknown[] = [];
  for (const d of disciplines) {
    for (const r of [0, 0.5, 1]) {
      const a = atRealism(api, r);
      for (const [turns, source, deg, pop] of [
        [1, 'wind-up', 25, 6],
        [1, 'air', 25, 6],
        [2, 'wind-up', 30, 8.6],
      ] as const) {
        const x = flipSweep(a, d, turns, source, deg, pop);
        if (!x) continue;
        fOut.push({ discipline: d, realism: r, ...x });
        fRows.push([
          d,
          f(r, 1),
          turns === 1 ? 'back flip' : 'double back flip',
          source,
          f(x.air, 2),
          f(x.openDegS, 0),
          f(x.tightDegS, 0),
          x.clean > 0 ? `yes (${x.clean} of ${x.tried})` : `no (0 of ${x.tried})`,
          x.clean > 0 ? `${f(x.releaseFromDeg, 0)}-${f(x.releaseToDeg, 0)}` : '-',
        ]);
      }
    }
  }
  out['flips'] = fOut;
  table(
    'Flips by realism: grab held until the release angle, every 5 degrees tried (wind-up = the full take-off throw; air = pitch held in the air only)',
    ['gear', 'realism', 'trick', 'rotation from', 'air s', 'open deg/s', 'tight deg/s', 'lands clean', 'release window deg'],
    fRows,
  );
}

// 5. Rough ground.
const rRows: string[][] = [];
const rOut: unknown[] = [];
for (const d of disciplines) {
  for (const mode of ['straight', 'turns'] as const) {
    const r = rough(api, d, mode);
    rOut.push(r);
    rRows.push([r.label, f(r.meanKmh, 0), f(r.takeoffsPerKm), f(r.microAirsPerKm), f(r.hardLandingsPerKm), f(r.vertRmsG, 2), f(r.vertP99G, 2), f(r.normalRmsDeg, 3), f(r.normalP99Deg, 3), f(r.offGround, 3)]);
  }
}
out['rough'] = rOut;
table('Rough gridded ground (20 degrees, 2 m bumps, 0.5 m grid noise, 13 m grid), 40 s', ['ride', 'mean km/h', 'take-offs /km', 'airs < 0.25 s /km', 'landings > 1.5 m/s /km', 'vertical accel RMS g', 'p99 g', 'normal change RMS deg/step', 'p99', 'max off-ground m'], rRows);

// 6. Real mountains (optional).
const which = args.includes('--mountains') ? (arg('--mountains') ?? 'all') : null;
if (which) {
  const ids = which === 'all' || which.startsWith('--') ? null : new Set(which.split(','));
  const mRows: string[][] = [];
  const mOut: unknown[] = [];
  const totals: Record<Discipline, { km: number; hops: number; micro: number; early: number; kickerAirs: number; hard: number; gates: number; gateCount: number; crashes: number }> = {
    snowboard: { km: 0, hops: 0, micro: 0, early: 0, kickerAirs: 0, hard: 0, gates: 0, gateCount: 0, crashes: 0 },
    ski: { km: 0, hops: 0, micro: 0, early: 0, kickerAirs: 0, hard: 0, gates: 0, gateCount: 0, crashes: 0 },
  };
  for (const m of MOUNTAINS) {
    if (ids && !ids.has(m.id)) continue;
    const terrain = await loadTerrainNode(m.center.lon, m.center.lat);
    const start = startForMountain(terrain, m);
    const forest = placeTrees(terrain.near, m.center.lat, seedFromLonLat(m.center.lon, m.center.lat));
    const { course, index } = layCourse(start.fallLine.points, forest);
    if (!course) continue;
    const kickers = placeKickers(course, terrain.near, { blocked: (x, z, r) => index.hits(x, z, r) });
    for (const d of disciplines) {
      const r = rideCourse(api, d, terrain.near, start, index, course, kickers);
      const t = totals[d];
      t.km += r.km;
      t.hops += r.hops;
      t.micro += r.micro;
      t.early += r.early;
      t.kickerAirs += r.kickerAirs;
      t.hard += r.hard;
      t.gates += r.gates;
      t.gateCount += course.gates.length;
      t.crashes += r.crashes;
      mOut.push({ id: m.id, discipline: d, ...r });
      mRows.push([m.id, d, r.finished ? f(r.time, 1) : 'DNF', `${r.gates}/${course.gates.length}`, r.crashes > 0 ? `${r.crashes} (${r.crashWhy})` : '0', f(r.topKmh, 0), `${r.hops}`, `${r.micro}`, `${r.early}/${r.kickerAirs}`, `${r.hard}`, f(r.maxImpact)]);
    }
  }
  out['mountains'] = mOut;
  out['mountainTotals'] = totals;
  table('Autopilot race on the curated mountains (cached tiles)', ['mountain', 'gear', 'time s', 'gates', 'crashes', 'top km/h', 'terrain take-offs', 'airs < 0.25 s', 'early kicker take-offs / kicker airs', 'landings > 3 m/s', 'max impact m/s'], mRows);
  table(
    'Mountain totals',
    ['gear', 'km ridden', 'terrain take-offs /km', 'airs < 0.25 s /km', 'early kicker take-offs', 'landings > 3 m/s /km', 'gates', 'crashes'],
    disciplines.map((d) => {
      const t = totals[d];
      return [d, f(t.km, 1), f(t.hops / t.km, 2), f(t.micro / t.km, 2), `${t.early}/${t.kickerAirs}`, f(t.hard / t.km, 2), `${t.gates}/${t.gateCount}`, `${t.crashes}`];
    }),
  );
}

const json = arg('--json');
if (json) {
  writeFileSync(json, JSON.stringify(out, null, 1));
  console.log(`\nwrote ${json}`);
}

/** The race the way check:mountains rides it, with every take-off and landing logged. */
function rideCourse(
  a: PhysicsApi,
  discipline: Discipline,
  near: Heightmap,
  start: ReturnType<typeof startForMountain>,
  index: ReturnType<typeof layCourse>['index'],
  course: NonNullable<ReturnType<typeof layCourse>['course']>,
  kickers: ReturnType<typeof placeKickers>,
): { finished: boolean; time: number; gates: number; crashes: number; crashWhy: string; topKmh: number; km: number; hops: number; micro: number; early: number; kickerAirs: number; hard: number; maxImpact: number } {
  const sim = new a.sim.GameSim(near, start, index);
  if (a.realism !== null && 'realism' in sim) sim.realism = a.realism;
  sim.setKickers(kickers);
  sim.discipline = discipline;
  sim.restart();
  const pilot = new a.autopilot.Autopilot();
  pilot.setCourse(course, kickers);
  const run = new RaceRun('race', course);
  let crashes = 0;
  const why: string[] = [];
  let top = 0;
  let dist = 0;
  let hops = 0;
  let micro = 0;
  let early = 0;
  let kickerAirs = 0;
  let hard = 0;
  let maxImpact = 0;
  let still = 0;
  for (let k = 0; k < 420 * 120 && !run.finished; k++) {
    const r = sim.rider;
    const px = r.pos.x;
    const pz = r.pos.z;
    const events: readonly RiderEvent[] = sim.step(pilot.read(r, sim.ground));
    dist += Math.hypot(r.pos.x - px, r.pos.z - pz);
    for (const e of events) {
      if (e.type === 'takeoff') {
        const kk = kickers.takeoffAt(r.pos.x, r.pos.z);
        if (kk) {
          kickerAirs++;
          if (kickerFrame(kk, r.pos.x, r.pos.z).u < kk.rampLen - 0.5) early++;
        } else hops++;
      }
      if (e.type === 'land') {
        if (e.airTime < 0.25) micro++;
        if (e.impact > 3) hard++;
        maxImpact = Math.max(maxImpact, e.impact);
      }
      if (e.type === 'crash') {
        crashes++;
        why.push(`${e.reason[0]}@${r.time.toFixed(0)}`);
      }
    }
    run.step(DT, px, pz, r.pos.x, r.pos.z);
    const v = Math.hypot(r.vel.x, r.vel.y, r.vel.z);
    top = Math.max(top, v);
    still = v < 0.6 && r.mode !== 'crashed' ? still + DT : 0;
    if (still > 25) break;
  }
  return { finished: run.finished, time: run.time, gates: run.gatesPassed, crashes, crashWhy: why.join(' '), topKmh: top * KMH, km: dist / 1000, hops, micro, early, kickerAirs, hard, maxImpact };
}

