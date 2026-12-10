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
| 1500 | Medium table | 18 deg | a medium table: its run-in, ramp, deck and constant-impact landing are all built on the even slope |
| 1760 | Run-out | 12 deg | |
| 1900 | Large table | 18 deg | a large table, the same way |
| 2160 | Run-out | 12 deg | |
| 2300 | Forest | 12 deg | trees close to the line, and the "Bench glade" lane east of it |
| 2800 | Park line | 21 deg | a box at 2830 m, then two small tables |
| 3300 | Run-out | 4 deg | stopping |
| 3700 | Flat | 0 deg | |

Piste markers follow the mountain's country's colours; the bench has no country, so it uses the European set and its intermediate course is marked red. The trail "Bench course" (intermediate, groomed, a park run) follows the line from 0 to 3500 m. "Bench glade" is a narrow natural lane through the forest at x = 70 m, 2280 to 2820 m.

## The jumps

Every table is designed on the bench's shaped ground by the same trajectory check as on a real mountain (`src/environment/jumpDesign.ts`, targets under Park jumps on every mountain below): ballistic flight at 120 Hz with the game's gravity (9.81) and air drag (`airDensity` at the lip's altitude, upright CdA 0.65), at three approach speeds per size. The landing is built behind the lip to a constant equivalent fall height, so the snow-normal impact speed stays at about 5.5 to 6.5 m/s anywhere from the knuckle down. A design is accepted when all three speeds land on it with a normal impact of at most 7 m/s and 2.2 to 2.8 s of air.

Measured with `node tools/terrain/trail-map.ts bench <out.png>` on 9 December 2026. `Lip` is the distance along the course, which the S-turn makes about 58 m longer than the distance south. `Window` is every approach speed that lands softly (at most 7 m/s into the snow):

| Jump | Lip (m along) | Height | Lip angle | Built up to | Window (km/h) | Flights: km/h, airtime s, impact m/s |
|---|---:|---:|---:|---:|---|---|
| Medium table | 1584 | 1.9 m | 47 deg | 5.8 m | 36-60 | 55, 2.33, 6.1 / 57, 2.52, 6.1 / 59, 2.73, 6.4 |
| Large table | 1983 | 2.4 m | 41 deg | 6.6 m | 37-66 | 61, 2.31, 5.2 / 63, 2.51, 5.3 / 65, 2.73, 6.1 |
| Small table 1 | 2936 | 1.8 m | 52 deg | 6.0 m | 32-55 | 50, 2.28, 5.9 / 52, 2.49, 5.9 / 54, 2.71, 5.9 |
| Small table 2 | 3004 | 1.8 m | 52 deg | 6.0 m | 32-55 | 50, 2.28, 5.9 / 52, 2.49, 5.9 / 54, 2.71, 5.9 |

The lip angle is to the ground the table stands on; the take-off is that less the slope (29 to 31 deg above level here). Each table is painted and flagged to read from far up the run (below).

The box is 9 m long, 0.55 m high and 1 m wide, at 2830 m.

`tests/unit/playground.test.ts` checks that the course lays the same trail and the same accepted features every time, with nothing missing.

## Park jumps on every mountain

The bench's tables are the same tables the streamer lays on every mountain (`src/environment/park.ts`, `layParkOn`). What they are built to:

| Size | Lip height | Design speeds (km/h) | Take-off above level | Airtime | Normal impact | Flag colour |
|---|---:|---|---:|---|---|---|
| Small | 1.6-1.8 m | 50 / 52 / 54 | 33.5-42.5 deg | 2.2-2.8 s, middle speed 2.35-2.65 | at most 7 m/s | green |
| Medium | 1.9-2.1 m | 55 / 57 / 59 | 29-38 deg | the same | the same | blue |
| Large | 2.2-2.4 m | 61 / 63 / 65 | 26-35 deg | the same | the same | orange |

Long air at modest speed needs a steep take-off, so the ramps are short and tight (a 5 to 8 m radius: about 3 to 5 g through the transition at the design speeds). Where the ground is too gentle for the size, up to 3 m of snow is built under an eased run-in so the ramp can still reach its angle. The landing is built behind the lip to a constant equivalent fall height (`designLanding` in `bigAir.ts`), so every speed from well under the design speeds to just over them lands softly; `trail-map` prints that window per jump.

Placement walks each groomed run from the top. The first lip goes within about 150 m of the start where the ground allows (an even 11 to 25 deg pitch that bends at most 12 deg over the table's length); after that, a lip every 150 to 250 m, so a 14 s combo window chains them. A stretch with no buildable ground is skipped and the line carries on below it. Park runs are laid first and every park run cycles small, medium and large (the box goes on the first); other groomed runs cycle small and medium, and glades and natural runs get none. On a mountain riding its mapped runs (docs/MOUNTAINS.md § Mapped runs), the park runs are the parks OpenStreetMap tags, plus the longest groomed run at a slopestyle pitch when no mapped park has one, and only the first three other groomed runs get a jump line (`jumps: false` on the rest). Footprints keep 8 m clear of each other, across runs as well. `node tools/terrain/trail-map.ts <mountain>` prints each run's first lip, its gaps and every jump's flights.

To be readable from far up the run, a table is painted in the feature shader (`snowFeatureMesh.ts`, `PAINT`): the run-in and face groomed darker and cooler than the snow, an orange line across the lip, blue dye across the knuckle and across the landing where the design speed comes down, a shadow band on the deck under the lip and corduroy along the fall line. The stripes come from per-vertex distances to the lip, knuckle and sweet spot (`FeatureMeshData.park`), edged by `fwidth`, and glow a little of their own colour so they hold in shade. Beside the lip on each side stand a 7 m pole with a 1.6 x 4.6 m feather flag and a 3.6 m low banner in the size's colour, facing up the run (`trailProps.ts`, `BANNER`).

The race kickers (`kickers.ts`, docs/GAMEPLAY.md § Kickers) are a separate system and were not changed: `check:mountains` and the autopilot are built around their 1.1 to 1.5 s of air.

## Using it

- In the browser: `http://localhost:<port>/?course=bench` (always free ride; add `&quality=low|medium|high`).
- Stills: `PLAY_STILLS_DIR=<dir> PLAY_STILLS_ONLY=bench STEEZ_PORT=<port> npx playwright test playground-stills` shoots the intro, the turn, the medium table, the large jump, the forest and the park line.
- Approach stills: `JUMP_STILLS_DIR=<dir> JUMP_STILLS_TAG=<tag> JUMP_STILLS_ONLY=bench STEEZ_PORT=<port> npx playwright test jump-stills` shoots the first jump of each size from the chase camera 100, 50 and 15 m before its lip (`JUMP_STILLS_ONLY=whistler` for Whistler).
- The views are fixed coordinates in `tests/e2e/playground-stills.spec.ts`: keep them if you change the sections, or update both.

## Changing it

The bench is a benchmark: a change to its sections, its ground or its features changes every comparison made on it. Change it only on purpose, update this file and the table above (re-run the tool), and say so in your report.
