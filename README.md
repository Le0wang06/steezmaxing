# steezmaxing

Snowboard real mountains in your browser. Pick a peak, or drop a pin anywhere on Earth, and ride it within seconds. Nothing to install.

The terrain is built live from real elevation data, so every mountain is the shape it is in real life.

Status: first playable. See [docs/PLAN.md](docs/PLAN.md) for what is being built and in what order.

## Run it

```bash
npm install
npm run dev        # http://localhost:5180
```

Optional URL parameters: `?peak=mount-hood` (or `whistler`, `breithorn`, `mont-blanc`, `mount-fuji`) starts a preset straight away, `?lat=46.5582&lon=8.5612` starts any spot, and `?autopilot=1` lets the built-in autopilot ride.

## Controls

| Key | Does |
| --- | --- |
| A / D or ← / → | carve; spin in the air |
| W or ↑ | tuck (faster, turns less) |
| S or ↓ | brake |
| hold Space | charge an ollie, release to pop; hold A / D while charging to wind up a spin |
| E or Shift (in the air) | grab: indy; with W a method, with S a melon. Held grabs score more and steady the spin |
| R | back to the top |
| Esc | menu |

Land with the board lined up with where you are going (either way round) or you wipe out.

## How it works

- `src/terrain/`: lat/lon to web-mercator tiles, terrarium decoding (`R * 256 + G + B / 256 - 32768` metres), stitching into one heightmap (zoom 13, 641 x 641 samples, about 8.5 km square), a coarser zoom 10 backdrop for distant peaks, the start spot and the forest. `Heightmap.heightAt()` samples exactly the triangles the mesh draws.
- `src/game/`: the rider physics (pure, fixed 120 Hz step), scoring, the deterministic autopilot, the chase camera.
- `src/render/`: Three.js meshes, the snow and rock shader, sky, trees and rider.
- `src/character/`: the rider's outfit (skinned shells built from the base body), the pose library and the procedural animator (two-bone IK on the real skeleton). See [docs/CHARACTER.md](docs/CHARACTER.md) and [docs/MOVEMENT.md](docs/MOVEMENT.md).

## Checks

```bash
npm run typecheck
npm test                 # unit tests (Vitest)
npm run build
npm run check:peaks      # fetches each preset's tiles, compares the decoded summit to the known height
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
STILLS_DIR=/tmp/steez-stills npx playwright test stills
```

The rider model is built from the CC0 source by `node scripts/build-rider-model.ts <Superhero_Male_FullBody.gltf> <skin.jpg>` (see docs/CHARACTER.md).

## Credits

Rider base body: [Universal Base Characters](https://quaternius.itch.io/universal-base-characters) by Quaternius, CC0 (public domain). Outfit, board, animation and materials are made in this repo.

Elevation data: [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) on AWS, made by Mapzen from SRTM, GMTED2010, ETOPO1, NED, CDEM, ArcticDEM and other sources listed in [tilezen/joerd attribution](https://github.com/tilezen/joerd/blob/master/docs/attribution.md).
