# Architecture

How steezmaxing fits together, and why it is built this way. Owned by the Technical Director (agent 00). Contracts between systems are in [INTERFACES.md](INTERFACES.md), and who owns what is in [AGENTS.md](../AGENTS.md).

## One frame

```
input devices ──► RiderInput ──► physics step (fixed 120 Hz, 0..n per frame)
                                      │ reads TerrainProvider (terrain + kickers)
                                      ▼
                       RiderState (latest) + RiderState (previous)
                                      │ blended by alpha in src/core/game.ts
                                      ▼
                                  FrameView
          ┌──────────────┬────────────┼─────────────┬──────────────┐
      character        camera       effects       gameplay        HUD
   (pose, model)   (chase, FOV)  (spray, sound,  (gates, combo,  (speed,
                                    tracks)        goals)         score)
                                      ▼
                              rendering (one draw)
```

- **The physics step is fixed at 120 Hz** (`SIM_DT` in `src/physics/sim.ts`). It is deterministic, allocates nothing, and imports no Three.js, so it also runs in Node: the mountain checks and the autopilot simulations ride the real physics on real tiles without a browser.
- **Everything else runs once per rendered frame.** It reads a frame view of the rider, never the physics internals.
- **The frame loop lives in `src/core/game.ts`.** It runs input, the physics steps, events and the frame view, then hands off to each system's update.
- **Window events** carry the hand-offs between the game and the globe: `steez:spawn`, `steez:ride-ready`, `steez:open-globe`, `steez:globe-closed`, `steez:discipline`, `steez:quality`, `steez:prefetch`. INTERFACES lists their payloads.

## Folders

| Folder | System (agent) | What lives there |
|---|---|---|
| `src/core/` | Technical Director (00) | frame loop, shared contracts, shared helpers (`rng`, `text`, `discipline`) |
| `src/geospatial/` | 01 | tile maths, terrarium decoding, tile fetch and prefetch, lat/lon to world, the curated mountains, the start search |
| `src/terrain/` | 02 | the terrain worker and bake, the heightmap, tile fields, streaming plan, terrain meshes and the streamer |
| `src/environment/` | 03 | forest, race corridor, kickers (surface and mesh), gates and finish, groomed course |
| `src/physics/` | 04 | rider physics, the sim, the autopilot and the line it rides |
| `src/character/` | 05 | rig, poses, animators, IK, outfit, rider and gear assets, board model, the pose studio |
| `src/camera/` | 06 | chase camera, keyboard, gamepad and touch input |
| `src/rendering/` | 07 | world scene, quality levels, post, sky, atmosphere, grade, terrain material, sun choice |
| `src/ui/`, `src/globe/` | 08 | screens, picker, HUD, onboarding, focus, the globe |
| `src/effects/` | 09 | audio, spray, snow trails and ribbons, trail stamps |
| `src/gameplay/` | 10 | race run and session, course layout, tricks scoring, goals, records, ghost tapes, settings |
| `src/performance/` | 11 | frame-time probes, benchmarks, the adaptive quality governor (as they are built) |
| `tests/` | 12, and each agent for its own system | Vitest unit tests, Playwright end-to-end, stills and recording specs |
| `tools/` | 01, 04, 05 | the mountain importer, physics debugging, the Blender gear build |
| `public/` | 05, 08 | `models/` (rider and gear glTF), `globe/` (earth textures, mountain list) |

Static assets stay in `public/` because Vite serves that folder as is. It plays the part of the `assets/` folder in the studio plan.

## Conventions

- **Units and axes.** Metres, seconds, radians in code (degrees only in names that say so, like `slopeDeg`). World x grows east, z grows south, y is altitude above sea level. The origin is the centre sample of the terrain window loaded for the current mountain.
- **Imports.** Relative, with the `.ts` extension. Import another system only through what INTERFACES lists as its public exports.
- **No allocation in hot paths.** The physics step, terrain reads and per-frame updates reuse scratch objects. A `new Vector3()` in a per-frame function is a bug.
- **Determinism.** Physics, kicker placement, start search and forest placement are pure functions of their inputs, with seeded randomness (`src/core/rng.ts`). The same mountain always gives the same course, trees and jumps, and a stored input tape always replays the same run.
- **Strict TypeScript.** The `tsconfig.json` settings include `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess`. No `any`, no `@ts-ignore`.
- **Commits.** One idea per commit, a message that says what changed and why, and the author identity the repo is configured with.

## Technology choices

The studio plan suggests a stack. This is what we use, and why it differs where it does.

| Area | Suggested | Chosen | Why |
|---|---|---|---|
| Language | TypeScript | TypeScript 7, strict | |
| Rendering | Three.js | Three.js 0.187 | |
| Graphics backend | WebGPU / WebGL 2 | WebGL 2 now | Our shaders are GLSL patched into Three.js materials, and WebGL 2 runs everywhere. Agent 07 may prototype WebGPU and TSL behind a quality flag. Moving over has to earn its cost in frame time or looks. |
| Website framework | React + Vite | Vite, plain DOM for the UI | The menus and HUD are about 1,000 lines of DOM code and load instantly. React would add about 45 kB gzip and a second rendering model next to the game loop. Agent 08 may propose it if the interface outgrows plain DOM. |
| Physics | Rapier WASM + custom controller | Custom controller | Riding is a board on a heightfield, which a rigid-body engine doesn't model well. The custom step is deterministic and runs in Node for the checks. Rapier (a large WASM download) is an option only for props that need rigid bodies, such as a crash ragdoll or lift chairs. |
| Terrain processing | Python + GDAL + Rasterio | TypeScript, in the browser and in `tools/` | Elevation comes live from AWS Terrain Tiles for any point on Earth, so there's no offline DEM step. GDAL becomes an offline option in `tools/` if agent 01 adds finer local elevation sources for curated mountains. |
| Geographical data | DEM + OpenStreetMap | DEM now, OpenStreetMap next | Piste, lift and boundary data from OpenStreetMap (ODbL, attribution required) is agent 01's phase 1 work, imported offline per curated mountain. |
| Models and animation | Blender + glTF | Blender 5.3 headless + glTF | Built from committed Python scripts in `tools/character/blender/`, compressed with meshopt. |
| Shaders | TSL | GLSL in Three.js materials | See graphics backend. |
| Audio | Web Audio API | Web Audio API | |
| Game state | Zustand | Plain TypeScript classes and window events | Game state is a handful of classes owned by the frame loop. A store library would add a second source of truth. |
| Backend | Supabase | None yet | Phase 3, after the riding is fun. It needs an account and the Game Director's approval. |
| Asset storage | Cloudflare R2 | Static hosting next to the game | Phase 3, when assets outgrow the static host. |
| Testing | Playwright + Vitest | Playwright 1.61 + Vitest | |
| Parallel development | Git worktrees | Git worktrees, one per agent | |

## Where the data comes from

- **Elevation:** [Terrain Tiles on AWS](https://registry.opendata.aws/terrain-tiles/), terrarium encoding, zoom 13 near and 10 far. Attribution is in the README.
- **Curated mountains:** Wikidata (CC0) for summit coordinates and heights, with starts searched on the real tiles by `tools/mountain-importer/`.
- **The globe:** Blue Marble and Sentinel-2 2016 imagery. [GLOBE.md](GLOBE.md) has the licences.
- **The rider:** Quaternius Universal Base Characters (CC0), with gear modelled in Blender from our own scripts. [ART.md](ART.md) has the details.
