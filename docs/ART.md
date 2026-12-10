# Art sources and licences

Every outside asset must be CC0, checked on the asset's own page. This file records each one, and everything we made ourselves.

## Outside assets

| Asset | Source | Licence | Used for |
| --- | --- | --- | --- |
| Universal Base Characters, Standard pack (male base body and its 65-joint skeleton) | [quaternius.itch.io/universal-base-characters](https://quaternius.itch.io/universal-base-characters) by Quaternius | CC0 1.0 ("Creative Commons Zero v1.0 Universal" in the page's licence field; "Free to use in personal, educational and commercial projects"), checked on the page on 2026-12-08 and again on 2026-12-09 (also recorded in `public/models/CREDITS.md`) | `public/models/rider.glb`, built by `tools/character/build-rider-model.ts`. It is a build input and a test fixture only: the Blender build (`tools/character/build-gear.sh`) models the clothes and face from it and ships its skeleton inside `gear.glb`. The game does not download `rider.glb` |
| Snow 02, displacement map (1k JPEG) | [polyhaven.com/a/snow_02](https://polyhaven.com/a/snow_02) by Rob Tuytel, Poly Haven | CC0 1.0 (every Poly Haven asset; [polyhaven.com/license](https://polyhaven.com/license)), checked on 2026-12-09 | `public/terrain/snow-height.jpg`: the displacement map scaled from 1024 to 512 pixels, greyscale JPEG (51 KB). It covers 2 m by 2 m of real snow. The terrain shader (`src/terrain/snowDetail.ts`) tilts the snow's normal by its gradient at two scales (2 m and 7.3 m, rotated against each other) out to about 120 m, so wind-packed surface shows close to the rider. Nothing else from the asset is used |
| Rock Face 03, OpenGL normal map and colour map (1k JPEGs) | [polyhaven.com/a/rock_face_03](https://polyhaven.com/a/rock_face_03), photography Dario Barresi, processing Rico Cilliers, Poly Haven | CC0 1.0 (every Poly Haven asset; [polyhaven.com/license](https://polyhaven.com/license) reads "Our assets are all licensed as CC0"), checked on the licence page and the asset's API record on 2026-12-09 | `public/terrain/rock-detail.jpg`: both maps scaled from 1024 to 512 pixels and packed into one 4:4:4 JPEG (150 KB): red and green the normal map's x and y, blue the colour map's luminance stretched to the full range. The rock shader (`src/environment/rockDetail.ts`, `rocks.ts`) projects it along the three world axes, 2.4 m a repeat, out to about 140 m: its relief bends the rock's normal and its light and dark mark the stone. Nothing else from the asset is used |

No other outside asset is in the build: no mesh, texture, animation, sound or font. Rock shapes, snow features, lift towers, stations, chairs, cabins, piste poles and nets are built in code (`src/environment/`), from OpenStreetMap lift and piste lines where they stand for real ones (© OpenStreetMap contributors, ODbL, credited on the start screen).

## Checked and not used

| Asset | Source | Licence | Why not |
| --- | --- | --- | --- |
| Universal Animation Library | [quaternius.itch.io/universal-animation-library](https://quaternius.itch.io/universal-animation-library) by Quaternius | CC0 1.0 ("Creative Commons Zero v1.0 Universal"), checked on 2026-12-08 | Its clips are locomotion, combat, emotes, swimming and the like; none is a snowboard or ski move. The rider is posed procedurally from the physics instead (docs/MOVEMENT.md). |

Mixamo is ruled out: its terms are not CC0.

## Made in this repo

| Asset | How | Licence |
| --- | --- | --- |
| `public/models/gear.glb`: jacket, pants, gaiter and knit beanie, goggles and lens, gloves, snowboard boots and highbacks, ski boots, snowboard, bindings, skis with bindings, poles | Modelled from scratch by `tools/character/blender/*.py` in Blender 5.3 run headless (`sh tools/character/build-gear.sh`), then rigged, coloured and compressed by `tools/character/build-gear-model.ts`. No add-on, no downloaded `.blend`, script, mesh or texture | the repo's own |
| Clothes in `gear.glb`: baggy jacket with hood, collar, zips, pockets and hem band; baggy pants; neck gaiter | Modelled in the same Blender run from the base body (`garments.py` builds radial profiles, remeshes and cuts them; `cloth_sim.py` drapes them with Blender's own cloth solver in the game's riding pose; `folds.py` adds welts, pockets and seams), skinned by weight transfer from the base body. No outside asset, scan or texture went in | the repo's own |
| `public/models/fabric-height.webp` | The garments' fine folds (the simulated drape's residual over the game mesh) and their seams and pocket edges, baked by `garments.py` and `folds.py` to an 8-bit height map that the fabric shader bumps with | the repo's own |
| `public/models/face.webp` and the face mesh in `gear.glb` | The base body's uncovered face triangles cut out in the Blender run (`garments.build_face`), and `face.webp` a crop of the base body's own skin texture | derived from the CC0 base body above |
| Board topsheet and base, ski topsheet, gear atlas | Drawn on a canvas at load time (`src/character/board.ts`, `src/character/gearLook.ts`) | the repo's own |
| Spruce branch texture (a branch spine, twigs and needles, transparent between) | Drawn on a canvas at load time (`src/environment/conifer.ts`, `spruceBranchTexture`) | the repo's own |
| Spruce and far-tree meshes, rock shapes, cloud deck | Built in code (`conifer.ts`; the rock vertex shader in `rocks.ts`; `src/rendering/clouds.ts`) | the repo's own |

Blender itself is a tool here, not an asset: nothing from Blender's bundled assets is in the output.

## Look references (2026-12-08 art pass)

The rider's look was studied, not copied. No image, mesh, texture, pattern or graphic from anyone else is in the build, and no reference image was downloaded into the repo. What was taken from where, as general principles:

| Studied | What we took |
| --- | --- |
| Real freestyle outerwear (oversized park jackets and baggy pants as sold by the big snowboard outerwear makers) | The cut: a boxy jacket with level, dropped shoulders that hangs past the hips, the way nylon folds (bunching at the cuffs and elbows, fanning from the armpits, hanging in cones at the hem, stacking over the boot), long sleeves worn over the glove gauntlet so they bunch at the cuff, a deep hood, and pants that stack over the boot with a scuff guard and articulated knees. Construction details drawn in the shader: a chevron yoke seam, contrast piping, a contrast zip tape, drawcord toggles at the hem, pocket zips and topstitched seams. |
| Real goggles and knit beanies | A rib-knit cap with a folded cuff, worn low to the goggle frame with a little slouch at the crown, the goggle strap pressing into the knit, and a mirror lens graded from a deep top to a bright bottom. A hard-shell helmet was modelled first (2026-12-08) and dropped on 2026-12-09: on this figure it read as a toy part. |
| Stylised action-sports characters in general | Soft cloth light (a lower fill and a sky-tinted rim, so the outline reads as one soft form), tonal panels instead of hard dark colour blocks, and a head a little larger than life. |
| Well-made stylised game characters in general | Readability rules, not designs: three or four big colour blocks that hold at a quarter of the frame height, one saturated hue against a dark neutral, a small hot accent for details, matte cloth with low sheen, and no bare skin left at the edges of the gear. |
| Board graphics in general | A bold, flat, two-colour topsheet that reads from the chase camera. The mountain-ridge graphic, the sun and the "steez" wordmark are our own, drawn on a canvas in `board.ts`. |

Palette since 2026-12-09: cobalt `#22409a` with a navy `#1f2a58` yoke, sand `#b09a72` pants, a rust `#c4521f` beanie and lime `#c8f03c` details (`src/character/palette.ts`; it was cobalt `#2650e0`, near-black `#1b1c20` and charcoal), chosen so the rider pops against white snow and a blue-grey sky and each garment reads as one piece of cloth; the reasons are in docs/CHARACTER.md (Look).

## Look references (2026-12-09 terrain and environment art pass)

The terrain, rocks, trees and sky were restyled from our own shaders. No image, texture, mesh or shader code from anyone else is in the build, and no reference image was downloaded into the repo. What was taken, as general principles:

| Studied | What we took |
| --- | --- |
| Alpine landscape painting and stylised mountain games in general | Warm sun and cool shade on every surface; rock as big flat facets with a few dark joints rather than noise; layered distance, each range paler and bluer; a deep zenith and a warm glow round a low sun. |
| Real mountain faces and snowfields | Ribs and gullies running down a face, flutes on steep snow along the fall line, wind ripples with a long windward rise and a short lee face, snow lodged on ledges and in gullies, bedded rock wider than it is tall. |
| Real conifers seen against the light | A crown shading as one cone, darker at the base, and a bright rim where the sun comes through the needles. |
| Voronoi (cellular) noise and ridged noise, as described in the public graphics literature | The techniques only, written here from scratch (`src/terrain/terrainStyle.ts`). |

Palette (`src/environment/artStyle.ts`, linear RGB): rock dark (0.06, 0.062, 0.082), mid (0.18, 0.18, 0.195), light (0.38, 0.36, 0.335), warm ochre accent (0.3, 0.235, 0.17), cool blue-grey accent (0.15, 0.175, 0.225), joints (0.022, 0.022, 0.032), ledge snow (0.86, 0.89, 0.94); spruce deep (0.016, 0.046, 0.04) and tips (0.07, 0.125, 0.07); bark (0.09, 0.065, 0.05); sky glow warm (1.0, 0.82, 0.6).

## Look references (2026-12-09 graphics pass: the Riders Republic study)

The director asked for the look of Riders Republic. It was studied from frames of public gameplay video (kept outside the repo, in a scratch folder), not copied: no image, mesh, texture, shader or graphic from that game is in the build. What was taken, as general principles:

| Studied | What we took |
| --- | --- |
| Its sky and light | A deep blue zenith over a pale horizon, soft cumulus with sunlit tops and grey-blue bellies, clear air with the distance still layered, warm sunlit snow against blue shade, a filmic tone curve with bloom on the sun. |
| Its forests | Dense spruce read as layered drooping boughs with snow lodged on top, dark inside the crown, rather than smooth cones. |
| Its rocks | Grey stone with visible relief and cracks, every boulder its own shape, snow sitting on the tops. |
