# Bench course

`/?course=bench` opens a made-up mountain built for testing: the same ground, the same trail and the same jumps on every machine, with no network. Use it to compare physics, camera, rendering and feel changes against each other, and to reproduce a bug at a known spot.

Owners: terrain (agent 02, `src/terrain/benchCourse.ts`) and environment (agent 03, `src/environment/benchPark.ts`, the bench plans in `src/environment/trailPlans.ts`).

## How it works

The bench sits at an empty spot in the north Pacific (46 N, 140 W). `TerrainJobs.sourceTile` serves every tile within 40 km of it, at any zoom, from a formula (`benchHeight`) instead of fetching it. Refinement is skipped for these tiles (they are already smooth), so everything else is the real pipeline: the same bakes, the same streaming, the same physics heightmap, the same trail shaping and the same jump design as a real mountain.

The ground is a long straight valley falling south (+z) from the start at (0, 0):

- the centre line is x = 0, except for an S-turn between 900 and 1200 m (`benchLineX`);
- across it, a gentle V (7% a side), rising into side ridges about 600 m out, so the line is the low ground and the rider stays on it;
- beyond 45 m off the line, a slow sine relief so the valley sides read as terrain, not a plane.

## Sections

Distances are metres south of the start along the line. Each slope change is eased over 24 m.

| From (m) | Section | Slope | What it tests |
|---:|---|---:|---|
| 0 | Intro | 8 deg | spawn, first push, the groomed look |
| 300 | Fast descent | 20 deg | top speed, drag, camera at speed, streaming ahead |
| 900 | Banked turn | 12 deg | an S-turn with the groomed bank (up to 12 deg) |
| 1200 | Ollie section | 10 deg | four rollers (0.9 m) at 1250, 1310, 1370 and 1430 m |
| 1500 | Medium tabletop run-in | 15 deg | approach speed into a medium table |
| 1640 | Medium landing | 27 deg | the medium table's landing slope |
| 1760 | Run-out | 12 deg | |
| 1900 | Large jump run-in | 13 deg | approach speed into the large table |
| 1985 | Large landing | 34 deg | a long sloped landing |
| 2160 | Run-out | 12 deg | |
| 2300 | Forest | 12 deg | trees close to the line, and the "Bench glade" lane east of it |
| 2800 | Park line | 15 deg | a box at 2830 m, then two small tables |
| 3300 | Run-out | 4 deg | stopping |
| 3700 | Flat | 0 deg | |

Piste markers follow the mountain's country's colours; the bench has no country, so it uses the European set and its intermediate course is marked red. The trail "Bench course" (intermediate, groomed, a park run) follows the line from 0 to 3500 m. "Bench glade" is a narrow natural lane through the forest at x = 70 m, 2280 to 2820 m.

## The jumps

Every table is designed on the bench's shaped ground by the same trajectory check as on a real mountain (`src/environment/jumpDesign.ts`): ballistic flight at 120 Hz with the game's gravity (9.81) and air drag (`airDensity` at altitude, upright CdA 0.65), at three approach speeds per size. A design is accepted when every speed lands inside the landing zone with the flight path within 15 deg of the surface, leaves the lip at least 3 deg upward, and the middle speed's airtime is in the size's band.

Measured with `node tools/terrain/trail-map.ts bench <out.png>` on 9 December 2026 (its `at m` column is the distance along the course, which the S-turn makes about 58 m longer than the distance south), and the same in the game (`playground-stills` logs the park the streamer laid):

| Jump | Ramp starts (m south) | Lip | Height | Deck | Landing | Speed (m/s) | Airtime (s) | Landing angle diff |
|---|---:|---:|---:|---:|---:|---|---|---|
| Medium table | 1578 | 20 deg | 3.0 m | 8 m | 15 m | 12 / 13 / 14 | 1.03 / 1.21 / 1.38 | 10.8 / 12.7 / 14.7 deg |
| Large jump | 1914 | 24 deg | 7.5 m | 20 m | 23 m | 16 / 17 / 18 | 1.71 / 2.03 / 2.37 | 8.4 / 12.7 / 11.6 deg |
| Small table 1 | 2874 | 20 deg | 1.4 m | 4 m | 11 m | 8.5 / 9.5 / 10.5 | 0.63 / 0.78 / 0.91 | 13.1 / 13.2 / 14.8 deg |
| Small table 2 | 2918 | 20 deg | 1.4 m | 4 m | 11 m | 8.5 / 9.5 / 10.5 | 0.63 / 0.78 / 0.91 | 13.1 / 13.2 / 14.8 deg |

The box is 9 m long, 0.55 m high and 1 m wide, at 2830 m.

`tests/unit/playground.test.ts` checks that the course lays the same trail and the same accepted features every time, with nothing missing.

## Using it

- In the browser: `http://localhost:<port>/?course=bench` (always free ride; add `&quality=low|medium|high`).
- Stills: `PLAY_STILLS_DIR=<dir> PLAY_STILLS_ONLY=bench STEEZ_PORT=<port> npx playwright test playground-stills` shoots the intro, the turn, the medium table, the large jump, the forest and the park line.
- The views are fixed coordinates in `tests/e2e/playground-stills.spec.ts`: keep them if you change the sections, or update both.

## Changing it

The bench is a benchmark: a change to its sections, its ground or its features changes every comparison made on it. Change it only on purpose, update this file and the table above (re-run the tool), and say so in your report.
