# The curated mountains

About fifty famous peaks and ski areas, from every continent with snow, each one checked to load and to ride well. They are the menu's picker, the globe's featured markers and the `?peak=<id>` URLs. Any other spot on Earth still works through the globe or the pin form; those spots search for a start near their summit at load time, as before.

## What an entry holds

`src/geospatial/mountainData.ts` is generated; do not edit it. `tools/mountain-importer/mountain-seeds.ts` is the hand-made input (name, place line, region group, ski-town search words and a rough position).

| Field | Meaning |
|---|---|
| `summit` | Latitude, longitude and height of the reference summit, from Wikidata (CC0). A ski area's reference summit is its highest named peak. |
| `source` | `Wikidata Q… (CC0)`: the entity the summit values came from. |
| `start` | The latitude and longitude of the start, the compass heading the rider faces, the vertical metres of the race course from there, the start slope, the traced line's length and its steepest slope. |
| `center` | The middle of the 8.5 km square of terrain the game loads for this mountain. It sits halfway down the race line, so the whole course fits inside the first load. |
| `aliases` | Words the search also matches: the ski town, an old name. |
| `osm` | Optional. How many pistes and lifts the mountain's data package holds (see "The mountain data package" below). |

The globe shows the summit. The game puts the rider on `start` and lays the race down that start's fall line.

## How a start is chosen (`tools/mountain-importer/curate-mountains.ts`)

1. Look up the seed's name on Wikidata and keep the entity whose coordinates are within 12 km of the seed's guess, that has a height, and whose description reads as a mountain (not a lift, hut or pass). One request at a time, two seconds apart, identified by a User-Agent.
2. Load the game's terrain (zoom 13) around that summit and search the ground within 2.5 km of it (`searchStart` in `src/geospatial/startSearch.ts`). A candidate needs a start slope of 10 to 34 degrees, a first 30 m that is not a drop-off, a fall line traced by the game's own `traceFallLine` that stays above sea level, an opening stretch that is a real downhill (8 degrees or more over the first 120 m) and room for at least three gates. A strong start comes first (`STRONG_START` in `src/geospatial/startSearch.ts`): the first 120 m of the line average at least 16 degrees and the line has dropped 40 m by 120 m of it and 80 m by 250 m, so the rider is on a real slope from the first second and not on a plateau that rolls over later. The search insists on it and relaxes it only for a mountain with no start that meets it (none of the 55 needed that). The score is the race's vertical (at most 2,000 m) minus 0.35 per metre the start sits below the summit, minus a penalty for every metre of line steeper than 48 degrees (cliff) or 40 degrees (steep), and minus a penalty for a line that averages over 32 degrees. The winner is refined on every sample around it.
3. Move the terrain window to the middle of the start-to-finish line, re-trace from the start there (the window edge no longer cuts the line short) and repeat until the line's middle is near the window's centre.
4. A mountain whose start fails (under 600 m of vertical, no room for gates, all water) is left out and the reason is printed.

The game never searches for a curated mountain. `startForMountain` (`src/geospatial/mountains.ts`) turns the stored latitude and longitude into the near window's metres and traces the fall line from there, so the start `npm run check:mountains` verified is the start the player gets.

## The check (`npm run check:mountains`)

For each mountain it loads real tiles in Node (cached under `.cache/tiles`, git-ignored, fetched four at a time with growing pauses on failure), then:

- **summit**: the highest decoded point within 300 m of the listed summit against its Wikidata height. Within -200 m to +100 m passes. More than 40 m under is flagged `CLIP` and noted: the tiles are about 13 to 19 m per pixel, which rounds sharp spires down (the Matterhorn is about 120 m short).
- **start**: the stored start rebuilt exactly as the game builds it. It must be above sea level, 8 to 38 degrees, not within 180 m of the loaded area's edge, with at least 600 m of vertical (a run under 800 m is noted as terrain-limited), no more than 60 m of line steeper than 48 degrees, an opening that is a downhill, and the stored vertical and heading still true.
- **course**: the race laid by the game's own `buildCourse` after clearing the forest along the line as `main.ts` does; every gate and the finish must stand on dry ground (above 0.5 m, slope under 55 degrees) inside the loaded terrain.
- **ride**: the autopilot on the real fixed-step physics, with the real trees, the course's kickers (`placeKickers`, see GAMEPLAY.md) and the real `RaceRun` rules, on a snowboard and on skis, until it crosses the finish or fails (420 s without finishing, or 25 s standing still). It must finish having passed at least 70 % of the gates, find at least two kickers, take every kicker and land a scored trick off each one. The table shows the kickers placed (and the loosest placement tier used), and for each discipline the airs taken (`a`), tricks scored (`t`) and the longest kicker air.

It prints one table and exits 1 if any mountain fails.

## The autopilot on a course

With a course set (`Autopilot.setCourse`) the autopilot races instead of running its demo. It builds a ride path (`ridePath`): the course's centre line shifted sideways by the offset each opening asks for, so it passes through every opening and stays inside the cleared forest corridor (straight chords between openings cut across forest on a bend, and ended in trunks). Then it pure-pursues that path: it aims a look-ahead (10 m plus 0.45 s of travel) past the nearest path point, steers in proportion to the heading error, tucks when lined up and more than 45 m from the opening, and brakes above 18 m/s when the aim is more than 0.45 rad off the heading within 90 m of an opening. A gate counts as behind once the rider is on its downhill side, so a missed gate does not hold it up. Without a course (free ride) it runs the old demo of carves, an indy ollie and a 360. `Game.restart` resets its target and path position, and `main.ts` hands it the laid course. Wipeouts recover on their own (the physics stands the rider up facing the fall line).

With kickers it also lines up on each one, does a grab or a 360 in the air and lands (GAMEPLAY.md, Kickers).

Before this change the autopilot ignored the gates and ended "Off course"; on the 55 curated mountains it now finishes every course on both disciplines, passing every gate on all but two (Grand Teton and Mount Hood miss one each).

## Prefetch

Hovering a card in the picker (or a tap, or keyboard focus), or selecting a mountain on the globe, starts fetching that mountain's tiles in the terrain worker (`src/geospatial/prefetch.ts`), six at a time. The worker keeps what it fetches, so choosing the mountain finds its tiles already decoded. Only the last three prefetched spots stay warm; older ones are evicted unless a ride claimed their tiles. Hovering another card drops the waiting tiles of the last. Nothing is prefetched when the browser asks to save data.

## Left out, and why

| Mountain | Why it is not in the list |
|---|---|
| Vinson Massif (Antarctica) | The terrain tiles hold no usable relief there: the decoded window around the 4,892 m summit spans 340 m and tops out at 2,987 m. |
| K2, Nanga Parbat | No start near the summit gives a line with under 40 m of cliff (steeper than 48 degrees), 600 m or more of vertical and every gate on ground gentler than 46 degrees. |
| Mount Kazbek | Its stable start in the recentred window leaves only 254 m of vertical. |
| Mount Kosciuszko | Only about 265 m of vertical in the whole 8.5 km window. |
| Hakuba Shirouma | No start whose line survives a few metres of nudging. |
| Snowbird Hidden Peak, Valle Nevado Cerro Plomo | Wikidata has no entity of that name with both coordinates and a height. |
| Mount Kazbek, Hakuba Shirouma (again) | With the strong-start rule above both now find a start, but they stay out of the 55 on purpose (`LEFT_OUT` in `tools/mountain-importer/mountain-seeds.ts`) until someone adds them. |
| Cerro Catedral (Bariloche) | The Wikidata coordinate is the base area; 524 m of vertical. Cerro Tronador (Bariloche) took its place. |

# Elevation sources and their licences

Looked up on the official pages in December 2026 (what each page said, not what I remembered). "Public game" means a public, possibly commercial, browser game, which is what AGENTS.md rule 8 asks every dataset to allow.

## What the game uses now: AWS Terrain Tiles

| | |
|---|---|
| What | [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/), a global bare-earth terrain tileset made by Mapzen (a Linux Foundation project), on S3. The game streams the `terrarium` PNG tiles: `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png`, metres = R × 256 + G + B / 256 − 32768. An EU replica bucket (`elevation-tiles-prod-eu`, eu-central-1) exists. |
| Resolution | Blended from several sources, so it varies by place and by zoom. Per the [data sources page](https://github.com/tilezen/joerd/blob/master/docs/data-sources.md): US 3DEP 10 m (3 m in places), Austria 10 m, Norway 10 m, New Zealand 8 m, UK 2 m, Europe EU-DEM 30 m, SRTM 30 m elsewhere, ArcticDEM 5 m above 60 N, Canada CDEM 20 to 400 m. The game's near terrain is zoom 13 (about 13 m per pixel at 46 N), so for most of the 55 mountains the real detail is 10 to 30 m. |
| Licence | The registry page states no licence text of its own; its `License` field is a link to the [attribution page](https://github.com/tilezen/joerd/blob/master/docs/attribution.md), which lists the 13 source datasets and the credit line each one requires. Every source named there is an open-data release, and the page has no non-commercial clause. |
| Attribution | The credit lines on that page for the sources that cover what the game shows. US: "United States 3DEP (formerly NED) and global GMTED2010 and SRTM terrain data courtesy of the U.S. Geological Survey." Europe: "Europe terrain data produced using Copernicus data and information funded by the European Union - EU-DEM layers;". Austria: "Austria terrain data © offene Daten Österreichs – Digitales Geländemodell (DGM) Österreich;". Norway: "Norway terrain data © Kartverket;". New Zealand: "New Zealand terrain data Copyright 2011 Crown copyright (c) Land Information New Zealand and the New Zealand Government (All rights reserved);". Canada: "Canada terrain data contains information licensed under the Open Government Licence – Canada;". UK: "United Kingdom terrain data © Environment Agency copyright and/or database right 2015. All rights reserved;". The page has no line for Japan. The registry also gives a citation form: "Terrain Tiles was accessed on DATE from https://registry.opendata.aws/terrain-tiles". The README links to the page. **The game should show the lines for the regions it is showing on a credits screen** (agent 08 owns that screen). |
| Verdict | Fine for a public game. Keep it as the one source for the whole world. |

What its limits look like on real ground (measured, one run each, on the studio machine). I took one 1 km swissALTI3D tile (2 m grid, a 1.4 MB XYZ download from swisstopo's STAC API) at each of two places and compared its heights with the game's own near heightmap (`heightAt` on the terrarium zoom-13 tiles) at the same ground points, 35,715 points per tile.

| Tile | Ground | Terrarium minus swissALTI3D | Slopes, 50th / 90th / 99th percentile |
|---|---|---|---|
| near Verbier (LV95 2584/1104), a ski slope | 1,499 to 1,933 m | mean +1.4 m, sd 6.8 m, median \|d\| 3.9 m, 95 % within 14.5 m, worst 27.6 m | 2 m grid 24.9 / 36.8 / 46.1 deg; terrarium 23.2 / 30.6 / 40.1 deg |
| Matterhorn, west side (2616/1091), a spire | 3,087 to 4,476 m | mean +39 m, sd 67 m, median \|d\| 59 m, 95 % within 149 m, worst 208 m | 2 m grid 53.3 / 72.5 / 85.1 deg; terrarium 52.4 / 59.0 / 61.9 deg |

On ordinary ski terrain the game's ground is within a few metres of a 2 m survey, and a little smoother (the 90th percentile slope is 6 degrees gentler). On a sharp spire it is far off: the tile's top is 122 m too low and no face reads steeper than about 62 degrees. The slope figures compare finite differences at each grid's own spacing (2 m against 13 m), so they mix resolution with surface roughness. Two tiles are a sample, not a survey. The comparison script was a one-off kept out of the repository.

## Finer sources, assessed

| Source | Resolution and coverage | Licence, and what a public game may do | How it is served | Cost to integrate |
|---|---|---|---|---|
| **USGS 3DEP** | 1 m "Seamless 1 Meter DEM" and 1/3 arc second (about 10 m) across the US and territories; Alaska is patchier. 12 of the 55 mountains are in the US. | "All 3DEP products are available free of charge and without use restrictions" ([usgs.gov](https://www.usgs.gov/3d-elevation-program)); US Government works. The page gives no required credit line; crediting USGS is polite. Terrarium already carries the 10 m layer. | The National Map downloads and web services. The 3DEP page does not mention COG, tiles or AWS, so I did not verify a bucket. | Low per mountain: one offline script crops, reprojects and writes terrarium tiles. 1 m is a big step up for the US mountains. |
| **swisstopo swissALTI3D** | 0.5 m or 2 m, whole of Switzerland, bare earth; accuracy 0.3 to 3 m depending on area; updated every six years ([swisstopo](https://www.swisstopo.admin.ch/en/height-model-swissalti3d)). 8 of the 55 are Swiss (Matterhorn, Breithorn, Jungfrau, Allalinhorn, Titlis, Mont Fort, Piz Corvatsch, Weissfluh). | Open Government Data: "may be enriched and processed and also used commercially"; the source reference is mandatory: "©swisstopo" or "Federal Office of Topography swisstopo" ([terms](https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices)). Excessive load on their servers can be refused, so bulk-fetch once. (The sample files on the product page are separate: testing only.) | A STAC API (`data.geo.admin.ch/api/stac/v0.9/collections/ch.swisstopo.swissalti3d`) lists 1 km tiles as COG and as zipped XYZ; 2 m is about 1.4 MB a tile, 0.5 m about 26 MB (COG). LV95 projection. | Low to medium: fetch the 1 km tiles for each mountain window, reproject from LV95. The biggest visible gain of any source (see the table above). |
| **Copernicus DEM GLO-30** | 30 m worldwide (GLO-90 at 90 m), a surface model (it includes trees and buildings), vertical accuracy under 4 m at 90 % ([Copernicus](https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM)). | GLO-30 and GLO-90 are free to the general public under the Copernicus licence. The notice for public distribution begins "© DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved". The 10 m EEA-10 product is limited to eligible users: not usable. | COG tiles in the public buckets `copernicus-dem-30m` and `copernicus-dem-90m` (eu-central-1), one-degree tiles with a `tileList.txt` ([AWS registry](https://registry.opendata.aws/copernicus-dem/)). | Medium. At 30 m it is no better than what terrarium already has in most places, and treetops add height. Worth it only as a fallback. |
| **IGN RGE ALTI** (France) | 1 m and 5 m bare-earth grid. 6 of the 55 are French (Mont Blanc, Grands Montets, La Grande Motte, Cime Caron, La Meije, Pic du Midi). | Open under the Licence Ouverte Etalab 2.0 since January 2021, per a search result quoting IGN. I could not read the dataset page itself ([cartes.gouv.fr](https://cartes.gouv.fr/rechercher-une-donnee/dataset/IGNF_RGE-ALTI) loaded empty), so confirm before shipping. Etalab 2.0 allows commercial reuse with attribution. The same result said updates stopped in 2024 pending a LiDAR HD product. | Downloads by département (split 7z archives) from geoservices.ign.fr and data.gouv.fr. | Medium: big archives per département, Lambert-93 reprojection. |
| **LINZ** (New Zealand) | "New Zealand LiDAR 1m DEM" (1 m, 424 tiles, partial coverage) and the 8 m 2012 DEM ([LINZ Data Service](https://data.linz.govt.nz/layer/51768-nz-8m-digital-elevation-model-2012/)). 3 of the 55 (Aoraki, Ruapehu, The Remarkables). | CC BY 4.0, commercial use permitted, credit required (LINZ; the 8 m DEM was made by Geographx). The 8 m page says it is for cartographic visualisation, not terrain analysis. | LINZ Data Service downloads; I did not confirm an AWS or tile route. | Medium: check each mountain's LiDAR coverage first. Terrarium already uses the 8 m data. |
| **Natural Resources Canada HRDEM** | 1 m or 2 m LiDAR DTM south of the forest line, 2 m DSM north of it; coverage is still being completed ([open.canada.ca](https://open.canada.ca/data/en/dataset/957782bf-847c-4644-a757-e383c0057995)). 2 of the 55 (Whistler, Mount Robson). | Open Government Licence – Canada. The page gives no attribution wording; the licence itself asks for an attribution statement. | A STAC API (`datacube.services.geo.ca/stac/api/search?collections=hrdem-lidar`) and direct GeoTIFF downloads. | Medium: a STAC lookup per mountain, then crop and re-encode. |
| Not assessed | Japan GSI DEM (5 m; Fuji and Yotei), Austria DGM (10 m, already in terrarium), Norway Kartverket (10 m, in terrarium), Spain CNIG MDT (Aneto), Italy TINITALY (10 m), Bavaria DGM1 (Zugspitze), Geoscience Australia. | **Not verified.** The Austrian, Norwegian and Spanish pages I tried returned 404 or the wrong page, and a search for GSI's terms found nothing. Their licences are unconfirmed, so none of them is a basis for shipping anything. | | |

## Recommendation

1. **Keep Terrain Tiles as the one source for the whole world.** Its licence is workable, it is the only thing here that covers every point on Earth, and the game's "any coordinate" promise depends on it. Add a credits screen with the per-region lines above.
2. **If sharper ground is wanted, do it per curated mountain, offline, as extra terrarium-compatible tiles** (same encoding, zoom 14 or 15, hosted next to the game), so the terrain engine changes only a tile URL per mountain. Order: **swissALTI3D first** (8 mountains, the largest errors measured, an open licence that explicitly allows commercial use, a clean STAC API, small 2 m files), **USGS 3DEP second** (12 mountains, public domain, 1 m), then **IGN RGE ALTI** (6) once its licence page has been read, then LINZ and HRDEM (5) once LiDAR coverage over the actual windows is checked.
3. **This phase does not switch the source.** The Director's call: are sharper peaks (the Matterhorn tile is 122 m short at the top) worth a second tile host and one credit line per source? Zoom 14 doubles the near window's vertex count for the same extent, which is a question for terrain (02) and performance (11).
4. Skip Copernicus GLO-30 unless terrarium shows holes: it is 30 m and includes tree height.

# Pistes, lifts and boundaries from OpenStreetMap

`npm run build:packages` asks OpenStreetMap, through the Overpass API, for three things inside the near terrain window of each curated mountain (the square of about 8.5 km the game loads, centred on the mountain's `center`):

- downhill pistes: `piste:type=downhill`, ways and relations, with `piste:difficulty`, `name` or `piste:name`, `ref` and `piste:grooming`;
- lifts: ways with `aerialway=` cable_car, gondola, mixed_lift, chair_lift, drag_lift, t-bar, j-bar, platter, rope_tow, magic_carpet, zip_line or goods, with `name`, `aerialway:capacity`, `aerialway:occupancy` and `aerialway:duration` (pylons and stations are points and are left out);
- the winter sports area outline: `landuse=winter_sports`, ways and multipolygon relations (outer ways joined into rings).

Being polite (`tools/mountain-importer/overpass.ts`): one request at a time, five seconds between network requests, a 150 s client timeout and a 120 s server timeout, up to six attempts with growing waits, a User-Agent of `steezmaxing-mountain-importer/1.0` and nothing else, and every answer cached under `.cache/osm/` (git-ignored, keyed by the query text), so a re-run asks nothing. The default servers are `overpass.private.coffee` and `maps.vk.com`, tried in turn, with `overpass-api.de` as the last resort. The wiki's [Overpass page](https://wiki.openstreetmap.org/wiki/Overpass_API) says the main server is "for use by the OSM community only" and discourages apps, and lists private.coffee as having no rate limit while asking large projects to tell the operator first; 55 small queries is not large. `--endpoint <url>` or `OVERPASS_URL` pins another server. While I built the packages private.coffee often answered with a server error page and VK Maps with 504s, so a full run takes tens of minutes; a mountain that gets no answer is reported and the others go on.

## From OpenStreetMap to the game's metres

Every OSM point goes through `lonLatToWorld` (`src/geospatial/terrainSpec.ts`), the transform the terrain itself uses: x is metres east and z metres south of the centre sample of the near window, and y is the ground height from the near heightmap (`heightAt`, the triangles the rider rides on). Then, in `tools/mountain-importer/osmPackage.ts`:

1. Lines are clipped to the loaded window (a way that leaves and comes back becomes numbered parts) and rings are clipped to it (Sutherland-Hodgman). Nothing outside the terrain is kept, because there is no ground height out there.
2. Points are thinned with Douglas-Peucker at 2.5 m, a fifth of one terrain sample; pieces under 15 m are dropped.
3. A piste drawn uphill (its first point more than 15 m lower than its last) and a lift drawn downhill (zip lines excepted) are reversed and marked `flipped`, so every piste runs top to bottom and every lift bottom to top.
4. x, z and y are rounded to 0.1 m.

## Attribution: what the game must show

OpenStreetMap data is ODbL 1.0. The [copyright page](https://www.openstreetmap.org/copyright) says to credit "OpenStreetMap and its contributors" and to make clear the data is available under the Open Database Licence. So:

- **Wherever pistes, lifts or the area outline from a package are drawn or listed, and on the credits screen, show "© OpenStreetMap contributors"** and name or link the licence (`https://www.openstreetmap.org/copyright`). The constants are `OSM_ATTRIBUTION` and `OSM_LICENCE_URL` in `src/geospatial/mountainPackage.ts`, and every package carries the line in `attribution`. Showing a mountain without anything from a package's pistes, lifts or areas needs no OSM credit.
- The package files are an ODbL derived database. They are published as plain files in `public/mountains/`, and each carries its licence in `licence`. Anyone who changes them and publishes the result owes the same terms.
- The game's code and art are not part of the database; the code reads the packages as data. That is my reading of the [ODbL summary](https://opendatacommons.org/licenses/odbl/summary/) ("works produced from the database" must credit it, and an adapted database must be offered under the ODbL too). The OSM Foundation's produced-work guidance page returned a 404, so I could not check the finer points. It is a question for the Director before launch, not legal advice.

# The mountain data package

One JSON file per mountain, `public/mountains/<id>.json`, plus `public/mountains/index.json` (each package's id, counts and size). The types, the check and the read helpers are in `src/geospatial/mountainPackage.ts`; the lazy fetch is `src/geospatial/mountainPackageLoader.ts`.

## Format (schema version 1)

```jsonc
{
  "schema": 1,
  "id": "mount-hood",
  "name": "Mount Hood",
  "origin": "curated",
  "generated": "2026-12-08",
  "frame": {
    "lat": 45.3836,
    "lon": -121.7228,
    "zoom": 13,
    "samples": 641,
    "spacingM": 13.422,
    "bounds": { "minX": -4294.9, "maxX": 4294.9, "minZ": -4294.9, "maxZ": 4294.9 }
  },
  "summit": { "lat": 45.37343, "lon": -121.69581, "x": 2107.5, "z": 1127.8, "y": 3425.7, "elevM": 3425 },
  "start": { "lat": 45.37533, "lon": -121.69964, "x": 1808, "z": 916.3, "y": 3279.7, "headingDeg": 321, "verticalM": 1983 },
  "pistes": [
    {
      "osmId": 1378207230,
      "name": "Zigzag Side Country",
      "difficulty": "expert",
      "grooming": "backcountry",
      "lengthM": 2129.4,
      "dropM": 447.7,
      "pts": [1298.6, 2805.2, 2577.9, 1234.8, 2769.9, 2572.3, 1023.4, 2631.6, 2561.7, "..."],
      "_pointsInFull": 14
    }
  ],
  "lifts": [
    {
      "osmId": 44164310,
      "type": "chair_lift",
      "name": "Palmer",
      "lengthM": 1592.3,
      "riseM": 471.7,
      "pts": [891.6, 4294.9, 2119.8, 1351.2, 2770.4, 2591.5, "..."],
      "_pointsInFull": 2
    }
  ],
  "areas": [
    {
      "osmId": 679189584,
      "name": "Timberline Lodge Ski Area",
      "pts": [1156.7, 4294.9, 2122.2, 1156.7, 4290.1, 2123.4, 1426.8, 3889.1, 2240.2, "..."],
      "_pointsInFull": 9
    }
  ],
  "stats": { "pistes": 52, "pisteKm": 25.34, "lifts": 7, "liftKm": 2.99, "areas": 2 },
  "sources": {
    "elevation": "AWS Terrain Tiles, terrarium zoom 13 (https://registry.opendata.aws/terrain-tiles/)",
    "summit": "Wikidata Q275662 (CC0); tiles: AWS Terrain Tiles",
    "osm": { "query": "piste:type=downhill, aerialway=*, landuse=winter_sports inside the near terrain window (Overpass API)", "queried": "2026-12-08", "dataTimestamp": "2026-12-08T18:57:46Z", "licence": "ODbL 1.0", "licenceUrl": "https://www.openstreetmap.org/copyright" }
  },
  "attribution": ["© OpenStreetMap contributors", "Elevation: AWS Terrain Tiles (credits per region: https://github.com/tilezen/joerd/blob/master/docs/attribution.md)"],
  "licence": "The pistes, lifts and areas in this file are derived from OpenStreetMap data and are available under the Open Database Licence 1.0 (https://www.openstreetmap.org/copyright)."
}
```

The block above is the real `public/mountains/mount-hood.json` with each point list cut to its first points (`pts` holds x, z, y triples; `_pointsInFull` is added here to say how many points the real array has and is not in the file). Optional piste fields: `part`, `name`, `ref`, `difficulty` (novice, easy, intermediate, advanced, expert, freeride; OSM "extreme" is stored as expert), `grooming`, `area: true` (a ring covering a slope, with `dropM` 0) and `flipped: true`.

- Local metres: x east, z south, origin the centre sample of the near window, the same frame as `Terrain.layout`. `packageLayout(pkg)` rebuilds the layout, `ptsToLonLat(pkg, pts)` gives longitude and latitude back, and `packageToLocal(pkg, lon, lat)` goes the other way.
- Heights are the ground under each point from the zoom-13 tiles. The terrain streamer may refine ground at close range, so a renderer should re-drape on the surface it draws and use `y` for profiles, gradients and plots.
- `MountainData.osm` (optional, in `mountainData.ts`) repeats the four headline numbers so a menu can say "29 lifts" without fetching the package. `npm run build:packages` writes it, and `npm run curate:mountains` keeps it.

## Using it from the game

```ts
// Only through a dynamic import, so the loader and the package code stay out of the main chunk.
const { loadMountainPackage } = await import('./geospatial/mountainPackageLoader.ts');
const pkg = await loadMountainPackage(mountain.id, signal);   // null when the mountain has none
```

It fetches `${BASE_URL}mountains/<id>.json` once per page, checks it (`validateMountainPackage`) and caches the promise. A 404, a dev server's HTML fallback or an id that is not a slug gives `null`; a bad package or a network error rejects (and is asked again next time). Nothing in the game imports it yet, and nothing is drawn: pistes and lifts are phase 2 work for environment (03) and graphics (07).

## What is in the 55 packages, and how big they are

Built on 8 December 2026 from OpenStreetMap data dated 7 and 8 December (one mountain's answer came from a server holding July data; each package records its own `dataTimestamp`). With downhill pistes: 31 of 55; with lifts: 31; with anything from OpenStreetMap: 32. Total 1110 kB raw, 395 kB gzip over 55 packages (index.json adds 5.8 kB). Largest: whistler 151 kB, valluga 98 kB, hahnenkamm 93 kB. Median 4.9 kB. A package with nothing in it is 1.3 kB. The 23 mountains with nothing are real peaks the window shows no pistes or lifts on (Everest, Denali, Aconcagua, Kilimanjaro and so on) and several where a resort may stand just outside the window (I did not check each one). I asked a second server (overpass-api.de) about four of the empty ones (Mont Blanc, Mount Yōtei, Aoraki, Mount Baker) and about Grossglockner for contrast, and it gave the same elements each time, empty or not.

The "area" count after a piste number is pistes drawn as rings (open runs). Lift counts include every `aerialway` line in the window that is a lift (a gondola with two parallel cables counts once per way).

| Mountain | Pistes | Piste km | Lifts | Lift km | Areas | kB | kB gzip |
|---|---|---|---|---|---|---|---|
| Mont Blanc (`mont-blanc`) | 0 | 0 | 0 | 0 | 0 | 1.3 | 0.7 |
| Breithorn (`breithorn`) | 55 + 3 area | 25.97 | 13 | 15.13 | 1 | 17.7 | 5.8 |
| Matterhorn (`matterhorn`) | 104 + 17 area | 56.92 | 15 | 16.84 | 1 | 45.7 | 15.8 |
| Chamonix Grands Montets (`grands-montets`) | 60 + 7 area | 38.42 | 14 | 11.57 | 4 | 30.0 | 11.1 |
| Tignes Grande Motte (`grande-motte`) | 81 + 20 area | 46.78 | 20 | 17.38 | 1 | 37.7 | 13.7 |
| Val Thorens Cime Caron (`cime-caron`) | 50 + 32 area | 24.71 | 12 | 14.3 | 3 | 40.9 | 14.7 |
| La Meije (`la-meije`) | 37 | 35.44 | 14 | 10.23 | 1 | 15.0 | 5.5 |
| Verbier Mont Fort (`mont-fort`) | 128 | 46.28 | 20 | 20.83 | 2 | 35.8 | 11.4 |
| St. Moritz Piz Corvatsch (`piz-corvatsch`) | 74 + 24 area | 31.14 | 14 | 14.38 | 1 | 50.4 | 17.4 |
| Davos Weissfluh (`weissfluh`) | 140 + 26 area | 73.04 | 33 | 26.06 | 4 | 69.6 | 24.6 |
| Saas-Fee Allalinhorn (`allalinhorn`) | 37 | 19.22 | 9 | 5.34 | 3 | 12.6 | 4.5 |
| Jungfrau (`jungfrau`) | 46 | 21.9 | 14 | 9.09 | 1 | 17.2 | 6.0 |
| Engelberg Titlis (`titlis`) | 47 | 19.62 | 21 | 17.09 | 2 | 17.4 | 6.1 |
| Monte Rosa (`monte-rosa`) | 12 | 6.72 | 4 | 2.96 | 1 | 6.5 | 2.8 |
| Marmolada (`marmolada`) | 91 + 13 area | 41.76 | 23 | 20.87 | 0 | 38.2 | 12.9 |
| St. Anton Valluga (`valluga`) | 221 + 4 area | 149.8 | 43 | 38.69 | 1 | 98.5 | 33.6 |
| Kitzbühel Hahnenkamm (`hahnenkamm`) | 141 + 77 area | 81.75 | 28 | 19.57 | 0 | 93.4 | 30.4 |
| Grossglockner (`grossglockner`) | 0 | 0 | 3 | 6.05 | 0 | 1.8 | 0.9 |
| Zugspitze (`zugspitze`) | 70 + 17 area | 40.54 | 27 | 29.11 | 3 | 41.2 | 14.7 |
| Aneto (`aneto`) | 0 | 0 | 0 | 0 | 0 | 1.3 | 0.7 |
| Pic du Midi de Bigorre (`pic-du-midi`) | 33 + 2 area | 27.68 | 17 | 10.27 | 1 | 16.5 | 6.3 |
| Galdhøpiggen (`galdhopiggen`) | 0 | 0 | 0 | 0 | 0 | 1.4 | 0.8 |
| Kebnekaise (`kebnekaise`) | 0 | 0 | 0 | 0 | 0 | 1.4 | 0.8 |
| Åre Åreskutan (`areskutan`) | 147 + 15 area | 79.5 | 30 | 23.06 | 0 | 55.9 | 19.3 |
| Ben Nevis (`ben-nevis`) | 0 | 0 | 0 | 0 | 0 | 1.3 | 0.7 |
| Mount Elbrus (`elbrus`) | 0 | 0 | 0 | 0 | 0 | 1.3 | 0.7 |
| Mount Damavand (`damavand`) | 0 | 0 | 0 | 0 | 0 | 1.3 | 0.7 |
| Mount Everest (`everest`) | 0 | 0 | 0 | 0 | 0 | 1.3 | 0.7 |
| Cho Oyu (`cho-oyu`) | 0 | 0 | 0 | 0 | 0 | 1.4 | 0.8 |
| Mount Fuji (`mount-fuji`) | 3 | 0.88 | 4 | 0.86 | 1 | 3.2 | 1.5 |
| Mount Yōtei (`mount-yotei`) | 0 | 0 | 0 | 0 | 0 | 1.4 | 0.8 |
| Whistler Peak (`whistler`) | 430 + 40 area | 192.42 | 29 | 31.76 | 3 | 150.9 | 52.1 |
| Mount Robson (`mount-robson`) | 0 | 0 | 0 | 0 | 0 | 1.3 | 0.7 |
| Grand Teton (`grand-teton`) | 0 | 0 | 0 | 0 | 0 | 1.3 | 0.7 |
| Mount Elbert (`mount-elbert`) | 0 | 0 | 0 | 0 | 0 | 1.3 | 0.7 |
| Mount Washington (`mount-washington`) | 93 | 40.78 | 4 | 4.37 | 3 | 30.2 | 11.3 |
| Mount Hood (`mount-hood`) | 52 + 4 area | 25.34 | 7 | 2.99 | 2 | 16.6 | 5.6 |
| Mount Rainier (`mount-rainier`) | 0 | 0 | 0 | 0 | 0 | 1.3 | 0.7 |
| Mount Baker (`mount-baker`) | 0 | 0 | 0 | 0 | 0 | 1.4 | 0.8 |
| Mount Shasta (`mount-shasta`) | 1 | 1.12 | 0 | 0 | 0 | 1.7 | 0.9 |
| Mammoth Mountain (`mammoth-mountain`) | 194 + 2 area | 98.4 | 26 | 25.27 | 2 | 55.4 | 18.9 |
| Mount Whitney (`mount-whitney`) | 0 | 0 | 0 | 0 | 0 | 1.3 | 0.7 |
| Palisades Tahoe Granite Chief (`granite-chief`) | 64 + 3 area | 32.82 | 14 | 8.01 | 0 | 22.0 | 8.0 |
| Denali (`denali`) | 0 | 0 | 0 | 0 | 0 | 1.3 | 0.7 |
| Aconcagua (`aconcagua`) | 0 | 0 | 0 | 0 | 0 | 1.3 | 0.7 |
| Villarrica Volcano (`villarrica`) | 15 | 10.63 | 7 | 6.02 | 1 | 7.6 | 3.2 |
| Volcán Osorno (`osorno`) | 6 | 3.34 | 1 | 1.12 | 1 | 3.1 | 1.5 |
| Cerro Tronador (`tronador`) | 0 | 0 | 0 | 0 | 0 | 1.3 | 0.7 |
| Aoraki / Mount Cook (`aoraki`) | 0 | 0 | 0 | 0 | 0 | 1.3 | 0.7 |
| Mount Ruapehu (`ruapehu`) | 73 | 37.9 | 15 | 8.42 | 3 | 24.5 | 8.9 |
| The Remarkables (`remarkables`) | 39 | 21.62 | 7 | 3.91 | 1 | 16.7 | 6.3 |
| Mauna Kea (`mauna-kea`) | 0 | 0 | 0 | 0 | 0 | 1.4 | 0.8 |
| Mount Etna (`etna`) | 12 | 7.93 | 5 | 2.89 | 0 | 4.9 | 2.0 |
| Kilimanjaro (`kilimanjaro`) | 0 | 0 | 0 | 0 | 0 | 1.4 | 0.8 |
| Jbel Toubkal (`toubkal`) | 0 | 0 | 0 | 0 | 0 | 1.4 | 0.8 |


# Importing any coordinate

```
npm run import:mountain -- <lat> <lon> [--name "Place name"] [--out <dir>] [--radius <m>] [--no-osm] [--refresh] [--endpoint <url>]
```

1. The summit is the highest tile ground within `--radius` (default 2,500 m) of the point.
2. The start comes from `tools/mountain-importer/startPipeline.ts`, the code `curate:mountains` now calls too (moved out of the curate script; running `npm run curate:mountains` again reproduces `mountainData.ts` byte for byte, checked): the strong-start search, the window moved to the middle of the race line, and the stability check.
3. OpenStreetMap pistes, lifts and areas in that final window, if any.
4. The package, checked, is written to `<out>/<id>.json` (default `.cache/imports/`, git-ignored). The id is a slug of `--name`, or `import-<lat>-<lon>` with `p` for the decimal point and `m` for a minus sign.

A point with no ridable start (open water, flat ground, under 600 m of vertical) gives no package and exit code 1, with the reason. A point with no OpenStreetMap data gives a package with empty `pistes`, `lifts` and `areas`. Terrain tiles come through the same on-disk cache as everything else (`.cache/tiles/`).

Example, a place that is not in the 55 (Kicking Horse, British Columbia), `npm run import:mountain -- 51.298 -117.049 --name "Kicking Horse"`:

```
Importing Kicking Horse (51.298, -117.049) as "kicking-horse"
  summit 2201 m at 51.29397, -117.0843
  start 51.31229, -117.10194: 1057 m of vertical, 34 deg, heading 73
  pistes 48 (28.18 km), lifts 5 (6.84 km), areas 1
Wrote .../kicking-horse.json (16.6 kB)
OpenStreetMap data: show "© OpenStreetMap contributors" wherever this package is drawn.
```

Its plot shows what the importer does and does not do: the window is centred on the race line the start search found, so the resort sits in the bottom-right corner and is cut by the window edge (see below). A second run, `npm run import:mountain -- 46.0967 7.2286 --name "Verbier Test" --no-osm`, took 1.5 s from cached tiles and gave a package with the summit, start and no OpenStreetMap data; a point in the Atlantic (0.5, -20) gave no package and exit code 1.

# Debug plots

`npm run plot:packages -- [ids] [--out <dir>] [--file <package.json>]` draws each package over a hillshade of the same tiles as a PNG: pistes by difficulty colour (novice green, easy blue, intermediate red, advanced black, expert yellow, freeride orange, none purple), lifts in magenta with a white dot on the top station, the area outline in yellow, the start as a green ring, the summit as a white ring, and a 1 km bar bottom left. It prints, per mountain, how many pistes OpenStreetMap drew uphill, the share of piste length on ground between 5 and 45 degrees, and whether lifts climb.

The plots were made locally and are not in the repository: one per mountain that has OpenStreetMap data (32 of them) plus Kicking Horse, with the numbers printed alongside them. What they show, from looking at Whistler, Hahnenkamm, Mammoth, Ruapehu and Kicking Horse:

- Pistes run down the real slopes. Across the 31 mountains with pistes, 91 to 100 % of piste length per mountain lies on ground between 5 and 45 degrees in the game's heightmap, and the mean slope under pistes is 11 to 31 degrees. Of 2,556 line pistes, 2,403 (94 %) end lower than they start (the rest are flat traverses and short links), and 12 were drawn uphill in OSM and reversed by the importer.
- Lifts climb: of 493 lifts, 475 end higher than they start; 9 are zip lines (which run downhill by nature) and 10 are level or very short links; 17 were drawn downhill in OSM and reversed. The mean rise per mountain runs from 29 m (Mount Fuji, short carpets) to 670 m (Grossglockner), and the top stations gather at the summit areas (Whistler, Mammoth, Ruapehu).
- The outline follows the resort: pistes and lifts sit inside the yellow `landuse=winter_sports` ring wherever the mapper drew one.

# What is missing or wrong

- **The curated starts are not on pistes, and the window is not centred on the resort.** The window is centred on the middle of the race line the start search found (the natural fall line below the summit), so resort infrastructure often sits at one side. Across the 31 mountains with pistes, the start is a median 1,022 m from the nearest piste, within 100 m on 3 of them, within 300 m on 8 and over 1,000 m on 16 (Whistler 22 m, Åre 22 m and Mammoth 58 m sit on pistes; Mount Hood is 243 m away, Hahnenkamm 1,022 m, the Matterhorn 1,966 m). 576 of the 3,402 features (17 %) are cut by the window edge (their points end on it). Moving starts onto pistes, or centring windows on the resort, would change courses the autopilot and check script verify, so it is a decision for the Director and for physics (04), not something I did.
- **23 of the 55 have no OpenStreetMap data in the window** (see above). That is real, and for several the resort is just outside it.
- **Nothing is drawn.** The package is data only; draw it in phase 2 (environment 03, graphics 07), and show the OpenStreetMap credit when you do.
- **Heights are ground heights at zoom 13**, so a lift line over a cliff or a spire is as inexact as the terrain is (see the swisstopo comparison). Re-drape on the drawn surface.
- **Left out on purpose**: `piste:type` nordic, connection, skitour, sled and snow_park; lift stations and pylons (points); buildings, restaurants and forest. Add them by editing the query in `overpass.ts` and bumping `PACKAGE_SCHEMA_VERSION` if the shape changes.
- **OpenStreetMap servers were unreliable the day I built these**: private.coffee answered with a server error page most of the time, VK Maps with 504, overpass-api.de with 502. Europe and North America went to dresel.systems' regional instances (checked against other servers on 3 mountains: identical elements). Answers are cached, so a rebuild is quick, but a first build can take an hour.
- **Licence questions I could not close**: the OSMF produced-work page returned 404, IGN's dataset page loaded empty, GSI, Austrian, Norwegian and Spanish elevation pages were not readable. These are listed in the tables above as unverified.
- **No tests cover the loader inside the browser yet** (the unit tests stub `fetch`); nothing in the game calls it, so nothing in Playwright can.
- **The README still credits only the elevation data**; it needs the OpenStreetMap line, and the game needs a credits screen (agent 08) before any piste or lift is drawn.
