# SG Citywalker: the page

Plan a day of walking in Singapore. Pick places, get a start, an order and rest points. Send the walk to the phone as a GPX file for OsmAnd. Plain Google Maps links per leg are a backup. Planning only.

## Parts

- `app/`: the page (TypeScript + Vite + MapLibre, no framework).
- `engine/`: the router (GraphHopper 11.1 + the covered add-on). It runs on your computer at `localhost:8989`.
- `app/public/data/landmarks.json`: MRT stations and exits, bus stops, toilets, water points, shelters, supermarkets, HDB void decks and pavilions, food places, search places and named trails. Parks, gardens and nature reserves with an outline keep that outline (D22), also when OSM maps them as a multipolygon relation. HDB void decks and pavilions keep the block's postal code; places keep their OSM `addr:postcode` (P1). Row formats: `engine/addon/README.md`. Git-ignored. Rebuild it from the OSM file and the official files (step 1).
- `engine/official/`: 4 official files from data.gov.sg (git-ignored). Step 1 says how to get them.
- `app/public/data/elevation.json`: a Singapore height grid for the climb (feature 3). Git-ignored. Built from 2 SRTM tiles in `engine/elevation/` (step 1c).
- `app/public/data/sources.json`: the date the data.gov.sg files were downloaded. The map credit shows it. Git-ignored. `tools/update_data.sh` writes it.

```
page (localhost:5173) --/gh--> Vite proxy --> GraphHopper (localhost:8989, profile "hike")
page --> /data/landmarks.json (built once from the OSM file)
page --> /data/elevation.json (built once from 2 SRTM tiles; climb per leg and per day)
page --> tiles.openfreemap.org (base map)
page --> "Download GPX" --> the browser's download folder
(optional, off by default) page --POST /api/save-gpx--> Vite --> iCloud Drive/Hiking routes --> iPhone
```

## 1. Build the landmark file (once, about 30 s, 1.4 GB memory)

`tools/update_data.sh` does steps 1 and 2 for you (see `../SETUP.md`). This section says what it does, step by step.

### 1a. Get the official files (once)

Both are free from data.gov.sg (no key). Licence: Singapore Open Data Licence v1.0. It needs this credit, which the map shows: "Contains information from NEA Hawker Centres, LTA MRT Station Exit, HDB Existing Building and HDB Property Information, accessed from data.gov.sg, made available under the Singapore Open Data Licence version 1.0".

- NEA Hawker Centres (GeoJSON), dataset `d_4a086da0a5553be1d89383cd90d07ecd`. Save as `engine/official/hawker_centres.geojson`.
- LTA MRT Station Exit (GeoJSON), dataset `d_b39d3a0871985372d7e1637193335da5`. Save as `engine/official/mrt_station_exits.geojson`.
- HDB Existing Building (GeoJSON, 57.5 MB), dataset `d_16b157c52ed637edd6ba1232e026258d`. Save as `engine/official/hdb_existing_building.geojson`.
- HDB Property Information (CSV, 0.96 MB), dataset `d_17f5382f26140b1fdae0ba2ef6239d2f`. Save as `engine/official/hdb_property_info.csv`.

For each dataset, `https://api-open.data.gov.sg/v1/public/api/datasets/<dataset id>/poll-download` returns a JSON reply. Its `data.url` is the file link. Without a key the API allows about 1 call per 10 s; on `TOO_MANY_REQUESTS`, wait and try again.

What the build does with them:

- MRT: keeps only the stations in the LTA list (plus Sentosa Express), adds the missing ones, and adds a layer of exits. The suggested start and end use the nearest exit.
- Food: NEA hawker centres (not "Under Construction") replace OSM food entries within 150 m.
- Void decks and pavilions: no official void deck flag exists. Every residential HDB block counts as a void deck; blocks flagged `precinct_pavilion` are pavilions. The building file has a street code and the CSV has the street name, so the build matches them by block numbers and location. About 5 % of blocks (743) cannot be matched and are left out.

Without the folder, the build uses OSM only and the page still works.

### 1b. Build

Run from `engine/`:

```bash
javac -d addon/tools/classes -cp graphhopper-web-11.1.jar addon/tools/ExtractLandmarks.java
```

```bash
java -Xmx3g -cp "addon/tools/classes:graphhopper-web-11.1.jar" ExtractLandmarks malaysia-singapore-brunei-latest.osm.pbf ../app/public/data official
```

Expected result: `app/public/data/landmarks.json`, about 2.1 MB. The tool prints "places: 13356 (postal codes: 4352)", "trails: 105" and "park outlines: 655" (OSM extract of 1 December 2026).

### 1c. Build the height grid (once, about 1 s)

Data: NASA SRTM 3 arc-second (about 90 m per cell), public domain. GraphHopper's own SRTM source. Two tiles cover Singapore:

- `https://srtm.kurviger.de/SRTM3/Eurasia/N01E103.hgt.zip` (747,391 bytes)
- `https://srtm.kurviger.de/SRTM3/Eurasia/N01E104.hgt.zip` (284,531 bytes)

Save both in `engine/elevation/` and unzip them there (each gives a `.hgt` file of 2,884,802 bytes). Then run from `app/`:

```bash
node scripts/build-elevation.mjs ../engine/elevation public/data
```

Expected result: "elevation.json: 613 x 397 cells, 5688 voids filled, heights -43 to 185 m" and a file of about 650 KB.

Without the file the page works and shows no climb. Limit: SRTM measures the top surface, so roofs and tree tops count. Hills read a little low (HarbourFront to Mount Faber: 65 m; real about 90 m). Routes on HDB paths read close to flat (a 7.3 km test walk: 5 m).

## 2. Start the router

Easiest: `bash tools/start_all.sh` from the repo root (or double-click `SG Citywalker.command` on macOS). It does steps 2 and 3, then opens the page. For the router only: `bash tools/start_router.sh`. By hand, run from `engine/` with a JDK 21 or later (the first start builds the network in `graph-cache-lta`, about 80 s):

```bash
java -Xmx6g -Dsg.covered.lta=lta/covered_linkway_wgs84.geojson -cp addon/classes:graphhopper-web-11.1.jar com.graphhopper.application.GraphHopperApplication server config_lta.yml
```

Expected result: the log shows "Started" and `http://localhost:8989/health` answers "OK". Stop it with Ctrl+C.

## 3. Start the page

Run from `app/`:

```bash
npm ci
```

```bash
npm run dev
```

Open http://localhost:5173. The status line says "Router ready" when the router answers. If another program holds port 5173, run `npm run dev -- --port 5175` and open http://localhost:5175 (each address keeps its own saved plan). `tools/start_all.sh` picks a free port by itself.

## 4. Send the walk to the phone (D9)

For a new user, the short how-to is in [SETUP.md, "Use with OsmAnd"](../SETUP.md#use-with-osmand).

Below the plan, **Download GPX** saves the file through the browser. Then, through a messaging app (any computer and phone):

1. Computer: drag the file into a chat with yourself (for example Telegram → Saved Messages).
2. Phone: open the chat → tap the file → Share → OsmAnd.
3. In OsmAnd: open the track → Navigation → Follow track.
4. Expected result: OsmAnd follows our line (covered linkways included) with voice turns. Every stop shows as a point.

The page has no "Share" button: Chrome, Edge and Brave share only some file types, and .gpx is not one of them.

### Optional: "Save to iPhone folder" (macOS with iCloud Drive)

Off by default. To turn it on, make the file `app/.env.local` with this line, then start the page again:

```
VITE_SAVE_TO_ICLOUD=1
```

- A **Save to iPhone folder** button then shows next to "Download GPX".
- The dev server writes the GPX file into `iCloud Drive/Hiking routes` (`~/Library/Mobile Documents/com~apple~CloudDocs/Hiking routes`). The folder is made on the first save.
- A file with the same name is never overwritten: the new file gets " (2)", " (3)" and so on.
- On the iPhone: Files → iCloud Drive → Hiking routes → tap the file → OsmAnd.
- `.env.local` is git-ignored, so the setting stays on your computer.

The file has one track (`trk`) for the whole walk and one point per stop (`wpt`); the stop points mark where each leg starts and ends. It has no route part (`rte`): an app makes its own route between route points. In OsmAnd, do not tap Apply on "Attach to the roads": without it, "Follow track" keeps our exact line. Keep Menu → Configure profile → Navigation settings → "Detailed track guidance" on "Ask every time", not "Always".

When turned on, the save works only from the page on the same computer (loopback address, Host and Origin checks, GPX body of at most 5 MB). It is part of `npm run dev` only, not of a build.

The Google Maps links per leg have no via points: Google makes its own route between the two stops.

## 5. Tests

Run from `app/`:

```bash
npm test
```

```bash
npx tsc --noEmit
```

The tests cover the order finder, the plan builder (with a fake router), rest points, the climb (with a made-up height grid), the park detour, the trail walk, drag-to-reorder, the backup plans (slow pace, leave-by, bail-out), the router request rules (trails, rain), the meal-place rules, the suggested meal stops (D24), the check of the saved state, the Google Maps links, the GPX file, the save checks (file names, who may save, no overwrite), the place search (trails, postal codes) and the shape of the built landmark file (`landmarkdata.test.ts`; skipped when `app/public/data/landmarks.json` is not built). They do not start the router, the map or the dev server.

## Source files

Comments use tags such as D9 or D22: the numbers of design decisions made during development.

- `main.ts`: the panel, saving and loading the state (localStorage), auto re-plan.
- `state.ts`: the saved state and the check that runs when the page loads. A damaged part of the save falls back to its default.
- `map.ts`: base map, landmark layers, route and markers.
- `router.ts`: calls to GraphHopper (`/gh/route`), 6 at a time.
- `order.ts`: finds the order (meal windows, lateness, walking).
- `reorder.ts`: drag-to-reorder logic for the place list (D13).
- `plan.ts`: builds the plan (start, order, legs, rest points, times).
- `rest.ts`: extra rest points on long stretches (food, supermarket, shelter, bus stop), and the toilets and water points along each leg.
- `schedule.ts`: times and stays. Meal windows (breakfast, lunch, dinner); a "Meal" place uses the window the walk reaches it in (D19). Earlier and later start hints.
- `meal.ts`: the suggested meal stop (D24, decision E1). The planner adds one only when all of these are true:
  - The walk (start to end) overlaps a meal window (breakfast, lunch, dinner, from the settings) by at least the meal stay.
  - No place of the plan covers that meal. A place covers it when it has a meal tag that the plan counts as that meal, or when it has a food-place name (for example "Maxwell Food Centre") and its visit overlaps the window.
  - The user did not remove the suggestion for that meal.

  The best stop is picked like this:
  - Candidates: hawker centres and food courts within 500 m of the walk line, and rest points at a hawker centre.
  - A candidate is kept only when the walker reaches it before the window closes, with a wait of at most 30 min for the window to open.
  - Best = the least added time (extra walking plus the wait). Tie: the one nearer the line. A rest point at a hawker centre in the window becomes the meal stop with no extra walking.
  - The stop never goes inside a walk through a park (D22).

  The stop gets the meal stay, and the later times move. It shows as "Suggested meal" in the stop list (marker "M"), on the map (an orange "Suggested meal" marker) and in the GPX file ("M Suggested meal: <name>"). Its ✕ removes it: the removed meal is saved with the plan (`noMeals`) and does not come back on "Plan again". "Bring back suggested meals" under the stop list, or "Clear", resets it. When no hawker centre fits, the plan gets a note instead of a stop. Tests: `meal.test.ts`.
- `contingency.ts`: backup plans for a faster or slower walk (D21): slow-pace times, leave-by times, bail-out points.
- `park.ts`: the park detour (D22). "Fill the wait with a park" adds one park, garden or nature reserve as a via stop (no stay) before a meal reached more than 30 min early; the detour adds at most the wait minus 10 min. A park with an outline gets two via stops: "Enter park" (the outline point nearest the stop before) and "Leave park" (the outline point nearest the meal place), so the walk goes through the park. The park with the longest walk inside that fits is picked first. Each detour remembers the stop the walk came from; when a new order or a new start changes that stop, the app removes the detour and searches again for the new walk (`refitVias()`), and the status line names the change.
- `trail.ts`: the trail walk (C1). A trail picked from search is a trail stop (no stay, no time slot, not optional). The plan turns it into two via stops: "Enter trail" at the trail end nearest the stop before, "Leave trail" at the other end. The leg between them is routed through points along the trail (at least every 300 m), so the router does not take a shorter path beside it.
  - Trail first, suggested start: the walk leaves the trail at the end nearest the next stop; the start is the MRT exit nearest the other end. Trail last, suggested end: the end is near the Leave point.
  - A trail in pieces (gaps in the map data): the pieces go in the order with the shortest total gap; the router links each gap by its own path, and the plan shows a note.
  - The router cannot follow the trail: the walk goes from Enter to Leave by the router's own path, with a note. No extra rest points and no suggested meal inside the trail walk.
  - A landmark file with no such trail (older file): the stop is a plain place. The order finder uses the trail's middle point.
- `gpx.ts`: the GPX file (one track for the whole walk, one point per stop, bail-out points; stop notes with slow-pace, leave-by and skip lines) and its file name.
- `gmaps.ts`: plain Google Maps links per leg (the backup), the train or bus link on each bail-out point (`transitUrl()`, D21), and the "Train or bus times" link under a late-meal fix note (from one stop to the other, D19). `viaPoints()` is kept for an undo of D9.
- `../server/save-gpx.mjs`: the optional dev-server save into `iCloud Drive/Hiking routes`, with its checks. On only with `VITE_SAVE_TO_ICLOUD=1` in `app/.env.local` (see `../vite.config.ts`).
- `elevation.ts`: the climb (feature 3). Heights every 30 m along a leg, read from the grid (bilinear), smoothed over 150 m. A rise counts once it reaches 5 m above the last low point. Per leg and per day, rounded to 5 m. The climb does not change the walking time.
- `search.ts`: the place search (D23). It searches every layer of the landmark file: places, food places, MRT stations and exits, HDB blocks, pavilions, supermarkets, bus stops, toilets, water points and shelters. Each hit shows its kind and the nearest MRT/LRT station, and the station name is searchable ("fairprice tampines"). Street words match in the long or the short form ("avenue" finds "Ave"). Named trails have the kind "trail"; picking one adds a trail stop, and the plan walks the whole trail (C1, `trail.ts`). A 6-digit query finds a place by its postal code (P1), and the result row shows the code. Kinds rank as `KIND_RANK`: parks, reserves, peaks, viewpoints and trails first; schools, restaurants and pavilions near the end. Tests: `search.test.ts`.
- `landmarks.ts`, `geo.ts`: landmark data, distance helpers.
