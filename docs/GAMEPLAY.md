# Gameplay

How a run works, every rule and number behind it, and where the ideas came from.
The numbers live in code; this page names the file for each so it can be checked.

## The loop

1. **Menu.** Pick Snowboard or Ski, pick Race or Free ride, then one click (or a
   number key 1 to 5) on a mountain from the picker (about fifty curated mountains by region, with a search box; see [MOUNTAINS.md](MOUNTAINS.md)). "Explore the globe" hands off to the globe
   view; "Drop a pin" rides any latitude and longitude.
2. **Load.** Elevation tiles stream in and the terrain builds (usually a few
   seconds). The course is laid down the fall line from the start spot.
3. **Ride.** The clock starts on the first physics step. Ride through the gates,
   land tricks to build a combo, cross the finish.
4. **Results.** About 1.4 s after the finish the rider coasts to a stop on a brake
   and the results open: time with penalties, score, personal bests, stats and
   the three goals for that mountain. Enter rides again from the top;
   Esc goes back to the mountains.

R restarts at any time. Esc or P pauses (Resume, Restart run, Settings,
World map, Quit to mountains). World map reopens the globe low over the current
mountain; Back on the globe returns to the paused run. Switching tabs pauses too.

Free ride keeps the old open-mountain mode: no gates, no clock, no bests, a
running free-ride timer, altitude and drop on the HUD.

## The course (`src/gameplay/course.ts`, `COURSE`)

The start spot already traces the fall line downhill in 10 m steps
(`src/geospatial/startPoint.ts`). The course is the first part of that line:

| Rule | Value |
|---|---|
| Course length | until the line has dropped 2000 m, or the whole line if it drops less |
| Shortest course | 250 m long and 60 m of drop; anything flatter has no race and says "Too flat" |
| First gate | 110 m down the line, centred on it |
| Gate spacing | every 210 m |
| Gate stagger | later gates alternate 12 m left and right of the line |
| Gate opening | 16 m (8 m each side of the centre) |
| Trees | the forest is cleared 22 m either side of the line (feathered beyond, see docs/RENDERING.md), on tiles already streamed and on every tile streamed later; a gate whose opening still holds a tree slides 3, 6, 9 or 12 m (towards the line first) until it is clear |
| Markers | speed-event gates (two poles and a fabric panel each side, orange and blue alternating) and an inflatable finish arch over a red dye line stand on the streamed terrain (the same triangles the rider rides) and are lit by the baked sun where they stand; the corridor is groomed corduroy (docs/RENDERING.md) |
| Finish | the end of the line, at least 120 m past the last gate, 52 m wide |

Measured on the presets: Whistler's whole line is the course (4,620 m long,
1,470 m of drop, 21 gates); Mount Hood's comes to 19 gates. The three higher
peaks drop more than 2,000 m, so their courses stop at the 2,000 m mark. Par on
Whistler works out to 4:00 (4,620 m at 19.5 m/s, rounded up to 5 s).

## Kickers (`src/environment/kickers.ts`, `KICKER`)

Every race course has two to four snow kickers on the line the autopilot rides, each between two gates. A
kicker is part of the ground: the physics height and normal are the terrain's plus a formula
(`KickerSet.deltaAt`, `tiltNormal`), so the rider really leaves the snow at the lip and lands on the tail.
The terrain grid is 13 to 19 m per pixel, too coarse for a 9 m ramp, which is why the jump is a formula on
top of it and not an edit of the grid. `src/environment/kickerMesh.ts` draws the same formula as a snow mesh a few
centimetres above the terrain; it meets the terrain along its edges, where the bump is zero.

| Part | Value |
|---|---|
| Ramp | 9 m long, a cubic that curls up towards the lip (the ramp's pitch at the lip is within 4 degrees of the approach slope, or steeper) |
| Lip height | 0.9 to 1.2 m by kicker number, scaled down on steeper ground (down to 0.85x) |
| Backside | a step down of 45% of the lip height right behind the lip (so any rider carrying the ramp's direction leaves the snow in the very step that crosses it), then the bump eases to the ground over a 38 m tail |
| Width | 10 m (5 m either side), flat across the middle 6 m |
| Count | one per 1,100 m of course, at least 2 and at most 4, at least 300 m apart, first lip 280 m down the line |

Placement is deterministic (no randomness): it tries a lip every 10 m along the ridden line and keeps the
spots that pass every check, taking the best one in each stretch of the course. The checks, loosened in
three tiers only if a mountain has no spot that passes the strict ones (the check prints each mountain's
worst tier used):

- the natural slope over the 30 m before the ramp is 12 to 28 degrees (9 to 32, then 7 to 34);
- the landing window, 10 to 38 m past the lip (28 m long, with the kicker in place), is steeper than the
  approach by at least 1.5 degrees (0.5, then -1), no steeper than 38 degrees (40, 42), and falls on every
  4 m piece (at least 5, 3, 1 degrees), so there is no bench or counter-slope to land on;
- the approach is within 1.2 m of a straight line (2.0, 3.0), and the ground is within 14 degrees of level
  across the kicker (18, 22);
- every point of the footprint, from the ramp's start to the end of the tail, is within 19 m of the course
  line (the forest is cleared 22 m either side) and clear of every tree the course's tree index reports;
- no gate stands within 30 m before the ramp or 15 m after the tail.

Riding it: a rider carrying about 11 m/s or more leaves at the lip with 1.4 to 3 s of air at race speeds
(20 to 25 m/s) and lands 25 to 55 m past it. A slower rider rolls over it. Any trick scores through the
combo exactly as anywhere else.

**Kicker bonus (`src/gameplay/run.ts`, `RULES`).** A clean landing after a take-off from a kicker that stayed in
the air at least 0.6 s takes 0.5 s off the final time (at most 2 s on a course of four). A sketchy landing
or a wipeout earns nothing, and free ride has no bonus. A banner shows "Clean kicker landing -0.5 s", and
the results line says how many landings were taken off, next to any missed-gate penalty. Final time =
clock + 5 s x missed gates - 0.5 s x clean kicker landings.

**Autopilot.** With the course's kickers it lines up on a ramp's axis from 45 m out (no braking, a tuck if it is
under 17 m/s), takes it straight and does the air its kicker calls for, picked from the kicker's number and
place so the same mountain always gets the same ones: an indy, a method, a melon, or a 360 with one of
those grabs (it never does a half turn, which would land it backwards). `npm run check:mountains` prints
the kicker count, the airs taken, the tricks scored and the longest air for both disciplines, and fails a
mountain if the autopilot does not take every kicker and land a trick off each.

## Race rules (`src/gameplay/run.ts`, `RULES`)

A gate is a line across the slope. Each physics step checks whether the rider's
path crossed the next gate line from uphill to downhill.

- **Pass:** the crossing point is inside the opening (within 8 m of the gate centre).
- **Miss:** the crossing is outside the flags, or the rider crosses a later gate
  first (every skipped gate counts as missed). Crossings more than 120 m from a
  gate centre (150 m for the finish) are ignored, so a far-off line does not count.
- **Penalty:** 5 s per missed gate, added to the clock at the finish.
- **Finish:** crossing the finish line anywhere within 150 m of its centre ends
  the run; gates not yet taken count as missed.
- **Off course:** more than 90 m from the course line shows "Off course. Head for
  the flags, or restart." The next-gate arrow keeps pointing at the gate. There
  is no forced reset.

Final time = clock + 5 s x missed gates - the kicker bonus (below). Results show the parts.

## Trick names (`src/gameplay/tricks.ts`, `nameTrick`)

Every landing worth a callout gets its real name, built from the physics land event
(`spinDeg`, `spinSignedDeg`, `flipDeg`, `rollDeg`, `inversions`, the grab) and two things the
event does not carry: the discipline and the stance at take-off (`RiderState.takeoffStance`).
The play session hands the scorer both (`TrickScorer.rider`); without it, a ski grab means skis
and the take-off counts as the natural stance. Any trick field missing from an older event reads
as 0, so an old 360 is still called "360".

| What happened in the air | Family | Snowboard | Skis |
|---|---|---|---|
| no spin, no flip | air | the grab ("Indy"), or "Straight Air" | the grab ("Safety"), or "Straight Air" |
| spin, no flip | spin | Frontside / Backside 180 to 1440 | 180 to 1440 (no direction) |
| flip about the board's width, under 180 of spin | flip | Backflip, Frontflip, Double, Triple | the same |
| flip about the board's length (the roll is bigger than the flip) | roll | Wildcat (heel edge first), Tamedog (toe edge first) | Lincoln Loop |
| back flip (or heel roll) with 180 or 360 of spin | rodeo | Frontside / Backside Rodeo 540, 720 | Rodeo 540, 720 |
| back flip (or heel roll) with 540 or more of spin | cork | Backside Cork 540 to Triple Cork 1440 | Cork 540 to Triple Cork 1440 |
| front flip (or toe roll) with a spin | misty | Frontside / Backside Misty 540, 720 | Misty 540, 720 |

- **Multiples.** Two inversions make it a Double ("Double Cork 1080", "Double Backflip"), three a
  Triple, four a Quad. The inversion count is the event's, or the whole turns of the flip if more.
- **Numbers.** Spins and corks count the spin: a Double Cork 1080 is three turns with two
  inversions. Rodeos and mistys count the flip too: a back flip with a 180 is a Rodeo 540, with a
  360 a Rodeo 720, and two flips with a 360 a Double Rodeo 1080.
- **Stance (snowboard).** From the natural stance the spin direction leads: "Frontside",
  "Backside". From switch a frontside spin is a "Cab" (a switch frontside 180 is a "Half Cab"), a
  backside spin is "Switch Backside", and straight flips and airs take "Switch".
- **Stance (skis).** Freeski names the four spin directions leftside and rightside, switch or
  not. The physics reports frontside and backside for the rider's stance, which skis do not have,
  so ski names carry "Switch" only and leave the direction out.
- **Grab.** Last: "Cab Double Cork 1080 Melon", "Switch Triple Cork 1440 Safety".

A crash with half a flip or more in it (not a tree) is called "Under-rotated" in the bad tone
("the backflip came round short"), from the crash event's `flipDeg`; any other crash is a
"Wipeout".

## Trick points (`src/gameplay/tricks.ts`, `SCORING`)

points = (rotation + grab + air) x difficulty x landing x style x variety x mode

Rotation is the spin and inversion points. Style, variety and mode are in "Style scoring" below; each is 1
for an event that carries no style (the raw momentum model the autopilot rides, older tapes), so the
examples here are unchanged.

| Part | Points |
|---|---|
| Spin | 180 = 100, 360 = 250, 540 = 450, 720 = 700, 1080 = 1,350, 1440 = 2,200 (25 x n x (n + 3) for n half turns) |
| Inversions | 800 x n(n + 1)/2: one 800, two 2,400, three 4,800 |
| Air | 60 a second, from 0.35 s |
| Grab | 100 for a 0.2 s hold, and 150 more for every 0.4 s held: 250 at 0.4 s, 400 at 0.8 s, 550 at 1.2 s |
| Difficulty | x1.25 for a spin and a flip together (cork, rodeo, misty), x1.2 from switch |
| Landing | perfect x1.75, clean x1.5, clean but hard x1.2, sketchy x1, sketchy and hard x0.8 |

**Landing grade** (`landingGrade`): the physics says whether a landing is clean. A clean landing within 8
degrees of the travel line and no harder than 10.2 m/s into the slope (`SCORING.perfectMaxImpact`; the
physics' `hard` flag starts at 6.95 m/s, which an ordinary big-kicker landing passes) is **perfect**; any
other clean one is **clean**; the rest are **sketchy**. An event with no impact reading falls back to `hard`. The callout says which ("Perfect landing" in gold, "Sketchy" in red).
A wipeout after a spin says what was being tried ("board not lined up · going for a 360").

The examples below are clean (not perfect) landings, the trick's own points (its first landing in a run
pays +300 on top, "New trick" below). So a backflip (1,308 with 1.2 s of air, clean) pays more than a flat 720 (1,158), a double
backflip (3,708) more than a flat 1440 (3,408), and a Backside Double Cork 1260 (7,916) more than
three times a flat 1080 (2,133). The full table of example events, names and points is the test
data in `tests/unit/trickCases.ts`, checked by `tests/unit/tricks.test.ts`.

## Style scoring (`src/gameplay/tricks.ts`, `SCORING`, `TrickScorer`)

Every air trick's score comes apart into parts the callout shows:

| Part | What it pays | Numbers |
|---|---|---|
| Rotation | spin and inversions (the table above) | |
| Grab quality | the hold's length: every 0.4 s held pays | 100 at 0.2 s, +150 each 0.4 s (`grabTick`, `grabTickS`) |
| Air | time in the air | 60 a second |
| Landing | the grade (above) | x0.8 to x1.75 |
| Style | a rotation never corrected in the air (`smooth`), the pop's timing (`timing`: 1 on the lip, 0.75 caught by the late-pop buffer, 0.5 rolled off with no pop), a grab held through half the air | 0.85 + 0.2 x smooth + 0.1 x timing (+ 0.1 tweak): x0.85 to x1.25 |
| Variety | the same trick (spin, flips, stance and direction; the grab aside) again in the last 8 tricks pays 0.7 per repeat, down to 0.15 | 1st x1, 2nd x0.7, 3rd x0.49, ... 6th repeat on x0.15 |
| New trick | a name (grab included) not landed yet this run pays +300 after every factor, and the line says NEW; a Straight Air never does | +300 (`newTrickBonus`) |
| Mode | Manual has no correction, so it pays more | Manual x1.2, Auto and Assisted x1 |
| Switch | taking off switch (difficulty, above) | x1.2 |

`smooth` and `timing` come on the land event under a trick assist (docs/PHYSICS.md, "Trick control"):
`smooth = 1 / (1 + correction / max(2, rotation))`, where correction is the rad/s of rate changed in the
air and rotation the radians turned.

The callout headline is one compact line, so it never covers the landing:

```
PERFECT · BS 720 INDY +4,850 · STYLE ×2.4 · NEW
```

the grade, the short name (Frontside, Backside and Switch as FS, BS and SW), the points and every factor
together (points = base x that, plus the new-trick bonus), and NEW for a trick's first landing this run.
Under it, small, the breakdown: `spin 700 · grab 250 · air 80 · landing ×1.8 · style ×1.1 · repeat ×0.7 ·
new +300 · 1.4 s`. The full name rides on `Callout.trick`; the run keeps it as the best
trick.

**The perfect chain.** The scorer counts perfect landings in a row, 1 to 5 (held at 5); a clean or sketchy
landing or a wipeout starts it again. A perfect landing also pays a bonus of `SCORING.perfectBonus` (500) x its
place in the chain (+500, +1,000 ... +2,500 for a fresh trick), after every factor but variety (a repeated trick's
bonus is cut by the same repeat factor, so landing the same spin perfectly over and over still earns less than
landing fresh tricks) and on top of the new-trick bonus; it is in
`Callout.points` (so the combo multiplies it) and in `Callout.perfectBonus`, which the HUD shows as
"PERFECT LANDING x2 +1,000". The popup line keeps the trick's own points; the breakdown adds `perfect +1,000`.
For the HUD and the game feel, each air trick's `Callout` carries
`grade`, `perfectChain` (1 to 5, or 0 when this landing was not perfect), `isNew` and, when perfect, `perfectBonus`, and the scorer writes
the same three onto the land event itself (`grade`, `perfectChain`, `isNew` on the `land` `RiderEvent`) as
`GameSim.step` hands it on, so anything reading the step's events sees them. A landing that is no trick (a
hop with nothing in it) carries none.

Spamming does not pay: sixteen Backside 720s in a row earn less than six landed fresh, and two tricks in turn
decay too (`tests/unit/styleScoring.test.ts` checks both against a varied line of smaller spins). Ground
tricks (presses, butters) score as before.

## The combo (`src/gameplay/run.ts`)

The trick scorer awards base points for each landed trick.
The race multiplies them by a combo:

| Chain | Multiplier |
|---|---|
| 1st trick | x1 |
| 2nd | x1.5 |
| 3rd | x2 |
| 4th | x2.5 |
| ... | +0.5 each, capped at x4 |

- The chain stays alive for 14 s (`RULES.comboWindowS`) after the last trick, clean landing or clean gate
  (a clean landing that scored nothing, or a gate passed inside the flags, refreshes the window but does
  not add to the chain; `RaceRun.landed(air, spin, clean)`). A long pause breaks it.
- A wipeout ends the chain at once ("Wipeout. Combo ended at N tricks, P kept").
- Running out of window ends it with "Combo over: N tricks, P points".
- Score is never lost; only the multiplier resets. The chain keeps its own total (`chainPoints`, shown in
  the score chip as "Combo 3 · x2 · 4,210"; after one trick it reads "Land another for x1.5").
- Air tricks and ground tricks chain together.

## Ground tricks (`src/gameplay/groundTricks.ts`)

Physics (04) reports a press or a butter when it ends, with a `groundTrick` event, and the scorer pays it
like any other trick (it feeds the combo). A press is weight on the nose or the tail; a butter is a press
with the board pivoted past 30 degrees.

| Trick | Name | Points |
|---|---|---|
| Press | Nose Press, Tail Press | 60 + 90 a second held (held longer than 6 s pays the same) |
| Butter | Nose Butter, Tail Butter, with the pivot rounded to 90 once it is 180 or more ("Tail Butter 270") | the press points + 180 per 180 degrees of pivot |
| Not clean | | x0.5 |
| Ended by a crash | | nothing |

A `slash` event (a skid turn or hockey stop biting in at speed) scores nothing: any carve can spam it and it
only scrubs speed. The pop and pump fields (`pumped`, `popEnd`, `charge`) are not scored; 04 owns them.

## The live air readout (`src/gameplay/airReadout.ts`)

While the rider is in the air for at least 0.35 s, a card beside the rider shows the trick as it would be
called if landed now (`nameTrick` on the rotation so far, rounded to half turns), the spin and flip in
degrees, the grab and how long it has been held, and a small coaching hint: "Land it" (green) once the spin is within 32 degrees of a half turn and the flip within 40 of a whole turn and the
rotation has nearly stopped; under Auto and Assisted "for 720 + backflip" (the tier the rotation is going
for) until then; "Finish the turn" while a flip or spin is off a landable angle with no plan. The card shows
no points: the one running score readout in the air is the earning stack on the left (`src/ui/hud.ts` and
`src/ui/airTicker.ts`: the running trick total, NEW, the combo timer and a pill per half turn, flip and grab
step). The total there is the same `AirReadout.points`.

While an ollie charges with a spin or flip wound up, the same card shows only the commitment: "Wind-up 720
+ backflip", growing a tier at a time as the key is held (docs/PHYSICS.md, "Trick control").

## Free-ride session score (`src/gameplay/sessionScore.ts`)

Free ride has no finish, so the goal is the session score: medals at 2,000 (Bronze), 6,000 (Silver),
15,000 (Gold) and 40,000 (Legend), and the best session on this mountain and discipline
(`steez:session:v1`, saved whenever a trick beats it and at a restart or quit). The score chip shows the
medal, the next one, and "best N" or "new best". Autopilot runs are not saved.

## Goals per mountain (`src/gameplay/goals.ts`)

Three goals for every course, one or two easy and one stretch:

1. **Reach the finish.**
2. **Land a 360 or bigger** (any landed spin of 360 degrees or more).
3. **Every gate, under par.** Par = course length / 19.5 m/s (about 70 km/h),
   rounded up to 5 s. A clean run at a strong pace, no missed gates.

Goals met are kept per mountain and discipline (a bitmask, so a goal stays met
once done). Mountain cards show "Best m:ss.cc · N/3 goals".

## Results stats

Time (with the penalty breakdown), score (tricks and best combo), personal best
time and score with the difference, then: gates passed of total, top speed,
total air time (every landing, trick or not), best trick (its full name, such as
"Cab Double Cork 1080 Melon", and its points after the combo). Autopilot runs show results but are never saved.

## Personal bests and storage

All in `localStorage`, every read and write guarded so a blocked or full store
never breaks a run.

| Key | What |
|---|---|
| `steez:bests:v1` | per `mountain/discipline`: best time, best score, runs, goals met. Mountain = preset id or `spot:lat,lon` to 4 decimals |
| `steez:settings:v1` | quality, volume, mute, invert steering, show FPS, last mode, discipline |
| `steez:onboarding:v1` | which control hints were learned and whether the race tip was seen |
| `steez:trickhints:v1` | which of the pop, spin, flip and grab hints were learned |
| `steez:session:v1` | per `mountain/discipline`: best free-ride session score, longest chain, best trick |
| `steez:ghost:v1:<mountain/discipline>` | the inputs of the best run, one per physics step, run-length encoded (steer and pitch in hundredths, tuck, brake, jump and grab bits, the landing mode in two bits), tagged with physics version 7 (the trick assist, the landing mode and the front-loaded air of fun/tricks alter a replayed air); tapes from other versions are dropped on load (no ghost playback yet) |

Free rides and autopilot runs have no race record (a free ride keeps only its best session score, above); autopilot runs are never saved.

## Controls

| Action | Keyboard (by key position) | Gamepad (standard mapping) | Touch |
|---|---|---|---|
| Carve / spin | A D or arrows | left stick or d-pad | slide the steering pad |
| Tuck (on the snow) | W or up | stick up, RT or d-pad up | Tuck |
| Brake (on the snow; on skis: snowplough below 9 m/s, hockey stop above) | S or down | stick down, LT or d-pad down | Brake |
| Ollie | hold Space, release to pop | hold A | hold Ollie |
| Spin wind-up (while the ollie charges): a half turn per 0.125 s at full lock | A D with Space held (the key ramp makes a 360 0.22 s and a 1080 0.73 s) | stick left / right with A held | hold Ollie and slide the steering pad |
| Front flip / back flip (in the air) | W / S | stick or d-pad up / down | Front flip / Back flip (the Tuck and Brake buttons, relabelled in the air) |
| Flip wind-up (while the ollie charges): a flip, past 0.25 s a double | W / S with Space held | stick up / down with A held | hold Ollie and slide up / down |
| Cork, rodeo, misty | a flip with A or D | the stick on a diagonal | Front or Back flip with the steering pad |
| Grab: indy (skis: safety) | J, E or Shift | B or X | hold Grab |
| Grab: melon (skis: mute) | K | LB | slide down on Grab |
| Grab: method (skis: tail) | L | RB | slide up on Grab |
| Tuck in the air (a tighter body) | W held from before the take-off | RT | Tuck held from before the take-off |
| Camera: chase or first-person | C | right stick press | View button (once the HUD has one) |
| Restart | R | Y or Back | pause, then Restart |
| Pause | Esc or P | Start | pause button |
| Ride again (results) | Enter | A or Start | Ride again |

Keys are read by `KeyboardEvent.code`, so they sit in the same place on AZERTY or
Dvorak. In menus the gamepad moves focus with the d-pad or stick (with repeat),
A clicks, B goes back. Every input device feeds one rider input
(`src/camera/devices.ts`); the HUD hints follow whichever device was used last.

### Gamepad mapping (standard mapping, `src/camera/devices.ts`)

| Control | Button or axis | On the snow | Charging an ollie | In the air |
|---|---|---|---|---|
| Left stick x | axes[0] | carve | spin wind-up (a half turn per 0.125 s at full tilt; half tilt takes twice as long) | spin: hold to go on to the next tier, counter to check |
| Left stick y | axes[1] | tuck (up), brake (down) | flip wind-up (up front, down back) | front flip (up), back flip (down) |
| D-pad | 12 to 15 | as the stick, digital (through the key ramp) | as the stick | as the stick |
| A | 0 | hold to charge an ollie, release to pop | | |
| B or X | 1, 2 | | | grab: indy (skis safety) |
| LB | 4 | | | grab: melon (skis mute) |
| RB | 5 | | | grab: method (skis tail) |
| RT, LT | 7, 6 | tuck, brake | | RT tucks the body |
| Start | 9 | pause | | |
| Back or Y | 8, 3 | restart | | |
| Right stick press | 11 | camera view | | |

The stick goes through the radial dead zone (0.15), the outer dead zone (0.95) and the x^1.6 curve below, so
a diagonal is a cork and a slight push is a slow wind-up, never nothing.

### Trick control and landing modes (`src/physics/physics.ts`, `TRICK`; `src/gameplay/settings.ts`)

A trick is committed before the lip and flown in the air (the model is in docs/PHYSICS.md, "Trick control"):

- **Wind-up.** Hold a direction while the ollie charges: each 0.125 s of full steer adds a half turn, 180
  up to 1080; any wind-up at all is a 180. On keys the ramp to full lock adds about 0.1 s to the first
  tiers (360 at 0.22 s, 720 at 0.48 s, 1080 at 0.73 s). The flip key wound 0.25 s asks for a double. The air card shows
  the tier as it grows ("Wind-up 720 + backflip").
- **Take-off.** The physics predicts the air and throws the spin and flip front-loaded: at least 420
  degrees a second, finished about 0.45 s before touchdown, then the rider opens up and spots the landing
  (`spinDone`, `spotting` on the rider). The tier is cut to the largest the air allows. A tap is a 180; a
  full hold off a small kicker lands its biggest spin, not a crash.
- **In the air.** No wind-up needed: hold A/D from the lip and the spin carries on while it can still
  finish 0.35 s before touchdown, a 360 on 1.2 s of air and a 540 on 1.5 s. Let go: it lands the tier it is
  on. A tap is a 180 whenever half a second of air is left (never 0). Counter: it checks down to the nearest
  tier it can still stop on. A fresh press with nothing left in reach is a shifty, the board twisted 30
  degrees and back. Under Auto a tap commits the largest spin the air allows, and adding a grab key (J) makes
  it a 360 Indy on 1.2 s of air.
- **Grabs.** Under Auto and Assisted a grab still held lets go 0.4 s before touchdown, so it never costs the
  landing; Manual holds on, and a grab at touchdown halves the clean tolerance there.
- **Input buffer.** An ollie let go up to 0.15 s before a lip pops off it (`lipPopWindowS`); one let go up to
  0.12 s after riding off it still pops (`TRICK.popBufferS`), with less style. A tapped grab shows at once
  and holds 0.2 s, so it counts.

The **landing mode** is a setting (`Settings.landingMode`, saved; the store sends `steez:landing` to the
controls on every change, and every `RiderInput` carries it as `assist`):

| Mode | The game's part | Magnetism in the last 0.4 s | Score |
|---|---|---|---|
| Auto | plans every tier, steps a target the air can no longer reach down to one it can, turns a late counter into a counter-shifty, lands a flip up to 90 degrees short sketchy instead of crashing; 1.5 times the in-air authority | up to 90 degrees | x1 |
| Assisted (default) | plans the tier and trims small errors; a check too late to take a tier off brakes for real, so it lands short | up to 45 degrees | x1 |
| Manual | none: the wind-up throws a rate for 1.2 s of air, the stick torques it directly | none | x1.2 |

No mode snaps the rider upright: the magnetism eases by a share of its limit each step, the landing eases
the board onto the travel line over 0.1 s, and the drawn body settles over its own time (src/character).
An error past the mode's limit lands as it is: sketchy, or a crash.

The settings screen (`src/ui/screens.ts`) needs an Auto / Assisted / Manual choice calling
`store.update({ landingMode })`; until it has one, the saved value (default Assisted) is used.

Touch: phones and tablets in landscape get a steering pad under the left thumb
(how far you slide sets how hard you carve, full at 70% of the half-width) and
hold buttons under the right. Portrait shows "Turn your phone sideways" and
holds the game paused.

### Flips and grabs (`src/camera/devices.ts`, `FLIP`; `src/camera/input.ts`; `src/camera/touch.ts`)

Up and down is one control with two jobs, the same on every device (the
contract is docs/INTERFACES.md, "Tricks"):

- On the snow it tucks and brakes. In the air, and while an ollie charges, it
  flips: `RiderInput.pitch`, +1 a front flip and -1 a back flip, with no tuck or
  brake sent alongside.
- What a press does is decided when it goes down and kept while it is held. A
  tuck held through the take-off stays a tuck in the air, so riding off a kicker
  in a tuck never flips anyone by surprise; press again in the air to flip. A
  tuck or brake held when the ollie starts to charge becomes the flip wind-up.
- A flip still held when the board lands turns back into a tuck or brake 0.15 s
  later (`FLIP.landGrace`); the grace also carries a wind-up through the pop.
- The stick's flip axis has the steering's radial dead zone and curve, so a
  diagonal spins and flips at once (a cork). `pitch` is rounded to hundredths,
  like `steer`, so a ghost tape replays it exactly.
- Grabs have their own keys and buttons, so W and S can flip during a grab.
  The physics picks the grab from tuck and brake at the press (`grabFor`), so in
  the air the controls send a grab's kind that way: method or tail with tuck,
  melon or mute with brake, indy or safety with neither. Nothing of the kind is
  sent on the snow, so holding K before a jump never brakes.
- Touch: the moment the board leaves the snow the Tuck and Brake buttons turn
  blue and read Front flip and Back flip (with a turning arrow); back on the
  snow they read Tuck and Brake again. A slide of 18 px up or down on a held
  Ollie winds a flip up; on Grab it picks method (up) or melon (down), and a
  70 ms hold without a slide is the indy.
- The controls need to know whether the rider is in the air. The game's
  `InputSource.read()` passes nothing, so they use the mode the camera drew
  last (`src/camera/riderSeen.ts`), at most one 120 Hz step behind at 60 Hz.
  `Controls.read(rider)` with the physics rider is exact.

### Steering feel (`src/camera/devices.ts`, `STEER`)

Input is read once per physics step (120 Hz), so everything below is measured
in steps.

| Device | What happens to steer | Numbers |
|---|---|---|
| Keys, d-pad | ramps: the first step of a press steers at the floor, full lock follows, so a tap carves a little and a hold more. On the snow a release runs down to zero and a reversal runs down through zero, then starts the other side at the floor; in the air a release is instant | floor 0.2, full after 0.25 s, release 0.06 s |
| Stick | radial dead zone on the stick's length (a push up to tuck doesn't move the carve), an outer dead zone so worn sticks reach full lock, then a response curve for fine carving near the centre | dead zone 0.15, full at 0.95, curve x^1.6 |
| Touch pad | dead zone around the centre (steer starts from 0 beyond it, no jump), then smoothed; lifting the finger releases at once | dead zone 8%, time constant 35 ms |

The physics builds the edge at its own rate (`edgeRate`), slower than the key
ramp rises, so a carve starts on the step that reads the key and builds exactly
as it would from a snapped key: input-to-edge latency is one physics step, plus
the wait for the next step after the key event (at most one frame). The ramp
softens what reads steer directly: pivoting at walking pace, air spins and the
spin wind-up. `tests/unit/devices.test.ts` checks the edge step by step against a
snapped key, on a board and on skis, tucked and not.

Measured on the real physics (a 20 degree plane, `measure-feel.ts` from the
phase 2 work, one run each, deterministic): a key reaches 90% of full lock in
108 ms, before and after. A release from full reaches 10% in 58 ms (8 ms
before, a single step), and a reversal reaches 90% the other way in 167 ms
(108 ms before). In S-turns at 47 km/h the chase view's yaw trails the travel
line by 12.5 degrees RMS (23.6 at most) with a yaw acceleration of 157 deg/s^2
RMS, identical before and after: on the snow the edge unwinds at its own rate,
slower than the key's release.

Steer reaches the physics rounded to hundredths, the resolution of the ghost
tape, so a recorded run replays exactly.

### Camera (`src/camera/camera.ts`, `CAMERA`)

- **Chase view** (default), tuned towards Riders Republic's, close and narrow:
  the eye sits on a boom measured in the snow line from under the rider to
  under the eye, pivoting about the chest lowered with the crouch (so a steep
  slope or a steep landing never pushes it up and away). The boom is 2.6 m
  behind the board at a crawl and 2.7 m from 108 km/h, on a slow spring, at a
  fixed angle of about 13 degrees; a tuck draws it in and down.
- **Size held:** the camera measures the rider's box on screen through its own
  pose each frame (the box `framing.ts` records) and keeps it 45% to 52% of the
  frame's height on the snow and 30% in the air, the boom drawing in to half its
  length or letting out to 1.3 times on springs, held through the air until the
  landing nears. Under that, a hard floor (43% on the snow, 23% in the air) and a
  ceiling (56%) move the eye along its line to the rider for any frame outside
  them, and an edge guard tips the view so the box stays inside 93% of the half
  frame. On the Whistler race (`tests/e2e/camera-framing.spec.ts`) the rider is
  at least 40% of the frame on the snow at every speed and 35% in the air (it was
  8 to 18% on the snow and 9% in the air).
- **Anticipation:** the view looks along the predicted path, not at the rider:
  the followed point's velocity and turn rate carried 0.5 s ahead on a constant
  turn, aimed at chest height 30% of the way along (2 m at a crawl, 3 m at
  72 km/h, 4.5 m at 108 km/h, at most 6 m). In a carve that turns the look a
  little into the turn (0.7 of the bearing, at most 0.15 rad, never faster than
  6 rad/s), so the rider sits slightly to the outside of the frame and more of
  where they are going shows.
- **Loose follow:** the point followed is a spring with a 0.15 s time constant,
  fed the rider's velocity, so a steady speed has no lag and only changes of
  speed or line show; the yaw follows the travel line with a 0.3 s time
  constant, so a carve swings the boom round the rider (about 0.2 to 0.25 rad
  behind the line in a steady 0.6 rad/s turn). The view banks with the lean,
  0.17 of it, up to 9 degrees.
- **Speed:** the field of view opens from 55 degrees at rest to 61 at 30 m/s
  (108 km/h), eased in (smoothstep) from 10 m/s, and the size hold keeps the
  rider the same size through it; the speed reads in the radial blur (from
  36 km/h, full at 90), the near-snow grain and corduroy, and from 54 km/h a
  rattle that turns the view about the rider (the world shakes, the rider stays
  put), up to half a degree at 130 km/h.
- **Landing:** the eye dips 4 cm per m/s of impact past 1 m/s (at most 35 cm),
  deepest 70 ms after the touchdown, a sixth of it left at 0.3 s. The impact is the
  physics' `landImpact` when that landing set it, otherwise the speed into the
  slope the camera measured from the rider's last air velocity. The landing's
  shake trauma is capped at 0.4 (a shake of 0.16), so the dip carries the
  impact. Through the frame loop's hit-stop (the rider held still while its
  velocity still says it moves) every camera spring runs at a tenth of real
  time, so the eye neither surges into the frozen rider nor stops dead.
- **In the air** it keeps tracking the rider's position but holds the heading
  of the take-off line (nothing the rider does in the air turns it), and eases
  back to the travel line over 0.4 s after the landing. It casts the rider's
  ballistic arc against the ground for the landing spot (the frame loop's
  0.02 s time to touchdown refined by bisection, or its own 1/30 s sweep out to
  3 s), springs the spot so a jump from one slope to the next glides, and by
  the jump's size (predicted air time, 0.3 s to 2 s) pulls the boom back up to
  1.4 m and raises it up to 1.1 m. It pitches so the rider and the spot are
  both in frame, the spot no lower than 0.72 of the half height under the
  centre; from 1.2 s before touchdown it pitches towards the spot, and eases
  back to the rider over the last moments so the landing is seen. A hop of a
  few tenths of a second barely moves it.
- **In a crash** it holds the line it had, pulls back 3 m and up 0.8 m to a
  wide shot, quickly, and pans the look towards the tumbling rider (at
  most 0.6 rad off the held line), turning no faster than 0.9 rad/s, so the
  rider stays framed with no whip.
- **Terrain and rocks:** the eye is a 0.85 m sphere kept clear of the snow and
  the near rocks under and around it, and it rises to keep the rider in sight
  over a ridge or a boulder and where the rider will be 0.25 s on (the rocks are
  domes over each near rock's footprint, read from the environment's
  `rocks-near` mesh by `src/rendering/rockSight.ts` and registered through
  `src/camera/occluders.ts`). A lift tips the boom up about the rider rather
  than raising it, so the rider keeps their size. Both are one sprung
  lift (fast up, slow down), so the snow's facets reach the eye only through a
  spring. Under it a hard floor 0.5 m over the snow and the rocks, joined by a
  smooth maximum (12 cm wide), holds whatever the springs do, and the shaken
  camera is never put below it either. First person keeps 0.9 m.
- **Flips and corks:** the view never rolls or pitches with the rider. It
  frames the pivot (`PHYS.comHeight`, 0.85 m above the feet, the point the drawn
  rider turns about), keeps world up, levels the carve's bank quickly at the
  take-off and drops the speed rattle in the air, so the horizon stays level.
  The boom and the field of view read the take-off speed and the predicted
  air time, never the body, so a fall, a tuck or an upside-down body never
  pumps the camera.
  `tests/unit/cameraFlips.test.ts` rides a double backflip and a cork 720 with
  the trick fields set by hand: the camera is the same to 1e-9 m with and without
  the trick, rolls less than 0.5 degrees, and keeps the pivot in the band.
- **First-person** (C): at head height over the board, looking down the
  travel line; it rolls with the lean and looks to the landing in the air.
  Through a flip or a roll (past 20 degrees or 2 rad/s) it pulls back to the
  chase view in about 0.25 s, arcing over the head, so the trick is seen with a level horizon, and eases
  back to the eyes after the landing. Turning the eyes with the body would spin
  the world twice a second; keeping them level would hide the trick. Under
  reduced motion it stays in the eyes, level.
- **Shake** on hard landings and crashes, the landing dip and the speed rattle.
  They share a 0 to 1 scale, and all are off when the system asks for reduced motion,
  which also halves the roll and the speed widening. Settings set these through `setCameraOptions({ view, shake,
  reducedMotion })`; until reduced motion is set there, it follows the system
  preference.

Every camera motion is a critically damped spring solved exactly per frame,
so the camera moves the same at 30, 60, 120 or 144 Hz and never overshoots.
It reads the frame view of the rider (docs/INTERFACES.md), the last two
physics steps blended, so the rider moves evenly on any display.

## First-run hints (`src/ui/onboarding.ts`)

Trick hints (`src/gameplay/trickHints.ts`, drawn by `trickHud.ts`): a row above the chips that says how to
pop (hold Space, let go), spin (A D in the air; "hold Space + A/D, let go at the lip for bigger spins"), flip (W or S while holding Space, since a flip started only in the air stops near a half turn) and grab (hold J, K or L), in the
words of the device in use. Each fades the first time it is done (a pop, 120 degrees of spin, a quarter flip,
a grab held 0.25 s) and stays gone on later visits; in the air the chips light up.

Four chips along the bottom (carve, tuck, brake, ollie) in the current device's
words. Each fades out the first time that control is used and stays gone on
later visits. The race tip ("Ride between the flags. A missed gate adds 5 s.")
shows until the first gate is taken. Nothing blocks riding; the hints are never
a tutorial screen.

## Sound (`src/effects/audio.ts`)

All synthesised in the browser with Web Audio (noise and oscillators), so
there are no files to download or license.

- **Wind:** lowpassed noise; level and brightness rise with speed, full at
  27.8 m/s (about 100 km/h).
- **Edge hiss:** bandpassed noise scaled by speed and how hard the board turns;
  louder on a brake.
- **One-shots:** landing thump (scaled by air time, from 0.22 s up), wipeout,
  gate chime, missed-gate buzz, combo tick, finish sting, soft UI clicks with
  pitch varied by up to 6% so repeats do not sound mechanical.
- A limiter on the master bus; master volume is volume squared (closer to how
  loudness is heard). Mute and volume persist.
- Audio starts only after a user gesture, resumes after iOS interrupts it, and
  suspends while the tab is hidden.

## Settings (`src/gameplay/settings.ts`, `src/ui/screens.ts`)

Graphics quality (Auto, Low, Medium, High), Ride on (Snowboard, Ski), volume,
mute, invert steering, show frames per second, landing mode (Auto, Assisted,
Manual; default Assisted). Everything persists. Three settings are announced to
other parts of the game as window events:

```js
window.dispatchEvent(new CustomEvent('steez:quality', { detail: 'low' }));          // renderer
window.dispatchEvent(new CustomEvent('steez:discipline', { detail: 'ski' }));       // rider
window.dispatchEvent(new CustomEvent('steez:landing', { detail: 'manual' }));       // controls
```

Quality and discipline fire once at startup, on every change, and the discipline
fires again right before each ride starts. The landing mode fires from the
settings store on every change; the controls read the saved value at startup.

## Globe hand-off (window events)

The globe view (`src/globe/*`) and the game talk only through events:

| Event | Sent by | Detail |
|---|---|---|
| `steez:open-globe` | menu "Explore the globe" and pause "World map" | `{ lat, lon }` of the loaded mountain, or `{}` |
| `steez:spawn` | the globe, when a spot is picked | `{ lat, lon, name }`; invalid coordinates are ignored |
| `steez:ride-ready` | the game, once the streamed world around the start is baked, the course is laid and the rider steps from the next frame | `{ lat, lon, name }` |
| `steez:globe-closed` | the globe, when the player leaves it with Back (or it failed to load) | `{ error? }` |

A spawn starts a ride exactly like the drop-a-pin form, in the current mode and
discipline, under the spawn's name (the loading title and the results screen use
it the way they use a preset's name).

From the moment `steez:open-globe` fires until the globe has faded out, the globe
owns the screen and the keys (`src/main.ts`, `globePhase`): the menus, pause and
touch controls hide, a backdrop in the globe's colour covers the page until the
globe is on screen, the game reads no input and does not step, and the world is
not drawn under the opaque globe. The HUD comes back for the fade after
ride-ready, and the rider's keys come back when the fade ends. Back on the globe
returns to where it was opened from: the menu, or the paused run. A ride that was
still building (Back after a stall) is cancelled.

`?globe=1` opens the globe on load; it is the same path as the menu button.

## What came from where

Every link below was opened while writing this.

- **CrazyGames requirements**
  ([intro](https://docs.crazygames.com/requirements/intro/),
  [gameplay](https://docs.crazygames.com/requirements/gameplay/),
  [technical](https://docs.crazygames.com/requirements/technical/)).
  Taken: land in gameplay within one click and inside 20 seconds; resume the
  audio context in a touch or click handler for iOS; `user-select: none` on the
  game; read keys by `KeyboardEvent.code`; P as well as Esc for pause; physics
  that behaves the same at 60, 144 and 165 Hz (the sim already steps at a fixed
  120 Hz); stay playable on a 4 GB Chromebook (the Low quality level).
- **Poki**
  ([working with Poki](https://developers.poki.com/guide/working-with-poki),
  [player fit test](https://developers.poki.com/guide/player-fit-test),
  [inspector](https://developers.poki.com/guide/inspector)).
  Taken: the player-fit bar (average playtime over 3 minutes; early quits point
  at onboarding, an unclear goal or a slow start). That is why the race tip
  states the goal in one line, the hints are skippable chips, and R and Enter
  restart instantly.
- **Bruno Simon's folio-2025**
  ([repository](https://github.com/brunosimon/folio-2025), README and
  `sources/Game/Inputs/Inputs.js`, `Gamepad.js`).
  Taken: map every device to named actions and switch hints to the last device
  used; a virtual joystick for touch (ours is a one-axis pad, since carving is
  one axis).
- **WHITEOUT: Alpine Sessions**
  ([repository](https://github.com/karthiksenv/snowbound)).
  Taken as a reference point for a browser snowboard run: a fixed-length course
  to a finish, R restart and P/Esc pause, touch buttons, and a dev FPS readout.
  The gate rules, combo, goals and scoring here are our own.
- **Alto's Adventure** (general knowledge, not a page opened): three goals per
  level, one of them a stretch, as the reason to ride a mountain again.
- **Burton, "A (debatably) definitive glossary of snowboarding terms"**
  ([page](https://www.burton.com/en-au/blogs/the-burton-blog/snowboarding-terms)).
  Taken: Cab is a switch take-off with a frontside spin and the Half-Cab its 180; a cork puts the
  feet above the head and a double cork has two off-axis inversions, numbered by the spin ("double
  cork 720 ... two complete rotations"); rodeos run frontside or backside "with just a 180 spin
  and a flip", which is why a back flip with a 180 is a Rodeo 540.
- **NBC Olympics, "Freestyle skiing 101 glossary"**
  ([page](https://www.nbcolympics.com/news/freestyle-skiing-101-glossary)).
  Taken: a cork is an off-axis rotation, double and triple by the inverts; a misty rotates while
  flipping forward and a rodeo while flipping backward; a loop is a side flip; the safety, mute
  and tail grabs; a ski trick name is "spin direction, number of corks, degree of rotation and
  type of grab" ("switch leftside triple cork 1440 mute grab").
- **Wildcat and Tamedog** come from snowboard glossaries found by a web search
  ([dopesnow](https://dopesnow.com/mag/snowboard-trick-names) among them, read only in the search
  summary, not opened): a backflip, and its front-flip counterpart, turned about the board's
  length so it looks like a cartwheel. "Lincoln Loop" for the ski side flip is the common park
  name (general knowledge; the NBC page calls it a loop).
- **The scoring numbers are our own**: flips and inversions are paid well above flat spins so
  the big moves feel big.

## Not built yet

Ghost playback (the inputs are stored), a "save clip" button, leaderboards
beyond this browser, groomed corduroy inside the cleared course corridor.
