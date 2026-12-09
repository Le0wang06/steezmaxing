# Physics

How the rider moves, rule by rule: the model, the number we use, where the number comes from, and the test that holds it. The code is `src/physics/physics.ts` (the rider step), `src/physics/sim.ts` (the fixed-step sim around it) and `src/physics/autopilot.ts` (the rider for the `?autopilot=1` demo and the mountain checks). If this page and the code ever disagree, the code wins and this page is the bug.

The aim, from GAME_DESIGN: movement "grounded in real snowboard and ski physics, tuned for play", weighty and fast. So every rule starts from a measured number, and where play needs something else, the gap is one documented setting (the realism, below), not a hidden fudge.

## Conventions

- Fixed step at 120 Hz (`SIM_DT`), deterministic for a given input sequence, no allocation in a step, no Three.js. It runs the same in the browser, in vitest and in the Node tools.
- x east, z south, y up, metres and seconds. Heading is the board's nose, measured from +x towards +z. Steer +1 turns right. Edge + is the toe edge, - the heel edge. Stance ±1 is forwards or switch.
- `RiderState` fields were only added, never renamed. New in v2: `surface`. Changed meaning: `brakeSide` (see the brake). The land event gains `hard`. `PHYSICS_VERSION` in `src/gameplay/ghost.ts` is 2, so ghost tapes recorded on v1 are dropped.
- New with the tricks (phase 2 contract, docs/INTERFACES.md "Tricks"): the input `pitch`; the state `flip`, `flipRate`, `roll`, `rollRate`, `airTilt`, `tight` (the contract's), and `armsIn`, `flipWindup`, `inversions`, `offAxisTime` (physics' own); the land event `flipDeg`, `rollDeg`, `inversions`, `offAxis`, `spinSignedDeg`, `takeoffStance`; the crash event `flipDeg` and the reason `'under-rotated'`. The edge rates changed too, so a ghost tape recorded before this replays differently: `PHYSICS_VERSION` should go to 3 (game systems, 10, owns that file).
- New with movement (phase 2, "Pop, pump, press and butter" below): the state `press`, `butter`, `groundTrick`, `groundTrickTime`, `pumped`, `popEnd`, `chargePress`; the takeoff event `nollie`, `charge`, `pumped`; the events `groundTrick` and `slash`; the Tuning `pumpGain`, `spinAssistDeg`, `uprightCrashMarginDeg` (per end). All of these live in `physics.ts`; `src/core/interfaces.ts` is unchanged. The air changed too (let-go spins and flips settle, the ollie is higher), so `PHYSICS_VERSION` should go up again.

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
| Edge angle is a state: it builds while steering and relaxes when released. | Up to 65° / 60°. Builds at 4.2 / 4.6 rad/s, relaxes at 6.5 / 7 rad/s, times the realism's edge response. In a tuck it holds 0.6 of the edge. | No published edge-timing figure found. Was 3.2 / 3.6 and 5 / 5.5 (edge to edge 0.54 s / 0.46 s at 40 km/h); raised for a crisper carve to 0.42 s / 0.36 s. A full edge change is still a deliberate move, and the realism multiplier still scales it. | "edge angle is a state that ramps with input and relaxes when released" |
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
| Ollie: hold to charge (0.5 s for full), pop on release at `sqrt(2 g h)`. | Design height from a bare tap to a full charge: 0.375 to 1.125 m at the default, 0.55 to 1.8 m arcade, 0.2 to 0.45 m realistic. Measured full charge on the flat: 1.13 m at the default (0.96 s of air), 1.80 m at arcade. The arcade end went up from 1.4 m so a flip off a full ollie has room. | Realistic end from skaters' countermovement jumps, 44 cm (da Silva et al. 2007). https://ojs.ub.uni-konstanz.de/cpa/article/view/556/495 | "ollies: charge with jump held, pop on release, land again; the height follows the realism setting" |
| Spins: steer in the air spins, up to 9.5 rad/s (545°/s), building at 12 /s; a wind-up while charging throws 0.55 of it. Let go, the rider checks the spin: it decays at 2.6 /s x airControl, checked harder or softer (0 to 3 times that) so that by touchdown the board is on the half turn (forwards or switch) nearest to where the plain decay would leave it (`spinCheckRate`). So a spin held any length of time and let go comes round to a landable angle. | spinRate 9.5 | Jiang et al. 2025, big-air backside 720 to 1800 by 11 athletes: flight times 2.33 to 2.64 s. https://www.mdpi.com/2076-3417/15/12/6618 Dividing each named rotation by its flight time (our arithmetic; the paper does not state a rate) gives about 310 to 680°/s, so 545°/s is about a 1440's pace. | "winds up a spin while charging and keeps its momentum in the air"; "counts spins and lands a 360 clean, a 540 switch, and wipes out on a 270" |
| Landing impact is the speed into the slope at touchdown, using the slope's own normal there. Matching the slope keeps the speed; a flat landing hurts. | Soft up to 6.95 m/s (default), crash over 11.75 m/s. Arcade 8.5 / 15, realistic 5.4 / 8.5. | Equivalent fall height `EFH = impact^2 / 2g` (Petrone et al. 2017, https://arxiv.org/abs/1611.04448): the legs absorb up to about 1.5 m (5.4 m/s, Minetti's figure they cite), and 3 to 10 m is where they place severe injuries (8.5 m/s is 3.7 m). | "landings: matching the slope keeps the speed; a flat landing hurts, and harder at once is a crash" |
| Over the soft limit the landing is `hard` (the land event says so; scoring and the camera do not read it yet); over the crash limit, or with the board more than `cleanLandingDeg + 20` off the travel line, it is a crash. Still holding a grab at touchdown halves the clean tolerance. The speed along the slope loses 0.1 m/s per m/s of impact, then x 0.72 if not clean, then x (1 - 0.3 x hardness), where hardness runs 0 to 1 from the soft limit to the crash limit. | cleanLandingDeg 29° default (36 arcade, 22 realistic) | Feel | same test |
| A rider who leaves a kicker ramp a step before its lip (the take-off reads half a metre ahead) rides the last few centimetres of the still-rising ramp instead of landing on it: for 0.1 s after take-off, feet less than 3 cm into the snow and moving into it slower than 1 m/s are lifted onto it and turned along it. | boardContactAfterS 0.1, hopSkimM 0.03, hopSkimSpeed 1 | Found by the autopilot: those 0.02 s hops landed on the lip and lost the kicker (24 a run over the 55 mountains, 0.11 per km). | flips.test.ts "a ramp still rising under a rider who left it a step early is ridden to the lip, not landed on" |

### Flips, corks and air control

The rider turns about three body axes in the air. `spin` is the yaw, as before. `flip` is the somersault, about the shoulder-to-shoulder axis: on a board, where the rider stands sideways, that is the board's length (a backflip looks like a wheel from the chase camera), and on skis the skis' width. `roll` is the cartwheel, about the chest-to-back axis: on a board the board's width (+ drops the nose, a tamedog; - is a wildcat), on skis their length (a side flip, + to the right). The axes are the body's, so riding switch flips about the same ones. `airTilt` is the drawn rotation in the heading frame, `yaw(heading) * airTilt`, composed per discipline (`setAirTilt`); spinning and flipping together gives corks, rodeos and misties. `pitch` +1 is a front flip, -1 a backflip, on both.

| Rule | Number | Source | Test (`tests/unit/flips.test.ts`) |
| --- | --- | --- | --- |
| The angular momentum is set at take-off. Pitch held while charging an ollie winds a flip up (as a held steer winds up a spin); the pop throws it. A full charge throws all of it, a tap 0.7, riding off a lip while still charging 0.7 + 0.3 x the charge. | Thrown flip momentum up to flipRate / flipInertiaRatio, open: 3.23 rad/s (185°/s) board, 3.38 (194°/s) skis | A rotation cannot be started in the air, only at push-off (conservation of angular momentum; Hamill 1986, below). | "a wind-up on the ground: pitch held while charging winds a flip up, and the pop throws it" |
| The lip carries the rider round with the snow: `lipShare` of the snow's rotation over the last metre (speed x curvature) about the somersault axis. On skis a curling kicker throws a little backflip; on a board, sideways to it, the same curl is a cartwheel, and the legs soak up all but a quarter of that part. | lipShare 0.1 arcade, 0.2 default, 0.3 realistic; lipCartwheelShare 0.25 | Feel: the share a rider carries off the lip is not measured. At realistic the rider relies on the lip more, as real riders do. | "the lip: a ramp curling up throws skis into a back flip, and a board (sideways) mostly into the legs" |
| Pulling in keeps the angular momentum and turns faster, by the inertia it loses: `rate = momentum / I(tight)`, I falling linearly from open to open / ratio. A grab pulls right in (tight 1), a tuck to 0.75, a held pitch the way the flip turns `autoTuck` of the way. The spin follows the arms only (`armsIn`, a grab): a racing tuck folds the hips, not the twist. The flip settle: a thrown flip (at least `flipSettleShare` 0.5 of the momentum cap), let go or pushed on, with no grab or tuck, tucks just enough that it reaches the next whole turn `flipSettleLeadS` 0.12 s before the predicted touchdown, if a full tuck can reach it; pushed on, it tucks fully when even that falls short. A flip already past the turn, or too slow to reach it, stays open. So a full wind-up off a plain ollie comes round. | Somersault ratio 2.35 board, 2.25 skis; twist 1.5. Fastest flip 7.6 rad/s: a pulled-in backflip in 0.83 s. tightRate 8 /s. | Hamill 1986 (citing Hay 1985): a body's somersault inertia is about 15 kg m² laid out and 6.5 piked, a ratio of 2.3. https://bpb-us-e1.wpmucdn.com/websites.uta.edu/dist/4/5053/files/2021/08/Hamill-1986-Angular-momentum.pdf A full tuck goes further, 4.48 kg m² for an elite diver (arXiv 1801.07828, https://arxiv.org/pdf/1801.07828), but a grab holding the board or skis is nearer the pike. Skis across the somersault axis add inertia that does not fold, so their ratio is a little lower (our estimate). Twist: the arms out roughly double the twist inertia (https://www.fsps.muni.cz/emuni/data/reader/book-2/31.html); the board or skis add a fixed part, so 1.5 (our estimate). The 0.8 to 1.0 s backflip is the design target. | "a tight rotation is faster than an open one by the inertia ratio, with the angular momentum kept"; physics.test.ts "grabs: ... holding it pulls the spin in" |
| In the air the pitch adds a limited torque, up to the momentum cap the way it pushes; the steer builds the spin as before. Both scale with `airControl`. Nothing else slows a flip: open up to slow it. | flipAirAccel 4 rad/s² x airControl 1.5 / 1.0 / 0.5 | Real riders cannot start a rotation in the air; the arcade end lets a keyboard player start one anyway, the realistic end barely. | "the realism setting: arcade starts a flip in the air from nothing, realistic needs the take-off" |
| Landing: the rider is upright when the body's up lies within a tolerance of the arc from straight up to the slope's normal (the legs set the board down from anywhere between). After any whole number of flips that is clean; past the crash tolerance it is a crash. A flip short of the next whole turn is `'under-rotated'`; over-rotated, sideways or across the travel line stays `'misaligned'`. | uprightCleanDeg 40 / 30 / 20; crash 60 / 40 / 20 more (100 / 70 / 40) | Feel, scaled like the spin tolerance. | "a back flip lands clean"; "under-rotated is a crash"; "over-rotated is a crash too, but not an under-rotation"; "measures upright against the arc from gravity to the slope" |
| Touchdown is where the rotated board meets the snow: the pivot (the centre of mass, comHeight above the feet) flies the ballistic path and the board hangs comHeight down the tilted body from it. Upside down, the head (0.8 m above the pivot, 0.45 pulled in) can reach the snow first: a crash. | comHeight 0.85 m | Winter's segment tables put the centre of mass at 0.553 of height standing, about 0.97 m for 1.75 m; a riding crouch lowers it, so 0.85 m stays. | "touches down where the rotated board meets the snow, under the pivot"; the head plant in "under-rotated is a crash" |
| Landing assist: over the last 0.3 s the rider spots the landing and eases the flip and roll onto the nearest whole turn, if it can bring it inside the crash tolerance (within crash + assist degrees). At the default a flip about 270 degrees round and no longer turning lands sketchy. The spin gets the same: the yaw it will have at touchdown is eased onto the travel line, forwards or switch, by `spinAssistDeg` at most, within clean + assist degrees. | landAssistDeg 45 / 26.5 / 8; spinAssistDeg 70 / 42.5 / 15 | Feel; the 270-degree sketchy landing is the Director's ask (via the TD) | "the landing assist eases the last few degrees, more at arcade"; movement.test.ts "a flip about 270 degrees round ... lands sketchy at the default", "a half turn let go 40 degrees short is eased round" |
| The land event: `flipDeg` and `rollDeg` rounded to 180, `inversions` (each time the head goes below the board), `offAxis` (a spin and a flip or roll both at 2 rad/s or more at once for 0.15 s, each past a half turn, so a flip and then a spin is not a cork), `spinSignedDeg` (+ frontside for a regular rider at their take-off stance; skis have no frontside, + is a left spin riding forwards), `takeoffStance`. | offAxisRate 2, offAxisS 0.15 | The contract | "a cork 720 lands off-axis with one inversion"; "the land event carries the stance at take-off, and off-axis only when the spin and flip ran together"; "a double back flip: two inversions in about 2 s of air" |

## The realism setting

One exported number, `DEFAULT_REALISM = 0.5`, turned into a precomputed `Tuning` by `tuningFor(r)`: 0 is arcade, 1 is realistic, anything else is clamped. `GameSim.realism` sets it; `stepRider` takes the `Tuning` as its last argument. Everything it moves:

| | Arcade (0) | Default (0.5) | Realistic (1) |
| --- | --- | --- | --- |
| Ollie, tap / full | 0.55 / 1.8 m | 0.375 / 1.125 m | 0.2 / 0.45 m |
| Soft landing up to / crash over | 8.5 / 15 m/s | 6.95 / 11.75 m/s | 5.4 / 8.5 m/s |
| Board within this of the travel line lands clean | 36° | 29° | 22° |
| Grip and brake | x 1.15 | x 1.0 | x 0.85 |
| Edge response | x 1.15 | x 1.0 | x 0.85 |
| Speed governor | 110 km/h, firm | about 130 km/h, gentle | none |
| Air control (flip torque, spin build) | x 1.5 | x 1.0 | x 0.5 |
| Upright within this lands clean / crash past | 40° / 100° | 30° / 70° | 20° / 40° |
| Landing assist (flip and roll), at most | 45° | 26.5° | 8° |
| Spin landing assist, at most | 70° | 42.5° | 15° |
| Pumping, times the legs' work | x 2 | x 1.5 | x 1 |
| A held pitch pulls in (autoTuck) | 0.7 | 0.35 | 0 |
| Share of the lip's rotation carried | 0.1 | 0.2 | 0.3 |

Measured (harness, below): top tuck speed on 30° over 60 s is 111, 131 and 149 km/h. Coming down at 90 km/h and 35° onto the flat is a hard landing at arcade and a crash from 0.25 up. Test: "the realism setting runs from arcade to realistic, clamped, and the game default sits between".

## The autopilot

The autopilot rides the race for the `?autopilot=1` demo, `npm run check:mountains` and the physics tools. It sees only what a player sees (the course, the kickers, the ground) and presses the same inputs. At the v2 speeds it needed real speed control:

- **Race pace.** Over 26 m/s (94 km/h, full 3D speed) it checks its speed: a short hockey stop (0.3 s of every 0.55 s, 0.45 s when far over) towards the side the line is on, judged from the travel line, not the board, then carves again.
- **Natural airs.** It predicts the first air the ground ahead would throw it into (the physics' own take-off rule, then the flight) and checks its speed while that air would land harder than 0.85 of the soft limit.
- **Kickers.** For each kicker it picks a lip speed from the predicted flights off it (`kickerTargetSpeed`): the fastest that lands within 0.85 of the soft limit, enough for 1.1 s of air, no faster than the race pace unless the air needs it, never past 0.8 of the crash limit. It brakes as late as it can (`coastSpeed` integrates gravity, friction and drag to the last brake point 25 m before the ramp), lines up from 45 m plus 1.2 s of travel out on a carved arc, and tucks if the lip speed would fall short.
- **Never at a crawl.** It does not brake for an air ahead below 9 m/s, so a long steep approach cannot stall it.
- **Unplanned air.** It turns the board onto the travel line for the landing, and holds the flip at zero with the pitch.
- **Flips.** As it comes within 0.4 s of travel of a kicker's lip it picks a flip the predicted air allows (`flipTrickFor`, the air from `kickerAirWithDrag`: the drag-free flight overestimated big airs by about 0.35 s, so doubles came round short): a double backflip from 1.9 s, a backflip or front flip from 1.0 s, a cork 720 (skis: misty 720, cork 720) from 1.3 s, nothing under that. It holds the ollie from there with the pitch sized to the flip, so the lip throws the wind-up. In the air `flipControl` compares the flip still to come pulled in against open, grabs when pulling in lands nearer the aim, trims with the pitch, and bails to the nearer whole turn if the air is short. A cork builds its spin for the first 0.25 s and on until the grabbed coast would carry it round, and cuts to a 360 (or none) if the real air is shorter than the plan. A flip that needs no grab still holds its grab for 0.2 s early in the air (while 0.9 s or more is left), so every kicker flip is a grabbed trick.
- **Steady legs.** From the flip's plan (or 3 m before the ramp) to the lip it keeps its tuck as it was, so pumping cannot add or take speed the lip-speed plan did not predict.
- **Speed margin.** `kickerTargetSpeed` keeps 1.5 m/s under the top of the soft and the safe runs: on mont-fort the plan sat on the edge of a landing that ends in a flat, and the rider (leaving a little steeper than the lip's own slope) flew 2.6 s into it.

`autopilot.tuning` must match the sim's (`autopilot.tuning = sim.tuning`). The tools do this; `src/core/game.ts` does not yet, which is harmless while the game runs the default realism.

Tests: `tests/unit/autopilot.test.ts` (coastSpeed against the physics within 2%, kickerLanding against an analytic landing, kickerTargetSpeed's limits); `tests/unit/courseRide.test.ts` (following a race course gate to gate on synthetic hillsides, on the board and skis); `npm run check:mountains` (all 55 mountains, board and skis).

### Pop, pump, press and butter

| Rule | Number | Source | Test (`tests/unit/movement.test.ts`) |
| --- | --- | --- | --- |
| The pop comes off the end the weight is on: the end pressed (`press` past 0.3) when the charge began, kept for the whole charge, else the end pressed now; the tail by default. A nose pop is a nollie (`takeoff.nollie`). The pitch held while charging still winds a flip (the tricks contract). | `popEnd` -1 tail, +1 nose | The contract | "pops off the tail by default and off the nose (a nollie)"; "charging with the pitch picks the end too" |
| A pop at a roller's crest flies longer: the pop adds to the lift the crest already gives. | | Physics | "a pop at the crest of a roller flies longer" |
| Pump: per unit mass `d(v²/2) = (N/m - g n_y) d(extension)`. Standing up (letting the tuck go) while the snow pushes harder than gravity's share (a dip, a carve) adds speed; folding (tucking) there takes it away, and the other way round on a crest. Load is `v² x curvature` along the travel (read from the normals over max(0.5 m, 1.5 v dt)) plus the carve's lateral g, clamped to [-g n_y, 1.5 g], times `pumpGain`. Extension is the crouch change times the legs' travel. Not while charging an ollie. `pumped` sums it; the take-off reports it and it starts again from zero. | legTravel 0.45 m, pumpMaxG 1.5, pumpGain 2 / 1.5 / 1 | Pumping is the work the legs do against the normal force (BMX and skate pumping physics); the gain over 1 is for play | "folding over the crests and standing up in the dips gains speed; the other way round loses it"; "pumping a carve ... carries more speed"; "the legs only push so hard ..."; "the take-off reports what the pumping added" |
| Press: the pitch on the snow leans onto the nose (+) or tail (-), `press` following at 7 /s; past half it is a press (`groundTrick` `'press'`), with hysteresis while on. Pressed and steered it is a butter: the board pivots round the pressed end (yaw at 3.5 rad/s, fading from 8 to 18 m/s to 0.4 of it), the edge and grip fall to 0.12 of normal, the travel line holds, and nothing straightens the board. `butter` is the pivot so far. Let go (or popped, or crashed) after at least 0.25 s, it is a `groundTrick` event: kind, nose, duration, angle, clean (lined up within the clean tolerance, forwards or switch; a pop out is clean; a crash is not), `endedBy`. Not while braking, ploughing, under 1 m/s, or started while charging (kicker wind-ups never butter). | pressRate 7, pressMin 0.5, butterRate 3.5, pressGrip 0.12, groundTrickMinS 0.25 | Feel | "a press is a state while held and an event when let go"; "a short dab of press is not a trick"; "a butter ... lined up switch it is clean"; "a butter let go across the travel line is not clean; a pop out of a press ends it"; "a pitch held only while charging does not start a press" |
| Slash: a brake at speed (over 7 m/s) is a `slash` event, with the side the gear swings to, each time the brake side is picked or changes. The trick scorer scores it 0 on purpose. | slashMinSpeed 7 | The contract with game systems (10) | "a brake at speed is a slash to the side the gear swings" |
| Tricks off a plain ollie: a spin held any length of time and let go lands forwards or switch (the spin check above); a back flip wound up on a full pop lands, let go or held, from arcade to the default (the flip settle above). | | The Director: "can't do any tricks" | "a spin held for any time and let go comes round"; "a back flip wound up on a full pop comes round" |

Edge bite (a sharper edge at speed) was tried and dropped: it built the edge faster than the controls' steer ramp, which broke the controls' edge-latency tests, and the carve already holds at speed.

## Measuring it

- `node tools/physics/measure.ts [--realism r] [--mountains all] [--json out.json]`: the same tables before and after a change (straight runs, turns, edge to edge, S-turns, braking, ollies, a kicker, landings by slope, the realism sweep, rough ground, the autopilot on every mountain).
- `node tools/physics/ride-log.ts <id,id|all> [board|ski|both] [--realism r] [--quiet]`: every air, crash and missed gate of the autopilot, with the spin and flip it landed.
- `node tools/physics/flip-log.ts [board|ski|both] [--realism r] [--deg d] [--trace]`: the autopilot's kicker airs on a synthetic hillside (the kickers unit test's), each land or crash event in full; `--trace` prints the flip state every 0.05 s.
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

### Before and after the tricks (c3dcacb against this, same harness, default realism, one run each; deterministic)

| Measure | Before | After |
| --- | --- | --- |
| Edge to edge at 40 km/h on 15°, to 90% of the other edge, board / skis | 0.54 / 0.46 s | 0.42 / 0.36 s |
| Full-steer turn response (63% of the turn rate) at 36 to 90 km/h, board / skis | 0.33 / 0.27 s | 0.26 / 0.22 s |
| Tightest turn on the flat at 30 / 60 / 90 km/h, board | 3.1 / 11.0 / 24.3 m | 3.1 / 10.9 / 24.1 m (sidecut and lean set it, on purpose unchanged) |
| Same, skis | 7.3 / 13.5 / 29.6 m | 7.3 / 13.4 / 29.5 m |
| Ollie at 30 km/h, tap / full | 0.46 / 0.93 m | unchanged |
| Rough ground, S-turns, board: mean speed, take-offs per km | 60 km/h, 4.8 | 74 km/h, 2.6 |
| Autopilot, 55 mountains: gates board / skis | 992 / 991 of 995 | 995 / 993 of 995 |
| Kicker airs under 0.25 s (hops landing on the ramp) per km | 0.11 | 0.00 |
| Kicker airs flipped and landed (`ride-log.ts all both`) | none (no flips) | 330 of 330: 323 single (227 back, 96 front; 139 with a 720, 4 cut to a 360), 7 doubles; 0 crashes |

The flips table (`measure.ts`, "Flips by realism"): a backflip off 25° thrown at 6 m/s, about 1.34 s of air, lands clean for a grab let go anywhere in a window of 200° at arcade (105 to 305), 115° at the default and 65° at realistic; from the air alone (no take-off throw) it still lands at arcade and the default, and never at realistic. A double backflip with 2.0 s of air lands in a window of 180°, 115° and 65°. Open the flip turns at 185°/s on a board (194 on skis), pulled right in at 435°/s.

### Before and after movement (0f04037 against this, same harness, default realism, one run each; deterministic)

| Measure | Before | After |
| --- | --- | --- |
| Top tuck speed on 10° / 20° / 30° / 40°, board | 74 / 118 / 131 / 134 km/h | unchanged |
| Tucked to 50 km/h on 20°, board | 4.6 s | unchanged |
| S-turns on 20°, half / full steer, mean | 64 / 45 km/h | unchanged (pumping is the rider's to do) |
| Full ollie on the flat, default / arcade | 0.93 / 1.41 m | 1.13 / 1.80 m |
| Back flip off 25°, grab let go anywhere in a window that lands clean (`measure.ts`), default, wind-up | 135 to 250° | 30 to 280° |
| Same, double back flip | 550 to 665° | 35 to 680° |
| A spin held 0.2 to 0.8 s off a full ollie on 18° and 25° and let go, lands (36 tries over realism 0, 0.25, 0.5) | crashes at 0.3 s and 0.8 s holds at every realism (agent 10's sweep) | 36 of 36 |
| A full S wind-up off a plain ollie on 22° at 20 m/s, let go / held / held 0.6 s, lands -360 (realism 0, 0.25, 0.5) | crash at -180 at 0.25 and 0.5 | 9 of 9 |
| Rough ground, straight, board: mean speed, take-offs, airs under 0.25 s per km | 69 km/h, 5.6, 0.0 | 89 km/h, 9.8, 1.1 (with pumping off: 88, 7.7, 0.0) |
| Same, skis straight | 85 km/h, 7.9, 0.0 | 70 km/h, 9.7, 0.0 |
| Autopilot, `check:mountains` | 52 of 55 (mont-fort ski among the failures) | 55 of 55 |

## Known limits

- The drawn terrain is triangles. Riding straight over the rough test ground (2 m bumps on a 13 m grid), vertical acceleration is still about 4 g RMS. I think most of it comes from the facet creases rather than the bumps (not measured apart). The physics deliberately sits on the drawn triangles so the board never floats or sinks, so a smoother mesh, which is the terrain's job, is the fix.
- Keyboard steer is all or nothing (`src/camera/input.ts`), so a held key builds to full edge: 1.5 to 1.7 g in the e2e ride, and 2.1 g on the flat in the harness. That is right for full edge, but it leaves no gentle keyboard turn except a short tap.
- A hockey stop from 91 km/h on the steep top of Mount Hood takes 6.2 s in the e2e ride. That is honest at 0.9 g on that pitch, but it may feel long.
- The grip and brake numbers are tuned, anchored on physics, not measured: no published hockey-stop deceleration or edge-change timing was found.
- Snow other than packed is a design ratio around the measured friction; the terrain does not paint surfaces yet.
- At the realistic end the autopilot misses more gates on skis (985 of 995) and crashes twice; check:mountains runs the default only.
- A back flip started from the air alone (S held in the air, no wind-up on the snow) still crashes near 180 degrees for holds of 0.4 to 0.9 s at the default: the in-air torque cannot build a whole flip in about 1 s of air. The way in is S held while charging Space.
- Pumping on rough ground adds micro-airs: 1.1 per km straight (0 with pumping off). Not chased yet.
- The autopilot does not ride switch, so it never lands a half turn on purpose.
- The flip and roll are integrated as two separate angles composed into `airTilt`, not as a rigid body's angular velocity: a cork is the flip and the spin added, without the gyroscopic coupling a real body has. It reads right and lands predictably; it is not the full Euler equations.
- At touchdown the drawn tilt snaps to upright (up to the clean tolerance, 30° at the default) as the landing assist and the clean check let it. The character could blend that out.
- The kickers give 1.1 to 1.5 s of air, so the autopilot's doubles (1.9 s) only happen on the few with the most air (7 of 330). The 2 s double is proved in the unit test and the flips table, on a synthetic launch.
- The grab is the only pull-in that speeds a spin; a player's tuck speeds a flip but not a spin. That is a choice (see the inertia row), made after a tucked rider over rough ground spun out of line.
