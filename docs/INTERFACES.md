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
