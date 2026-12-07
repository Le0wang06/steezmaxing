# The rider

A snowboarder who reads as a real person in real gear at chase-camera distance, from a free, public-domain base body. Everything on top of the body (outfit, board, materials, animation) is built in this repo, so there are no brand, game or film characters, outfits or logos anywhere.

## Source asset

| | |
| --- | --- |
| Asset | [Universal Base Characters](https://quaternius.itch.io/universal-base-characters) by Quaternius, Standard pack |
| File used | `Superhero_Male_FullBody.gltf` (+ its `.bin`) and the light skin texture `T_Superhero_Male_Ligh.png` |
| Licence | CC0 1.0 (public domain), stated on the asset page and in the pack's `License.txt`. Credit is not required; we give it anyway (README, menu credits) |
| How it was fetched | the free download on itch.io, no account, no payment; unpacked into an empty scratch folder, nothing in it executed, only the two files above copied out |
| Skeleton | 65 joints, Unreal-style names (`root`, `pelvis`, `spine_01..03`, `neck_01`, `Head`, `clavicle/upperarm/lowerarm/hand_l/r`, fingers, `thigh/calf/foot/ball_l/r`) |
| Bind pose | T-pose facing +z, 1.81 m tall, left hand towards +x |

### Pipeline

```bash
sips -s format jpeg -s formatOptions 82 -Z 1024 T_Superhero_Male_Ligh.png --out skin.jpg
node scripts/build-rider-model.ts Superhero_Male_FullBody.gltf skin.jpg public/models/rider.glb
```

`scripts/build-rider-model.ts` (uses `@gltf-transform/core`, pinned 4.5.1) keeps only the body mesh with position, normal, UV, joints and weights, drops the eyebrows, eyes, hair and unused textures, packs the 1024 px JPEG skin as the one texture and writes one binary glb.

**Result: `public/models/rider.glb`, 552,960 bytes (540 KiB): 7,281 vertices, 12,566 triangles, 65 joints, one 80 KB texture.** It is fetched while the menu is up, so the first ride does not wait for it.

## Outfit: skinned shells

Garments are not separate models. Each one is grown from the body surface (`src/character/outfit.ts`, specs in `wardrobe.ts`):

1. **Select** the body triangles a garment covers, by bind-pose position and the region of the bones that move them (torso, upper arm, thigh and so on).
2. **Weld** vertices that the body's UV seams split, so the shell has no cracks.
3. **Offset** each vertex outwards along the welded normal by the garment's thickness (jacket 3 to 4 cm with a flared hem and a stand-up collar, pants 3.6 cm flaring 2 cm more at the boot, boots 3 cm with a flattened sole, gloves from a 4.4 cm gauntlet down to 1.2 cm on the fingers).
4. **Smooth** with Taubin passes (lambda 0.5, mu -0.53), which round off the body's muscle detail without shrinking the shell, so a jacket hangs as cloth rather than shrink-wrapping a superhero chest.
5. **Diffuse the skin weights** a few rings, so cloth creases softly at the elbows and knees instead of folding like skin.
6. **Hem** every open edge with a rolled band folded inwards, so no edge shows a paper-thin rim.
7. **Ambient occlusion** per vertex from the local concavity, darkening armpits, the crotch and the inside of the collar.
8. **Hide the body** under the clothes: only the face between the neck gaiter and the goggles is drawn.

Helmet and goggles are shells too, but bound rigidly to the `Head` joint so they never stretch. The garment set is boots, pants, jacket, gloves, neck gaiter, helmet and goggles.

Because every shell shares the body's skeleton, the clothes move exactly with the body under any pose the animator makes, and there is nothing to keep in sync.

**Build.** Before the clothes are grown, `src/character/physique.ts` pulls the body's vertices towards their bone segments, weighted by their skin weights. The scale factors are: clavicle 0.76, upper arm 0.74, forearm 0.86, chest 0.82 to 0.94 down the spine, neck 0.9, pelvis 0.97, thigh 0.9, calf 0.93. This turns the source's superhero build into an ordinary athletic one; the joints and the skinning are untouched. The jacket is also thinner over the shoulder caps, so it drapes rather than pads them.

**Skier's outfit** (`SKI_OUTFIT`). The jacket, gloves, gaiter, helmet and goggles are the same as the boarder's. Ski boots replace the board boots: a stiff 3.6 to 4.8 cm shell up to 0.34 m, with a flat 3.4 cm sole and toe and heel welts for the binding. The pants hem drops over the boot cuff and stays clear of it.

**Goggle lens.** The lens is a separate smooth patch. It is a 28 x 10 rounded-rectangle grid fitted to a quadratic surface over the goggle band, set just proud of the band, and bound rigidly to the head. Mirroring it on the faceted band itself broke the reflection into a starburst.

**Draw calls for the whole rider: 8 on a board, 5 on skis.** Boots, pants, jacket, gloves and gaiter are merged into one skinned mesh with one material (a per-vertex garment id picks the look in the shader); helmet and goggle frame are one; the lens is one; the face is one; the board is three (topsheet, base, edges) and both bindings are one.

## Look

Colourway: an ember jacket (`#d4562a`) with slate (`#2b323c`) shoulder yoke, cuffs and hem band and a mustard (`#e3a933`) zip; olive pants (`#4a5538`) with darker articulated knee panels and a black scuff guard; dark boots with tan laces; black gloves with leather palms; a heather-grey gaiter; a slate helmet; a dark goggle frame with a mustard strap and a large ember-to-gold mirror lens; on skis, white ski boots with a slate cuff and mustard buckles. Warm colours against white snow and blue sky read at any distance; the dark yoke keeps the silhouette's top from blending into the sky.

Materials (`src/render/riderLook.ts`):

- **Fabric**: `MeshPhysicalMaterial`, roughness 0.5 to 0.92 by garment, sheen 0.45 so cloth catches a soft rim of light. Panels, seams, zips, pockets, knee panels, folds behind the knees and elbows and the knit of the gaiter are drawn in the fragment shader from the garment's bind-pose position, so edges are crisp at any distance and cost no texture memory. Seams press 1.5 mm into the surface through a surface-gradient bump. The pants and jacket shell also get soft drape folds round the limbs (two octaves of noise stretched along them, about 1 cm deep), a ripstop grid up close that fades out by screen size before it can shimmer, and a little gloss where folds rub.
- **Helmet**: matte plastic with a light clear coat.
- **Lens**: fully metallic ember mirror, near-zero roughness, clear coat, strong iridescence (0.85) and a bright environment (2.2) so it reads as a mirror at gameplay distance.
- **Board**: topsheet with an original topographic-contour graphic of a made-up summit and the game's name near the tail, under a thin, broad clear coat; a satin sintered base (waxed P-tex, no coat) with an ember stripe; metallic edges. The topsheet and base used to be glossy coats, and tipped up into a grab (a method) they mirrored the sun and the bright snow horizon across their whole width, a white streak.
- **Reflections**: a small prefiltered environment (deep sky above, pale horizon, bright snow below, a warm glow round the sun) made once per rider for the spawn's sun, so the lens, helmet and board reflect the scene's colours without touching the world's own lighting. It has no sun disc of its own: the directional light already gives every material the sun's highlight, and a disc here too lit glossy faces twice.

## Board and bindings

Modelled in code (`src/render/board.ts`): 156 cm long, 25 cm waist, sidecut radius 7.6 m over a 118 cm effective edge (the same number the physics carves with), rounded tip and tail with 5.5 cm of rise, 13 mm thick at the centre tapering to 6 mm, 2 mm edge bevel. Bindings at +-26 cm (52 cm stance), angled +15 / -6 degrees (duck), each with a baseplate, disc, heel cup, highback leaning 14 degrees, ankle and toe straps and mustard ratchets.

## Skis, bindings and poles

Modelled in code (`src/render/skiGear.ts`) and drawn as a single skinned mesh with one material.

Each ski is rigid on its foot bone:

- Shape: 170 cm long, 13 / 8.5 / 11.5 cm at the tip, waist and tail, a 15 m sidecut (the number the physics carves with), 5.5 cm of tip rise and 2.8 cm of tail rise, 17 mm thick underfoot tapering to 8 mm, sampled at 72 stations.
- Topsheet: an original graphic of a slate gradient with contour lines, an ember shovel with a chevron, mustard pinstripes, the game's name and "170 / R15".
- Binding: a plate, toe and heel pieces, and mustard levers.

Each pole is rigid on its hand bone. It is 125 cm long, with a rubber grip, an aluminium shaft, a mustard basket and a steel tip.

## Files

| File | What |
| --- | --- |
| `public/models/rider.glb` | base body (CC0) |
| `scripts/build-rider-model.ts` | builds it from the source pack |
| `src/character/bodyData.ts` | plain body arrays and bone regions |
| `src/character/outfit.ts`, `wardrobe.ts` | the shell builder and the garment specs |
| `src/character/riderBuild.ts` | builds the outfit and finds the boot soles (no WebGL) |
| `src/render/riderAsset.ts` | loads the glb once and builds the outfit once |
| `src/render/riderLook.ts` | colourway, materials, reflections |
| `src/render/board.ts` | board and bindings |
| `src/render/skiGear.ts` | skis, bindings and poles |
| `src/render/goggleLens.ts` | the smooth mirrored lens patch |
| `src/character/physique.ts` | the slimmer build |
| `src/render/rider.ts` | `RiderModel`: meshes, merged by material, posed each frame |
| `studio.html`, `src/studio/studio.ts` | dev-only close-up studio for stills |
