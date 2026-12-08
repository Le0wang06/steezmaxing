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
