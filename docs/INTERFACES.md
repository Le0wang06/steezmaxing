# Interfaces

The contracts between systems. The code is in `src/core/interfaces.ts`, plus the few long-standing types named below. Owned by the Technical Director (agent 00): to change a contract, describe the change in your report, and agent 00 makes it.

A system reads another system only through what this page lists. Everything else in another folder is private, even if TypeScript lets you import it.

## Terrain → everyone: `TerrainProvider` (`src/core/interfaces.ts`)

Implemented by the terrain engine (02); read by physics (04), environment (03), effects (09) and the autopilot.

| Method | Returns |
|---|---|
| `getHeight(x, z)` | ground height in metres, matching the drawn triangles under the rider |
| `getNormal(x, z, out)` | unit normal written into `out` (no allocation) |
| `getSlope(x, z)` | degrees from horizontal |
| `getSurfaceType(x, z)` | `'groomed' \| 'packed' \| 'powder' \| 'ice' \| 'rock'` |
| `inBounds(x, z)` | inside the ridable area, with a margin from the loaded edge |

The sim still builds the older `Ground` shape (`heightAt`, `normalAt`, `inBounds`) in `src/physics/sim.ts`. `terrainProviderFrom(ground, surface?)` wraps it, so systems can move over one at a time. Until terrain classifies the snow, every point reports `'packed'`. The plan for surfaces:

- terrain (02) marks rock by slope;
- the race corridor is groomed;
- powder and ice come with snow conditions.

Kickers are part of the ground. Their bumps and normals are added inside the sim's ground, so anything that reads the ground sees them.

## Input → physics: `RiderInput` (`src/physics/physics.ts`)

A plain serialisable struct, one per physics step: `steer` (-1..1), `tuck`, `brake`, `jump` (held to charge, released to pop) and `grab?`. Camera and controls (06) produce it from keyboard, gamepad and touch through `src/camera/devices.ts`; the autopilot produces it too. Ghost tapes store it run-length encoded (`src/gameplay/ghost.ts`), so any new field must be packable, and any physics change that alters a replayed run bumps `PHYSICS_VERSION`.

## Physics → everyone: `RiderState` and `RiderEvent` (`src/physics/physics.ts`)

Owned by physics (04). Everyone else reads it and never writes it. The animation reads these fields:

- `pos`, `vel`, `heading`, `mode` (`ground | air | crashed`);
- `edge` (radians, + is the toe edge), `lean`, `carveG`, `skid`;
- `stance`, `tuck`, `brake`, `plough`, `brakeSide`, `turnSide`, the pole fields, `crouch`, `charge`, `windup`;
- `airTime` and the spin and grab fields.

Physics may add fields. It never renames or removes one without the Technical Director, because the character, camera, effects and gameplay read them.

`RiderEvent` (`land`, `crash`, `polePlant`, trick events) is the only way other systems learn that something happened during a step. The frame loop collects the events of every step in a frame and hands them on.

## Tricks: flips, corks and air control (phase 2 contract)

Set by the Technical Director on 9 December 2026. The fields exist in `src/physics/physics.ts` with neutral values; physics (04) gives them their behaviour, and the other systems build against them as written here.

**Input.** `RiderInput.pitch` (-1..1, optional): +1 asks for a front flip (the nose goes down first), -1 for a back flip.
- In the air it drives the flip. On the ground, held while charging an ollie, it winds a flip up, the way a held steer winds up a spin today.
- Keyboard: W and S send it in the air, and in the air they do not also send `tuck` or `brake`. A/D still spin. Spin and flip together make the off-axis tricks (cork, rodeo, misty).
- Camera and controls (06) map it for keyboard, gamepad and touch, and choose how the six grabs stay reachable now that W and S flip.
- Ghost tapes pack it, and `PHYSICS_VERSION` goes to 3 (game systems, 10).

**State** (all zero or identity on the ground and reset at take-off):
- The axes are the rider's body axes, because a snowboarder stands sideways (corrected 9 December, 01:20 UTC).
- `flip`, `flipRate`: the rider's somersault this air, about the body's shoulder-to-shoulder axis: the board's length axis on a snowboard, the skis' width axis on skis. Radians and rad/s; + is a front flip (the head goes forward over the chest side). A snowboard backflip therefore reads as a wheel from the chase camera behind, as real ones do.
- `roll`, `rollRate`: the rider's cartwheel, about the chest-to-back axis: the board's width axis on a snowboard (+ = the nose goes down, a tamedog; - = a wildcat), the skis' length axis on skis (a side flip, + = toward the rider's right).
- `airTilt` {x, y, z, w}: the whole rider's rotation in the heading frame, applied after the heading: drawn rotation = yaw(heading) * airTilt. It carries the flip and the roll. The yaw spin stays in `heading` and `spin`, as before.
- The pivot is `PHYS.comHeight` above `pos` along world up (the centre of mass; physics adds the constant). `pos` stays where the feet would be with no tilt, so the pivot's path is the same ballistic path as today. Touchdown is judged where the rotated board meets the snow.
- `tight` (0..1): how compact the body is. Holding a grab or a tuck pulls it in; the angular momentum set at take-off is kept, so tighter turns faster and opening up slows the rotation before the landing.

**Events.** The land event gains `flipDeg` and `rollDeg` (signed, rounded to 180, on the body axes above), `takeoffStance` (+1 natural, -1 switch), `inversions` (times the head went below the board), `offAxis` (a spin and a flip ran together) and `spinSignedDeg` (+ is frontside for the stance at take-off). The crash event gains `flipDeg`, and a flip short of upright crashes with the reason `'under-rotated'`. All are optional on the type, so events built elsewhere stay valid; the physics always sets them.

**Landing.** Clean needs the board's up within a tolerance of the slope normal after any whole number of flips, and the board on the travel line forward or switch within `cleanLandingDeg`. A flip short of upright is a crash. The tolerances follow the realism setting, as the spin ones do.

**Frame view.** `RiderFrame` blends any {x, y, z, w} field as a rotation (normalised lerp the short way round), and gives the latest value exactly at alpha 1.

**Who reads what.**
- Character (05) rotates the drawn rider by `airTilt` about the pivot and poses the body from `tight`, `flipRate`, `rollRate` and `spinRate`.
- Camera (06) frames the pivot and keeps the horizon level through flips. The view never rolls or pitches with the rider.
- Game systems (10) name and score the trick from the land event.

## Frame loop → per-frame systems: `FrameView` (`src/core/interfaces.ts`)

Each frame the loop builds one view of the rider for the character, camera, effects and HUD:

- `rider`: the last two physics states blended by `alpha`. Positions, velocity, heading (along the shortest arc), edge, lean and the other continuous fields are interpolated; mode, events and flags come from the latest step.
- `alpha` (0..1): where this frame falls between the two steps.
- `dt`: game seconds since the last frame (0 while paused or in hit-stop).

Readers treat the view as read-only and don't keep it after the frame. It may be a reused object. This is what makes motion smooth at 60, 120 or 144 Hz, when the 120 Hz physics doesn't line up with the display.

The view doesn't exist yet. In phase 1 the camera and controls agent (06) is authorized to build it in `src/core/game.ts`; until then the per-frame systems read `sim.rider` directly.

## Character: `RiderModel` (`src/character/rider.ts`)

`update(rider, groundNormal, dt, ground, timeToLand)` poses and places the rider for this frame. `contacts` gives the board or ski contact points that effects use for spray. The model reads only the fields listed under RiderState above.

## Effects: `SnowTrails` (`src/effects/snowTrailsApi.ts`)

`stamp(TrailStamp)`, `follow(x, z)` and `clear()`. The frame loop stamps the contacts of every physics step (`src/effects/trailStamps.ts`). The terrain material reads the trail map to draw grooves.

## Graphics quality

Call `setGraphicsQuality('auto' | 'low' | 'medium' | 'high')` (`src/rendering/quality.ts`), send the `steez:quality` window event, or use `?quality=` in the URL. Every system that scales with quality reads the current level from `quality.ts`; none keeps its own setting.

## Window events

| Event | Payload (`detail`) | Sent by | Heard by |
|---|---|---|---|
| `steez:spawn` | `{ lat, lon, name?, peak? }`, a place to ride | globe, picker | `src/main.ts` |
| `steez:ride-ready` | none: the first frame of a ride is on screen | `src/main.ts` | globe, tests |
| `steez:open-globe` | optional `{ lat, lon }` to open over | menu, pause | globe |
| `steez:globe-closed` | none | globe | `src/main.ts` |
| `steez:discipline` | `'snowboard' \| 'ski'` | menu, settings | game, globe |
| `steez:quality` | `'auto' \| 'low' \| 'medium' \| 'high'` | settings | rendering |
| `steez:prefetch` | `{ lat, lon }`, start fetching tiles | picker, globe hover | geospatial prefetch |

## Debug hook: `window.__steez`

Tests and recording specs drive the game through `window.__steez`. It reads the rider and race state, the kickers and the sun, and switches the autopilot. It's a test interface: agents may add read-only entries for their system and must not remove ones that tests use.

## Mountain data package (`src/geospatial/mountainTypes.ts`)

`MountainData` is the record for each curated mountain: id, name, region, group, country, kind, aliases, the summit (lat, lon, elevation), the start (lat, lon, heading, vertical, slopes, line length), the terrain centre and the source. In phase 1 the geospatial agent (01) extends it with piste, lift and boundary data. Every new field is optional, so the existing 55 keep working.

### Downhill replay version 8

A landing may report `retained`, the fraction of velocity along the slope kept after impact. Clean exits above 94% earn a progressive style bonus up to 8%. Missing values leave legacy event scores unchanged. Tapes from earlier physics versions cannot reliably replay the new edge and landing behaviour. The tape loader ignores them without deleting personal bests.

The starter line screens passive jumps at 14, 20 and 26 m/s against the local ground and trees. This estimates a straight approach without a charged pop. It does not guarantee clearance on a diagonal approach or with extra lift.
