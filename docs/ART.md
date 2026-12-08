# Art sources and licences

Every outside asset must be CC0, checked on the asset's own page. This file records each one, and everything we made ourselves.

## Outside assets

| Asset | Source | Licence | Used for |
| --- | --- | --- | --- |
| Universal Base Characters, Standard pack (male base body) | [quaternius.itch.io/universal-base-characters](https://quaternius.itch.io/universal-base-characters) by Quaternius | CC0 1.0, stated on the asset page and in the pack's `License.txt` | `public/models/rider.glb`, built by `tools/character/build-rider-model.ts` (see docs/CHARACTER.md) |

## Made in this repo

| Asset | How | Licence |
| --- | --- | --- |
| `public/models/gear.glb`: helmet, goggles and lens, gloves, snowboard boots, ski boots, snowboard, bindings, skis with bindings, poles | Modelled from scratch by `tools/character/blender/*.py` in Blender 5.3 run headless (`sh tools/character/build-gear.sh`), then rigged, coloured and compressed by `tools/character/build-gear-model.ts`. No add-on, no downloaded `.blend`, script, mesh or texture | the repo's own |
| Board topsheet and base, ski topsheet | Drawn on a canvas at load time (`src/character/board.ts`, `src/character/gearLook.ts`) | the repo's own |
| Clothes (pants, jacket, gaiter) | Grown from the base body's surface in code (`src/character/outfit.ts`) | the repo's own |

Blender itself is a tool here, not an asset: nothing from Blender's bundled assets is in the output.
