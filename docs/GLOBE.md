# The world map

The world map is a 3D globe. You spin it, search it, drop a pin anywhere, and fly down into a mountain. Then the game builds that mountain from elevation data and you ride it. All of its code is in `src/globe/`. It loads only when it is opened, so the game's first download barely grows (see [Size](#size)).

## How the game talks to it

The globe and the game share only these window events:

| Event | Direction | Detail | Meaning |
|---|---|---|---|
| `steez:open-globe` | game → globe | `{ lat?, lon? }` | Show the globe. With a spot given, start low over it and pull back to orbit. |
| `steez:spawn` | globe → game | `{ lat, lon, name, id? }` | The player committed to a spot. Build it. `id` is a curated mountain's id when a featured marker was picked; the game then rides that mountain's stored start (see [MOUNTAINS.md](MOUNTAINS.md)). |
| `steez:prefetch` | globe → game | `{ lat, lon, id? }` | A spot was selected. Start fetching its tiles while the card is read. |
| `steez:ride-ready` | game → globe | none | The rider can move. The globe crossfades out. |
| `steez:globe-closed` | globe → game | `{ error? }` | The player pressed Back without riding, or the globe failed to load. |

When `steez:ride-ready` hasn't arrived 20 s after a spawn, the globe shows "Still building …" with **Try again** (it fires `steez:spawn` again) and **Back to the globe**.

`src/globe/entry.ts` is the only globe code in the main chunk. It listens for `steez:open-globe` and loads `globeView.ts` with a dynamic import. `?globe=1` opens the globe on load. The game's side lives in `src/main.ts`: the menu's "Explore the globe" and the pause menu's "World map" fire `steez:open-globe`, every `steez:spawn` starts a ride in the selected mode and discipline, and `steez:ride-ready` fires once that ride is playing. While the globe is up the game hides its menus, reads no keys and does not step; see "Globe hand-off" in [GAMEPLAY.md](GAMEPLAY.md).

## Design brief

- **Who and what:** a player choosing where to ride. They need to find a famous mountain fast, or pick an unknown one by eye, and always get a mountain worth riding.
- **Hierarchy:** the planet comes first. The search box sits top left and Back top right. A card appears only once something is picked. The single primary action is **Drop in**.
- **Tone:** a believable Earth with real imagery, real relief and a thin atmosphere. No cartoon shading, no invented art. The interface uses the game's own glass panels, its accent colour (`#ff8a57`) and the system font.
- **Frame:** a full-screen canvas. Labels are DOM buttons, so they stay crisp and clickable. Below 640 px wide the card becomes a bottom sheet, Back shows only its icon, and the credits fold into one tappable line.
- **Motion:** eased van Wijk flights, a slow idle spin, inertia on drag and a crossfade into the ride. Reduced motion shortens every flight and turns off the spin.
- **States:** loading (the presets work before the list arrives), measuring, ready, refused (water, flat ground, poles), terrain unreadable (with Retry), flying, holding, stalled (Retry or Back), and place search unavailable.
- **Access:** the globe is a focusable `role="application"` with instructions in its label. Arrow keys spin it, Shift+arrows tilt and turn, +/− zoom, and Enter drops a pin at the centre or drops in once a spot is ready. Search is a combobox with a listbox that arrow keys move through. Announcements go to a polite live region. Escape closes the results, then the card. Key events never reach the game's window listeners.

## What it borrows, and from whom

Sources I opened while building it:

- **GitHub globe** ([How we built the GitHub globe](https://github.blog/engineering/engineering-principles/how-we-built-the-github-globe/)). The halo is a back-face shell drawn additively, the pixel ratio is capped, and the quality tier drops on slow devices. I took the halo idea and the pixel-ratio cap (1.75 on desktop, 2 on touch). Their halo is a fixed rim. Mine is brightened by how close each view ray passes to the planet, so it thins correctly as you descend.
- **Stripe globe** ([stripe.com/blog/globe](https://stripe.com/blog/globe)). A Three.js globe built for 60 fps with careful work budgets. I took the budget discipline: a hard tile cap, at most 10 mesh rebuilds a frame, 8 imagery requests at a time, and an LRU on textures and heights. I did not take their dotted look.
- **van Wijk & Nuij, "Smooth and efficient zooming and panning"** ([PDF](https://www.win.tue.nl/~vanwijk/zoompan.pdf)). Flights follow the optimal zoom-pan path: zoom out, cross, zoom in. I could open the PDF but not extract its text, so `flight.ts` uses the paper's closed form as d3's `interpolateZoom` implements it (u(s), w(s), ρ = √2), not a reading of the PDF. A flight that only descends or only climbs lowers ρ, so altitude moves in one direction only (unit-tested).
- **three-globe** ([README](https://github.com/vasturiano/three-globe), MIT). It has an equirectangular base image, a slippy-tile engine and a bump map for terrain. It has no elevation displacement from tiles, and the globe needs that to show relief and to pick the ground under the cursor. I did not add it. See [Dependencies](#dependencies).
- **EOX Sentinel-2 cloudless** ([licence page](https://cloudless.eox.at/license-legal/), [WMTS capabilities](https://tiles.maps.eox.at/wmts/1.0.0/WMTSCapabilities.xml)). See [Data](#data-and-licences).
- **Nominatim usage policy** ([operations.osmfoundation.org/policies/nominatim](https://operations.osmfoundation.org/policies/nominatim/)). See [Place search](#place-search).

Not opened during this build: CesiumJS, deck.gl, Google Earth web and NASA Eyes. I know their approaches (quadtree terrain with screen-space error, horizon culling, imagery draped on height meshes) from before this work. `tiles.ts` follows that standard design. It copies no code, art, icons or names from any of them.

## How it works

- **Frame of reference:** units are kilometres and the Earth's centre is the origin, with +y at the north pole. Lat 0 / lon 0 faces +z and lon 90° E faces +x (`geo.ts`).
- **Base globe (`earth.ts`):** a 256×128 sphere with NASA Blue Marble (day) and Black Marble (night lights) as textures. The shader has a soft terminator, an ocean glint masked by bathymetry blue, blue haze at the limb from orbit, and aerial perspective near the ground. It sits 0.8 km under the true radius, so flat tiles never z-fight with it.
- **Tiles (`tiles.ts`, `tileLayer.ts`):** a web-mercator quadtree from z5 to z14. A tile splits while its texel size, projected to the screen, exceeds 1.25 px. Tiles are culled against the horizon (by angular radius) and the frustum, capped at 200 (140 on touch). Each tile is a 33×33 grid (65×65 at z≥12) with skirts, displaced in the vertex shader by terrarium heights, with vertical exaggeration from ×1 near the ground to ×2.6 from high up. Each mesh sits at its tile's centre to keep float precision. A tile whose imagery or heights are still loading borrows from its nearest loaded ancestor, so nothing pops in as a hole.
- **Heights (`heights.ts`):** an LRU of decoded terrarium tiles with 6 parallel requests, a 15 s timeout and a 20 s retry back-off. The same cache serves meshes, picking, the camera's ground clamp and the drop check.
- **Picking:** the ray is marched against the cached terrain (with exaggeration), then refined by bisection. Without heights it falls back to the sea-level sphere.
- **Drop check (`relief.ts`):** fetch the z11 terrarium tiles within 3 km of the pin. Refuse it when the pin is at or below sea level or more than 60 % of the circle is water ("open water"), when there is less than 150 m of vertical ("too flat"), or when it lies beyond 84° latitude.
- **Markers (`markers.ts`):** symbols drawn on a 2D canvas: an accent ring for the curated mountains (the featured markers, `presetMountains()` in `data.ts`, always drawn above everything else), a peach diamond for ski areas, a white triangle for peaks. They are thinned on a screen grid and capped by altitude. Labels are pooled buttons placed greedily by priority and never overlap.
- **Search (`search.ts`):** local and accent-free. Tiers from best: exact name, name starting with the whole query as a word, whole word anywhere, name prefix, word prefix, all words of a multi-word query, substring, one typo (optimal string alignment). Ties go to prominence, so the curated mountains win. A featured mountain also matches the ski town and range words stored with it ("zermatt" finds the Matterhorn, the Breithorn and Monte Rosa), a little behind a name match. Ski towns from Wikidata (kind `t`) are searchable only; they have no marker.

## Data and licences

| Data | Source | Licence | In the repo |
|---|---|---|---|
| Day Earth | NASA Blue Marble Shaded Relief + Bathymetry via [GIBS](https://nasa-gibs.github.io/gibs-api-docs/), EPSG:4326 level 3 tiles stitched with ffmpeg | NASA imagery, no restrictions; acknowledgement requested ("imagery provided by services from NASA's Global Imagery Browse Services (GIBS)") | `public/globe/earth-day-4k.webp` 769,738 B, `earth-day-2k.webp` 203,478 B |
| Night lights | NASA VIIRS Black Marble 2016 via GIBS | as above | `public/globe/earth-night-2k.webp` 55,690 B |
| Close-up imagery | [Sentinel-2 cloudless 2016 by EOX IT Services GmbH](https://cloudless.eox.at), WMTS `s2cloudless_3857`, z0–14, fetched at runtime with no key | **CC BY 4.0** for the 2016 layer, per the layer abstract in EOX's WMTS capabilities; "contains modified Copernicus Sentinel data 2016" | streamed, not stored |
| Elevation | [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (Mapzen terrarium PNGs on AWS) | as in the README's Credits section | streamed, not stored |
| Mountains | Wikidata SPARQL, built offline by `tools/mountain-importer/build-mountains.ts` | CC0 | `public/globe/mountains.json` 192,152 B (75,083 B gzipped) |
| Place search | Nominatim / OpenStreetMap | ODbL, attribution shown with results | not stored |

**EOX licence caveat.** EOX licenses the 2017 and later cloudless layers CC BY-NC-SA, and its current licence page says commercial use needs a commercial licence. The globe uses only the 2016 layer, which the capabilities document still marks CC BY 4.0. Check this again before any paid release, and if EOX changes the 2016 terms. Swapping the layer is one constant (`IMAGERY_URL` in `tileLayer.ts`).

**Mountain list.** The build runs two queries. The first takes every ski resort (`P31/P279* Q130003`) with coordinates on Earth. The second takes mountains, volcanoes and summits (`Q8502`, `Q8072`, `Q169358`) with at least 12 Wikipedia sitelinks and 1,000 m of elevation. For each ski area the script samples z10 terrain within 3 km, moves the point to the top, records the top elevation and the vertical, and drops areas with under 150 m of vertical. The 2026-12-07 build has 3,286 rows: 1,686 ski areas (97 dropped as flat) and 1,600 peaks. To rebuild: `node tools/mountain-importer/build-mountains.ts` (Node ≥ 23.6). It sends one identified request per query to the public endpoint.

### Place search

When nothing in the local list matches, pressing Enter sends one Nominatim request. The rules follow the OSMF policy:

- Requests go out only on Enter, never while typing, so there is no autocomplete.
- Requests are serialised at least 1.1 s apart.
- Results are cached for the session.
- The query asks for `format=jsonv2&limit=5`.
- Every result list shows the attribution.

The browser's Referer identifies the site.

## Dependencies

There are no new dependencies. Everything is Three.js 0.187.0, already in the game.

- **three-globe:** it would give an equirectangular globe, slippy tiles and a bump map. It has no elevation displacement or terrain sampling, and the world map needs both for relief, picking, the ground clamp and the drop check. I would have rewritten its tile layer anyway.
- **takram three-geospatial atmosphere:** physically based and beautiful, but it means precomputed scattering textures and a post-processing pipeline. That is far more weight and GPU cost than a globe menu needs. The hand-written rim and aerial perspective read well in the stills.

## Size

From `npm run build` on 2026-12-07:

| Chunk | Raw | Gzip |
|---|---|---|
| Main `index-*.js` (game + `entry.ts`) | 633.22 kB | 166.55 kB |
| Lazy `globeView-*.js` | 70.21 kB | 24.46 kB |
| Lazy `globeView-*.css` | 11.39 kB | 3.17 kB |

Building with and without the `entry.ts` import shows the main chunk grows by 11.72 kB raw / 3.74 kB gzip (621.50 → 633.22 kB, 162.81 → 166.55 kB gzip). `entry.ts` itself is under 1 kB. Most of the growth is Three.js classes that only the globe uses, such as `Raycaster`: because the game's entry already imports `three`, Rollup keeps the shared library in the main chunk, including the parts the lazy chunk needs. Keeping them out would take a `manualChunks` split of `three` in `vite.config.ts`. That doesn't shrink the first download, so I left it alone. The first open fetches the lazy chunk, the 2k day map (or the 4k map on desktop GPUs that support 4096 px textures), the night map and the mountain list. That is about 0.35 MB on phones and about 0.9 MB on desktop, before streamed tiles.

## Checks

```bash
npm run typecheck
npx vitest run                                          # includes tests/unit/globe-*.test.ts
STEEZ_PORT=5183 npx playwright test globe.spec          # e2e: search, pin, water, flat, retry, phone
STILLS_DIR=/path STEEZ_PORT=5183 npx playwright test globe-stills
GLOBE_RECORD_DIR=/path/frames STEEZ_PORT=5183 npx playwright test globe-record
ffmpeg -framerate 30 -i /path/frames/%05d.png -c:v libx264 -b:v 4000k -pass 1 -pix_fmt yuv420p -an -f null /dev/null
ffmpeg -framerate 30 -i /path/frames/%05d.png -c:v libx264 -b:v 4000k -pass 2 -pix_fmt yuv420p -movflags +faststart fly.mp4
```

`STEEZ_PORT` sets the dev server port that Playwright starts or reuses (default 5180).

## Known limits

- Sentinel-2 pixels are 10 m. Seen from under about 6 km they look soft, so the drop-in stops at 11 km and the game's own terrain takes over from there.
- Steep walls stretch the overhead imagery, as on every draped-imagery globe.
- The idle spin and the opening view start from the player's time zone. They do not follow the real sun.
