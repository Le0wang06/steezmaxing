# Credits for the files in public/models

| File | What | Source | Licence |
| --- | --- | --- | --- |
| `rider.glb` | The base body and its 65-joint skeleton (a build input and test fixture; the game does not download it) | [Universal Base Characters](https://quaternius.itch.io/universal-base-characters) by Quaternius, Standard pack (the free download), `Superhero_Male_FullBody.gltf` and its light skin texture | CC0 1.0. The page's licence field reads "Creative Commons Zero v1.0 Universal" and its text "Free to use in personal, educational and commercial projects. (CC0 License)". Checked on the page on 2026-12-08 and again on 2026-12-09 |
| `gear.glb` | The rider as the game draws it: jacket, pants, gaiter and knit beanie; goggles; gloves; snowboard and ski boots; board, bindings, skis and poles; the face; the skeleton | Modelled from scratch by `tools/character/blender/*.py` in Blender run headless (`sh tools/character/build-gear.sh`) round the base body above; the face is the base body's own face triangles and its skeleton is the base body's | The repo's own work; the face and skeleton derive from the CC0 base body |
| `face.webp` | The face's skin texture | A crop of the base body's CC0 skin texture, made by the same build | CC0 (derived from the base body) |
| `fabric-height.webp` | The clothes' fine folds, seams and pocket edges as a height map | Baked by `tools/character/blender/garments.py` and `folds.py` in the same build, the folds from a cloth simulation of the clothes in Blender (`cloth_sim.py`) | The repo's own work |

Outside textures in `public/terrain` (`snow-height.jpg`, Poly Haven "Snow 02"; `rock-detail.jpg`, Poly Haven "Rock Face 03" by Dario Barresi and Rico Cilliers) are CC0 1.0 too and are recorded in `docs/ART.md`.

No mesh, texture or animation from any commercial game is in this folder. Mixamo was not used (its terms are not CC0). The full record of outside assets is in `docs/ART.md`.
