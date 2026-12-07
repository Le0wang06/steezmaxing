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
| hold Space | charge an ollie, release to pop |
| R | back to the top |
| Esc | menu |

Land with the board lined up with where you are going (either way round) or you wipe out.

## How it works

- `src/terrain/`: lat/lon to web-mercator tiles, terrarium decoding (`R * 256 + G + B / 256 - 32768` metres), stitching into one heightmap (zoom 13, 641 x 641 samples, about 8.5 km square), a coarser zoom 10 backdrop for distant peaks, the start spot and the forest. `Heightmap.heightAt()` samples exactly the triangles the mesh draws.
- `src/game/`: the rider physics (pure, fixed 120 Hz step), scoring, the deterministic autopilot, the chase camera.
- `src/render/`: Three.js meshes, the snow and rock shader, sky, trees and rider.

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

## Credits

Elevation data: [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) on AWS, made by Mapzen from SRTM, GMTED2010, ETOPO1, NED, CDEM, ArcticDEM and other sources listed in [tilezen/joerd attribution](https://github.com/tilezen/joerd/blob/master/docs/attribution.md).

World map (see [docs/GLOBE.md](docs/GLOBE.md)):

- Globe imagery: NASA Blue Marble and VIIRS Black Marble. We acknowledge the use of imagery provided by services from NASA's Global Imagery Browse Services ([GIBS](https://nasa-gibs.github.io/gibs-api-docs/)), part of NASA's Earth Science Data and Information System (ESDIS).
- Close-up imagery: [Sentinel-2 cloudless 2016](https://cloudless.eox.at) by EOX IT Services GmbH, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Contains modified Copernicus Sentinel data 2016.
- Mountain and ski area list: [Wikidata](https://www.wikidata.org), CC0.
- Place search: [Nominatim](https://nominatim.openstreetmap.org), data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, ODbL.
