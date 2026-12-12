# Physics

How the rider moves, rule by rule: the model, the number we use, where the number comes from, and the test that holds it. The code is `src/physics/physics.ts` (the rider step), `src/physics/sim.ts` (the fixed-step sim around it) and `src/physics/autopilot.ts` (the rider for the `?autopilot=1` demo and the mountain checks). If this page and the code ever disagree, the code wins and this page is the bug.

The aim, from GAME_DESIGN: movement "grounded in real snowboard and ski physics, tuned for play", weighty and fast. So every rule starts from a measured number, and where play needs something else, the gap is one documented setting (the realism, below), not a hidden fudge.

## Conventions

- Fixed step at 120 Hz (`SIM_DT`), deterministic for a given input sequence, no allocation in a step, no Three.js. It runs the same in the browser, in vitest and in the Node tools.
- x east, z south, y up, metres and seconds. Heading is the board's nose, measured from +x towards +z. Steer +1 turns right. Edge + is the toe edge, - the heel edge. Stance ±1 is forwards or switch.
- `RiderState` fields were only added, never renamed. New in v2: `surface`. Changed meaning: `brakeSide` (see the brake). The land event gains `hard`. `PHYSICS_VERSION` in `src/gameplay/ghost.ts` is 2, so ghost tapes recorded on v1 are dropped.
- New with the tricks (phase 2 contract, docs/INTERFACES.md "Tricks"): the input `pitch`; the state `flip`, `flipRate`, `roll`, `rollRate`, `airTilt`, `tight` (the contract's), and `armsIn`, `flipWindup`, `inversions`, `offAxisTime` (physics' own); the land event `flipDeg`, `rollDeg`, `inversions`, `offAxis`, `spinSignedDeg`, `takeoffStance`; the crash event `flipDeg` and the reason `'under-rotated'`. The edge rates changed too, so a ghost tape recorded before this replays differently: `PHYSICS_VERSION` should go to 3 (game systems, 10, owns that file).
- New with movement (phase 2, "Pop, pump, press and butter" below): the state `press`, `butter`, `groundTrick`, `groundTrickTime`, `pumped`, `popEnd`, `chargePress`; the takeoff event `nollie`, `charge`, `pumped`; the events `groundTrick` and `slash`; the Tuning `pumpGain`, `spinAssistDeg`, `uprightCrashMarginDeg` (per end). All of these live in `physics.ts`; `src/core/interfaces.ts` is unchanged. The air changed too (let-go spins and flips settle, the ollie is higher), so `PHYSICS_VERSION` should go up again.
- New with the realism pass (2026-12-09, "The realism pass" below), for the renderer and the camera: the state `wobble` (0..1, dies away over 0.6 s), `absorb` (m the body has sunk into the legs, the landing spring) and `absorbVel`, `slipSpeed` (m/s sideways across the board's own line, 0 in the air), `landSnap`, and the lip pop's `popHold`, `popSpeed`, `popCharge`. `landImpact` (the speed into the slope at the last touchdown) was already there and is the landing impact. The Tuning gains `crashYawDeg`. Every constant changed with it (spin, edge, grip, ollie, landings, drag), so a ghost tape recorded before replays differently: `PHYSICS_VERSION` in `src/gameplay/ghost.ts` must go up (game systems, 10, owns it).

## The rules

Each row: what the physics does, the number, the source, and the unit test that checks it (`tests/unit/physics.test.ts` unless named). Board numbers first, skis after a slash.

### Gravity, friction and drag

| Rule | Number | Source | Test |
| --- | --- | --- | --- |
| Gravity pulls along the slope: `g` minus its normal part. | g = 9.81 | | "accelerates downhill on a slope, and faster on a steeper one"; "does not accelerate on flat ground" |
| Snow friction is Coulomb: `mu x g x cos(slope) x load`, against the travel. | Ski mu on packed snow 0.052; the board slides on 1.11 x that (0.058). | Wolfsperger, Meyer and Gilgien 2021, measured on real slopes: skis 0.054, boards 0.060 on the same snow; winter snow 0.042 to 0.059. https://www.frontiersin.org/journals/mechanical-engineering/articles/10.3389/fmech.2021.728722/text | "snow friction: lowest at a moderate speed, rising slowly above it; a board slides on a little more than skis" |
| Friction is lowest at a moderate speed and rises slowly above it. | +0.001 per m/s above 7 m/s | Same paper: the minimum sits at 3.3 to 7.9 m/s, then rises about 0.001 to 0.002 per m/s. | same test |
| A carve presses the base harder into the snow, so it rubs more: `load = sqrt(1 + (a_lat / g cos(slope))^2)`. | | Follows from Coulomb friction on the normal force of a banked turn (Jentschura and Fahrbach 2004, the force balance of a carved turn). https://arxiv.org/abs/physics/0310086 | "a carve keeps its speed and a skid scrubs it, at the same turn" |
| Air drag `rho CdA v^2 / 2m`. | m = 80 kg. CdA 0.5 standing, 0.25 tucked / skis 0.65, 0.24. | Majerič et al. 2022, wind tunnel, elite alpine skiers in high, middle and tuck positions at 40 to 80 km/h: CdA 0.23 to 0.66 m². https://www.mdpi.com/2076-3417/12/2/902 The ski numbers sit near the two ends of that range. The board's were 0.62 and 0.38 (our estimates inside it); the realism pass lowered them to 0.5 and 0.25 so a rider carries speed the way the Director asked for (the brief's numbers, still inside the measured range). | "runs to the speed where snow friction and air drag balance gravity, with no wall (realistic)" (within 2% of the analytic balance) |
| Air is thinner up high. | rho 1.22 kg/m³ at sea level, 1.0 at 2,000 m, 0.66 at 6,000 m | NASA Glenn standard troposphere. https://www.grc.nasa.gov/www/k-12/airplane/atmosmet.html | "air density follows the standard atmosphere (NASA Glenn troposphere model)"; "thinner air at altitude lets the rider run faster" |
| Speed governor (play): above `capSpeed` an extra drag `capDrag x (v - capSpeed)`. | Arcade 110 km/h held firmly (capDrag 9 /s); default from 30.6 m/s, leaned on gently (2.25 /s), so it tops out at 31 to 33 m/s (112 to 117 km/h, 20 to 45°, tucked or not, 40 s); realistic none. | Not physics: a game limit. With it off, a tuck on 30° runs on to about 180 km/h in 60 s (the lower tuck drag), under the ski speed record of 255.5 km/h (https://en.wikipedia.org/wiki/Speed_skiing_world_records). | "the speed governor: arcade holds about 110 km/h, the default near 32 m/s (115 km/h), realistic none" |

### Carving, edges and skids

| Rule | Number | Source | Test |
| --- | --- | --- | --- |
| Edge angle is a state: it builds while steering and relaxes when released. It never rolls faster than `maxEdgeRate`, and edge to edge it stops on the flat base for the step it crosses, so a change always passes through flat. | Up to 65° / 60°. Builds at 4.2 / 4.36 rad/s, relaxes at 4.36 / 4.36 rad/s, times the realism's edge response, capped at 4.36 rad/s (250°/s). In a tuck it holds 0.6 of the edge. | No published edge-timing figure found. The realism pass capped the roll at the brief's 250°/s (it was 6.5 / 7 rad/s releasing): edge to edge at 40 km/h now 0.28 s to flat and 0.52 s to 90% of the other edge (was 0.17 / 0.42), skis 0.25 / 0.47 (was 0.15 / 0.36). | "edge angle is a state that ramps with input and relaxes when released"; "the edge rolls at most 250 degrees a second, and edge to edge passes through the flat base" |
| A carved arc is the wider of two: the sidecut arc `R = sidecut x cos(edge)`, and the arc the lean balances `R = v^2 / (g cos(slope) tan(edge))`. | Sidecut 7.6 m / 15 m | Jentschura and Fahrbach 2004: the sidecut geometry and the force balance of a carved turn (their ideal-carving equation). https://arxiv.org/abs/physics/0310086 Komissarov 2018 builds on the same equation for alpine skiing. https://arxiv.org/abs/1812.02539 Setting the two arcs equal gives the speed where the lean takes over, `v = sqrt(g R_sc sin(edge))` on the flat (our algebra). | "a clean carve: the sidecut arc R = sidecut x cos(edge) when slow, the arc the lean balances (v^2 / g tan(edge)) when fast"; ski.test.ts "carve: path radius is the 15 m sidecut x cos(edge), or the wider arc the lean balances at speed, within 2%" |
| The snow can only push sideways so hard. Past the grip limit the board skids: the turn widens, the board slips up to a set angle, speed scrubs. The edge takes up sideways speed at `edgeGrip` (an exponential rate) plus a static hold of up to `edgeHoldG` (so a set edge stands still across a slope instead of creeping down it at g sin(slope) / edgeGrip), all capped by the grip. Past the max slip the board is sliding, not gripping: over `slideSpan` more of slip the sideways push falls to sliding friction, `skidMu x g x cos(slope) x the snow's grip`. Skid is counted beyond the drift the turn rate expects (yaw rate / edgeGrip), so a clean carve's small drift is not a skid. `slipSpeed` reports the sideways speed. | Grip 2.4 g / 2.9 g on packed snow, times cos(slope), times the snow's grip, times the realism's grip scale. Flat base: 0.55 / 0.5 of it. Max slip 17° / 15°. edgeGrip 9 / 10 per s (was 30 / 34: a near-instant snap onto the line), edgeHoldG 0.75 g, skidMu 0.4, slideSpan 0.35 rad. A carve keeps 0.99 of the energy it redirects, a skid 0.55, plus 0.18 g of drag at full skid. | Grip is a design number: full edge (2.14 g needed at 65°) carves on packed snow and skids on ice and powder. Mössner et al. 2013 measured why it varies so much: snow shear strength from 0.04 N/mm² in fresh snow to 0.30 on a hard glacier slope. https://cambridge.org/core/journals/journal-of-glaciology/article/measurement-of-mechanical-properties-of-snow-for-simulation-of-skiing/00DD7880EF30BFB651D61146B3EFC3FA | "skids once the lean asks for more grip than the snow holds, not before"; "a turn that asks more of the snow than it holds skids: the board turns, the travel line follows within the skid angle, speed bleeds"; "a carve keeps its speed and a skid scrubs it, at the same turn" |
| At walking pace the rider pivots the board. | 1.6 / 1.3 rad/s (was 2.7 / 2.2: it spun the board on the spot), fading out from 2 to 8 m/s. Tightest radius at 20 km/h on the flat: board 2.1 m (was 1.6), skis 3.8 m (was 2.8). | Feel; the brief asked for less pivot at low speed | none of its own (a gap) |
| No push from the tuck. The old flat-ground skate (a tuck under 4 m/s on flat snow pushed 1.6 m/s²) is gone: a tuck only cuts the drag. | | The brief | "a tuck on the flat only cuts the drag: it never pushes the rider along" |

### Braking

| Rule | Number | Source | Test |
| --- | --- | --- | --- |
| Brake alone is a hockey stop: a board swings onto its heel edge across the travel line and the scraping edge pushes at most `brakeG`, on any slope (up to what the set edge holds). | brakeG 0.9 g / 1.0 g; swing 72° / 74° from the travel line | No published hockey-stop deceleration found. 0.9 g is our pick for a hard stop. Measured on the flat: 54 km/h stops in 12.9 m, 90 km/h in 31.4 m; on 20°, 90 km/h in 41 m. | "brakes honestly: a hockey stop on the heel edge stops in about v^2 / (2 x 0.9 g)"; "a hockey stop stops on a steep slope too: the scraping edge pushes brakeG whatever the slope" (97 km/h on 30° stops within 3.5 to 6 s); "brakes harder than gliding"; "brakes harder on grippy snow than on ice" |
| Brake with a steer is a skid turn: the board swings less far (34°), towards the steer. | skidTurnYaw 0.6 rad | Feel | "a held brake keeps its side, and pivots to the other side on a firm reverse steer" |
| The side is picked as the brake goes down and kept while it is held, until the steer is pushed firmly the other way (over half): then the board pivots through to skid that way. `brakeSide` now means this. | switch at steer x side < -0.5 | Found by the autopilot: a latched side held a rider skidding the wrong way for 3.5 s. | same test |
| Skis below 9 m/s brake with a snowplough instead. | ploughFriction 0.42 g, ploughDrag 0.25 /s | Feel | ski.test.ts "a snowplough slows the skier when slow; at speed the brake is a hockey stop instead" |

### Snow conditions

The snow under the rider comes from the terrain through the `TerrainProvider` contract (`getSurfaceType`, `src/core/interfaces.ts`). The browser connects `GameSim.setSurfaces(map)` to the same bilinear trail mask used by the terrain shader. Off the groomed lines, the local slope and wind loading determine rock, ice, powder or packed snow. Standalone simulations default to packed snow unless given a map. The rider's `surface` field holds the snow under the last ground contact.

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
| Ollie: hold to charge (0.4 s for full), pop on release at `sqrt(2 g h)` along the normal. | Pop from a bare tap to a full charge: 2.0 to 3.5 m/s at the default (0.205 to 0.625 m), 2.17 to 3.96 m/s arcade (0.24 to 0.8 m), 1.83 to 2.97 m/s realistic (0.17 to 0.45 m). Measured at 30 km/h on the flat: tap 0.28 m (0.48 s of air), full 0.64 m (0.72 s) at the default (was 0.48 and 1.13 m). | The brief: 2.0 to 3.5 m/s at the default. Realistic end from skaters' countermovement jumps, 44 cm (da Silva et al. 2007). https://ojs.ub.uni-konstanz.de/cpa/article/view/556/495 | "ollies: charge with jump held, pop on release, land again; the height follows the realism setting"; "the ollie pops 2.0 to 3.5 m/s along the normal at the default, fully charged in 0.4 s" |
| Lip pop: an ollie let go up to `lipPopWindowS` before a lip (or a roller's crest) that would throw the rider anyway waits for that edge and pops there, `lipPopBonus` harder. The edge is found with the take-off rule's curvature test; that test fires up to its look distance before the edge, so the time counted is to the far end of the look, never more than the window. While it waits (`popHold`) the legs stay loaded and the wind-ups stay wound. | lipPopWindowS 0.15 s, lipPopBonus 1 m/s | The brief | "a lip pop: let go within 0.15 s of the lip, the ollie waits for it and pops 1 m/s harder; earlier, it pops at once" |
| Spins are set at take-off, as flips are: a rotation cannot be started from nothing in the air. The steer held while charging winds up (at 4 /s); the pop throws the wind-up x the throw share (a full charge 1, a tap 0.7), plus `spinSteerShare` of the steer held at the moment of take-off, of the momentum cap `spinRate / spinInertiaRatio` (8 rad/s, 460°/s, open). In the air the steer adds only a small torque, `spinAirAccel x airControl`, never past the cap the way it pushes; a grab pulls the arms in and turns it 1.5 times faster (up to 12 rad/s, 690°/s) and locks it. Let go, the settle uses that same small torque to bring the yaw onto the nearest half turn (forwards or switch) by touchdown, if it can; nothing else slows a spin. A 1080 needs a full wind-up and the whole of a 1.6 s air grabbed. | spinRate 12 (grabbed), open cap 8 rad/s, spinSteerShare 0.35, spinAirAccel 4 rad/s² (as flipAirAccel), windupRate 4 | Jiang et al. 2025, big-air backside 720 to 1800 by 11 athletes: flight times 2.33 to 2.64 s. https://www.mdpi.com/2076-3417/15/12/6618 Dividing each named rotation by its flight time (our arithmetic; the paper does not state a rate) gives about 310 to 680°/s; the brief set about 690°/s as the most. Was: the steer in the air built a spin from nothing at 12 /s to 9.5 rad/s. | "winds up a spin while charging and keeps its momentum in the air"; "in the air the steer only adds a small torque, up to the momentum cap; a spin cannot be started from nothing"; "a 1080 is still doable off a big jump"; "counts spins and lands a 360 clean, a 540 switch, and wipes out on a 270" |
| Landing impact is the speed into the slope at touchdown, using the slope's own normal there (`landImpact`). Matching the slope keeps the speed; a flat landing hurts. | Soft up to 6.95 m/s (default), crash over 12 m/s. Arcade 8.5 / 15, realistic 5.4 / 9. | Equivalent fall height `EFH = impact^2 / 2g` (Petrone et al. 2017, https://arxiv.org/abs/1611.04448): the legs absorb up to about 1.5 m (5.4 m/s, Minetti's figure they cite), and 3 to 10 m is where they place severe injuries (8.5 m/s is 3.7 m). | "landings: matching the slope keeps the speed; a flat landing hurts, and harder at once is a crash" |
| Three classes. Clean: the board within `cleanLandingDeg` of the travel line (forwards or switch; half that still holding a grab) and upright within `uprightCleanDeg`; it keeps all its speed along the slope (bar the impact loss below) and snaps onto the line over 0.1 s (`landSnap`). Sketchy: between clean and a crash; it loses 15 to 30% more, the further into the sketchy band (by yaw or upright, whichever is worse), and sets `wobble` to 0.5 to 1. Crash: impact over `crashImpact`, the board more than `crashYawDeg` across the line, or more than `uprightCrashDeg` off upright. Over the soft limit the landing is also `hard` (a wobble of 0.4 to 1 by hardness). The impact itself costs speed: nothing up to half the soft limit, then up to `landImpactLoss` (25%) at the crash limit, linearly. `wobble` dies away with a 0.6 s time constant. | Default: clean within 15° yaw and 20° upright, crash past 75° yaw, 45° upright or 12 m/s. Arcade 20° / 25°, 85° / 60° / 15 m/s; realistic 10° / 15°, 65° / 30° / 9 m/s. | The brief: clean under 20° off the normal and 15° of yaw keeps 100%; sketchy 20 to 45° loses 15 to 30% and wobbles; a crash past 45°, past 90° of yaw or past 12 m/s. The folded yaw offset is at most 90° (forwards or switch, whichever is nearer), so "past 90°" can never fire: `crashYawDeg` 75 at the default is our reading of it, the board most of the way across the line. | "landings: clean keeps all the speed and snaps straight in 0.1 s, sketchy loses 15 to 30 percent and wobbles, past the limits a crash"; "the speed a landing costs grows with how hard it hits" |
| The legs soak the landing up: the body sinks `absorb` metres and springs back, a damped spring kicked by the impact speed (`absorbVel`), held to the legs' travel. For the renderer and camera only: the physics does not read it. | 3 Hz, damping ratio 0.6; travel -0.1 to 0.45 m. Impact 3 m/s sinks 7 cm, 8 m/s 18 cm, 11 m/s 25 cm; back through zero after 0.2 s (half the damped period, 0.21 s, to the step). | The brief | "the legs soak up a landing: the body sinks by the impact and springs back at 3 Hz, damping 0.6" |
| A rider who leaves a kicker ramp a step before its lip (the take-off reads half a metre ahead) rides the last few centimetres of the still-rising ramp instead of landing on it: for 0.1 s after take-off, feet less than 3 cm into the snow and moving into it slower than 1 m/s are lifted onto it and turned along it. | boardContactAfterS 0.1, hopSkimM 0.03, hopSkimSpeed 1 | Found by the autopilot: those 0.02 s hops landed on the lip and lost the kicker (24 a run over the 55 mountains, 0.11 per km). | flips.test.ts "a ramp still rising under a rider who left it a step early is ridden to the lip, not landed on" |

### Flips, corks and air control

The rider turns about three body axes in the air. `spin` is the yaw, as before. `flip` is the somersault, about the shoulder-to-shoulder axis: on a board, where the rider stands sideways, that is the board's length (a backflip looks like a wheel from the chase camera), and on skis the skis' width. `roll` is the cartwheel, about the chest-to-back axis: on a board the board's width (+ drops the nose, a tamedog; - is a wildcat), on skis their length (a side flip, + to the right). The axes are the body's, so riding switch flips about the same ones. `airTilt` is the drawn rotation in the heading frame, `yaw(heading) * airTilt`, composed per discipline (`setAirTilt`); spinning and flipping together gives corks, rodeos and misties. `pitch` +1 is a front flip, -1 a backflip, on both.

| Rule | Number | Source | Test (`tests/unit/flips.test.ts`) |
| --- | --- | --- | --- |
| The angular momentum is set at take-off. Pitch held while charging an ollie winds a flip up (as a held steer winds up a spin); the pop throws it. A full charge throws all of it, a tap 0.7, riding off a lip while still charging 0.7 + 0.3 x the charge. | Thrown flip momentum up to flipRate / flipInertiaRatio, open: 3.23 rad/s (185°/s) board, 3.38 (194°/s) skis | A rotation cannot be started in the air, only at push-off (conservation of angular momentum; Hamill 1986, below). | "a wind-up on the ground: pitch held while charging winds a flip up, and the pop throws it" |
| The lip carries the rider round with the snow: `lipShare` of the snow's rotation over the last metre (speed x curvature) about the somersault axis. On skis a curling kicker throws a little backflip; on a board, sideways to it, the same curl is a cartwheel, and the legs soak up all but a quarter of that part. | lipShare 0.1 arcade, 0.2 default, 0.3 realistic; lipCartwheelShare 0.25 | Feel: the share a rider carries off the lip is not measured. At realistic the rider relies on the lip more, as real riders do. | "the lip: a ramp curling up throws skis into a back flip, and a board (sideways) mostly into the legs" |
| Pulling in keeps the angular momentum and turns faster, by the inertia it loses: `rate = momentum / I(tight)`, I falling linearly from open to open / ratio. A grab pulls right in (tight 1), a tuck to 0.75, a held pitch the way the flip turns `autoTuck` of the way. The spin follows the arms only (`armsIn`, a grab): a racing tuck folds the hips, not the twist. The flip settle: a thrown flip (at least `flipSettleShare` 0.5 of the momentum cap), let go or pushed on, with no grab or tuck, tucks just enough that it reaches the next whole turn `flipSettleLeadS` 0.12 s before the predicted touchdown, if a full tuck can reach it; pushed on, it tucks fully when even that falls short. A flip already past the turn, or too slow to reach it, stays open. So a full wind-up off a kicker's lip comes round (off a plain ollie at the default the realism pass's lower pop leaves too little air). | Somersault ratio 2.35 board, 2.25 skis; twist 1.5. Fastest flip 7.6 rad/s: a pulled-in backflip in 0.83 s. tightRate 8 /s. | Hamill 1986 (citing Hay 1985): a body's somersault inertia is about 15 kg m² laid out and 6.5 piked, a ratio of 2.3. https://bpb-us-e1.wpmucdn.com/websites.uta.edu/dist/4/5053/files/2021/08/Hamill-1986-Angular-momentum.pdf A full tuck goes further, 4.48 kg m² for an elite diver (arXiv 1801.07828, https://arxiv.org/pdf/1801.07828), but a grab holding the board or skis is nearer the pike. Skis across the somersault axis add inertia that does not fold, so their ratio is a little lower (our estimate). Twist: the arms out roughly double the twist inertia (https://www.fsps.muni.cz/emuni/data/reader/book-2/31.html); the board or skis add a fixed part, so 1.5 (our estimate). The 0.8 to 1.0 s backflip is the design target. | "a tight rotation is faster than an open one by the inertia ratio, with the angular momentum kept"; physics.test.ts "grabs: ... holding it pulls the spin in" |
| In the air the pitch adds a limited torque, up to the momentum cap the way it pushes; the steer builds the spin as before. Both scale with `airControl`. Nothing else slows a flip: open up to slow it. | flipAirAccel 4 rad/s² x airControl 1.5 / 1.0 / 0.5 | Real riders cannot start a rotation in the air; the arcade end lets a keyboard player start one anyway, the realistic end barely. | "the realism setting: arcade starts a flip in the air from nothing, realistic needs the take-off" |
| Landing: the rider is upright when the body's up lies within a tolerance of the arc from straight up to the slope's normal (the legs set the board down from anywhere between). After any whole number of flips that is clean; past the crash tolerance it is a crash. A flip short of the next whole turn is `'under-rotated'`; over-rotated, sideways or across the travel line stays `'misaligned'`. | uprightCleanDeg 40 / 30 / 20; crash 60 / 40 / 20 more (100 / 70 / 40) | Feel, scaled like the spin tolerance. | "a back flip lands clean"; "under-rotated is a crash"; "over-rotated is a crash too, but not an under-rotation"; "measures upright against the arc from gravity to the slope" |
| Touchdown is where the rotated board meets the snow: the pivot (the centre of mass, comHeight above the feet) flies the ballistic path and the board hangs comHeight down the tilted body from it. Upside down, the head (0.8 m above the pivot, 0.45 pulled in) can reach the snow first: a crash. | comHeight 0.85 m | Winter's segment tables put the centre of mass at 0.553 of height standing, about 0.97 m for 1.75 m; a riding crouch lowers it, so 0.85 m stays. | "touches down where the rotated board meets the snow, under the pivot"; the head plant in "under-rotated is a crash" |
| Landing assist: over the last 0.3 s the rider spots the landing and eases the flip and roll onto the nearest whole turn, if it can bring it inside the crash tolerance (within crash + assist degrees). At the default a flip about 300 degrees round and no longer turning lands sketchy (the crash moved from 70 to 45 degrees off upright). The spin gets the same: the yaw it will have at touchdown is eased onto the travel line, forwards or switch, by `spinAssistDeg` at most, within clean + assist degrees. | landAssistDeg 45 / 26.5 / 8; spinAssistDeg 70 / 42.5 / 15 | Feel; the 270-degree sketchy landing is the Director's ask (via the TD) | "the landing assist eases the last few degrees, more at arcade"; movement.test.ts "a flip about 270 degrees round ... lands sketchy at the default", "a half turn let go 40 degrees short is eased round" |
| The land event: `flipDeg` and `rollDeg` rounded to 180, `inversions` (each time the head goes below the board), `offAxis` (a spin and a flip or roll both at 2 rad/s or more at once for 0.15 s, each past a half turn, so a flip and then a spin is not a cork), `spinSignedDeg` (+ frontside for a regular rider at their take-off stance; skis have no frontside, + is a left spin riding forwards), `takeoffStance`. | offAxisRate 2, offAxisS 0.15 | The contract | "a cork 720 lands off-axis with one inversion"; "the land event carries the stance at take-off, and off-axis only when the spin and flip ran together"; "a double back flip: two inversions in about 2 s of air" |

### Trick control (`src/physics/physics.ts`, `TRICK`; tests `tests/unit/trickControl.test.ts`)

Everything above is the **raw momentum model**: the take-off sets the angular momentum, the body and the air
torque change it, and a landing assist eases the last degrees. The director's review found it either overdid a
spin or did nothing (the "before" table below). When the input carries a landing mode (`RiderInput.assist`:
`'auto'`, `'assisted'` or `'manual'`; the game's controls always send one) the air runs the **trick assist**
instead; with no `assist` it is the raw model, unchanged, which the autopilot and `check:mountains` ride. The
take-off and landing physics (the ballistic path, the touchdown, the clean and crash tolerances) are the same
in both: the assist decides only how the rotation is thrown and flown.

| Rule | Number | Why | Test |
| --- | --- | --- | --- |
| **Wind-up.** Steer held while the ollie charges winds the spin linearly; any wind-up at all is a 180, and each sixth of a full one adds a half turn. Pitch winds the flip the same way; past half way it asks for a double. | 0.75 s of full steer for 1080 (0.125 s a tier); 0.5 s of full pitch, a double past 0.25 s | A tier a player can count, with no dead start (the raw model's wind-up chased the steer and unwound when it was let go) | "has no dead zone: any wind-up spins, and a longer one never spins less" |
| **Take-off plan.** The air is predicted by sampling the ballistic path against the snow (`airTimeAhead`). The tier is cut to the most the air allows at the fastest rate (the wind-up is the skilled path: it keeps that ceiling). The rotation is **front-loaded** (`rotationRate`): thrown at the steady rate that turns it and stops (at the air authority) `spotLeadS` before the predicted touchdown, never under `spinMinRate` for a spin; a tier too big for that spins flat out and lands late. A firm steer (0.5) at the lip with no wind-up commits a 180. The lip's own rotation goes into the legs. | fastest spin 12 rad/s (690 deg/s), flip 7.6; spinMinRate 420 deg/s; spotLeadS 0.45 s | Riders Republic spins at about 420 deg/s and finishes 0.35 to 0.8 s before touchdown, then floats (the study) | "every tier the air allows lands exactly, the rest land the largest that fits", "the rotation spins at 420 deg/s or more and finishes at least 0.35 s before touchdown" |
| **In the air** (Auto, Assisted). Each step the touchdown is refined by Newton's method from the last one (`landingIn`, for the upright rider the plan lands), and each rate moves, at the air authority, towards the front-loaded rate for its target. A held direction carries the spin on at the hold pace (`holdSpinRate`) for as long as that still stops `spotLeadMinS` before touchdown, so holding A/D from the lip spins a 360 on 1.2 s of air and a 540 on 1.5 s (thresholds about 1.10, 1.41 and 1.73 s for 360, 540, 720). A fresh press asks for one tier more, anything the rotation can still reach; in Auto a fresh press asks straight away for the largest tier the hold pace allows. A counter drops the target to the nearest tier the rotation can still stop on. | spinAccel 80 rad/s², flipAccel 30 rad/s², x airControl (Auto x1.5); holdSpinRate 10 rad/s; spotLeadMinS 0.35 s; reach margin 0.85 | Hold to spin more, let go to stop: the obvious control | "holding A/D from the take-off spins a 360 on 1.2 s of air and a 540 on 1.5 s", "holding in the air extends ...", "countering early checks the spin down ..." |
| **Spotting.** Once the spin has stopped on its target (`spinDone`), and the flip and roll have stopped and no grab is held, the rider opens up and spots the landing: `spotting` rises 0 to 1 at `spottingRate`. Both are on `RiderState` for the character and the HUD. | spottingRate 8 /s, doneRate 0.5 rad/s | The float between the last rotation and the touchdown is where a landing is read | "the rider state says when the spin is done ..." |
| **No dead input.** A fresh press with no tier left in reach is a shifty: the board twists 30 degrees off the spin (legs against shoulders, no spin of its own, so in `heading` and not in `spin`) and back, held at least 0.25 s, eased out before the magnetism. A held key shows one once the rotation has nearly come round. A flip pressed so is a 15-degree poke. | shiftyDeg 30, pokeDeg 15, tweakMinS 0.25 | A real shifty conserves angular momentum | "a press with no tier left in reach still shows: a shifty, gone by the landing", "no input path gives 0 degrees for a real tap" |
| **Landing magnetism.** Over the last 0.4 s the spin, flip and roll ease onto the nearest landable angle where they will be at touchdown (the board on the travel line, forwards or switch; whole turns), by a share of the mode's limit each step, and only when within that limit of it; the plan is re-aimed at the same angle, so the two never fight. In that window the plan brakes at full authority but starts, speeds up or turns back a rotation only at a slow trim, so a late miss is mostly the magnetism's. An error under 3 degrees is left to the plan. | Auto 90, Assisted 45, Manual 0 degrees; magnetS 0.4; windowTrimAccel 9 rad/s² (Auto x1.5) | Riders Republic's Auto turns about 90 degrees of error over about 0.4 s without a crash; honest grading past the limit | "auto rescues 85 degrees of error without a crash; assisted eases up to 45 and no further", "a big miss is not saved", "manual: no magnetism" |
| **Auto's backstop.** Under Auto a flip or roll up to 90 degrees short of a whole turn at touchdown lands sketchy instead of crashing (head-down and upright crash checks give way), and the board's angle off the travel line counts at most the crash limit. | autoSaveDeg 90 | Auto manages the landing | "auto rescues 85 degrees ..." |
| **Assisted is the rider's.** A counter too late to take a tier off checks the rotation for real (the plan does not fight it while held), so a late check lands short: sketchy or a crash. Auto steps any target the air can no longer reach down to one it can, and turns that check into a counter-shifty. | | Auto manages the landing; Assisted corrects small errors | "a late check ... lands short and sketchy in assisted, not in auto" |
| **Grabs under an assist.** Auto and Assisted let go of a held grab `grabReleaseS` before touchdown, so a grab held to the snow no longer halves the clean tolerance; Manual holds on and keeps that penalty. | grabReleaseS 0.4 | A held grab at touchdown was a hidden fail for a fresh player | "a grab held to touchdown: the assists let go ..." |
| **Manual.** No plan, no magnetism. The wind-up throws its tiers for 1.2 s of air (longer or shorter air is the rider's to make up), and the steer and pitch torque the rates directly. Scores x1.2 (docs/GAMEPLAY.md). | manualAirS 1.2, manualAccel 9 rad/s² | | "manual is landable by a rider who steers the spin home" |
| **Input buffer.** An ollie let go up to 0.12 s after riding off a lip while charging still pops, along the lip's normal at the charge it had (no lip bonus). A grab under an assist shows at once and holds at least 0.2 s, so a tap is a grab. | popBufferS 0.12, grabMinHoldS 0.2 | Riders Republic-style forgiveness for a 60 Hz key read | "an ollie let go just after riding off the lip still pops", "a tapped grab shows at once" |
| **Style on the land event** (assisted only): `smooth = 1 / (1 + correction / max(2, turned))`, the radians the rider corrected (a cut target, a held check, what the magnetism eased; under Manual the rad/s of rate changed) against the radians turned; `timing`, the pop's timing: 1 on the lip, 0.75 caught by the buffer, 0.5 rolled off. | | The scorer's style factor | "the landing reports the assist with smoothness and timing" |
| **Never a snap.** Every rotation change is bounded per step (the fastest rate plus the magnetism's share); the landing eases the board onto the travel line over `landSnapS` and the character eases the drawn tilt. | at most 12 rad/s x 1/120 s + 90/48 degrees a step | The director's rule for every mode | "every mode eases: no step turns the board more than the fastest rate allows" |

Measured (synthetic kickers in `tests/unit/trickRig.ts`: a 20-degree lip, landing at 14 or 20 degrees; 0.94,
1.37 and 1.97 s of air; default realism; deterministic, one run each). Each cell: the spin landed, the board's
offset from the travel line at touchdown, clean (c) or sketchy (s).

Before: the raw model (as `integrate` rides it), the steer held for the tier's time up to the pop:

| Air | 0.125 s | 0.25 s | 0.375 s | 0.5 s | 0.625 s | 0.75 s | tap | held from charge to landing |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| small 0.94 s | 360 13.0° c | 360 26.9° s | 360 40.2° s | 360 38.9° s | 360 47.0° s | 360 35.1° s | 0 11.8° c | 360 15.7° s |
| medium 1.37 s | 360 2.1° c | 540 6.5° c | 540 8.7° c | 540 12.4° c | 540 16.0° s | 540 15.3° s | 0 0.3° c | 540 16.8° s |
| big 1.97 s | 540 1.5° c | 900 0.1° c | 900 0.6° c | 900 2.4° c | 900 3.2° c | 900 4.4° c | 0 0.0° c | 900 5.7° c |

After: Assisted (Auto lands the same tiers), the steer held until the wind-up reached the tier:

| Air | 180 | 360 | 540 | 720 | 900 | 1080 | tap | held from charge to landing |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| small 0.94 s | 180 1.0° c | 360 1.9° c | 540 2.7° c | 540 1.4° c | 540 1.6° c | 540 0.7° c | 180 1.1° c | 540 2.4° c |
| medium 1.37 s | 180 0.7° c | 360 1.9° c | 540 3.1° c | 720 4.0° c | 900 5.4° c | 900 1.5° c | 180 0.7° c | 900 7.8° c |
| big 1.97 s | 180 0.2° c | 360 0.5° c | 540 1.0° c | 720 1.7° c | 900 1.3° c | 1080 1.7° c | 180 0.2° c | 1080 5.7° c |

(That "after" table is the first trick-assist build; the front-loaded air below changed how the rotation is
flown, not which tier lands.) Every tier the air allows lands exactly (the test's limit is 15 degrees; the worst is 7.8), a tier past the
air lands the largest that fits, and nothing crashes. Flips: front and back singles land clean on all three; a
double lands on the big kicker (4π at 7.6 rad/s needs 1.65 s) and is a single on the others; a cork (a 360
or 720 with a backflip) lands both. Manual, with no steering in the air, lands most of them sketchy (a 1.2 s
throw on 0.94 or 1.97 s of air): the test's closed-loop rider lands it clean on all three.

### Front-loaded air (fun/tricks, against `integrate` 4423e62; same harness, default realism; deterministic, one run each)

The Riders Republic study measured what made our air feel wrong: a held A/D gave a 180 on any air, a tap in the
air could give nothing, the spin crawled at 120 to 190 deg/s and stopped 0.01 s before touchdown. Measured on
the `ROLL_OFF` kickers in `tests/unit/trickRig.ts` (ridden off with no pop: 1.21 and 1.50 s of air) and the
big kicker with a wound 360 (1.91 s):

| Case | Before | After |
| --- | --- | --- |
| Assisted, hold D from the lip, 1.21 s / 1.50 s | 180 / 180 | 360 / 540, clean |
| Assisted, hold D + J, 1.21 s | Backside 180 Indy | Backside 360 Indy, clean |
| Auto, tap D + hold J, 1.21 s / 1.50 s | 180 Indy / 180 Indy | 360 Indy / 540 Indy, clean |
| Assisted, tap D at 0.5 s of air, 1.21 s | 0 | 180, clean |
| Spin rate, hold D 1.21 s: peak / mean | 175 / 156 deg/s | 582 / 466 deg/s |
| Spin rate, wound 360 on 1.91 s: peak / mean | 191 / 189 deg/s | 420 / 390 deg/s |
| Spin stopped before touchdown (every case above) | 0.01 s | 0.41 to 0.99 s |
| Plan aimed short after take-off, Auto spin: 15 / 30 / 45 / 60 / 75 / 85 / 90 degrees | c c s s s crash crash | all clean |
| The same, Auto backflip | c c s crash crash crash crash | all clean |
| The same, Assisted spin | c s s s s crash crash | c c c s crash crash crash |
| Board knocked 0.4 s out, Assisted spin: 15 to 90 degrees | clean to 60, sketchy 75 and 90 | clean to 85, sketchy 90 |
| Flip knocked 0.4 s out, Assisted: 30 / 60 / 75 / 90 degrees short | c c s s | c c c s |
| Board or flip knocked 0.4 s out, Auto: 15 to 90 degrees | all clean | all clean |
| Grab held to touchdown, Assisted and Auto 1.50 s | held 1.50 s, to the snow | held 1.11 s, let go before the last 0.39 s, clean |
| Manual, hold D + J to touchdown, 1.50 s | sketchy 540 Indy, 33.5 degrees off | the same (Manual is unchanged) |

Every rescue row is at least as wide as before; Auto takes the study's 90 degrees, Assisted half of it plus
the window trim.

## The realism setting

One exported number, `DEFAULT_REALISM = 0.5`, turned into a precomputed `Tuning` by `tuningFor(r)`: 0 is arcade, 1 is realistic, anything else is clamped. `GameSim.realism` sets it; `stepRider` takes the `Tuning` as its last argument. Everything it moves:

| | Arcade (0) | Default (0.5) | Realistic (1) |
| --- | --- | --- | --- |
| Ollie, tap / full | 0.24 / 0.8 m (2.17 / 3.96 m/s) | 0.205 / 0.625 m (2.0 / 3.5 m/s) | 0.17 / 0.45 m (1.83 / 2.97 m/s) |
| Soft landing up to / crash over | 8.5 / 15 m/s | 6.95 / 12 m/s | 5.4 / 9 m/s |
| Board within this of the travel line lands clean / crash past | 20° / 85° | 15° / 75° | 10° / 65° |
| Grip and brake | x 1.15 | x 1.0 | x 0.85 |
| Edge response | x 1.15 | x 1.0 | x 0.85 |
| Speed governor | 110 km/h, firm | from 110 km/h, gentle (tops out 112 to 117) | none |
| Air control (flip torque, spin build) | x 1.5 | x 1.0 | x 0.5 |
| Upright within this lands clean / crash past | 25° / 60° | 20° / 45° | 15° / 30° |
| Landing assist (flip and roll), at most | 45° | 26.5° | 8° |
| Spin landing assist, at most | 70° | 42.5° | 15° |
| Pumping, times the legs' work | x 2 | x 1.5 | x 1 |
| A held pitch pulls in (autoTuck) | 0.7 | 0.35 | 0 |
| Share of the lip's rotation carried | 0.1 | 0.2 | 0.3 |

Measured (harness, below): top tuck speed on 30° over 60 s is 111, 114 and 182 km/h (was 111, 131 and 149). Coming down at 90 km/h and 35° onto the flat is a hard landing at arcade and a crash from 0.25 up. Test: "the realism setting runs from arcade to realistic, clamped, and the game default sits between".

## The autopilot

The autopilot rides the race for the `?autopilot=1` demo, `npm run check:mountains` and the physics tools. It sees only what a player sees (the course, the kickers, the ground) and presses the same inputs. At the v2 speeds it needed real speed control:

- **Race pace.** Over 26 m/s (94 km/h, full 3D speed) it checks its speed: a short hockey stop (0.3 s of every 0.55 s, 0.45 s when far over) towards the side the line is on, judged from the travel line, not the board, then carves again.
- **Natural airs.** It predicts the first air the ground ahead would throw it into (the physics' own take-off rule, then the flight) and checks its speed while that air would land harder than 0.85 of the soft limit.
- **Kickers.** For each kicker it picks a lip speed from the predicted flights off it (`kickerTargetSpeed`): the fastest that lands within 0.85 of the soft limit, enough for 1.1 s of air, no faster than the race pace unless the air needs it, never past 0.8 of the crash limit. It brakes as late as it can (`coastSpeed` integrates gravity, friction and drag to the last brake point 25 m before the ramp), lines up from 45 m plus 1.2 s of travel out on a carved arc, and tucks if the lip speed would fall short.
- **Never at a crawl.** It does not brake for an air ahead below 9 m/s, so a long steep approach cannot stall it.
- **Unplanned air.** It turns the board onto the travel line for the landing, and holds the flip at zero with the pitch.
- **Flips.** As it comes within 0.4 s of travel of a kicker's lip it picks a flip the predicted air allows (`flipTrickFor`, the air from `kickerAirWithDrag`: the drag-free flight overestimated big airs by about 0.35 s, so doubles came round short): a double backflip from 1.9 s, a backflip or front flip from 1.0 s, a cork 720 (skis: misty 720, cork 720) from 1.45 s (was 1.3: the take-off's spin cap carries 720° in about 1.45 s with a quarter second grabbed), nothing under that. It holds the ollie from there with the pitch sized to the flip, so the lip throws the wind-up. In the air `flipControl` compares the flip still to come pulled in against open, grabs when pulling in lands nearer the aim, trims with the pitch, and bails to the nearer whole turn if the air is short. A cork winds its spin up fully on the approach (the take-off throws it), pushes it on in the air while even the grabbed coast falls short, checks it only when the open coast alone would carry it past (the grab is the flip's to give, so it never counts on one), and cuts to a 360 (or none) if the real air is shorter than the plan. A plain spin winds up `spinWindupFor` the planned air (from 0.35 s of travel before the lip) and the steer trims it in the air. A flip that needs no grab still holds its grab for 0.2 s early in the air (while 0.9 s or more is left), so every kicker flip is a grabbed trick.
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
| Tricks off a plain ollie: a spin wound up on the pop (any wind-up, a steer held on into the air or not) and let go lands forwards or switch (the settle above); the steer in the air alone turns it well under a 360. A back flip wound up on the approach comes round off a lip (1.15 s of air), let go or held, arcade to the default. The realism pass's ollie (2.0 to 3.5 m/s) is too short for a back flip on its own at the default: the flip settle only tucks a flip it can bring round, so off a plain ollie it comes down short. | | The Director: "can't do any tricks"; the brief | "a spin wound up on the pop and let go comes round"; "steering in the air alone cannot start a big spin"; "a back flip wound up on the approach comes round off a lip" |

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

### Before and after the realism pass (`integrate` against this, same harness, default realism, one run each; deterministic)

| Measure | Before | After |
| --- | --- | --- |
| Top tuck speed on 10° / 20° / 30° / 40°, board (150 s) | 74 / 118 / 131 / 134 km/h | 90 / 112 / 114 / 116 km/h |
| Top speed, default, 40 s, 20° to 45°, upright or tucked (`top.ts` probe) | | 107 to 117 km/h (29.8 to 32.6 m/s) |
| Top tuck on 30° over 60 s, arcade / default / realistic | 111 / 131 / 149 km/h | 111 / 114 / 182 km/h |
| Full ollie on the flat at 30 km/h, tap / full charge | 0.48 / 1.13 m | 0.28 / 0.64 m |
| Pop speed, tap / full, default | 2.71 / 4.70 m/s | 2.0 / 3.5 m/s |
| Edge to edge at 40 km/h on 15°, to flat / to 90% of the other edge, board | 0.17 / 0.42 s | 0.28 / 0.52 s |
| Tightest radius on the flat at 20 km/h, full steer, board / skis | 1.6 / 2.8 m | 2.1 / 3.8 m |
| Most spin a take-off throws / in the air from nothing in 0.5 s | 5.2 rad/s (0.55 x 9.5) / 9.5 rad/s | 8 rad/s open, 12 grabbed / 2 rad/s |
| Landing 72 km/h at 40° onto 20°, speed kept | 0.91 | 0.85 |
| Rough ground, straight, board: mean speed, take-offs, airs under 0.25 s per km | 89 km/h, 9.8, 1.1 | 69 km/h, 8.3, 0.0 (one impact crash at 104 km/h; see Known limits) |
| Autopilot, `check:mountains` | 55 of 55 (the movement pass's figure; not rerun here) | 55 of 55 (53 before the corks moved to 1.45 s of air) |

## Known limits

- The drawn terrain is triangles. Riding straight over the rough test ground (2 m bumps on a 13 m grid), vertical acceleration is still about 4 g RMS. I think most of it comes from the facet creases rather than the bumps (not measured apart). The physics deliberately sits on the drawn triangles so the board never floats or sinks, so a smoother mesh, which is the terrain's job, is the fix.
- Keyboard steer ramps from 0.2 to full over 0.25 s (`STEER` in `src/camera/devices.ts`, was 0.55 over 0.12 s), so a 0.08 s tap peaks under 40% of the full edge and a held key reaches it within 0.4 s. A held key still builds to full edge: 1.5 to 1.7 g in the e2e ride, 2.1 g on the flat in the harness.
- Bombing straight down the rough test ground in a tuck (2 m bumps on a 13 m grid, 20°) now crashes once in 40 s: the lower tuck drag carries the rider to about 104 km/h, a bump throws them into the snow faster than 12 m/s, and the restart takes the mean from 89 to 69 km/h. That is the brief's drag and crash limit doing what they say, on ground no run is built from; the autopilot (which checks its speed) passes every mountain.
- At the realistic end there is no governor and the tuck drag is 0.25 m², so a tuck on 30° runs on past 180 km/h in a minute. Fast, but under the speed records.
- A hockey stop from 95 km/h on the steep top of Mount Hood (about 45°) takes 8.3 s in the e2e ride (was 6.2 s from 91 km/h before the lower drag). That is honest at 0.9 g against 0.71 g of slope, but it may feel long.
- The grip and brake numbers are tuned, anchored on physics, not measured: no published hockey-stop deceleration or edge-change timing was found.
- Snow other than packed is a design ratio around the measured friction; the terrain does not paint surfaces yet.
- At the realistic end the autopilot misses more gates on skis (985 of 995) and crashes twice; check:mountains runs the default only.
- A back flip started from the air alone (S held in the air, no wind-up on the snow) still crashes near 180 degrees for holds of 0.4 to 0.9 s at the default: the in-air torque cannot build a whole flip in about 1 s of air. The way in is S held while charging Space.
- Pumping on rough ground adds micro-airs: 1.1 per km straight (0 with pumping off). Not chased yet.
- The autopilot does not ride switch, so it never lands a half turn on purpose.
- The flip and roll are integrated as two separate angles composed into `airTilt`, not as a rigid body's angular velocity: a cork is the flip and the spin added, without the gyroscopic coupling a real body has. It reads right and lands predictably; it is not the full Euler equations.
- At touchdown the drawn tilt snaps to upright (up to the clean tolerance, 20° at the default) as the landing assist and the clean check let it. The character could blend that out. (Agent 05's `DrawnTilt` now eases it; the trick assist's magnetism eases the physics side.)
- Trick control: the air authority (80 rad/s² for the spin, 30 for the flip) and the hold pace (10 rad/s) are tuned to the Riders Republic study's numbers, not measured from riders. A wind-up past what the air can front-load (a 540 on the small kicker) spins flat out and stops late, so it spots less. A held key mid-spin shows no shifty until the rotation has nearly come round.
- The kickers give 1.1 to 1.5 s of air, so the autopilot's doubles (1.9 s) only happen on the few with the most air (7 of 330). The 2 s double is proved in the unit test and the flips table, on a synthetic launch.
- The grab is the only pull-in that speeds a spin; a player's tuck speeds a flip but not a spin. That is a choice (see the inertia row), made after a tucked rider over rough ground spun out of line.
