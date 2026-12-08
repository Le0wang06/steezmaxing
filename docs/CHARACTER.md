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

**Result: `public/models/rider.glb`, 552,960 bytes (540 KiB): 7,281 vertices, 12,566 triangles, 65 joints, one 80 KB texture.** Since the modelled outfit it is a build input and a test fixture only: the Blender build models everything from it and ships the skeleton inside `gear.glb`, so the game no longer downloads it.

## Outfit: modelled in Blender

The jacket, pants and neck gaiter are modelled in the same headless Blender run as the gear (`tools/character/blender/garments.py`, `folds.py`, `garments_math.py`), from the slimmed base body in the fitting reference:

1. **Drape.** Each garment starts as radial profiles round the body's bones (torso, arms, legs), offset by the garment's ease: the jacket hangs well off the chest and back and flares at the hem, the pants are baggy through the thigh and stack over the boot, the gaiter sits close round the neck.
2. **Remesh** with a voxel remesh and QuadriFlow into clean quads, then **cut** at the hems, cuffs, collar and waist, with the hood, collar and a hem band over the pants modelled on.
3. **Folds.** Large folds (stacking at the ankle, bunching at the elbow and behind the knee) are in the mesh; fine folds, seams, welts, pocket edges and the hem band are baked into `public/models/fabric-height.webp` (8-bit, 0.5 = flat, full range +-8 mm), which the fabric shader turns into a surface-gradient bump.
4. **Skin** by weight transfer from the base body, limited to the bones each garment may follow, so a sleeve never follows the spine and the pants never follow an arm.
5. **Bake** per-vertex ambient occlusion, and write a `_cloth` attribute: AO, how much the jacket hem and the hood swing, and the garment id (pants 1, jacket 2, gaiter 4).

The face is the base body's uncovered face triangles, cut out in the same run with a crop of its own skin texture (`public/models/face.webp`). The rest of the body is not shipped.

**Secondary motion** (`src/character/clothSwing.ts`): the jacket hem hangs off the pelvis and the hood off the upper spine on damped springs driven by those bones' acceleration (capped at 45 m/s^2), the wind of the ride and a little flutter, integrated in fixed 1/240 s steps so it moves the same at any frame rate. A spin flares the hem. The offsets go to the fabric shader as uniforms and are added in bind space before skinning, so they cost no extra bones. An anchor that lands more than 2 m from where its own motion predicted (a restart, a teleport) puts the springs back at rest; the frame blend's interpolated positions move smoothly and never trip it.

**Skier's outfit.** The jacket and gaiter are the same; the pants stack over the ski boot cuff.

**Draw calls for the whole rider: 7 on a board, 4 on skis.** Pants, jacket and gaiter are one skinned mesh with one material (the garment id picks the look in the shader); the face is one; all the worn gear is one skinned mesh with one material; the lens is one. On a board, the board's topsheet and base are one each and the board's edges, sidewalls and both bindings are one more.

**Download: about 465 kB gzipped in all** (`gear.glb` 486,480 bytes, `face.webp` 22,706, `fabric-height.webp` 131,094; 464,566 bytes gzipped), against the 600 kB budget; it was 585 kB with `rider.glb`. `tests/unit/gear.test.ts` holds the budget.

## Look

Colourway: an ember jacket (`#d4562a`) with slate (`#2b323c`) shoulder yoke, cuffs and hem band and a mustard (`#e3a933`) zip; olive pants (`#4a5538`) with darker articulated knee panels and a black scuff guard; dark boots with tan laces; black gloves with leather palms; a heather-grey gaiter; a slate helmet; a dark goggle frame with a mustard strap and a large ember-to-gold mirror lens; on skis, white ski boots with a slate cuff and mustard buckles. Warm colours against white snow and blue sky read at any distance; the dark yoke keeps the silhouette's top from blending into the sky.

Materials (`src/character/riderLook.ts`):

- **Fabric**: `MeshPhysicalMaterial`, roughness 0.5 to 0.92 by garment, sheen 0.45 so cloth catches a soft rim of light. The fold height map bumps the surface (an unnormalised surface gradient, so the bump keeps its scale on stretched triangles), darkens the fold cavities and adds a little gloss where folds rub. Colour blocks (the slate yoke, shoulder caps and cuffs, the hem band, the knee panels and scuff guard), the mustard zip tape, the pocket zips and the side seams are drawn in the fragment shader from the garment's bind-pose position, so their edges are crisp at any distance; the gaiter gets a heather knit.
- **Gear** (`src/character/gearLook.ts`): one `MeshPhysicalMaterial` for every modelled piece. Colour is per vertex; roughness, metalness, clear coat and the ambient occlusion baked in Blender come from a per-vertex attribute, so the helmet lacquer, glove leather, boot rubber and pole aluminium share one draw call. The ski topsheets sample a small canvas atlas.
- **Lens**: fully metallic ember mirror, near-zero roughness, clear coat, strong iridescence (0.85) and a bright environment (2.2) so it reads as a mirror at gameplay distance.
- **Board**: topsheet with an original topographic-contour graphic of a made-up summit and the game's name near the tail, under a thin, broad clear coat; a satin sintered base (waxed P-tex, no coat) with an ember stripe; metallic edges. The topsheet and base used to be glossy coats, and tipped up into a grab (a method) they mirrored the sun and the bright snow horizon across their whole width, a white streak.
- **Reflections**: a small prefiltered environment (deep sky above, pale horizon, bright snow below, a warm glow round the sun) made once per rider for the spawn's sun, so the lens, helmet and board reflect the scene's colours without touching the world's own lighting. It has no sun disc of its own: the directional light already gives every material the sun's highlight, and a disc here too lit glossy faces twice.

## Gear

Every piece of gear is original, modelled by our own Python scripts run in Blender headless (`tools/character/blender/`), with no add-on and nothing downloaded. `sh tools/character/build-gear.sh` rebuilds it:

1. `tools/character/export-gear-reference.ts` writes the fitting reference: the slimmed body's bind-pose joints, the hand and finger bones, the boot soles the animator keeps on the bindings, the pole grips, and the board and ski numbers from the game's own constants.
2. `tools/character/blender/build_gear.py` models every piece round that reference in bind space, bakes ambient occlusion with Cycles into a second UV channel, and exports one raw glb.
3. `tools/character/build-gear-model.ts` turns each Blender material name into a colour and finish, skins the pieces to the rider's bones by name, welds and lightly simplifies, quantizes, and compresses with meshopt into `public/models/gear.glb` (475 KiB with the outfit, the face and the skeleton). The loader and meshopt decoder are imported dynamically, in parallel with the two textures.

What is modelled:

- **Helmet** (`head_gear.py`): a 22 mm shell, low at the back and over the ears, high over the brow, with a short visor, eight vents cut through with a boolean and floored with a dark grille, ear pads tucked inside, and a goggle clip at the back. Rigid on `Head`.
- **Goggles**: a wraparound frame with a nose cut-out and a foam face, a separate toric mirror lens (its own draw, the lens material above), and a mustard strap round the back of the helmet with sliders. Rigid on `Head`.
- **Gloves** (`hand_gear.py`): a lofted gauntlet and palm, double-walled at the cuff so it sits over the sleeve, five separate tapered fingers measured on the body's own fingers (thickened to a floor so they still read as fingers at gameplay distance), a thenar pad, a padded knuckle panel, a cinch strap with a pull tab and a wrist strap. Skinned to the hand and each finger joint. The base body's bind pose splays the thumb out of the palm; relaxed, it now lies along the side of the index finger, curled in a little, and it closes faster than the fingers until, in a fist, it wraps across the curled fingers (round the pole grip on skis) (`animatorCore.ts` `THUMB_*`), so a grip reads as a grip.
- **Snowboard boots** (`foot_gear.py`): lofted from superellipse slices round the animator's soles, with a two-tone outsole, rubber toe cap and heel counter, a raised tongue with criss-cross laces and eyelets, and a BOA dial.
- **Ski boots**: a glossy two-piece shell (lower shell and cuff on a hinge rivet) with DIN toe and heel lugs and two buckles (lever, bail and catch ladder).
- **Snowboard** (`board_gear.py`): 156 cm, 25 cm waist, 7.6 m sidecut over a 118 cm effective edge (the number the physics carves with), 5.5 cm rise, modelled as a real cross-section: base, 2 mm steel edge, sidewall and a topsheet rolled over a bevelled edge.
- **Bindings**: baseplate, heel hoop, a padded ankle strap and a toe strap, each with a ratchet. Placed at +-26 cm (52 cm stance), +15 / -6 degrees duck, on the topsheet.
- **Highbacks**: separate pieces skinned like the boots, so they lean with the shin; each hugs the back of the boot (4 mm off it, 6 mm thick, +-62 degrees round the heel) and sits inside the pants, and the build fails if any part of one comes within 4 mm of the pants. No gap opens behind the calf in a crouch.
- **Skis**: 170 cm, 130 / 85 / 115 mm, 15 m sidecut, 5.5 / 2.8 cm tip and tail rise, the same cross-section as the board, and an alpine binding with toe, AFD, heel, lever, brakes and a track. Rigid on the foot bones.
- **Poles**: cap, ridged grip and wrist strap, aluminium shaft, a basket with four spokes and a steel ferrule, built from the grips in the reference. Rigid on the hand bones.

`gear.glb` carries the skeleton (name, parent and bind transform of each of the 65 joints) and the boot soles the animator holds on the bindings, so the game builds the armature from it alone. `tests/unit/gear.test.ts` checks the skeleton and soles match the base body, every piece and garment is skinned to allowed bones with weights summing to 1, the cloth covers the body, the modelled boot soles sit on the sole points (6 mm in height), the bindings sit on the topsheet, the highbacks behind the boots, the poles in the grip, the thumbs close across the fingers, each grab's fist lands on the board edge, and the helmet and lens sit on the head.

## Files

| File | What |
| --- | --- |
| `public/models/rider.glb` | base body (CC0): a build input and test fixture, not downloaded by the game |
| `tools/character/build-rider-model.ts` | builds it from the source pack |
| `tools/character/blender/garments.py`, `folds.py`, `garments_math.py` | the outfit, its folds and the face, modelled in Blender |
| `tools/character/blender/*_gear.py`, `gearlib.py`, `build_gear.py`, `tools/character/build-gear.sh` | the gear, and the headless build that runs it all |
| `tools/character/export-gear-reference.ts`, `tools/character/build-gear-model.ts` | the fitting reference in, the game's glb out |
| `public/models/gear.glb`, `face.webp`, `fabric-height.webp` | the outfit, face, gear and skeleton; the face texture; the fold map (see docs/ART.md) |
| `src/character/riderAsset.ts`, `gearAsset.ts` | load the three files once |
| `src/character/riderLook.ts`, `gearLook.ts` | colourway, fabric, skin, lens and gear materials, reflections |
| `src/character/clothSwing.ts` | the jacket hem and hood springs |
| `src/character/board.ts` | the board's numbers, its edge's half-width, and its topsheet and base textures |
| `src/character/rider.ts` | `RiderModel`: armature, meshes merged by material, posed each frame |
| `src/character/riderBuild.ts`, `outfit.ts`, `wardrobe.ts`, `physique.ts`, `bodyData.ts` | the fitting reference for the Blender build: the slim build and the boot shells that fix the soles (no WebGL, not in the game bundle) |
| `studio.html`, `src/character/studio.ts` | dev-only close-up studio for stills |
