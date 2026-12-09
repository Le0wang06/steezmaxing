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

1. **Drape.** Each garment starts as radial profiles round the body's bones (torso, arms, legs), offset by the garment's ease. The cut is a modern freestyle one: the jacket is oversized and boxy (a squarer section, a slower drape down from the chest, dropped shoulders) and hangs past the hips; the sleeves are wide but taper from the shoulder to the wrist (`SLEEVE_STYLE` in `garments.py`; slimmed on 2026-12-09, when uniformly thick tubes read as stacked parts), sag a little underneath and run past the wrist over the glove gauntlet (`SLEEVE_END` 0.622 m), so they bunch at the cuff; the shoulder seam runs out level from the collar to the dropped shoulder, so the rider stands tall in the jacket instead of hunching into it; the hood is deep; the pants are baggy through the thigh and stack over the boot. The gaiter is pulled down to a rolled neck under the jaw (`FACE_OPEN` in `src/character/wardrobe.ts`), so the chin and mouth show and the rider reads as a person; behind, it rises to tuck 5 mm under the beanie's rim at the nape, so the back of the neck does not show as a pale strip from the chase camera; set it to `'eyes'` and rebuild for the old gaiter up over the nose into the goggles' nose cut-out. Both were rendered side by side on 2026-12-08 and the lower face read better: with the gaiter up the head was a helmet on a black tube.

   **Beanie** (2026-12-09, `head_gear.py` `BeanieShape`, `build_beanie`): a rib-knit cap fitted over the scalp's own outline (the furthest scalp point per azimuth and elevation round the head's centre, smoothed, 7 mm of ease), with a little slouch at the crown (2.6 cm, more towards the back) and a folded cuff standing 8 mm proud whose top runs on a smooth line 4.2 cm above the rim at the front and 6 cm at the back. Its rim (`beanie_edge`) sits under the goggle frame's top at the brow, over the ears and at 1.63 m at the nape. It is a garment, finished with the clothes (rolled rim lip, the shared atlas, AO), drawn by the fabric shader and rigid on `Head`. It replaced a vented hard-shell helmet: the director said the rider looked like lego pieces put together, and the helmet was the clearest toy part on him.
2. **Remesh** with a voxel remesh and QuadriFlow into clean quads, then **cut** at the hems, cuffs, collar and waist, with the hood, collar and a hem band over the pants modelled on.
3. **Folds.** Large folds are in the mesh, deep enough (9 to 14 mm) to change the silhouette: on the jacket, rings piling up over the glove gauntlet at the cuff, rings and chevrons at the elbow, twisting folds under the upper arm, folds fanning from the armpits across the chest and back, drape falling from the chest and shoulder blades, and a hem that hangs in soft cones; on the pants, a stack of rings over the boot, folds across the front of the knee and behind it, and the cargo pocket and its flap standing off the thigh. The jacket body's folds are ridges only (no valley beside them), so nothing pulls the jacket in onto the pants; fine folds, seams, welts, pocket edges and the hem band are baked into `public/models/fabric-height.webp` (8-bit, 0.5 = flat, full range +-10 mm; the deeper cuff bunching reaches 9.3 mm, so the old +-8 mm range clipped it), which the fabric shader turns into a surface-gradient bump.
4. **Skin** by weight transfer from the base body, limited to the bones each garment may follow, so a sleeve never follows the spine and the pants never follow an arm.
5. **Bake** per-vertex ambient occlusion, and write a `_cloth` attribute: AO, how much the jacket hem and the hood swing, and the garment id (pants 1, jacket 2, gaiter 4).

The face is the base body's uncovered face triangles, cut out in the same run with a crop of its own skin texture (`public/models/face.webp`). The rest of the body is not shipped.

**Secondary motion** (`src/character/clothSwing.ts`): the jacket hem hangs off the pelvis and the hood off the upper spine on damped springs driven by those bones' acceleration (capped at 45 m/s^2), the wind of the ride and a little flutter, integrated in fixed 1/240 s steps so it moves the same at any frame rate. A spin flares the hem. The front of the hem also tents forward and up over each thigh as it swings forward of the pelvis (`hemTent`, up to 0.2 m forward at full flex; no spring, so it follows the pose even when time stands still): the jacket follows only the torso bones (the gear test holds that), so before this the pants' thighs pushed through the hem whenever the hips flexed. Folded further, knees to the chest in a flip's tuck, the band of jacket round the upper thighs stood out empty as an open cone; there the hem rides up the pelvis (up to 0.13 m) and draws in round the hips (0.045 m) instead (`hemTuck`, from the thighs' mean swing from hanging, 1.85 to 2.25 rad: riding stays near 0.8 and a landing's crouch under 1.78, a board tuck folds about 2.1 and a ski tuck 2.5). The offsets go to the fabric shader as uniforms and are added in bind space before skinning, so they cost no extra bones. An anchor that lands more than 2 m from where its own motion predicted (a restart, a teleport) puts the springs back at rest; the frame blend's interpolated positions move smoothly and never trip it.

**Skier's outfit.** The jacket and gaiter are the same; the pants stack over the ski boot cuff.

**Draw calls for the whole rider: 7 on a board, 4 on skis.** Pants, jacket, gaiter and beanie are one skinned mesh with one material (the garment id picks the look in the shader); the face is one; all the worn gear is one skinned mesh with one material; the lens is one. On a board, the board's topsheet and base are one each and the board's edges, sidewalls and both bindings are one more.

**Download: about 562 kB gzipped in all** (`gear.glb` 527,824 bytes, `face.webp` 24,314, `fabric-height.webp` 189,056; 561,547 bytes gzipped at level 9), against the 600 kB budget; it was 549 kB with the helmet (2026-12-08), 465 kB before the 2026-12-08 art passes and 585 kB with `rider.glb`. The beanie is 3,540 triangles against the helmet's 6,820, and the face grew from 1,884 to 2,174 triangles with the skin under the beanie's rim. The modelled folds cost about 33 kB of mesh and the finer fold map about 52 kB. `tests/unit/gear.test.ts` holds the budget.

**Pose cost: about 0.015 ms a frame** (median; p99 0.022 to 0.041 ms, worst 0.2 ms on the first, cold run; measured 2026-12-08): the animator, the cloth springs, the hem tent and the bone matrix update on the real skeleton, 1,380 frames at 60 fps over a 24 s autopilot run on a synthetic ridge, three runs in Node on an Apple-silicon Mac. Skinning on the GPU is not in that number.

## Look

Colourway (`src/character/palette.ts`, read by the fabric shader, the board and ski graphics and the gear finishes, so they cannot drift apart), since 2026-12-09: a cobalt jacket (`#22409a`) with a navy (`#1f2a58`) chevron yoke, hood and hem band (the cuffs in the jacket colour), lime (`#c8f03c`) piping under the yoke, zip tape and drawcord toggles; sand pants (`#b09a72`) with a barely darker (`#a28c64`) tone on the articulated knee panels and cargo-pocket flaps, a brown (`#5e503c`) scuff guard and topstitched seams; a rust (`#c4521f`) rib-knit beanie with a lime woven label on the cuff; a navy knit gaiter (`#232b4a`); a dark goggle frame with a lime strap and a mirror lens graded red (`#c8240a`) at the top to amber (`#ffb21a`) at the bottom; dark gloves with a lime tab and a charcoal knuckle pad; dark boots with lime laces and a cobalt panel; a lime board with a black ridge graphic. On skis, white ski boots with a cobalt cuff and lime buckles.

Why: from the chase camera the rider is a few hundred pixels tall, so the look is three big blocks and one accent. One saturated hue (cobalt) holds against both white snow and a pale sky. The 2026-12-08 colourway (near-black yoke and cuffs, charcoal pants with near-black knee panels and scuff guard, a cobalt helmet) cut the figure into many hard-edged dark and light blocks, which is most of why the director saw lego pieces; now every second tone is a shade of the colour it sits on (navy on cobalt, a darker sand on sand), so each garment reads as one piece of cloth. The warm sand pants and rust beanie are complements of the cobalt: the legs read as fabric rather than armour against the snow, and the beanie makes the head the figure's focal point. Lime stays on small details and the board.

Materials (`src/character/riderLook.ts`):

- **Fabric**: `MeshPhysicalMaterial`, matte (roughness about 0.85, drifting with a slow wear noise), with a faint sheen (0.3, sheen roughness 0.8) tinted by the cloth's own colour per fragment: the old white sheen at 0.45 turned every colour pale and satin-shiny. The fold height map bumps the surface (an unnormalised surface gradient, so the bump keeps its scale on stretched triangles) and darkens the fold cavities. Colour blocks (the chevron yoke, hood, hem band, knee panels and scuff guard), the lime piping, zip tape and toggles, the pocket zips and the seams are drawn in the fragment shader from the garment's bind-pose position, so their edges are crisp at any distance. Seams are a bump, a darker line and a row of topstitching either side, and thin lines fade out once they are thinner than a pixel instead of spreading into a dark band. The gaiter gets a rib knit, and the beanie a chunkier one (44 ribs round the head, faded where they get thinner than a few pixels so they never turn into a moire star at the crown), a darker fold line along the cuff's top and a small lime label. The cloth takes 72% of the sky's fill light that the snow does (`CLOTH_FILL`) and a soft sky-tinted rim at grazing angles (0.25 of the cloth's colour lifted towards the sky), so the lit and shaded sides part and the outline reads as one soft form rather than evenly lit blocks.
- **Head**: drawn 1.1 times the base body's size about the neck joint (`HEAD_SCALE` in `rider.ts`, set on the `Head` bone after the skeleton takes its bind inverses): a stylised game proportion, so the head holds its own against the baggy outfit instead of reading as a small ball on a big block. Only the drawing changes; the rig's joints, the IK and the physics are untouched.
- **Gear** (`src/character/gearLook.ts`): one `MeshPhysicalMaterial` for every modelled piece. Colour is per vertex; roughness, metalness, clear coat and the ambient occlusion baked in Blender come from a per-vertex attribute, so the goggle frame, glove leather, boot rubber and pole aluminium share one draw call. The ski topsheets sample a small canvas atlas.
- **Lens**: a fully metallic mirror (roughness 0.1, a soft clear coat, environment 1.5, its output capped at 1.1 so the sun caught edge-on, as in the brake pose, stays a highlight instead of blooming into a white star) whose colour runs from red at the top of the lens to amber at the bottom (a gradient in the shader on bind-pose height), the way real mirror coatings are graded. A flat-coloured one read as a pale salmon plate.
- **Board**: a lime topsheet (a shade deeper than the accent, so a whole sunlit board does not bloom) with black chevron nose and tail caps, a black three-peak ridge with a snow cap, a cobalt sun, pinstripes and the game's name in the tail, all drawn on a canvas, under a thin, broad clear coat (0.15); a satin sintered base (waxed P-tex, no coat), black with lime and cobalt diagonal stripes; metallic edges. The topsheet and base used to be glossy coats, and tipped up into a grab (a method) they mirrored the sun and the bright snow horizon across their whole width, a white streak.
- **Reflections**: a small prefiltered environment (deep sky above, pale horizon, bright snow below, a warm glow round the sun) made once per rider for the spawn's sun, so the lens, goggle frame and board reflect the scene's colours without touching the world's own lighting. It has no sun disc of its own: the directional light already gives every material the sun's highlight, and a disc here too lit glossy faces twice.

## Gear

Every piece of gear is original, modelled by our own Python scripts run in Blender headless (`tools/character/blender/`), with no add-on and nothing downloaded. `sh tools/character/build-gear.sh` rebuilds it:

1. `tools/character/export-gear-reference.ts` writes the fitting reference: the slimmed body's bind-pose joints, the hand and finger bones, the boot soles the animator keeps on the bindings, the pole grips, and the board and ski numbers from the game's own constants.
2. `tools/character/blender/build_gear.py` models every piece round that reference in bind space, bakes ambient occlusion with Cycles into a second UV channel, and exports one raw glb.
3. `tools/character/build-gear-model.ts` turns each Blender material name into a colour and finish, skins the pieces to the rider's bones by name, welds and lightly simplifies, quantizes, and compresses with meshopt into `public/models/gear.glb` (511 KiB with the outfit, the face and the skeleton; the gear test's ceiling is 520 KiB). The loader and meshopt decoder are imported dynamically, in parallel with the two textures.

What is modelled:

- **Beanie**: see the outfit above; it is a garment, not gear.
- **Goggles**: a wraparound frame with a nose cut-out and a foam face, a separate toric mirror lens (its own draw, the lens material above), and a lime strap round the back of the beanie (on the beanie's own surface, so it presses into the knit) with sliders. Rigid on `Head`.
- **Gloves** (`hand_gear.py`): a lofted gauntlet and palm, double-walled at the cuff so it sits over the sleeve, five separate fingers measured on the body's own fingers but 10% shorter (the thumb 5%), flatter than round, swelling at the middle joint and narrowing before a rounded tip so they read as padded fingers rather than tubes, padded to an insulated glove's thickness (a floor and a ceiling on each finger's radius, a 3.5 mm shell and a fuller palm and knuckle), a thenar pad, a padded knuckle panel that sits proud of the shell (it used to sit inside it and show through in patches), a cinch strap with a pull tab and a wrist strap. Skinned to the hand and each finger joint. The base body's bind pose splays the thumb out of the palm; relaxed, it now lies along the side of the index finger, curled in a little, and it closes faster than the fingers until, in a fist, it wraps across the curled fingers (round the pole grip on skis) (`animatorCore.ts` `THUMB_*`), so a grip reads as a grip. Each finger joint keeps a small rest bend (`FINGER_REST`, 0.22 / 0.3 / 0.2 rad), so an open hand reads as a relaxed gloved hand, not a mannequin's flat one.
- **Snowboard boots** (`foot_gear.py`): lofted from superellipse slices round the animator's soles, with a two-tone outsole, rubber toe cap and heel counter, a raised tongue with criss-cross laces and eyelets, and a BOA dial.
- **Ski boots**: a glossy two-piece shell (lower shell and cuff on a hinge rivet) with DIN toe and heel lugs and two buckles (lever, bail and catch ladder).
- **Snowboard** (`board_gear.py`): 156 cm, 25 cm waist, 7.6 m sidecut over a 118 cm effective edge (the number the physics carves with), 5.5 cm rise, modelled as a real cross-section: base, 2 mm steel edge, sidewall and a topsheet rolled over a bevelled edge.
- **Bindings**: baseplate, heel hoop, a padded ankle strap and a toe strap, each with a ratchet. Placed at +-26 cm (52 cm stance), +15 / -6 degrees duck, on the topsheet.
- **Highbacks**: separate pieces skinned like the boots, so they lean with the shin; each hugs the back of the boot (4 mm off it, 6 mm thick, +-62 degrees round the heel) and sits inside the pants, and the build fails if any part of one comes within 4 mm of the pants. No gap opens behind the calf in a crouch.
- **Skis**: 170 cm, 130 / 85 / 115 mm, 15 m sidecut, 5.5 / 2.8 cm tip and tail rise, the same cross-section as the board, and an alpine binding with toe, AFD, heel, lever, brakes and a track. Rigid on the foot bones.
- **Poles**: cap, ridged grip and wrist strap, aluminium shaft, a basket with four spokes and a steel ferrule, built from the grips in the reference. Rigid on the hand bones.

`gear.glb` carries the skeleton (name, parent and bind transform of each of the 65 joints) and the boot soles the animator holds on the bindings, so the game builds the armature from it alone. `tests/unit/gear.test.ts` checks the skeleton and soles match the base body, every piece and garment is skinned to allowed bones with weights summing to 1, the cloth covers the body, the modelled boot soles sit on the sole points (6 mm in height), the bindings sit on the topsheet, the highbacks behind the boots, the poles in the grip, the thumbs close across the fingers, each grab's fist lands on the board edge, and the beanie and lens sit on the head with no scalp vertex outside the knit.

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
| `src/character/airTilt.ts` | the drawn air tilt about the centre-of-mass pivot, and the clamps that respect it (docs/MOVEMENT.md, "Flips, corks and spins") |
| `src/character/trickMotion.ts` | the trick signals: somersault, cartwheel, spin, cork, spot and stomp |
| `src/character/trickDriver.ts` | scripted flips, corks and spins for the studio and the tests (not in the game) |
| `studio.html`, `src/character/studio.ts` | dev-only close-up studio for stills |

**Trick stills.** `studio.html?trick=<name>` poses a scripted trick (backflip, layout, frontflip, cork720, doublecork, rodeo, misty; add `discipline=ski` for skis). `at=0.5` picks the moment by the share of the rotation done, `t=1.47` by seconds since the pop (past the trick's air time is after the landing). `view=side|chase|close` picks the camera (close with `focus=hands|head`), and `seq=8` draws an 8-frame sequence sheet across the air and the landing. `STILLS_DIR=<dir> STEEZ_PORT=<port> npx playwright test trick-stills` writes the whole set for both disciplines.
