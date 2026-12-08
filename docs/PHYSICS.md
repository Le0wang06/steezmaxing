# Physics

How the rider moves, rule by rule: the model, the number we use, where the number comes from, and the test that holds it. The code is `src/physics/physics.ts` (the rider step), `src/physics/sim.ts` (the fixed-step sim around it) and `src/physics/autopilot.ts` (the rider for the `?autopilot=1` demo and the mountain checks). If this page and the code ever disagree, the code wins and this page is the bug.

The aim, from GAME_DESIGN: movement "grounded in real snowboard and ski physics, tuned for play", weighty and fast. So every rule starts from a measured number, and where play needs something else, the gap is one documented setting (the realism, below), not a hidden fudge.

## Conventions

- Fixed step at 120 Hz (`SIM_DT`), deterministic for a given input sequence, no allocation in a step, no Three.js. It runs the same in the browser, in vitest and in the Node tools.
- x east, z south, y up, metres and seconds. Heading is the board's nose, measured from +x towards +z. Steer +1 turns right. Edge + is the toe edge, - the heel edge. Stance ±1 is forwards or switch.
- `RiderState` fields were only added, never renamed. New in v2: `surface`. Changed meaning: `brakeSide` (see the brake). The land event gains `hard`. `PHYSICS_VERSION` in `src/gameplay/ghost.ts` is 2, so ghost tapes recorded on v1 are dropped.

## The rules

Each row: what the physics does, the number, the source, and the unit test that checks it (`tests/unit/physics.test.ts` unless named). Board numbers first, skis after a slash.

### Gravity, friction and drag

| Rule | Number | Source | Test |
| --- | --- | --- | --- |
| Gravity pulls along the slope: `g` minus its normal part. | g = 9.81 | | "accelerates downhill on a slope, and faster on a steeper one"; "does not accelerate on flat ground" |
| Snow friction is Coulomb: `mu x g x cos(slope) x load`, against the travel. | Ski mu on packed snow 0.052; the board slides on 1.11 x that (0.058). | Wolfsperger, Meyer and Gilgien 2021, measured on real slopes: skis 0.054, boards 0.060 on the same snow; winter snow 0.042 to 0.059. https://www.frontiersin.org/journals/mechanical-engineering/articles/10.3389/fmech.2021.728722/text | "snow friction: lowest at a moderate speed, rising slowly above it; a board slides on a little more than skis" |
| Friction is lowest at a moderate speed and rises slowly above it. | +0.001 per m/s above 7 m/s | Same paper: the minimum sits at 3.3 to 7.9 m/s, then rises about 0.001 to 0.002 per m/s. | same test |
| A carve presses the base harder into the snow, so it rubs more: `load = sqrt(1 + (a_lat / g cos(slope))^2)`. | | Follows from Coulomb friction on the normal force of a banked turn (Jentschura and Fahrbach 2004, the force balance of a carved turn). https://arxiv.org/abs/physics/0310086 | "a carve keeps its speed and a skid scrubs it, at the same turn" |
| Air drag `rho CdA v^2 / 2m`. | m = 80 kg. CdA 0.62 standing, 0.38 tucked / skis 0.65, 0.24. | Majerič et al. 2022, wind tunnel, elite alpine skiers in high, middle and tuck positions at 40 to 80 km/h: CdA 0.23 to 0.66 m². https://www.mdpi.com/2076-3417/12/2/902 The ski numbers sit near the two ends of that range. A snowboarder stands sideways and cannot fold as low, so the board's 0.62 and 0.38 are our estimates inside it. | "runs to the speed where snow friction and air drag balance gravity, with no wall (realistic)" (within 2% of the analytic balance) |
| Air is thinner up high. | rho 1.22 kg/m³ at sea level, 1.0 at 2,000 m, 0.66 at 6,000 m | NASA Glenn standard troposphere. https://www.grc.nasa.gov/www/k-12/airplane/atmosmet.html | "air density follows the standard atmosphere (NASA Glenn troposphere model)"; "thinner air at altitude lets the rider run faster" |
| Speed governor (play): above `capSpeed` an extra drag `capDrag x (v - capSpeed)`. | Arcade 110 km/h held firmly (capDrag 9 /s); default about 130 km/h, leaned on gently (2.25 /s); realistic none. | Not physics: a game limit. With it off, a tuck on 30° runs on to about 150 km/h, well under the ski speed record of 255.5 km/h (https://en.wikipedia.org/wiki/Speed_skiing_world_records). | "the speed governor: arcade holds about 110 km/h, the default about 130, realistic none" |

### Carving, edges and skids

| Rule | Number | Source | Test |
| --- | --- | --- | --- |
| Edge angle is a state: it builds while steering and relaxes when released. | Up to 65° / 60°. Builds at 3.2 / 3.6 rad/s, relaxes at 5 / 5.5 rad/s, times the realism's edge response. In a tuck it holds 0.6 of the edge. | No published edge-timing figure found; tuned so edge to edge takes about half a second at 40 km/h (measured 0.54 s / 0.46 s). | "edge angle is a state that ramps with input and relaxes when released" |
| A carved arc is the wider of two: the sidecut arc `R = sidecut x cos(edge)`, and the arc the lean balances `R = v^2 / (g cos(slope) tan(edge))`. | Sidecut 7.6 m / 15 m | Jentschura and Fahrbach 2004: the sidecut geometry and the force balance of a carved turn (their ideal-carving equation). https://arxiv.org/abs/physics/0310086 Komissarov 2018 builds on the same equation for alpine skiing. https://arxiv.org/abs/1812.02539 Setting the two arcs equal gives the speed where the lean takes over, `v = sqrt(g R_sc sin(edge))` on the flat (our algebra). | "a clean carve: the sidecut arc R = sidecut x cos(edge) when slow, the arc the lean balances (v^2 / g tan(edge)) when fast"; ski.test.ts "carve: path radius is the 15 m sidecut x cos(edge), or the wider arc the lean balances at speed, within 2%" |
| The snow can only push sideways so hard. Past the grip limit the board skids: the turn widens, the board slips up to a set angle, speed scrubs. | Grip 2.4 g / 2.9 g on packed snow, times cos(slope), times the snow's grip, times the realism's grip scale. Flat base: 0.55 / 0.5 of it. Max slip 17° / 15°. A carve keeps 0.99 of the energy it redirects, a skid 0.55, plus 0.18 g of drag at full skid. | Grip is a design number: full edge (2.14 g needed at 65°) carves on packed snow and skids on ice and powder. Mössner et al. 2013 measured why it varies so much: snow shear strength from 0.04 N/mm² in fresh snow to 0.30 on a hard glacier slope. https://cambridge.org/core/journals/journal-of-glaciology/article/measurement-of-mechanical-properties-of-snow-for-simulation-of-skiing/00DD7880EF30BFB651D61146B3EFC3FA | "skids once the lean asks for more grip than the snow holds, not before"; "a turn that asks more of the snow than it holds skids: the board turns, the travel line follows within the skid angle, speed bleeds"; "a carve keeps its speed and a skid scrubs it, at the same turn" |
| At walking pace the rider pivots the board. | 2.7 / 2.2 rad/s, fading out from 2 to 8 m/s | Feel | none of its own (a gap) |

### Braking

| Rule | Number | Source | Test |
| --- | --- | --- | --- |
| Brake alone is a hockey stop: a board swings onto its heel edge across the travel line and the scraping edge pushes at most `brakeG`, on any slope (up to what the set edge holds). | brakeG 0.9 g / 1.0 g; swing 72° / 74° from the travel line | No published hockey-stop deceleration found. 0.9 g is our pick for a hard stop. Measured on the flat: 54 km/h stops in 12.9 m, 90 km/h in 31.4 m; on 20°, 90 km/h in 41 m. | "brakes honestly: a hockey stop on the heel edge stops in about v^2 / (2 x 0.9 g)"; "a hockey stop stops on a steep slope too: the scraping edge pushes brakeG whatever the slope" (97 km/h on 30° stops within 3.5 to 6 s); "brakes harder than gliding"; "brakes harder on grippy snow than on ice" |
| Brake with a steer is a skid turn: the board swings less far (34°), towards the steer. | skidTurnYaw 0.6 rad | Feel | "a held brake keeps its side, and pivots to the other side on a firm reverse steer" |
| The side is picked as the brake goes down and kept while it is held, until the steer is pushed firmly the other way (over half): then the board pivots through to skid that way. `brakeSide` now means this. | switch at steer x side < -0.5 | Found by the autopilot: a latched side held a rider skidding the wrong way for 3.5 s. | same test |
| Skis below 9 m/s brake with a snowplough instead. | ploughFriction 0.42 g, ploughDrag 0.25 /s | Feel | ski.test.ts "a snowplough slows the skier when slow; at speed the brake is a hockey stop instead" |

### Snow conditions

The snow under the rider comes from the terrain through the `TerrainProvider` contract (`getSurfaceType`, `src/core/interfaces.ts`). `GameSim.setSurfaces(map)` sets the map; until the terrain paints surfaces it is `'packed'` everywhere. The rider's `surface` field holds the snow under the last ground contact.

| Surface | Ski friction (board x 1.11) | Grip | Source |
| --- | --- | --- | --- |
| groomed | 0.045 | 1.1 | Wolfsperger et al. 2021: mid-temperature winter snow 0.042 to 0.045 |
| packed (default) | 0.052 | 1.0 | Wolfsperger et al. 2021: cold winter snow 0.052 to 0.059 |
| powder | 0.085 | 0.8 | Wolfsperger et al. 2021: 0.079 during a snowfall, plus the plowing of deep snow (our estimate) |
| ice | 0.030 | 0.45 | Glide from Wolfsperger's lowest (dry spring snow from 0.028); grip from Mössner's spread of shear strength (our ratio) |
| rock | 0.35 | 0.35 | Not snow: a penalty surface |

Tests: "the snow underfoot changes the glide: ice runs on, powder and rock hold the rider back"; "brakes harder on grippy snow than on ice"; the ice skid in "skids once the lean asks for more grip than the snow holds".

### Air, take-off and landing

| Rule | Number | Source | Test |
| --- | --- | --- | --- |
| Leaving the snow: the ground must curve away faster than gravity holds the rider to it (`v^2 x curvature > g cos(pitch)`, curvature read over max(0.5 m, 1.5 v dt) ahead), the ballistic path must be above the snow, and the flight must be a real one: rise more than 0.12 m and last at least 0.25 s. The legs soak up anything less. | absorbM 0.12, minAir 0.25 s | The first is the textbook condition for leaving a convex surface; the soak-up limits are tuned so triangle creases on the drawn mesh do not throw micro-airs. | "launches into real air off a sharp convex break"; "rides a crest the legs can soak up without leaving the snow, and launches off one they cannot" |
| Ollie: hold to charge (0.5 s for full), pop on release at `sqrt(2 g h)`. | Design height from a bare tap to a full charge: 0.375 to 0.93 m at the default, 0.55 to 1.4 m arcade, 0.2 to 0.45 m realistic. Measured full charge: 0.93, 1.41 and 0.46 m. | Realistic end from skaters' countermovement jumps, 44 cm (da Silva et al. 2007). https://ojs.ub.uni-konstanz.de/cpa/article/view/556/495 | "ollies: charge with jump held, pop on release, land again; the height follows the realism setting" |
| Spins: steer in the air spins, up to 9.5 rad/s (545°/s), building at 12 /s and decaying at 2.6 /s; a wind-up while charging throws 0.55 of it. | spinRate 9.5 | Jiang et al. 2025, big-air backside 720 to 1800 by 11 athletes: flight times 2.33 to 2.64 s. https://www.mdpi.com/2076-3417/15/12/6618 Dividing each named rotation by its flight time (our arithmetic; the paper does not state a rate) gives about 310 to 680°/s, so 545°/s is about a 1440's pace. | "winds up a spin while charging and keeps its momentum in the air"; "counts spins and lands a 360 clean, a 540 switch, and wipes out on a 270" |
| Landing impact is the speed into the slope at touchdown, using the slope's own normal there. Matching the slope keeps the speed; a flat landing hurts. | Soft up to 6.95 m/s (default), crash over 11.75 m/s. Arcade 8.5 / 15, realistic 5.4 / 8.5. | Equivalent fall height `EFH = impact^2 / 2g` (Petrone et al. 2017, https://arxiv.org/abs/1611.04448): the legs absorb up to about 1.5 m (5.4 m/s, Minetti's figure they cite), and 3 to 10 m is where they place severe injuries (8.5 m/s is 3.7 m). | "landings: matching the slope keeps the speed; a flat landing hurts, and harder at once is a crash" |
| Over the soft limit the landing is `hard` (the land event says so; scoring and the camera do not read it yet); over the crash limit, or with the board more than `cleanLandingDeg + 20` off the travel line, it is a crash. Still holding a grab at touchdown halves the clean tolerance. The speed along the slope loses 0.1 m/s per m/s of impact, then x 0.72 if not clean, then x (1 - 0.3 x hardness), where hardness runs 0 to 1 from the soft limit to the crash limit. | cleanLandingDeg 29° default (36 arcade, 22 realistic) | Feel | same test |

## The realism setting

One exported number, `DEFAULT_REALISM = 0.5`, turned into a precomputed `Tuning` by `tuningFor(r)`: 0 is arcade, 1 is realistic, anything else is clamped. `GameSim.realism` sets it; `stepRider` takes the `Tuning` as its last argument. Everything it moves:

| | Arcade (0) | Default (0.5) | Realistic (1) |
| --- | --- | --- | --- |
| Ollie, tap / full | 0.55 / 1.4 m | 0.375 / 0.93 m | 0.2 / 0.45 m |
| Soft landing up to / crash over | 8.5 / 15 m/s | 6.95 / 11.75 m/s | 5.4 / 8.5 m/s |
| Board within this of the travel line lands clean | 36° | 29° | 22° |
| Grip and brake | x 1.15 | x 1.0 | x 0.85 |
| Edge response | x 1.15 | x 1.0 | x 0.85 |
| Speed governor | 110 km/h, firm | about 130 km/h, gentle | none |

Measured (harness, below): top tuck speed on 30° over 60 s is 111, 131 and 149 km/h. Coming down at 90 km/h and 35° onto the flat is a hard landing at arcade and a crash from 0.25 up. Test: "the realism setting runs from arcade to realistic, clamped, and the game default sits between".

## The autopilot

The autopilot rides the race for the `?autopilot=1` demo, `npm run check:mountains` and the physics tools. It sees only what a player sees (the course, the kickers, the ground) and presses the same inputs. At the v2 speeds it needed real speed control:

- **Race pace.** Over 26 m/s (94 km/h, full 3D speed) it checks its speed: a short hockey stop (0.3 s of every 0.55 s, 0.45 s when far over) towards the side the line is on, judged from the travel line, not the board, then carves again.
- **Natural airs.** It predicts the first air the ground ahead would throw it into (the physics' own take-off rule, then the flight) and checks its speed while that air would land harder than 0.85 of the soft limit.
- **Kickers.** For each kicker it picks a lip speed from the predicted flights off it (`kickerTargetSpeed`): the fastest that lands within 0.85 of the soft limit, enough for 1.1 s of air, no faster than the race pace unless the air needs it, never past 0.8 of the crash limit. It brakes as late as it can (`coastSpeed` integrates gravity, friction and drag to the last brake point 25 m before the ramp), lines up from 45 m plus 1.2 s of travel out on a carved arc, and tucks if the lip speed would fall short.
- **Never at a crawl.** It does not brake for an air ahead below 9 m/s, so a long steep approach cannot stall it.
- **Unplanned air.** It turns the board onto the travel line for the landing.

`autopilot.tuning` must match the sim's (`autopilot.tuning = sim.tuning`). The tools do this; `src/core/game.ts` does not yet, which is harmless while the game runs the default realism.

Tests: `tests/unit/autopilot.test.ts` (coastSpeed against the physics within 2%, kickerLanding against an analytic landing, kickerTargetSpeed's limits); `tests/unit/courseRide.test.ts` (following a race course gate to gate on synthetic hillsides, on the board and skis); `npm run check:mountains` (all 55 mountains, board and skis).

## Measuring it

- `node tools/physics/measure.ts [--realism r] [--mountains all] [--json out.json]`: the same tables before and after a change (straight runs, turns, edge to edge, S-turns, braking, ollies, a kicker, landings by slope, the realism sweep, rough ground, the autopilot on every mountain).
- `node tools/physics/ride-log.ts <id,id|all> [board|ski|both] [--realism r] [--quiet]`: every air, crash and missed gate of the autopilot.
- `node tools/physics/ride-trace.ts <id> [board|ski] <from> <to> [every] [--realism r]`: the autopilot's inputs and the board, step by step.
- `tests/e2e/physics-feel.spec.ts`: a ride on real key presses in the browser (S-turns, an ollie, a tuck, a brake to a stop) on a stepped clock; `PHYS_RECORD_DIR` saves the frames and a CSV of speed, turn radius and lean.

### Before (v1) and after (v2), same harness

| Measure | v1 | v2 (default) |
| --- | --- | --- |
| Top tuck speed on 10° / 20° / 30° / 40°, board | 69 / 100 / 101 / 101 km/h (a hard wall at 100) | 74 / 118 / 131 / 134 km/h (drag and the governor) |
| Same, skis | 74 / 100 / 101 / 101 | 93 / 131 / 133 / 135 |
| Full-edge turn at 72 km/h on the flat, board | skids (skid 1.0), 2.42 g, loses 24.7 km/h per s | carves (skid 0), 2.11 g, loses 10.3 km/h per s |
| S-turns, full steer, 20°, 10 s, board | 87% carving, ends at 28 km/h | 100% carving, ends at 50 km/h |
| Hockey stop from 54 km/h on the flat | 8.1 m, 1.44 g | 12.9 m, 0.90 g |
| Full ollie on the flat | 1.82 m | 0.93 m |
| Flat landing at 72 km/h, 40° descent (12.9 m/s into the slope, an 8.5 m fall) | clean | crash |
| Rough ground, straight, board: take-offs / micro-airs per km | 10.4 / 3.5 | 5.6 / 0.0 |
| Autopilot, 55 mountains, board: gates, crashes, early kicker take-offs | 992/995, 1, 49 of 215 | 992/995, 0, 0 of 187 |
| Same, skis | 992/995, 1, 48 of 210 | 991/995, 0, 0 of 189 |
| Terrain take-offs per km (autopilot) | 0.35 | 0.10 |

## Known limits

- The drawn terrain is triangles. Riding straight over the rough test ground (2 m bumps on a 13 m grid), vertical acceleration is still about 4 g RMS. I think most of it comes from the facet creases rather than the bumps (not measured apart). The physics deliberately sits on the drawn triangles so the board never floats or sinks, so a smoother mesh, which is the terrain's job, is the fix.
- Keyboard steer is all or nothing (`src/camera/input.ts`), so a held key builds to full edge: 1.5 to 1.7 g in the e2e ride, and 2.1 g on the flat in the harness. That is right for full edge, but it leaves no gentle keyboard turn except a short tap.
- A hockey stop from 91 km/h on the steep top of Mount Hood takes 6.2 s in the e2e ride. That is honest at 0.9 g on that pitch, but it may feel long.
- The grip and brake numbers are tuned, anchored on physics, not measured: no published hockey-stop deceleration or edge-change timing was found.
- Snow other than packed is a design ratio around the measured friction; the terrain does not paint surfaces yet.
- At the realistic end the autopilot misses more gates on skis (985 of 995) and crashes twice; check:mountains runs the default only.
