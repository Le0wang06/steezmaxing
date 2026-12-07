# Research notes: how the best 3D browser games are built, and what steezmaxing should adopt

Research notes from 2026-12-07, written by a read-only research agent; the sources are the ones it opened. Kept as written then: later work may have done or overtaken some of these.

## Ranked changes

1. Touch and gamepad controls (getGamepads each frame, analogue stick to edge angle, trigger to ollie charge). Sources: MDN Gamepad API, WHITEOUT.
2. Procedural sound: wind with speed, edge scrape with carve load, landing thump, UI clicks; resume audio on first tap. Slow Roads, Bruno Simon, CrazyGames.
3. Replay reasons: three Alto-style goals per mountain, timed run to a finish, ghost of your best run (deterministic 120 Hz physics makes input-recorded ghosts cheap).
4. Low sun (10-20 deg), golden hour, haze tinted toward the sun, blue shadows on snow. SNOWFLOW, takram three-atmosphere 0.19.1.
5. Small-scale terrain detail near the rider (bumps, rollers, wind lips) on top of 13.5 m data; zoom 15 adds little where the source is 30 m. tilezen data-sources, SNOWFLOW.
6. Snow spray and board tracks (pooled particles scaled by carve load, ring buffer of track points, speed streaks). WHITEOUT, Summit Rush, SNOWFLOW.
7. Camera shake built from trauma (squared, decaying about 4/s), slight roll with edge, 60-120 ms hit-stop on big landings and crashes.
8. Ride features placed on real terrain (kickers where slope allows, OSM runs on the snow), "retry from takeoff". Viva Freeride.
9. Auto quality tiers: capability check, watch first ~10 s, drop pixel ratio then shadows, remember tier. Summit Rush, Slow Roads (only 52% of players above 55 fps), CrazyGames (4 GB Chromebook).
10. Skinned glTF rider with blended poses and leg IK; one skinned mesh per material (Freeze Out: 30 draw calls to 3).
11. 15-second vertical clip button (canvas.captureStream(30) + MediaRecorder). Viva Freeride's main sharing path.
12. Faster first ride: start when near tiles arrive, stream the backdrop after, cache tiles; each z13 tile is 127-132 KB, a mountain roughly 2-4 MB (estimate).
13. Portal-safe input: pause on P too (Esc exits fullscreen on CrazyGames), KeyboardEvent.code for AZERTY, user-select none, gameplay start/stop hooks.
14. Move to three/webgpu + TSL with WebGL 2 fallback after 1-9 (unlocks cascaded shadows, compute snow trails). three.js manual calls WebGPURenderer experimental; 68% of Poki players had WebGPU in June 2026.
15. Cheap shadows: one tight shadow map near the rider, terrain shadowing baked once per load, billboard trees at distance. Cascades cost 3-6 ms on Intel Xe (Sundial benchmark).

## Key numbers and references

- SNOWFLOW (github.com/Noniv/snowflow_demo): ring terrain 333k tris one draw call, 8.5 cm at centre, vertex-shader LOD blend; snow subsurface tint, grazing sparkles, layered normals; trails in two 2048^2 buffers over 80 m that follow the player; 3.22 ms on RTX 5070 Ti at 1440p; look depends on a sun 10-15 deg up.
- WHITEOUT: probably github.com/200Jackson/whiteout-snowboarding (code deleted 2026-10-25, read at 964687b); another repo karthiksenv/snowbound uses the name. 500 pooled puffs, 100-point track ring, camera roll with edge, FOV with speed, touch hold buttons, pixel ratio cap 1.75.
- CrazyGames: first download <= 50 MB (<= 20 MB for mobile homepage), time to gameplay <= 20 s, 4 GB Chromebook, iOS audio resume on tap, Esc exits fullscreen, AZERTY. Poki: first download <= 5 MB, 8 MB total.
- Viva Freeride (itch.io, ~2026-11-28): swissALTI3D 0.5-2 m data, OSM pistes and lifts, kickers and halfpipe, grabs and slashes, avalanches, rival race with leaderboard, six hand-rigged riders, V for a 15 s vertical clip; dev says the hard part was "making real mountains fun".
- Terrain Rider (real Whistler): auto quality, analogue lean; players asked for a mini-map, timer and finish stats.
- Alto's Adventure: three goals per level, one or two easy plus one stretch.

Unconfirmed: Slow Roads engine, the GDC wording of the shake model, Viva's engine and exact publish date.
