# steezmaxing

Snowboard and ski real mountains in your browser. Pick one of about fifty famous peaks and ski areas from every continent with snow, or drop a pin anywhere on Earth, and ride it within seconds. Nothing to install.

The terrain is built live from real elevation data, so every mountain is the shape it is in real life.

Status: first playable. See [docs/PLAN.md](docs/PLAN.md) for what is being built and in what order.

## Run it

```bash
npm install
npm run dev        # http://localhost:5180
```

### Whistler free ride

[Start the local run](http://localhost:5180/?peak=whistler&mode=free&discipline=snowboard&quality=medium). Follow the orange flags over the crest. Hold W to tuck and use A or D to carve. Hold Space, then release at a blue lip. Release W before the pop for a level jump, or keep it held to flip. Hold J in the air for an Indy. Brake with S. Esc opens pause and landing settings.

Free ride uses a wider chase view to show the next landing. Race keeps the closer gate view. The real mountain tiles require a network connection.

Optional URL parameters: `?peak=mount-hood` (the id of any curated mountain, such as `whistler`, `matterhorn` or `aoraki`; the full list is in [docs/MOUNTAINS.md](docs/MOUNTAINS.md)) starts that mountain straight away, `?lat=46.5582&lon=8.5612` starts any spot, `?mode=free` rides without gates or finish penalties, `?discipline=ski` rides on skis, `?autopilot=1` lets the built-in autopilot ride, `?quality=low|medium|high|auto` fixes the graphics level (the default, `auto`, starts high, or low on a software renderer, and steps down if frames run long), and `?globe=1` opens the world map on load (the same as the menu's "Explore the globe"). `STEEZ_PORT=5182 npm run test:e2e` runs the browser tests against another port.

## How a run works

Race mode (the default) lays gates down the fall line to a finish about 2,000 m below the start. A missed gate adds 5 s; two to four snow kickers per course give air to land tricks off, and a clean landing off one takes 0.5 s off the time; landed tricks score through a combo that grows to x4 and ends on a wipeout. The results show your time, score, personal bests, stats and three goals per mountain. Every rule and number is in [docs/GAMEPLAY.md](docs/GAMEPLAY.md).

## Controls

| Key | Gamepad | Does |
| --- | --- | --- |
| A / D or ← / → | left stick | carve; spin in the air |
| W or ↑ | stick up or RT | tuck (faster, turns less) |
| S or ↓ | stick down or LT | brake (on skis: a snowplough when slow, a hockey stop when fast) |
| hold Space | hold A | charge an ollie, release to pop; hold A / D while charging to wind up a spin |
| E or Shift (in the air) | B or X | grab: indy; with W a method, with S a melon (on skis: safety; with W a tail, with S a mute). Held grabs score more and steady the spin |
| R | Y | back to the top |
| Esc or P | Start | pause |
| Enter |  | ride again from the results |
| 1 to 5 (on the menu) |  | ride Whistler, the Breithorn, Mont Blanc, Mount Hood or Mount Fuji; the picker's search box takes the rest |

On a phone held sideways, touch controls appear: a steering pad on the left, Ollie, Tuck, Brake and Grab on the right.

Land with the board lined up with where you are going (either way round) or you wipe out.

## How it works

The code is split into one folder per system, each with one owner. [AGENTS.md](AGENTS.md) has the ownership map and the rules, [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains how the systems fit together, and [docs/INTERFACES.md](docs/INTERFACES.md) holds the contracts between them.

- `src/core/`: the frame loop (a fixed 120 Hz physics step), the shared interfaces, the shared helpers.
- `src/geospatial/`: lat/lon to web-mercator tiles, terrarium decoding (`R * 256 + G + B / 256 - 32768` metres), the curated mountains, and the start search.
- `src/terrain/`: a module worker fetches, decodes and bakes each tile (normals, occlusion, the mountain's own shadow, quadtree meshes). The world streams around the rider; the physics heightmap (641 x 641 samples) is rebuilt as they go, and `Heightmap.heightAt()` samples exactly the triangles drawn under the rider.
- `src/environment/`: the forest, the race corridor, kickers, gates and the groomed course.
- `src/physics/`: the rider physics (pure, fixed 120 Hz step) and the deterministic autopilot. See [docs/MOVEMENT.md](docs/MOVEMENT.md).
- `src/character/`: the rider model, gear, outfit, the pose library and the procedural animator (two-bone IK on the real skeleton). See [docs/CHARACTER.md](docs/CHARACTER.md) and [docs/ART.md](docs/ART.md).
- `src/camera/`: the chase camera and every input device (keyboard, gamepad, touch).
- `src/rendering/`: the Three.js scene, the snow, rock and forest shader, the physically based sky and aerial perspective, post-processing and the graphics quality levels. See [docs/RENDERING.md](docs/RENDERING.md).
- `src/ui/` and `src/globe/`: the menus, the mountain picker, the HUD and the globe.
- `src/effects/`: sound, spray and the tracks left in the snow.
- `src/gameplay/`: races, the combo, goals, personal bests, settings and the stored ghost tapes. See [docs/GAMEPLAY.md](docs/GAMEPLAY.md).
- `tools/`: the mountain importer (`tools/mountain-importer/`), the Blender gear build (`tools/character/`) and physics debugging (`tools/physics/`).

## Checks

```bash
npm run typecheck
npm test                 # unit tests (Vitest)
npm run build
npm run check:peaks      # fetches each original preset's tiles, compares the decoded summit to the known height
npm run check:mountains  # every curated mountain: summit, start, race course, and the autopilot riding it to the finish
npm run test:e2e         # Playwright smoke test against the dev server (needs Playwright's Chromium)
```

`npm run sim:autopilot -- mount-hood 20` runs the autopilot on real terrain in Node and prints what happens.

Recording an autopilot run frame by frame (paused clock, 30 fps):

```bash
RECORD_DIR=/tmp/steez-frames RECORD_PEAK=mount-hood RECORD_SECONDS=20 npx playwright test record
ffmpeg -framerate 30 -i /tmp/steez-frames/%05d.png -c:v libx264 -crf 18 -pix_fmt yuv420p -movflags +faststart run.mp4
```

Close-up stills of every rider pose from the dev-only studio page (`/studio.html?pose=heelside` in `npm run dev`):

```bash
STILLS_DIR=/tmp/steez-stills npx playwright test rider-stills
```

The rider model is built from the CC0 source by `node tools/character/build-rider-model.ts <Superhero_Male_FullBody.gltf> <skin.jpg>` (see docs/CHARACTER.md).

## Credits

Rider base body: [Universal Base Characters](https://quaternius.itch.io/universal-base-characters) by Quaternius, CC0 (public domain). Outfit, board, animation and materials are made in this repo.

The world uses no textures or downloaded art: snow, rock, forest, sky and trees are all drawn from code.

Elevation data: [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) on AWS, made by Mapzen from SRTM, GMTED2010, ETOPO1, NED, CDEM, ArcticDEM and other sources listed in [tilezen/joerd attribution](https://github.com/tilezen/joerd/blob/master/docs/attribution.md).

Pistes, terrain parks, lifts and run names (`public/mountains/`, `public/trails/`): © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, available under the [Open Database Licence](https://opendatacommons.org/licenses/odbl/). The files in those folders are ODbL databases.

World map (see [docs/GLOBE.md](docs/GLOBE.md)):

- Globe imagery: NASA Blue Marble and VIIRS Black Marble. We acknowledge the use of imagery provided by services from NASA's Global Imagery Browse Services ([GIBS](https://nasa-gibs.github.io/gibs-api-docs/)), part of NASA's Earth Science Data and Information System (ESDIS).
- Close-up imagery: [Sentinel-2 cloudless 2016](https://cloudless.eox.at) by EOX IT Services GmbH, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Contains modified Copernicus Sentinel data 2016. EOX licenses its 2017 and later cloudless imagery for non-commercial use only; the 2016 layer used here is CC BY 4.0 per EOX's WMTS capabilities file. Check this again before any paid release.
- Mountain, ski area and ski town list, and the heights and coordinates of the curated mountains: [Wikidata](https://www.wikidata.org), CC0.
- Place search: [Nominatim](https://nominatim.openstreetmap.org), data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, ODbL.
