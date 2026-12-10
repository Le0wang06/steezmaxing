# Movement

How the rider moves: the physics that decides where the board goes (`src/physics/physics.ts`), and the procedural animation that makes a body ride it (`src/character/`). The physics never reads the animation; the animation only reads the physics state. Every tuning constant is listed here with its value; the code is the source of truth if they ever differ.

Conventions: x east, z south, y up. Heading is measured from +x towards +z. Regular stance: left foot towards the nose, the rider faces the toe edge, which is the nose's right (`f x n`). Edge angle and lean are positive towards the toe edge. Steer +1 is right as seen from the chase camera.

## State machine

```
            pop / leave the snow                  touchdown, board within cleanLandingDeg
 ground  ------------------------------>  air  ------------------------------------------>  ground
   ^                                       |                                                  (land event:
   |                                       | touchdown misaligned, or impact > maxImpact        clean, spin, grab, impact)
   |   crashDuration (1.8 s) elapsed       v
   +-----------------------------------  crashed  <---- tree hit (sim), from ground or low air
```

| Mode | What runs |
| --- | --- |
| `ground` | edge angle, sidecut carving, grip limit and skid, hockey stop, friction and drag, ollie charge and wind-up, lean |
| `air` | ballistic flight, spin (steer, wind-up momentum, decay), grabs, landing check |
| `crashed` | slide to a stop, then `recovered` back to `ground` |

`RiderInput` stays a plain serialisable struct (`steer`, `tuck`, `brake`, `jump`, optional `grab`), so a run can be replayed from recorded inputs.

## Physics formulas

**Edge angle** is a real state. It moves towards `steer x stance x maxEdge x scale` at `edgeRate` while building and `edgeRelease` while relaxing or switching edges. `scale` is 0.6 in a tuck and 0.25 while charging an ollie (steering then winds up a spin instead). Braking holds `-brakeEdge` (heel edge).

**Carve radius** `R = sidecutRadius x cos(edge)` once `|edge| > edgeEngage`, else the board runs flat and only pivots. The board yaws at `vf / R` (`vf` = speed along the board).

**Grip limit** `aGrip = gripG x g x n_y x (flatGrip + (1 - flatGrip) x smoothstep(0, 0.25, |edge|))`. A carve needs `aReq = vf^2 / R`. Under the limit the turn is clean: the edge removes sideways speed at `edgeGrip` per second and keeps `carveEfficiency` of it as forward speed. Over the limit the travel line bends only at `aGrip / vf`; the board keeps rotating faster by `skidPivot` of the excess until the slip angle reaches `maxSkidSlip`, sideways speed comes off at most `aGrip` per second and only `skidEfficiency` of it is kept, and `skidDrag` slows the rider. So clean carves exist up to about `sqrt(aGrip x R)` (on a 30 degree slope, about 12 m/s at a 30 degree edge and 9 m/s at 55 degrees); faster, a hard turn skids and scrubs speed, as on real snow.

**Skid** (0..1) = `max(smoothstep(0.08, 0.3, slip angle), smoothstep(1, 1.5, aReq / aGrip))`, eased at 14/s. It drives spray, track width and the skid drag.

**Carve load** `carveG` = lateral acceleration / g (+ towards the toe side). **Lean** = `atan(carveG)`, clamped to +-1.1 rad, eased at 8/s: the bank at which gravity balances the edge's push.

**Hockey stop** (S): the board swings `brakeYaw` across the travel line at `brakePivot`, holds the heel edge, decelerates at up to `brakeG`.

**Spins**: holding A / D while charging an ollie builds `windup` towards the steer at `windupRate`. At the pop the spin starts at `windup x spinRate x windupShare`. In the air, steering drives the spin rate towards `steer x spinRate` at `spinResponse`; with no steer it decays at `spinDecay`, so a wound-up spin carries on by momentum.

**Grabs** (E or Shift in the air; with W a method, with S a melon, else an indy): while held, the spin rate is locked (the rider steadies). A grab held at least `minGrabTime` scores `100 + 180 x min(1, (t - 0.2) / 0.8)` points (callout "indy", "melon 360"). Still grabbing at touchdown halves the clean-landing tolerance.

| Constant | Value | Unit |
| --- | --- | --- |
| gravity | 9.81 | m/s^2 |
| maxSpeed | 27.8 (about 100 km/h) | m/s |
| overspeedDrag | 9 | 1/s per m/s over |
| snowFriction / brakeFriction | 0.045 / 0.42 | x g |
| dragUpright / dragTuck | 0.006 / 0.0035 | 1/m |
| sidecutRadius | 7.6 | m |
| maxEdge | 1.13 (65 degrees) | rad |
| edgeEngage | 0.087 (5 degrees) | rad |
| edgeRate / edgeRelease | 2.6 / 4.5 | rad/s |
| gripG | 2.4 | g |
| flatGrip | 0.55 | share |
| edgeGrip | 30 | 1/s |
| carveEfficiency / skidEfficiency | 0.95 / 0.55 | share of energy |
| skidDrag | 0.18 | g at full skid |
| skidPivot | 0.6 | share |
| maxSkidSlip | 0.3 (17 degrees) | rad |
| pivotRate | 2.7, fading out 2 to 8 m/s | rad/s |
| alignRate | 4 | 1/s |
| brakeYaw / brakeEdge / brakePivot / brakeG | 1.25 rad / 0.45 rad / 7 1/s / 1.1 g | |
| ollieBase / ollieCharge / ollieChargeTime | 3.2 m/s / 2.8 m/s / 0.5 s | |
| spinRate | 9.5 (about 545 degrees/s) | rad/s |
| spinResponse / spinDecay | 12 / 2.6 | 1/s |
| windupShare / windupRate | 0.55 / 4 | share, 1/s |
| minGrabTime | 0.2 | s |
| cleanLandingDeg | 32 (16 if still grabbing) | degrees |
| maxImpact | 15 | m/s into the slope |
| crashDuration | 1.8 | s |
| minTrickAir | 0.35 | s |

Tests (`tests/unit/physics.test.ts`): the edge ramps at its rate; the carve radius matches `7.6 x cos(edge)` within 2% at 15, 30, 45 and 60 degrees; under the grip limit skid stays near 0 and past it skid starts and speed drops; a wound-up spin keeps going after the steer is released; grabs score and steady the spin.

## Pose library

One data file, `src/character/poses.ts`. Each pose gives: pelvis position in the body frame (m) and rotation (pitch, yaw, roll), spine rotation spread over three vertebrae (35%, 70%, 100%), head pitch and yaw on top of the look-at, hand targets from each shoulder in the chest frame, how much each hand goes to a grab point on the board instead, elbow pole, fist, a board tweak (roll, pitch, yaw) and a knee pole. The lead hand is the left one.

| Pose | Hip (x, y, z) | Hip rot | Chest | Grab lead / rear | Board tweak | Knees |
| --- | --- | --- | --- | --- | --- | --- |
| ride | 0, 0.80, 0.03 | 0.22, 0.28, 0 | 0.12, 0.18, 0 | 0 / 0 | 0 | 0.35 |
| heelside | 0, 0.76, -0.10 | 0.42, 0.30, 0 | 0.32, 0.22, 0 | 0 / 0 | 0 | 0.25 |
| toeside | 0, 0.80, 0.02 | 0.12, 0.26, 0 | -0.06, 0.20, 0 | 0 / 0 | 0 | 0.45 |
| tuck | 0, 0.62, -0.02 | 0.75, 0.12, 0 | 0.45, 0.10, 0 | 0 / 0 | 0 | 0.40 |
| brake (heelside hockey stop) | 0, 0.70, -0.16 | 0.40, 0.20, 0 | 0.30, 0.18, 0 | 0 / 0 | 0 | 0.20 |
| charge (ollie) | 0, 0.60, 0 | 0.55, 0.22, 0 | 0.30, 0.14, 0 | 0 / 0 | 0 | 0.35 |
| pop | 0, 0.96, 0.03 | 0.06, 0.26, 0 | -0.08, 0.15, 0 | 0 / 0 | 0 | 0.30 |
| air | 0, 0.70, 0.02 | 0.35, 0.24, 0 | 0.15, 0.12, 0 | 0 / 0 | 0 | 0.35 |
| indy | 0, 0.36, -0.14 | 0.40, 0.20, 0 | 0.25, 0.05, -0.05 | 0 / 1 (toe edge between the feet) | -0.12, 0, 0 | 0.50 |
| melon | 0, 0.42, -0.02 | 0.70, 0.36, 0 | 0.45, 0.20, 0.08 | 1 (heel edge behind the lead leg) / 0 | 0.15, 0, 0 | 0.30 |
| method | 0, 0.50, 0.12 | -0.05, 0.40, 0 | -0.30, 0.30, 0.10 | 1 (heel edge) / 0 | 1.0, 0.12, 0 | 0.35 |
| landing | 0, 0.60, 0.02 | 0.50, 0.22, 0 | 0.25, 0.15, 0 | 0 / 0 | 0 | 0.35 |
| wipeout | 0, 0.22, -0.52 | -0.55, 0.15, 0.10 | -0.45, 0.10, 0.10 | 0 / 0 | -0.9, 0, 0.1 | 0.80 |
| getup | 0, 0.55, -0.12 | 0.85, 0.30, 0 | 0.45, 0.25, 0 | 0 / 0 | 0 | 0.40 |

Hand targets and elbow poles are in the file. The riding poses (ride, the two edges, brake, landing) keep their hand targets well inside the arm's 0.49 m reach, so the elbows stay bent like a rider's instead of locking straight like a mannequin's (changed 2026-12-08).

## Blend rules

`src/character/poseWeights.ts` reads the state as a stack of layers, from the one that must win down to the default. Each layer takes its share of whatever weight the layers above left; `ride` gets the rest. So the target weights always sum to exactly 1 and none is negative.

| Mode | Layers, top first |
| --- | --- |
| crashed | getup = `smoothstep(crashDuration - 1.0, crashDuration - 0.12, crashTime)`, then wipeout takes the rest |
| air | landing = `1 - smoothstep(0.08, 0.32, timeToLand)`; pop = `1 - smoothstep(0.05, 0.3, airTime)`; the held grab = `smoothstep(0, 0.14, grabTime)`; air takes the rest |
| ground | landing = `min(1, impact / 5) x exp(-sinceLand / 0.3)`; charge = `smoothstep(0, 0.6, charge)`; brake; tuck x (1 - half the edge share); toeside / heelside = `smoothstep(0.04, 0.5, +-edge / maxEdge)`; ride takes the rest |

Each weight follows its target on a critically damped spring (`weightHalflife` 0.06 s, `springWeights`), so a change of pose starts and ends at rest instead of jumping to full speed; the raw values are normalised to sum to 1 (`normaliseWeights`). At a transition (a change of mode, of grab or of stance) the weights snap to their targets and the inertializer blends instead (below). Poses blend linearly; grab points are averaged by grab weight, so a half-blended indy reaches for the indy's own point, not halfway to nothing. Board grabs map to poses as `indy`, `melon`, `method`, `mute`, `stalefish`, `tail` (pose `tailGrab`) and `nose` (pose `noseGrab`); the physics currently sends the first three and the skier's grabs.

## Springs and inertialization (2026-12-09)

**Springs.** Every procedural layer runs on Daniel Holden's closed-form critically damped spring ("Spring-It-On", theorangeduck.com), stepped on a fixed 120 Hz clock (`SpringClock`, `src/character/springs.ts`) with each goal moved evenly across the ticks of a frame and the output read between the last two ticks, so the motion is the same at any frame rate and never snaps from one frame to the next. A half-life is the time a spring takes to close half its gap. Board and body frames spring in the heading's frame (a spin's own yaw is exact, only the pose, the slope and the bank ease in): `boardHalflifeGround` 0.04 s, `boardHalflifeAir` 0.07 s, `bodyHalflife` 0.08 s, `bankHalflife` 0.1 s.

| Spring | Goal | Constants |
| --- | --- | --- |
| Crouch | the legs' compression from the physics (`absorb`) plus a lower stance with speed (6 to 20 m/s), blended with the knee spring by a smooth minimum | `crouchHalflife` 0.03 s, `speedCrouch` 0.06 m, `crouchBlend` 0.05 |
| Hip shift | fore-aft with `press`, across with the turn (angulation) | `pressShift` 0.09 m, `angulation` 0.03 m per g, `shiftHalflife` 0.12 s |
| Counter-rotation | shoulders turn against the hips through a carve | `counter` 0.16 rad per g (max 0.28), hips `hipTurn` 0.08 rad, `counterHalflife` 0.15 s |
| Head look-ahead | the head turns into the turn by the travel line's turn rate | `aheadTime` 0.35 s (max 0.5 rad), `aheadHalflife` 0.2 s |
| Arm balance | `wobble` throws both hands out and up, windmilling out of step | `balanceOut` 0.14 m, `balanceUp` 0.22 m, `balanceHz` 1.7, `balanceHalflife` 0.07 s |
| Hand drag | on a clean carve past 1.0 g (full at 1.6 g) the inside hand (lead on the toe side, rear on the heel side) reaches for the snow, the bank opens and the hips drop; each hand eases in and out on its own spring | `dragBank` 0.3 rad, `dragDrop` 0.1 m, `dragHalflife` 0.15 s |
| Knees, hands, grab reach | the pose's knee push, each free hand's place off the shoulder, and each hand's grab weight | `kneePoleHalflife` 0.08 s, `handHalflife` 0.07 s, `grabReachHalflife` 0.13 s |
| Elbow swing | which side of the shoulder-to-hand line the elbow points to, as a rotation (so it turns the short way round and never through nothing): where that line passes the pose's elbow direction the side flips in a frame without it | `elbowSwingHalflife` 0.1 s |

**Inertialization.** A transition plays the new pose at once and keeps, on top of it, each joint's offset from where the old one left it: rotation and position, and their velocities (David Bollo, "Inertialization", GDC 2018; Holden, "Dead Blending"). The offset is where the old motion would be this frame (the last output carried on at its speed) less the new pose, and its velocity the old speed less the new pose's (taken from the frame before the switch), so each joint carries straight on through the switch with no stall and no catch-up. The offsets then decay on critically damped springs (`INERTIA.halflife` 0.09 s, a fall `crashHalflife` 0.14 s). Slots are the pelvis (heading frame, with position), every bone under it except the legs (local rotations), and the gear (board, or both skis). After the blend the legs are solved again, the knees pointing by the blended hips, so the boots never leave the bindings; on skis the poles move with the blended hands. A joint of the new pose whose speed changes by more than 16 rad/s (or 4 m/s) in one frame is a transition too, though nobody named it (`src/character/inertialize.ts`).

**Soft IK.** Arms and legs ease into full reach instead of snapping straight (Andy Nicholas's soft IK): a reach within `ARM_SOFT` 0.1 m of the arm's length is eased towards it without arriving (a grabbing fist scales this by `(1 - grab)^1.5`, so it still reaches its edge); the hips come down to each leg's soft length (`LEG_SOFT` 0.05 m) fixed before they move. Hand targets blend about the shoulder (direction turned, distance up to arm's length changed evenly), since a straight line between two reaches can pass through the shoulder, where an arm folds flat and flips. Each hand reaches by its own grab weight (agent 11, 8178bf8): reaching only with whichever weighed more swung the spine across in one frame.

**Measured** (`tests/unit/smoothMotion.test.ts`, the scripted motions in `src/character/motionScripts.ts` at 60 fps; `MOTION_REPORT=1 npx vitest run motionReport` prints the table). Worst per-frame joint turn at the transitions, before -> after: carve 23.4 -> 5.8 degrees, ollie and indy 26.2 -> 9.4, frontside 360 41.5 -> 7.7, backflip 29.7 -> 10.0, method grab handed to the flip tuck 61.2 -> 20.3, crash 66.5 -> 13.1. On skis: carve 31.9 -> 7.1, ollie and safety 34.1 -> 8.9, 360 177.2 -> 11.4, backflip 20.4 -> 8.6, crash 62.5 -> 9.8; the carve's worst hand turn anywhere (a pole plant) 142 -> 29. The test holds every motion, board and skis, under 22 degrees a frame, 14 degrees a frame change of that turn and 2 cm at the bindings, the board's head pop under 50 mm (the skier's take-off still pops it 60 to 70 mm, held under 75), and a pole plant under 40 degrees a frame.

## Animation layers

On top of the blended pose, every frame (`src/character/animator.ts`):

| Layer | Rule | Constants |
| --- | --- | --- |
| Board frame | nose along the heading in the snow's plane, rolled by the edge angle (+ toe edge down) plus the pose's board tweak; on a traverse it holds 70% of the uphill edge. The board never rolls more than `boardTiltMax` (0.95 rad) against the body's up axis, so a hard edge on a steep traverse tips the board, not the rider onto the snow. On edge the board rests on its low edge: the centre lifts by `waistHalf x |sin roll|`. In the air the nose follows 35% of the flight path's pitch | spring half-life `boardHalflifeGround` 0.04 s, `boardHalflifeAir` 0.07 s |
| Body frame | forward along the board, upright against gravity, rolled by the visible bank. The bank comes from the turn actually being made (travel-line curvature x speed, in g), not from the edge's grip, which on a traverse only holds against gravity | `leanShare` 0.75 of `atan(turn g)`, capped at `leanMax` 0.62 rad (36 degrees), times `1 - skidUnbank x skid` (`skidUnbank` 0.6: a sliding board is not carved against); `turnRate` 6/s; `bodyHalflife` 0.08 s, `bankHalflife` 0.1 s |
| Angulation | hips shift towards the turn by `angulation x turn g` | 0.03 m per g |
| Wind-up and spin lead | chest winds against the coming spin while charging; hips follow partly; in the air the chest leads the spin | `windupChest` 0.6 rad, `windupHips` 0.25 rad, `spinLead` 0.05 rad per rad/s (max 0.6) |
| Knee absorption | spring-damper on hip height; a landing kicks it down by `landImpact x landKick` (max 2.2 m/s), so the depth scales with the impact; when the frame blend splits a touchdown over two frames, the kick is topped up to the full impact within `landWindow`, never given twice. Between landings the gear's acceleration along the snow's normal pushes it: a compression folds the knees, a crest extends them. Past its range a stiff bump stop catches it instead of a hard clamp | `kneeStiffness` 140 /s^2, `kneeDamping` 0.75, `landKick` 0.22, `landWindow` 0.05 s, `terrainAbsorb` 0.012 s^2; range -0.26 to +0.06 m, bump stop 12x the spring |
| Landing fold | the chest pitches forward as the knees absorb (both disciplines) | `absorbChest` 1.2 rad per m |
| Arm secondary motion | a spring per hand, kicked by each change in the body's velocity (capped per frame) seen in the body frame; at full reach it stops moving outwards instead of sticking | `armStiffness` 55 /s^2, `armDamping` 0.32, `armInertia` 0.02 s^2, `armKickMax` 2.5 m/s, max 0.18 m |
| Frame rate | the knee and arm springs integrate in fixed 1/240 s steps (`SPRING_STEP`) whatever the frame time, a landing's kick fed into the hands over `armKickTime` 0.035 s rather than in one step; the procedural springs tick at 120 Hz (above); so motion is the same at 30, 60 or 144 frames a second | |
| Head | looks along the travel line (in a spin this spots the landing), up to `lookMax` from the chest; the neck takes `neckShare`; pitch compensates the chest and hip pitch | `lookMax` 1.35 rad, `neckShare` 0.4 |
| Ground clamps | the pelvis stays `pelvisClearance` and the hands `handClearance` above the snow (a wipeout sits on the snow instead of sinking) | 0.12 m, 0.035 m |
| Fingers | curl by the pose's fist value, three joints per finger plus the thumb; the thumb turns from lying along the index finger (relaxed) to wrapping across the curled fingers (fist), closing 1.3 times as fast as the fingers | 0.95 / 1.2 / 0.85 rad per joint at a full fist; `THUMB_*` in `animatorCore.ts` |

Then the skeleton: pelvis and spine from the pose; both legs by two-bone IK so each boot sole lands on its binding (pole: over the toes, towards the toe edge by the pose's knee value; if a leg cannot reach, the hips come down until both can); the foot turned to the binding's angle and the board's normal; arms by two-bone IK from the shoulder to their targets. IK places the joint on the pole side of the root-target line, so knees and elbows never bend backwards.

**Grabs on the real edge.** A grab point is a place along the board and an edge (`[x, +1 toe / -1 heel]`: indy `[-0.04, toe]` with the rear hand, melon `[0.05, heel]` and method `[0.04, heel]` with the lead hand). The fist's centre (`GRIP`: 7.5 cm along the fingers and 2.8 cm out of the palm) goes to that point on the edge itself: half the board's thickness up, out at the sidecut's half-width there (`edgeHalfWidth`). The hand hangs over the edge from above, palm against the sidewall, so the curled fingers wrap under the base; the wrist target is the fist centre minus the hand's own offset, turned. The hand turns from following the forearm to this grip by the grab weight. When the arm cannot reach from where the pose put the shoulder, the knees first pull the board up towards the hand (up to `grabLiftMax` 0.35 m, never folding a leg shorter than `grabLegMin` 0.34 of its length), then the spine bends about the hips only by the smallest angle that brings the shoulder within reach of the edge (law of cosines on hip, shoulder and wrist target, in two passes; at most `grabSpineMax` 0.9 rad, spread 35/70/100% over the vertebrae), and the head takes back `grabHeadLift` 0.7 of that bend so it keeps looking ahead. Both scale with the grab weight, so they ease in and out with it.

Stance: bindings at +-0.26 m, +15 / -6 degrees, boot sole 25 mm above the base.

Tests (`tests/unit/rider.test.ts`, on the real glb loaded in Node): over a 24 s autopilot run with carves both ways, an indy, a 360 with a melon, landings, a forced wipeout and the get-up, both boot soles stay within 1 cm of the bindings every frame and both knees stay on the toe side of the hip-ankle line; weights stay normalised. The knees fold to within 10% of the same depth, and track within 12 mm, at 30, 60, 120 and 150 frames a second; a harder landing folds deeper and a huge one stops at the bump stop; a touchdown blended over two frames gives one kick; a compression crouches and a crest extends. The jacket springs swing the same at 30, 60 and 144 frames a second, start at rest after a teleport and flare in a spin. In `tests/unit/gear.test.ts`, each grab's fist centre lands within 15 mm of its edge point with the fingers pointing down past the edge, and the indy keeps the back within 57 degrees of vertical, the face no more than 11 degrees down and the knees within 25 cm of the chest (it read as a head-down dive before).

## Flips, corks and spins

The physics owns the rotation (docs/INTERFACES.md, "Tricks"): it writes `airTilt`, `flip`, `roll`, their rates, `spinRate` and `tight`. The character draws it and poses the body to it. Until the physics fills those fields they stay identity and zero, and everything below is inert: a rider who never flips is drawn exactly as before.

**Drawn tilt** (`src/character/airTilt.ts`). The rider is drawn rotated by `W = yaw(heading) x airTilt x yaw(heading)^-1` about the pivot `PHYS.comHeight` (0.85 m) above `pos`, so the drawn rotation is `yaw(heading) x airTilt` and the animators keep posing in the untilted heading frame. The root sits at `pos + pivot - W x pivot`. In the air the tilt is exact (no smoothing: the physics already smooths it, and the frame view nlerps it). On the snow, or in a crash, any tilt left over eases to identity at 16/s (6/s in a crash) and snaps to exact identity under 1e-4, which covers the frame view snapping its rotation when the mode changes. Flip and roll are on the rider's body axes (contract): the flip is the somersault about the shoulder-to-shoulder axis (+ front, the head going forward over the chest side) and the roll the cartwheel about the chest-to-back axis. A snowboarder faces the toe edge, so a board flip turns about the board's length (+flip about the local +x, the head going to the toe side; a backflip reads as a wheel from the chase camera behind) and +roll (a tamedog, the nose going down) is -roll about the local +z. A skier faces the tips: +flip is -flip about the local +z and +roll (a side flip to the right) +roll about the local +x; riding switch on skis both turn the other way. The studio driver builds `airTilt` this way (`tiltFrom`). Ground clamps (`keepAbove`) move the pelvis and hands along the drawn model up, so with no tilt they are the old clamps exactly. The jacket hem and hood springs anchor on the drawn (tilted) skeleton.

**Trick layer** (`src/character/trickMotion.ts`, applied in both animators). The raw rates become eased signals, all exact exponentials so they match at any frame rate:

| Signal | Rule | Constants (`TRICK`) |
| --- | --- | --- |
| somersault, cartwheel, spin | the rate over `fullRate`, clamped to +-1, eased. The somersault is `flipRate` and the cartwheel `rollRate` for both disciplines (the rates are on the body axes; a skier riding switch faces backwards, so both change sign) | `fullRate` 6 rad/s, `rateEase` 8/s |
| cork | `smoothstep(corkFlipMin, corkFlipFull, |flip or roll rate|) x min(1, |spinRate| / corkSpin)` | 1 and 3 rad/s, `corkSpin` 5 rad/s, `corkEase` 6/s |
| spin lead | `smoothstep(leadMin, leadFull, |spinRate|)` | 2 and 6 rad/s |
| spot | the head turns to the landing from `spotFar` seconds out, fully by `spotNear`, and comes in over 0.2 s once the air passes `spotAfter` | 0.8 s, 0.32 s, 0.12 s, `spotEase` 7/s, `spotAimEase` 10/s |
| stomp | after a flip, `flipLand x exp(-sinceLand / stompDecay)`, where `flipLand` is the largest flip or roll of the air over pi, at most 1 | `stompDecay` 0.45 s, `stompKick` 0.7 m/s more knee kick |

What the signals do, on top of the blended pose (`ANIM` and `SKI_ANIM`):

| Layer | Rule | Constants |
| --- | --- | --- |
| Tuck and layout | two poses (below) weighted by `tight` and by `flipShare = smoothstep(1.2, 3.5, max(|flipRate|, |rollRate|))` | |
| Chest leads a flip | chest pitch += `flipChest x somersault + corkFold x cork` | 0.3, 0.18 rad |
| Shoulder drop | a turn of the spine about the body's facing (so it drops a shoulder even in a tuck), spread 35/70/100%: board `-(flipRoll x cartwheel - corkRoll x cork x sign(spin))`, ski `+(flipRoll x cartwheel + corkRoll x cork x sign(spin))`. Spinning + (the nose towards the toe side) that drops the right shoulder: the board rider's rear one in a backside spin, the skier's right in a right-hand spin | `flipRoll` 0.32; `corkRoll` 0.42 board, 0.75 ski (a skier folds forward in the air, and the spin's chest lead twisting a folded torso lifts that shoulder about 16 cm by itself) |
| Hands | from each shoulder in the chest frame: + `flipReach x cartwheel` towards the nose (the ski's x is mirrored), + `0.8 x flipReach x max(|som|, |cart|)` up, + `flipReach x som` towards the face, then swept round the chest's up axis by `-spinSweep x` the eased spin over `PHYS.spinRate` (clamped to +-1) | `flipReach` 0.12 m, `spinSweep` 0.55 rad |
| Head | leads the spin by `-headLead x spinRate` (at most `headLeadMax`), weighted by the spin lead; late in the air it turns to the ballistic landing point plus 0.15 s of horizontal travel, seen in the drawn chest frame, pitch clamped to `spotUp`..`spotDown`. The spot weight overrides the spin lead | `headLead` 0.11, `headLeadMax` 1.2 rad, `spotUp` -1.05, `spotDown` 0.95 rad |
| Stomp | the `stomp` pose by the stomp signal, and the knee kick topped up by `stompKick x flipLand` | |

In the air the board, skis and body smooth in the heading's frame: each frame they are first carried round by the heading's change, then eased into the pose. Eased in world space they trailed a fast spin by about a radian, and by more at lower frame rates.

Trick poses (`poses.ts`, `skiPoses.ts`):

| Pose | Board | Skis |
| --- | --- | --- |
| flipTuck | hip 0, 0.34, -0.08; hip rot 0.55, 0.18; chest 0.55; head -0.55; rear hand on the toe edge between the feet (`[-0.06, toe]`), lead hand at the shin; knees 0.5 | hip 0, 0.66, -0.06; hip rot 0.95; chest 0.5; skis pulled up 0.46 m and parallel; poles tucked back along the forearms; knees 1.4 |
| layout | hip 0, 0.9, 0.02; chest -0.22 (arched); arms wide; knees 0.22 | hip 0, 0.92; chest -0.2; arms wide, poles out and back; knees 0.5 |
| stomp | hip 0, 0.5, 0.02; hip rot 0.62; chest 0.36; head -0.5; knees 0.4 | hip 0, 0.58, -0.12; hip rot 0.7; chest 0.3; knees 1.45 |

Blend order: in the air landing, pop, grab, then `flipTuck` by `tight`, `layout` by `flipShare`, and air takes the rest; on the ground `stomp` comes before landing.

**Scripted tricks** (`src/character/trickDriver.ts`, dev and test only). Until the physics makes flips, `trickState(spec, t, slope, rider)` writes the state a trick would give: it leaves a kicker lip along +x and lands on the slope `air` seconds later, with the spin in the heading and the flip and roll in `airTilt`. The rotation rate keeps angular momentum (a tucked body turns about 2.2 times as fast), so it peaks while tucked and slows as the body opens before landing; the turn is whole 0.14 s before touchdown. Tricks: backflip, layout, frontflip, cork720, doublecork (1080), rodeo (540) and misty (720).

**Tests** (`tests/unit/trickPoses.test.ts`, on the real skeleton, for both disciplines): the tilt is exact identity on the snow; `W x yaw = yaw x airTilt`; the pivot stays put; the contract's signs; the post-landing settle falls as an exact exponential at 60 and 144 Hz and reaches identity. Through every scripted trick and its landing both boot soles stay within 1 cm of their bindings. A backflip and a cork 720 played at 60, 120 and 144 Hz agree within 4 cm at every twelfth of a second (the touchdown frame aside), and no joint, drawn round the pivot, moves faster than 16 m/s. The tuck brings the knees within 42 cm of the chest; the layout is at least 12 cm longer there, 20 cm longer in the legs and 30 cm wider in the hands. Late in a backflip the head points at the landing at least 0.25 rad better than the chest does. A cork drops the shoulder on the spin's side at least 8 cm, 6 cm more than a flat spin. A flip lands at least 4 cm deeper than a straight air of the same impact. On skis, the skis stay within 0.06 rad of parallel and the pole tips trail behind the grips in a tucked flip.

**Cost.** Posing a frame (animator, cloth springs, bone matrices) took 21 us on average, 30 us at the 95th percentile and 0.21 ms at worst, for either discipline, over a 35 s autopilot run on the real skeleton (Node on the studio machine, scratch benchmark), against the 1 ms budget.

## Effects

| Effect | Rule | Constants (`src/effects/riderEffects.ts`, `trailRibbon.ts`, `src/effects/trailStamps.ts`) |
| --- | --- | --- |
| Edge spray | thrown off the cutting edge of each contact out of the turn (away from the cutting edge, where the rider leans), low, dropping behind. Rate `perSlip x lateral slip` (the horizontal speed across the gear's heading, `lateralSlip`) plus a rooster tail `carveRate x (carveG / fullCarveG)^2 x (1 - sheet)`, scaled down below 8 m/s. Shape by slip angle (`sheet` = smoothstep 7 to 26 degrees): a rooster tail off the rear 30% of the edge in a 0.12 rad fan with an even launch speed (6.5 cm across in a straight-line test), or a sheet off the whole edge in a 0.7 rad fan, ragged and bigger. The physics' carve barely slips (0 to 0.7 m/s at 15 m/s), so the carve's spray comes from its load | pool 640 particles (one draw), `perSlip` 32/s per m/s, `carveRate` 120/s, `fullCarveG` 1.6, life 0.7 s, size 0.13 m (sheet x1.2), launch 0.28 x speed (+-12% tail, +-50% sheet), rise up to 1.8 m/s, carry 0.3 (sheet 0.45), drag 2.6/s, gravity 6 m/s^2 |
| Landing puff | a ring of powder on touchdown with impact > 2 m/s | 10 particles per m/s (max 110), size 0.3 m |
| Track stamps | every grounded physics step, one stamp along the board: width 0.28 m flat narrowing to a 0.05 m carve groove by a 0.9 rad edge, widening with the skid to a 0.3 m smear at a full skid; offset to the edge in the snow; depth 0.035 m per g of load (max 0.08 m), halved by a full skid. Ski: two stamps 0.22 m apart, each 0.08 m flat narrowing to 0.05 m on edge and widening to 0.3 m in a skid. None in the air | `TRACKS` |
| Track ribbon (fallback) | implements the same `SnowTrails` interface as the terrain's pressed-in grooves; multiplies the lit snow by a soft blue groove, fades over 40 s | 4 lines x 420 points, a point every 0.35 m |

The game wires the ribbon as its `SnowTrails` until the terrain provides real grooves; `Game.setTrails()` swaps it.

## Camera and impact feel

| | Rule | Constants (`src/camera/camera.ts`, `src/core/game.ts`) |
| --- | --- | --- |
| Field of view | widens with speed | 60 degrees + 12 at 100 km/h, eased at 2/s |
| Roll | with the rider's lean on the ground | 0.08 x lean, max 0.07 rad, eased at 3/s |
| Shake | trauma (0..1) added on landings (0.07 per m/s of impact) and crashes (0.75); offset and roll are noise x trauma^2; trauma decays | decay 4/s, 0.22 m and 0.035 rad at full trauma, 19 Hz |
| Framing | the view pitches so the rider's chest sits below the centre of the frame: held at 0.22 of the half height in the air (eased in at 7/s from takeoff, out at 2.5/s after landing), and kept between 0.08 and 0.42 at all times. Pitch = elevation to the chest + atan(share x tan(fov / 2)) | `frameAir`, `frameMin`, `frameMax`, `frameIn`, `frameOut`, `chest` 0.9 m |
| Hit-stop | the action holds on landings harder than 7 m/s and on crashes; the camera keeps shaking | 70 ms, 110 ms |

## Skis

Skiing is a second discipline with its own physics table, character, animator and tracks. `?discipline=ski` or the `steez:discipline` window event picks it; a ride starts in the menu's discipline (passed to the `Game` constructor), and a pick made during a ride takes effect at the next restart (`Game.restart()`), where the model, the physics table and the track stamps change together. Bests and results follow the discipline actually ridden (`Session.restart()` takes `Game.modelDiscipline`).

**Physics** (`SKI_PHYS` in `src/physics/physics.ts`, read through `PHYS_BY_DISCIPLINE[rider.discipline]`; same formulas as the board):

| Constant | Ski | Board | Why |
| --- | --- | --- | --- |
| sidecutRadius | 15 m | 7.6 m | a 170 cm ski, R = 15 x cos(edge) |
| maxEdge | 1.05 rad | PHYS | |
| gripG / flatGrip / edgeGrip | 2.9 / 0.5 / 34 | 2.4 / 0.55 / 30 | two edges hold more before they skid |
| skidPivot / maxSkidSlip | 0.5 / 0.26 | 0.6 / 0.3 | |
| dragUpright / dragTuck | 0.0062 / 0.003 | PHYS | a slipperier tuck |
| brakeYaw / brakeEdge / brakePivot / brakeG | 1.3 / 0.55 / 7.5 / 1.25 | PHYS | hockey stop to either side |
| ploughMaxSpeed | 9 m/s | 0 (never) | S below it is a snowplough, above it a hockey stop; chosen when S goes down |
| ploughFriction / ploughDrag / ploughTurn | 0.42 g / 0.25 /s / 1.1 rad/s | 0 | |
| poleLead / poleGap / poleMinSpeed | 0.12 s / 0.45 s / 3 m/s | none | |
| poleAhead / poleOut | 0.35 m / 0.45 m | none | where the tip touches |

- **Edges.** Edge sign = steer sign (+ is the right edges, a right turn). Both skis carve the same arc.
- **Hockey stop.** At speed, S swings the skis across the travel line. The swing goes to the steered side, or else uphill, so the stop also turns the skier out of the fall line.
- **Snowplough.** Below 9 m/s, S eases `plough` (0..1) in at 8/s. This adds `plough x (0.42 g x n_y + 0.25 x speed)` of deceleration and lets the steer turn the skier slowly.
- **Pole plant.** It starts when the steer commits to the other side and the edges will really change over. A steering correction towards the edge already in use is not a turn. The tip touches `poleLead` later, at a point ahead and on the inside of the new turn. The `polePlant` event fires then, the game stamps a dot, and the animator pins the tip there.
- **Grabs.** E or Shift alone grabs a safety. Adding W grabs a tail, and adding S grabs a mute.

**Animation** (`src/character/skiAnimator.ts`, poses in `skiPoses.ts`; the shared machinery is in `animatorCore.ts`):

- **Skis.** Each ski is rigid on its foot bone: the boot toe points along the ski, the sole sits `stack` 4.3 cm above the base and `mount` 4 cm behind centre, and the leg IK reaches it.
- **Stance.** Skis sit 0.22 m apart. The inside ski leads by up to 4 cm in a carve. On a traverse the uphill edges hold.
- **Roll cap.** Each ski's roll against the body is capped by knee bend, using the same `gearTiltMax` as the board.
- **Body.** It banks from the turn actually made (`leanShare` 0.72, `leanMax` 0.55 rad). The chest turns up to 0.7 of the way to the fall line and the hips 0.3, so the skier angulates.
- **Pole plant.** The inside hand swings the tip to the physics' touch point and holds it there for 0.3 s, or until it trails 0.6 m behind, then returns it to carry over 0.22 s. Hand and pole blend as one from the carry to the hold (the grip one pole length from the touch point, towards where the hand wants to be, and the shaft aimed at it) and back, so the tip swings in on an arc. The fingers wrap the grip across the shaft in the body's fore-aft plane, which never lies along the shaft, so the hand cannot turn round the pole mid-plant. A plant is a designed fast move: the arms' sudden speed in one starts no inertialization blend (2026-12-09; before, both shoved the hand 10 cm and turned it up to 142 degrees in a frame).
- **Grabs.** The grabbing hand lets go of its pole and reaches a point on the ski.
- **Poses.** neutral, carveLeft, carveRight, tuck (egg tuck: hands ahead of the face, elbows in front of the knees, pole shafts back along the ribs under the arms with the tips trailing near level), plough (tips in, inside edges down, knees in), hockeyLeft, hockeyRight, charge, pop, air (skis together), safety, mute, tail, landing, wipeout (down on the left hip and side beside the skis, the lower arm flung along the snow, the upper one up with its pole in the air; while crashed the pose's ski yaw and roll twist the skis apart on the snow), getup. Hands and elbows are in the chest frame, so a pose with the chest folded flat (the tuck) places them as if "up" pointed down the skis. Tests on the real skeleton check the tuck's grips and pole lines and the wipeout's pelvis height and ski splay.

**Tracks and spray.** Each ski leaves its own stamp, 0.08 m wide flat (0.05 m on edge, 0.3 m skidding), with the two 0.22 m apart. A snowplough spreads them 0.08 m further, widens each to 0.3 m and makes them 40% shallower. Pole plants leave dots. Spray comes off whichever ski is cutting.

**Autopilot.** The same deterministic plan rides both disciplines. On skis it links carves both ways with a pole plant at each turn, pops an air with a safety grab, lands clean, links two more turns, and spins a 360 with a mute grab.

**Tests** (`tests/unit/ski.test.ts`):

- On a flat plane the travel line's radius matches 15 x cos(edge) within 2%, in both directions, at four edge angles.
- On a 12 degree slope a snowplough from 6 m/s ends below 6 m/s, while coasting reaches above 8. At 15 m/s the brake is a hockey stop.
- Over a 20 s autopilot run, every pole plant lands within 0.3 s of the edges changing onto its side. There are at least 8 plants, on both sides.
- Over a 24 s run with airs, grabs, a wipeout and the get-up, both boot soles stay within 1 cm of their bindings on every frame, and each boot points along its ski.
- A discipline switch swaps the outfit, the physics table and the number of track stamps.
