# steezmaxing

Snowboard and ski real mountains in your browser. Pick one of about fifty famous peaks and ski areas from every continent with snow, or drop a pin anywhere on Earth, and ride it within seconds. Nothing to install.

The terrain is built live from real elevation data, so every mountain is the shape it is in real life.

Status: first playable. See [docs/PLAN.md](docs/PLAN.md) for what is being built and in what order.

## Run it

```bash
npm install
npm run dev        # http://localhost:5180
```

Optional URL parameters: `?peak=mount-hood` (the id of any curated mountain, such as `whistler`, `matterhorn` or `aoraki`; the full list is in [docs/MOUNTAINS.md](docs/MOUNTAINS.md)) starts that mountain straight away, `?lat=46.5582&lon=8.5612` starts any spot, `?mode=free` rides without gates or a clock, `?discipline=ski` rides on skis, `?autopilot=1` lets the built-in autopilot ride, `?quality=low|medium|high|auto` fixes the graphics level (the default, `auto`, starts high, or low on a software renderer, and steps down if frames run long), and `?globe=1` opens the world map on load (the same as the menu's "Explore the globe"). `STEEZ_PORT=5182 npm run test:e2e` runs the browser tests against another port.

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

- `src/terrain/`: lat/lon to web-mercator tiles, terrarium decoding (`R * 256 + G + B / 256 - 32768` metres), the start spot and the forest. A module worker fetches and decodes tiles and bakes each one (normals, occlusion, the mountain's own shadow, forest, quadtree meshes). The world streams around the rider, so a run is not limited to the 8.5 km square loaded at the start; the physics heightmap (641 x 641 samples) is rebuilt around the rider as they go. `Heightmap.heightAt()` samples exactly the triangles drawn under the rider.
- `src/game/`: the rider physics (pure, fixed 120 Hz step), scoring, the deterministic autopilot, the chase camera.
- `src/render/`: Three.js scene, the streamed terrain and its snow, rock and forest shader, the physically based sky and aerial perspective, trees, tracks in the snow, post-processing and graphics quality levels, and the rider. See [docs/RENDERING.md](docs/RENDERING.md).
- `src/character/`: the rider's outfit (skinned shells built from the base body), the pose library and the procedural animator (two-bone IK on the real skeleton). See [docs/CHARACTER.md](docs/CHARACTER.md) and [docs/MOVEMENT.md](docs/MOVEMENT.md).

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

The rider model is built from the CC0 source by `node scripts/build-rider-model.ts <Superhero_Male_FullBody.gltf> <skin.jpg>` (see docs/CHARACTER.md).

## Credits

Rider base body: [Universal Base Characters](https://quaternius.itch.io/universal-base-characters) by Quaternius, CC0 (public domain). Outfit, board, animation and materials are made in this repo.

The world uses no textures or downloaded art: snow, rock, forest, sky and trees are all drawn from code.

Elevation data: [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) on AWS, made by Mapzen from SRTM, GMTED2010, ETOPO1, NED, CDEM, ArcticDEM and other sources listed in [tilezen/joerd attribution](https://github.com/tilezen/joerd/blob/master/docs/attribution.md).

World map (see [docs/GLOBE.md](docs/GLOBE.md)):

- Globe imagery: NASA Blue Marble and VIIRS Black Marble. We acknowledge the use of imagery provided by services from NASA's Global Imagery Browse Services ([GIBS](https://nasa-gibs.github.io/gibs-api-docs/)), part of NASA's Earth Science Data and Information System (ESDIS).
- Close-up imagery: [Sentinel-2 cloudless 2016](https://cloudless.eox.at) by EOX IT Services GmbH, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Contains modified Copernicus Sentinel data 2016. EOX licenses its 2017 and later cloudless imagery for non-commercial use only; the 2016 layer used here is CC BY 4.0 per EOX's WMTS capabilities file. Check this again before any paid release.
- Mountain, ski area and ski town list, and the heights and coordinates of the curated mountains: [Wikidata](https://www.wikidata.org), CC0.
- Place search: [Nominatim](https://nominatim.openstreetmap.org), data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, ODbL.
