# Performance budget

What "smooth" means for steezmaxing, on which machines, and how it is measured. Owned by the Technical Director (agent 00); the performance agent (11) keeps the measurements current.

## Reference devices

| Device | Preset | Target | Measured how |
|---|---|---|---|
| **Studio machine**: the development laptop (Apple silicon, Pro-class GPU, 120 Hz display), Chrome stable | high | every frame inside the display interval at 120 Hz; p99 frame time ≤ 12 ms | headed Chrome on the GPU, scripted 60 s ride |
| **Reference laptop**: an integrated-GPU laptop from 2020 or later (Apple M1, or Intel Iris Xe class), 1080p | medium | 60 FPS: p95 ≤ 16.7 ms, p99 ≤ 25 ms | not measurable in the studio yet; agent 11 estimates it by limiting render scale and checks on a real device before a release |
| **Floor**: any machine without a GPU (SwiftShader software rendering) | low | playable: game speed ≥ 0.92 of real time | headless Chromium with SwiftShader, `tests/e2e/perf.spec.ts`, 3 runs |

The game speed is game time over wall time. Below 1, the 120 Hz physics can't keep up, and the game slows down instead of dropping steps.

## Frame budget at 60 FPS (16.7 ms)

| Work | Budget |
|---|---|
| Physics steps (2 per frame at 60 Hz, 120 Hz step) | ≤ 1.0 ms |
| Frame view, character pose, camera, effects, HUD | ≤ 2.0 ms |
| Terrain streaming on the main thread (uploads only; building happens in the worker) | ≤ 1.5 ms in any frame |
| Render submit (CPU) | ≤ 3.0 ms |
| GPU | ≤ 10 ms at the device's preset |
| Headroom | the rest |

No single frame takes over 50 ms once the first ride has started. A loading hitch counts against this too, including compiling shaders, uploading a tile, or the first use of an effect.

## Size budget

| Asset | Budget (gzip) |
|---|---|
| Game code (index chunk) | ≤ 120 kB |
| three.js chunk | ≤ 180 kB |
| Rider and gear models together | ≤ 600 kB |
| Everything needed before the first ride, apart from elevation tiles | ≤ 1.2 MB |

Vite warns above 900 kB per chunk, and the build must not warn.

## Draw calls and memory

- Draw calls in a ride: high ≤ 150, medium ≤ 100, low ≤ 60.
- GPU memory after 5 minutes of riding stays within 10% of what it was after 1 minute. A steady climb is a leak.
- JS heap: no growth over 5 minutes of riding beyond what the terrain cache is allowed to hold.

## Where we are (December 2026, before phase 1)

- Build: index 297.5 kB (103.7 kB gzip), three.js 688 kB (172.5 kB gzip), globe 71 kB.
- High preset on the studio machine: about 4.8 ms render time. That's the gear agent's number, measured before the merge.
- Low on SwiftShader: game speed 0.84-0.95. Different runs disagree, so the 0.92 floor isn't proven.
- Known source of judder: the frame loop draws the latest physics step without blending, so at display rates other than 60 and 120 Hz the rider advances unevenly. Phase 1 fixes it with the FrameView blend (see INTERFACES).
