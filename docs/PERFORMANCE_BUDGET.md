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

## Where we are (8 December 2026, phase 1)

Measured by agent 11 with `PERF=1 npx playwright test perf -g benchmark`: an autopilot race on the Matterhorn, timed from the first ridden frame. The studio machine is the one described above (Apple silicon, Metal through ANGLE, 120 Hz screen), headed Chromium. High runs at 1512x860 CSS pixels at device pixel ratio 2, the others at 1920x1080 at ratio 1. Other agents' builds and tests were running at the same time (load average 4 to 19), so treat single runs as noisy. "Before" is commit 8010911 plus the probe; "after" includes the warm-up, the bloom change and the governor change.

| Studio machine, 60 s ride | Runs | p50 | p95 | p99 | Worst frame | Frames over 50 ms | Game speed |
|---|---|---|---|---|---|---|---|
| High, before | 3 | 8.3-8.8 ms | 16.7-17.3 ms | 17.5-17.7 ms | 224-325 ms (the first ridden frame) | 1-4 | 0.996-0.998 |
| High, after | 3 | 8.4 ms | 16.9-17.1 ms | 17.5 ms | 25-50 ms | 0 | 1.000 |
| Medium, before | 3 | 8.3 ms | 9.1-9.2 ms | 9.3-9.4 ms | 266-450 ms (the first ridden frame) | 1 | 0.994-0.997 |
| Medium, after | 3 | 8.3 ms | 9.2-9.3 ms | 9.3-9.4 ms | 9.5-16.6 ms | 0 | 1.000 |

- First ridden frame: shader compiles in it took 108-152 ms (high) and 121-209 ms (medium) before; with the warm-up they happen while the loading screen is still up. The step from loading to riding is one 200-300 ms frame on both presets, behind the loading screen (3 runs each).
- High misses its studio target. p99 is 17.5 ms against 12 ms. At 120 Hz the GPU sits at the 8.3 ms interval, so frames alternate between 8.3 and 16.7 ms. At a fixed view the frame costs 6.6-6.8 ms GPU-synced when the machine is quiet. Medium meets the reference-laptop numbers on this machine (p95 9.3 ms), which says nothing yet about a real integrated GPU.
- A 120 s ride on each preset after the shadow warm-up (1 run each): high had no frame over 25 ms; medium had one 42 ms frame, the snow-trail stamp shader compiling on the first stamp.
- Bloom on high, fixed view, GPU-synced, 3 interleaved pairs: 8.5, 13.1 and 9.2 ms with the old blend into the multisampled scene target, against 8.2, 8.2 and 7.9 ms with the glow added in the grade pass. Stills of the two differ by at most 1 level in 255.

| Floor: SwiftShader, low, 60 s ride | Runs | p50 | p95 | Game speed | Compiling in the first 2 s |
|---|---|---|---|---|---|
| Before | 3 | 50-58 ms | 59-75 ms | 0.965-0.977 | 1.4-1.6 s |
| After | 3 | 67 ms | 75-83 ms | 0.964-0.991 | none |

- The floor (0.92) held in all 6 runs. Low draws the same frames before and after, and the after runs had a load average of 17-19, so the frame-time difference is load, not the change. The warm-up moved SwiftShader's shader compiles out of the ride, but it did not shorten the freeze. Before, the first ridden frame took 1.6-1.8 s. After, the loading step takes 1.6-2.0 s and is followed by a 0.5-0.8 s frame with no script running in it (3 of 3 runs).

| Memory, high, 5 min ride (1 run) | Minute 1 | Minute 5 |
|---|---|---|
| JS heap | 164 MB | 196 MB |
| Geometries | 111 | 172 |
| Textures | 112 | 112 |
| Programs | 48 | 49 |

- Geometries break the 10% rule. The terrain streamer keeps every LOD node mesh a tile has shown until the tile is dropped (at most 21 a tile, with 64-72 tiles held). The heap grows more slowly each minute (+19, +5, +3, +6 MB) and fell at minute 6.
- Garbage while riding on high: 15.5 MB/s (15 s allocation sample, 1 run). The terrain streamer's update makes 7.3 MB/s of it and the render path 4.5 MB/s.
- Build: index 314.3 kB (109.5 kB gzip), three.js 688.1 kB (172.5 kB gzip), globe 71.1 kB, no chunk warning.
- Known source of judder, not measured here: the frame loop draws the latest physics step without blending, so at display rates other than 60 and 120 Hz the rider advances unevenly. Phase 1 fixes it with the FrameView blend (see INTERFACES).

## Smoothness (9 December 2026)

Measured by agent 11 on the same 60 s autopilot race (Matterhorn, high, headed Chromium, 1512x860 at ratio 2, 120 Hz) with `PERF=1 PERF_HEADED=1 PERF_PRESETS=high PERF_TRACE=1 STEEZ_PORT=5211 npx playwright test perf -g benchmark` against `vite preview`. The probe now records motion every frame (`summary.jitter`): each frame's distance off the straight line between its neighbours, in mm, mrad and screen px (src/performance/jitter.ts). `PERF_TRACE=1` adds a Chrome trace: GC pauses and long tasks from the moment the ride starts. `PERF_QUERY=pace=0` runs the same ride with frame pacing off.

| 60 s ride, high | Runs | p50 | p95 | p99 | Worst frame | Frames over 20 ms | Long tasks in the ride | Eye on the display beat, p50 / p95 | Eye frames over 5 mm |
|---|---|---|---|---|---|---|---|---|---|
| Before (d0ae6db) | 2 | 8.3 ms | 8.9-9.2 ms | 9.2-9.3 ms | 57.5 ms (first ridden frame) | 1 | one 47-50 ms task | 1.35-1.48 / 13.9-19.1 mm | 1811-2554 of 7713-7722 |
| Corridor fix | 2 | 8.3 ms | 8.9-9.2 ms | 9.3-9.4 ms | 9.4 ms | 0 | none | 1.38-1.49 / 14.2-20.5 mm | 2000-2648 of 7712-7728 |
| Pacing off (`pace=0`), machine under load | 2 | 8.3-8.4 ms | 11.6-20.8 ms | 16.8-26.3 ms | 18.9-36 ms | 0-358 | | 1.68-2.64 / 18.0-18.9 mm | 1060-1945 of 3342-4981 |
| Pacing on, machine under load | 4 | 8.3-9.4 ms | 9.4-19 ms | 16.7-20.8 ms | 18.8-27.9 ms | 0-115 | | 0.34-0.71 / 1.2-22.2 mm | 66-401 of 576-5906 |

The eye columns count only frames in stretches with no dropped frame (every gap within two frames either side under 1.5 refreshes), judged on the display's beat (`displayBeat` in src/performance/jitter.ts), so the stamps' wobble is the only thing they measure; the probe's own `eyeBeatMm` counts every ridden frame.

- The 50-58 ms hitch was the first terrain tile baked with the race corridor: `keepTree` rebuilt the corridor's lengths and segment index for every rock and tree it tested (about 35 ms of a 47-50 ms worker message on the main thread). It now builds them once per corridor list. The loading step fell from 520-566 ms to 217-256 ms.
- GC is not a hitch on this machine: 455-636 collections a minute, 44-63 ms in all, none over 5 ms.
- The biggest motion error was world judder from the frame stamps. Chrome stamps one frame in nine 7.4 ms after the last and the next 9.3 ms after it while the screen refreshes every 8.333 ms; the game advanced by the stamps and put the world a millisecond early, then late, up to 28 mm at 94 km/h. Judged against the stamps the camera looked smooth (eye p95 0.7 mm), so the earlier figures missed it. `FramePacer` (src/performance/framePacer.ts) snaps each gap within 1.5 ms of a whole number of refreshes onto it and pays the rounding back a tenth a frame; game time never strays more than two refreshes from wall time.
- The last three rows ran while other work kept the GPU busy (GPU p95 33-65 ms), so their frame times are load, not the change. Frames that arrive 1.2-1.6 refreshes late pass the pacer unsnapped, because whether the screen showed them one or two refreshes after the last cannot be told from the stamps; they make the p99 that is left.
- Fixed-step interpolation was already in place: the frame view blends the last two 120 Hz steps (position lerp, rotation nlerp, heading on the short arc), at most 12 steps a frame, a frame's time capped at 0.1 s. Over a ride 98% of frames ran one step at 120 Hz. The camera springs are exact critically damped solutions with dt and read the blended rider.
- Still open: the camera eye sits 8-12 mm off its path on a handful of ground frames at 94 km/h (eye p99 2.7-2.9 mm against the stamps), not traced to its source; the hard floor and the rising sight lift in src/camera/camera.ts are the suspects. Pose blending (a 13 cm head pop when a grab handed over to a flip tuck) is fixed in its own commit and is otherwise agent 05's.

### Whistler downhill pass, 2026-12-12

One 33.45 s autopilot race on Apple M5 Pro, headless Chromium 149 with ANGLE Metal, 1920 × 1080 at DPR 1, Medium throughout. The production preview recorded 4,006 riding frames. Median 8.3 ms, p95 8.8 ms, p99 9.2 ms, CPU p95 2.0 ms, GPU timer p95 14.61 ms. Frame four took 58.3 ms alongside a 63 ms main-thread task. No other frame exceeded 25 ms. No missing resources or page errors. This run preceded the last HUD and scoring adjustments. Performance on a lower-end integrated GPU remains unverified.
