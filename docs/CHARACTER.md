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
node tools/character/build-rider-model.ts Superhero_Male_FullBody.gltf skin.jpg public/models/rider.glb
```

`tools/character/build-rider-model.ts` (uses `@gltf-transform/core`, pinned 4.5.1) keeps only the body mesh with position, normal, UV, joints and weights, drops the eyebrows, eyes, hair and unused textures, packs the 1024 px JPEG skin as the one texture and writes one binary glb.

**Result: `public/models/rider.glb`, 552,960 bytes (540 KiB): 7,281 vertices, 12,566 triangles, 65 joints, one 80 KB texture.** It is fetched while the menu is up, so the first ride does not wait for it.

## Outfit: skinned shells

Garments are not separate models. Each one is grown from the body surface (`src/character/outfit.ts`, specs in `wardrobe.ts`):

1. **Select** the body triangles a garment covers, by bind-pose position and the region of the bones that move them (torso, upper arm, thigh and so on).
2. **Weld** vertices that the body's UV seams split, so the shell has no cracks.
3. **Offset** each vertex outwards along the welded normal by the garment's thickness (jacket 3 to 4 cm with a flared hem and a stand-up collar, pants 3.6 cm flaring 2 cm more at the boot, and the boot shells, which are never drawn but fix where the soles sit).
4. **Smooth** with Taubin passes (lambda 0.5, mu -0.53), which round off the body's muscle detail without shrinking the shell, so a jacket hangs as cloth rather than shrink-wrapping a superhero chest.
5. **Diffuse the skin weights** a few rings, so cloth creases softly at the elbows and knees instead of folding like skin.
6. **Hem** every open edge with a rolled band folded inwards, so no edge shows a paper-thin rim.
7. **Ambient occlusion** per vertex from the local concavity, darkening armpits, the crotch and the inside of the collar.
8. **Hide the body** under the clothes: only the face between the neck gaiter and the goggles is drawn.

The grown garments are pants, jacket and neck gaiter. Everything hard or stitched (helmet, goggles, gloves, boots, bindings, board, skis and poles) is modelled in Blender instead; see **Gear** below.

Because every shell shares the body's skeleton, the clothes move exactly with the body under any pose the animator makes, and there is nothing to keep in sync.

**Build.** Before the clothes are grown, `src/character/physique.ts` pulls the body's vertices towards their bone segments, weighted by their skin weights. The scale factors are: clavicle 0.76, upper arm 0.74, forearm 0.86, chest 0.82 to 0.94 down the spine, neck 0.9, pelvis 0.97, thigh 0.9, calf 0.93. This turns the source's superhero build into an ordinary athletic one; the joints and the skinning are untouched. The jacket is also thinner over the shoulder caps, so it drapes rather than pads them.

**Skier's outfit** (`SKI_OUTFIT`). The jacket and gaiter are the same as the boarder's. The pants hem drops over the ski boot cuff and stays clear of it.

**Draw calls for the whole rider: 7 on a board, 4 on skis** (were 8 and 5). Pants, jacket and gaiter are one skinned mesh with one material (a per-vertex garment id picks the look in the shader); the face is one; all the worn gear is one skinned mesh with one material; the lens is one. On a board, the board's topsheet and base are one each and the board's edges, sidewalls and both bindings are one more.

## Look

Colourway: an ember jacket (`#d4562a`) with slate (`#2b323c`) shoulder yoke, cuffs and hem band and a mustard (`#e3a933`) zip; olive pants (`#4a5538`) with darker articulated knee panels and a black scuff guard; dark boots with tan laces; black gloves with leather palms; a heather-grey gaiter; a slate helmet; a dark goggle frame with a mustard strap and a large ember-to-gold mirror lens; on skis, white ski boots with a slate cuff and mustard buckles. Warm colours against white snow and blue sky read at any distance; the dark yoke keeps the silhouette's top from blending into the sky.

Materials (`src/character/riderLook.ts`):

- **Fabric**: `MeshPhysicalMaterial`, roughness 0.5 to 0.92 by garment, sheen 0.45 so cloth catches a soft rim of light. Panels, seams, zips, pockets, knee panels, folds behind the knees and elbows and the knit of the gaiter are drawn in the fragment shader from the garment's bind-pose position, so edges are crisp at any distance and cost no texture memory. Seams press 1.5 mm into the surface through a surface-gradient bump. The pants and jacket shell also get soft drape folds round the limbs (two octaves of noise stretched along them, about 1 cm deep), a ripstop grid up close that fades out by screen size before it can shimmer, and a little gloss where folds rub.
- **Gear** (`src/character/gearLook.ts`): one `MeshPhysicalMaterial` for every modelled piece. Colour is per vertex; roughness, metalness, clear coat and the ambient occlusion baked in Blender come from a per-vertex attribute, so the helmet lacquer, glove leather, boot rubber and pole aluminium share one draw call. The ski topsheets sample a small canvas atlas.
- **Lens**: fully metallic ember mirror, near-zero roughness, clear coat, strong iridescence (0.85) and a bright environment (2.2) so it reads as a mirror at gameplay distance.
- **Board**: topsheet with an original topographic-contour graphic of a made-up summit and the game's name near the tail, under a thin, broad clear coat; a satin sintered base (waxed P-tex, no coat) with an ember stripe; metallic edges. The topsheet and base used to be glossy coats, and tipped up into a grab (a method) they mirrored the sun and the bright snow horizon across their whole width, a white streak.
- **Reflections**: a small prefiltered environment (deep sky above, pale horizon, bright snow below, a warm glow round the sun) made once per rider for the spawn's sun, so the lens, helmet and board reflect the scene's colours without touching the world's own lighting. It has no sun disc of its own: the directional light already gives every material the sun's highlight, and a disc here too lit glossy faces twice.

## Gear

Every piece of gear is original, modelled by our own Python scripts run in Blender headless (`tools/character/blender/`), with no add-on and nothing downloaded. `sh tools/character/build-gear.sh` rebuilds it:

1. `tools/character/export-gear-reference.ts` writes the fitting reference: the slimmed body's bind-pose joints, the hand and finger bones, the boot soles the animator keeps on the bindings, the pole grips, and the board and ski numbers from the game's own constants.
2. `tools/character/blender/build_gear.py` models every piece round that reference in bind space, bakes ambient occlusion with Cycles into a second UV channel, and exports one raw glb.
3. `tools/character/build-gear-model.ts` turns each Blender material name into a colour and finish, skins the pieces to the rider's bones by name, welds and lightly simplifies, quantizes, and compresses with meshopt into `public/models/gear.glb` (318 KiB). The loader and meshopt decoder are imported dynamically, in parallel with `rider.glb`.

What is modelled:

- **Helmet** (`head_gear.py`): a 22 mm shell, low at the back and over the ears, high over the brow, with a short visor, eight vents cut through with a boolean and floored with a dark grille, ear pads tucked inside, and a goggle clip at the back. Rigid on `Head`.
- **Goggles**: a wraparound frame with a nose cut-out and a foam face, a separate toric mirror lens (its own draw, the lens material above), and a mustard strap round the back of the helmet with sliders. Rigid on `Head`.
- **Gloves** (`hand_gear.py`): a lofted gauntlet and palm, double-walled at the cuff so it sits over the sleeve, five separate tapered fingers measured on the body's own fingers (thickened to a floor so they still read as fingers at gameplay distance), a thenar pad, a padded knuckle panel, a cinch strap with a pull tab and a wrist strap. Skinned to the hand and each finger joint.
- **Snowboard boots** (`foot_gear.py`): lofted from superellipse slices round the animator's soles, with a two-tone outsole, rubber toe cap and heel counter, a raised tongue with criss-cross laces and eyelets, and a BOA dial.
- **Ski boots**: a glossy two-piece shell (lower shell and cuff on a hinge rivet) with DIN toe and heel lugs and two buckles (lever, bail and catch ladder).
- **Snowboard** (`board_gear.py`): 156 cm, 25 cm waist, 7.6 m sidecut over a 118 cm effective edge (the number the physics carves with), 5.5 cm rise, modelled as a real cross-section: base, 2 mm steel edge, sidewall and a topsheet rolled over a bevelled edge.
- **Bindings**: baseplate, heel hoop, a highback over the back of the calf, a padded ankle strap and a toe strap, each with a ratchet. Placed at +-26 cm (52 cm stance), +15 / -6 degrees duck, on the topsheet.
- **Skis**: 170 cm, 130 / 85 / 115 mm, 15 m sidecut, 5.5 / 2.8 cm tip and tail rise, the same cross-section as the board, and an alpine binding with toe, AFD, heel, lever, brakes and a track. Rigid on the foot bones.
- **Poles**: cap, ridged grip and wrist strap, aluminium shaft, a basket with four spokes and a steel ferrule, built from the grips in the reference. Rigid on the hand bones.

The animator still keeps the boot soles at the procedural boots' `soleBind`, and `tests/unit/gear.test.ts` checks the modelled boot soles sit on it (6 mm in height), the bindings sit on the topsheet, the poles in the grip, and the helmet and lens on the head.

## Files

| File | What |
| --- | --- |
| `public/models/rider.glb` | base body (CC0) |
| `tools/character/build-rider-model.ts` | builds it from the source pack |
| `src/character/bodyData.ts` | plain body arrays and bone regions |
| `src/character/outfit.ts`, `wardrobe.ts` | the shell builder and the garment specs |
| `src/character/riderBuild.ts` | builds the outfit and finds the boot soles (no WebGL) |
| `src/character/riderAsset.ts` | loads the glb once and builds the outfit once |
| `src/character/riderLook.ts` | colourway, materials, reflections |
| `public/models/gear.glb` | all the gear (original, see docs/ART.md) |
| `tools/character/blender/*.py`, `tools/character/build-gear.sh` | model it in Blender, headless |
| `tools/character/export-gear-reference.ts`, `tools/character/build-gear-model.ts` | the fitting reference in, the game's glb out |
| `src/character/gearAsset.ts`, `gearLook.ts` | load it, and its material |
| `src/character/board.ts` | the board's numbers and its topsheet and base textures |
| `src/character/physique.ts` | the slimmer build |
| `src/character/rider.ts` | `RiderModel`: meshes, merged by material, posed each frame |
| `studio.html`, `src/character/studio.ts` | dev-only close-up studio for stills |
