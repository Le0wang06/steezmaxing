# steezmaxing plan

Pick a real mountain, or drop a pin anywhere, and ride it on a snowboard in the browser. An original game in the snowboarding genre with its own look.

## How the terrain works

1. Turn the chosen latitude and longitude into map tiles at a fixed zoom.
2. Fetch the elevation tiles from [Terrain Tiles on AWS](https://registry.opendata.aws/terrain-tiles/) (`terrarium/{z}/{x}/{y}.png`, served with CORS, so the browser fetches them directly).
3. Decode each pixel to metres: `R * 256 + G + B / 256 - 32768`.
4. Stitch the tiles into one heightmap and build the mountain mesh from it.
5. Sample heights exactly on the rendered triangles, so the rider sits on the surface you see.

## Stack

- Vite + TypeScript + Three.js. The HUD and menu are plain DOM.
- Our own arcade snowboard physics on the heightfield.
- Vitest for terrain math and physics, Playwright for a browser smoke test.

## Milestones

1. **Scaffold**: Vite, TypeScript, Three.js, tests, README with credits.
2. **Real terrain**: tile math, fetch, decode, stitch, mesh. Preset mountains, each checked against its known summit height. An "any peak" box for latitude and longitude.
3. **Looks**: snow and rock by slope, sun, sky, fog and haze, instanced conifers below the tree line.
4. **Rider and feel**: carve, tuck, brake, ollie, spins in the air, clean landings or wipeouts, respawn at the top.
5. **Camera, HUD and menu**: chase camera, speed, altitude, vertical drop, trick callouts and score, mountain picker.
6. **Checks**: unit tests, a browser smoke test with no console errors, a frame-time reading, a recorded run.

## Later

- Streamed terrain chunks with level of detail, for whole resorts.
- Real ski runs and lifts from OpenStreetMap.
- Snow spray, a better rider with animation, touch controls.
- Leaderboards, ghost replays, multiplayer.
