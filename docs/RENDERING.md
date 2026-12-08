# Rendering

How steezmaxing draws its mountains, what was taken from whom, and why. Everything here is WebGL 2 through Three.js 0.187; nothing is downloaded but elevation tiles.

## Sources

Opened and read while designing this pass:

| Source | What it gave us |
| --- | --- |
| [web.dev: Slow Roads case study](https://web.dev/case-studies/slow-roads) | Generate the world in chunks around the player, off the main thread, and budget every frame; scale the graphics to the device instead of assuming a gaming GPU. |
| [Summit Rush thread on the three.js forum](https://discourse.threejs.org/t/summit-rush-endless-downhill-skiing-in-vanilla-three-js-procedural-biomes-weather-gtao-on-phones/93051) | An endless downhill skier in plain Three.js: pick a quality tier from the device, watch the first seconds, drop pixel ratio first and then shadows, remember the verdict. |
| [fstrugar/CDLOD](https://github.com/fstrugar/CDLOD) (MIT) | Continuous distance-dependent LOD on a quadtree of terrain nodes, selected by distance to each node's box. |
| [GPU Gems 2, chapter 2: geometry clipmaps](https://developer.nvidia.com/gpugems/gpugems2/part-i-geometric-complexity/chapter-2-terrain-rendering-using-gpu-based-geometry) | Nested rings of terrain around the viewer; considered and not used (see below). |
| [wwwtyro/glsl-atmosphere](https://github.com/wwwtyro/glsl-atmosphere) (Unlicense) | A compact single-scattering Rayleigh + Mie integrator and its constants. |
| [sebh/UnrealEngineSkyAtmosphere](https://github.com/sebh/UnrealEngineSkyAtmosphere) (MIT) | Hillaire's sky-view table, aerial perspective and the ozone layer. The EGSR 2020 paper PDF itself would not load (over 10 MB), so the repository's code was the reference. |
| [Inigo Quilez: fog](https://iquilezles.org/articles/fog/) | Height fog integrated analytically along the view ray, and colour-dependent extinction. |
| three.js `examples/jsm/objects/Sky.js` (in `node_modules`) | The Preetham sky. [The online example](https://threejs.org/examples/webgl_shaders_sky.html) rendered nothing in our fetch, so the source was read instead. |

Not found: the "WHITEOUT" snowboarding game has no public source repository that two searches could find. A sun about 10-15 degrees up, haze tinted towards the sun, blue shadows on snow and grazing-angle sparkle came from the research brief on SNOWFLOW (github.com/Noniv/snowflow_demo); that repository was not opened in this pass.

## Terrain

**Tiles stream around the rider.** The zoom-13 tile grid (about 3.4 km per tile at Mount Hood) is the unit of everything. Tiles within a square around the camera are fetched (6 in flight), decoded and baked in a module worker (`src/terrain/terrainWorker.ts`), nearest first, and dropped once well outside. A run is no longer limited to the 8.5 km square loaded at the start; tested 7 km out from the start with terrain, trees and exact heights in place.

**Each bake** (`src/terrain/bake.ts`, about 75 ms per tile in the worker) produces:

- a 257 x 257 half-float texture of the full-resolution surface normal, horizon-based ambient occlusion (8 directions, out to ~700 m), and the mountain's own sun shadow (a march towards the sun out to ~4 km with a soft ~2 degree penumbra), so lighting stays sharper than the geometry at every distance;
- forest cover (129 x 129), and a seeded forest for the tile whose trees are indexed by pixel for collisions, plus ready-to-draw instance matrices;
- 21 quadtree node meshes (1 whole tile at a 4-pixel step, 4 quarters at 2, 16 sixteenths at full resolution), each with a skirt to hide cracks.

**Level of detail is CDLOD-style**: per tile, the quadtree is split by distance from the camera to each node's box. Geometry clipmaps were considered and not taken: they want vertex texture fetch of a scrolling heightmap, and the physics needs to know exactly which triangles are drawn under the rider, which is simplest when the finest nodes are plain meshes of the heightmap.

**Exact contact.** Every node splits its cells along the same diagonal as `Heightmap`, on the global pixel grid, so the full-resolution node under the rider and the physics heightmap are the same triangles (unit test: raycast against the node mesh versus `heightAt`, worst error under 1 cm). The physics heightmap (641 x 641) is rebuilt from tile copies when the rider is ~1.3 km from its centre (well under 1 ms) and swapped in; where old and new overlap they hold identical triangles.

**The backdrop** is the zoom-10 surface out to ~50 km, with baked light per vertex. It sinks 320 m under streamed tiles through a 32 x 32 coverage mask read in the vertex shader, and moves with the camera after ~11 km.

## Look

- **Sun**: 15 degrees up, low and warm, with its azimuth chosen per spawn (`chooseSun` in `src/rendering/sunChoice.ts`, tested): ten candidates 40 to 80 degrees either side of the start's fall line are scored by how much of the first 700 m of the run they light (Lambert on a smoothed normal, a shadow march towards the sun, weights falling with distance), so the run ahead is front- or side-lit wherever the globe drops you. A fixed south-west sun left north- and east-facing starts in their own shadow (Piz Morteratsch was the worst case). Without a fall line the sun stays in the south-west. The bake, the sky table, the rider's reflections and the shadow camera all take the chosen direction; `window.__steez.sun()` reports it.
- **Sky**: single scattering (Rayleigh, Mie, ozone absorption) for that sun, integrated once per spawn on the CPU (~20 ms) into a 96 x 48 sky table. Haze (Mie) is set for clear alpine air, so far ranges keep their contrast, and the dome lifts the saturation AgX takes out of the high sky (most at the zenith, none at the horizon, where the aerial perspective has to match it). The same table draws the dome, colours the aerial perspective on terrain and trees, and sets the sun colour (transmittance) and the sky light. Single scattering leaves the low sky yellow-green, so the table pulls the band near the horizon towards a cool neutral of equal luminance, standing in for multiple scattering. `@takram/three-atmosphere` would do the full precomputed model, but it is a large dependency for a sun that never moves; not adopted.
- **Aerial perspective**: analytic exponential height fog with colour-dependent extinction (iq), in-scattering read from the sky table in the view direction.
- **Snow, rock and forest**: snow on ground up to about 45 degrees, then rock. The edge is a threshold on slope plus noise (triplanar gradient noise on steep ground, so no square cells and no streaks down a face), never a blend: the old part-rock mix of snow and a warm rock colour on 35-45 degree slopes read as sand at speed. The groomed race corridor is always snow. Rock is a near-neutral grey with strata and snow on its ledges (in patches with an edge, not a film); forest cover darkens the ground beneath the tree line, under the tree meshes and beyond them, so distant valleys read as forest. Up close the snow gets layered normals finer than the 13 m heightmap (drifts out to 1.5 km, soft chop of a few metres out to ~380 m, wind ripples within ~140 m, wind crust within ~60 m), sparkle at grazing angles out to ~45 m, and a blue tint where only the sky lights it. Every fine layer fades out by its screen size (`fwidth`) before it can shimmer. Steep rock gets blotches and a few long joints within ~900 m and a bump projected triplanar (along the face, not down onto it) out to 2.6 km, each octave fading as a pixel grows to cover it, so a face across a valley has ribs rather than a smooth smear.
- **Groomed course**: a race course is groomed. `src/environment/groomed.ts` (tested) bakes a small mask over the course (5 m texels: distance to the centre line and the line's direction there, as a doubled angle so it filters cleanly), and the terrain shader draws corduroy inside 17 m of the line: 6 cm ridges down the course, each 4.2 m machine pass pressed a little differently, the edge wandering, fading out with screen size and by 1.5 km.
- **Shadows**: one 2048 shadow map, 80 m across, following the rider and snapped to texels (1024 on medium, off on low). Cascades were not used: three cascades cost about 3 ms on an integrated GPU per the research brief, and the baked terrain shadow already covers the distance. The rider has no baked shadow, so the sun's intensity follows the baked sun visibility at the rider and terrain and trees undo that scale; riding into a mountain's shadow darkens the rider too.
- **Trees**: a near conifer (7 drooping, ragged tiers, both sides drawn) whose tier rims are cut per pixel into 11 to 14 branch tips, with branches shaded light and the gaps between them dark, and snow lodged on the branches in soft clumps; and a far conifer (3 six-sided tiers) with a light dusting of snow. The two cross-fade with complementary screen-door dither, thin out with distance, and give way to the terrain's canopy colour.
- **Tracks**: see below.
- **Exposure**: 1.6 on every path, so sunlit snow sits just under white as a photographer meters a snowfield. The grade pass takes the renderer's exposure (it used to tone map at a fixed 1.0, which left snow a mid grey on high and medium).
- **White balance**: the 15 degree sun from the sky model is salmon (1, 0.80, 0.73); its colour is pulled 40% towards a neutral of equal luminance (`sunLightColour`, tested), as the eye adapts to the light on a snowfield. Sunlit snow reads white, shade keeps the sky's blue.
- **Post**: high renders into a half-float target with 4x MSAA, adds subtle bloom, then one grade pass (AgX tone mapping, a little contrast and saturation, a highlight stretch, cool shade and a touch of warmth in the mid-tones only, dither against banding). The highlight stretch (`src/rendering/grade.ts`, tested) exists because sunlit snow lands in AgX's shoulder, where a stop of light between two slopes was a few sRGB levels and snowfields went flat white: it stretches luminance about the snow's own level (sRGB ~212, slope 1.8 there), with a small lift so the per-spawn drops keep their brightness, and leaves everything under ~sRGB 160 alone. Low draws without the grade pass, so it has neither. Medium swaps MSAA and bloom for FXAA. Low renders straight to the screen with the renderer's AgX.

## Tracks in the snow

`src/effects/snowTrails.ts` implements the `SnowTrails` contract in `snowTrailsApi.ts`. A 2048 x 2048 half-float map covers 80 m around the rider (4 cm per texel); each contact is drawn into it as a soft rounded groove with max blending, so overlapping stamps never dig deeper than the deepest. A stamp's quad reaches two texels past its edge and the shader fades that margin out, so a ski's 8 cm groove (two texels) is a smooth line rather than a row of beads where the quads catch the texel grid. When the rider moves on, the map scrolls by whole texels so tracks stay put, and it decays so a track keeps 70% of its depth after a minute. The terrain shader turns the map into a normal perturbation (groove walls plus small raised berms from a copy blurred over two texels, narrow enough that a ski's two grooves 22 cm apart keep untouched snow between them) and a slightly darker, bluer groove floor. The mesh is 13 m between vertices, far too coarse to displace, and physics keeps the exact surface. Low turns these grooves off; the game then draws the rider's ribbon tracks (`src/effects/trailRibbon.ts`) instead, and switches between the two whenever the level changes (`Game.pickTrails`).

## Cleared courses

`clearTreesAlong(points, halfWidth)` in `src/environment/trees.ts` removes every tree within `halfWidth` of a course line, with a feathered edge: the cut wanders up to 6 m outward along the course and the next 12 m are thinned. It applies to tiles already baked (refiltered once on the main thread) and to every later bake (in the worker), and collisions use the same filtered trees. A race course calls it with the course's centre line and 22 m once the course is laid (`layCourse` in `src/main.ts`), then `World.settleStreaming()` rebuilds the forests it cleared before the first ridden frame. The corridor is groomed (see Look).

## Graphics quality

`src/rendering/quality.ts`: `setGraphicsQuality('auto' | 'low' | 'medium' | 'high')`, or a `steez:quality` window event with the level as `detail`, or `?quality=`. Levels change render scale, shadow map, post chain, streaming radius, LOD distances, tree ranges, gate draw distance and the terrain and near-tree shaders (low drops the near conifer's per-pixel branch cut, whose discard costs a software renderer early depth rejection on every near tree). `auto` starts at high (low on a software renderer such as SwiftShader), judges 90-frame windows while riding and steps down one level whenever the median frame is over 22 ms, for 14 seconds; its verdict alone is remembered in `localStorage` under `steez.autoQuality.v1`.

## Race markers

`src/environment/courseProps.ts` draws real speed-event gates: each side of an opening is an inner and an outer pole 1.05 m apart with a fabric panel between them (orange, then blue, alternating), merged into two meshes per gate. The panel material is lit by the scene (and by the baked sun where it stands) with a little light through the cloth from behind, so the colours stay orange and blue under AgX instead of going dark red and navy, and the cloth flutters in the vertex shader. Gates are drawn within 650 m of the rider (420 m on low). The finish is an inflatable tube arch, glowing a little of its own so it stays orange in shade and from far up the course (lit by the blue sky alone it went brown), fitted to the ground with a FINISH banner that reads the right way from both sides, over a red dye line the full width of the finish. Nothing is see-through: the old curtain walls and timing strips are gone, and the groomed corridor marks the run.

## Stills

`tests/e2e/race-stills.spec.ts` (`RSTILLS_DIR=...`) steps autopilot races at the Matterhorn and Aoraki on a paused clock and shoots them at 2, 8 and 12 s of riding, plus a look across at the steepest ground 1.5-4 km from the start; `tests/e2e/quality-stills.spec.ts` covers gates, far view, rock, trees, tracks and globe-style drops with their brightness.

## Bundle

three.js is its own chunk (`vite.config.ts`), preloaded beside the game's: about 662 kB and 297 kB, both under the 900 kB warning.

## Assets

None. CC0 snow textures (Poly Haven, ambientCG) were considered; the procedural layered normals already cover the near-snow detail, and a tiling photo texture would need its repetition broken up for a small gain, so nothing was downloaded.
