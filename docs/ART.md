# Art sources and licences

Every outside asset must be CC0, checked on the asset's own page. This file records each one, and everything we made ourselves.

## Outside assets

| Asset | Source | Licence | Used for |
| --- | --- | --- | --- |
| Universal Base Characters, Standard pack (male base body and its 65-joint skeleton) | [quaternius.itch.io/universal-base-characters](https://quaternius.itch.io/universal-base-characters) by Quaternius | CC0 1.0 ("Creative Commons Zero v1.0 Universal" in the page's licence field; "Free to use in personal, educational and commercial projects"), checked on the page on 2026-12-08 | `public/models/rider.glb`, built by `tools/character/build-rider-model.ts`. It is a build input and a test fixture only: the Blender build (`tools/character/build-gear.sh`) models the clothes and face from it and ships its skeleton inside `gear.glb`. The game does not download `rider.glb` |

No other outside asset is in the build: no mesh, texture, animation, sound or font.

## Checked and not used

| Asset | Source | Licence | Why not |
| --- | --- | --- | --- |
| Universal Animation Library | [quaternius.itch.io/universal-animation-library](https://quaternius.itch.io/universal-animation-library) by Quaternius | CC0 1.0 ("Creative Commons Zero v1.0 Universal"), checked on 2026-12-08 | Its clips are locomotion, combat, emotes, swimming and the like; none is a snowboard or ski move. The rider is posed procedurally from the physics instead (docs/MOVEMENT.md). |

Mixamo is ruled out: its terms are not CC0.

## Made in this repo

| Asset | How | Licence |
| --- | --- | --- |
| `public/models/gear.glb`: helmet, goggles and lens, gloves, snowboard boots and highbacks, ski boots, snowboard, bindings, skis with bindings, poles | Modelled from scratch by `tools/character/blender/*.py` in Blender 5.3 run headless (`sh tools/character/build-gear.sh`), then rigged, coloured and compressed by `tools/character/build-gear-model.ts`. No add-on, no downloaded `.blend`, script, mesh or texture | the repo's own |
| Clothes in `gear.glb`: baggy jacket with hood, collar, zips, pockets and hem band; baggy pants; neck gaiter | Modelled in the same Blender run from the base body (`garments.py` drapes radial profiles, remeshes and cuts them; `folds.py` adds folds, welts and pockets), skinned by weight transfer from the base body | the repo's own |
| `public/models/fabric-height.webp` | The garments' fine folds, seams and pocket edges baked by `folds.py` to an 8-bit height map that the fabric shader bumps with | the repo's own |
| `public/models/face.webp` and the face mesh in `gear.glb` | The base body's uncovered face triangles cut out in the Blender run (`garments.build_face`), and `face.webp` a crop of the base body's own skin texture | derived from the CC0 base body above |
| Board topsheet and base, ski topsheet, gear atlas | Drawn on a canvas at load time (`src/character/board.ts`, `src/character/gearLook.ts`) | the repo's own |

Blender itself is a tool here, not an asset: nothing from Blender's bundled assets is in the output.
