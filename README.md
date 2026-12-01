<img src="app/public/logo.svg" alt="SG Citywalker logo: a covered walkway over a walking path" width="96">

# SG Citywalker: a walking route planner for Singapore

SG Citywalker is a free, open-source walking route planner for Singapore. Plan a day of walking in the city: covered walkways when it rains, hawker centre meal stops, an MRT station to start and end, and a GPX file for OsmAnd on your phone. It runs on your own computer.

![SG Citywalker: a planned walk in Singapore on the map, with the stops, the times and the rest points in the side panel](docs/screenshot.jpg)

- Pick places on the map, or search for them: parks, hawker centres, malls, MRT exits, HDB blocks, supermarkets, toilets. The page suggests a start (the nearest MRT exit), an order and rest points (toilets, water points, shelters, food).
- The router finds walking paths. Rain mode prefers covered paths: sheltered linkways and other roofs over footpaths.
- Meal stops fit breakfast, lunch and dinner times. Hawker centres come from the official NEA list.
- The page shows the distance and the climb for each leg and for the day.
- Export the walk as a GPX file for a phone app such as OsmAnd. A Google Maps link for each leg is a backup. How to use it on the phone: [SETUP.md, "Use with OsmAnd"](SETUP.md#use-with-osmand).
- Planning only. Check the route, the weather and the opening times before you walk.

Everything runs on your computer. No account and no key are needed.

```
page (localhost:5173 or the next free port) --> router (localhost:8989, GraphHopper + covered add-on)
page --> landmark file and height grid (built from open data)
page --> base map tiles (tiles.openfreemap.org)
```

## Set up

Read [SETUP.md](SETUP.md). It gives every step, for a person or for an AI coding agent.

In short:

1. Install a JDK 21 or later, Node 22.12 or later, Python 3, curl, unzip and perl.
2. Download the LTA covered linkway file by hand (optional, SETUP.md step 3).
3. Run `bash tools/update_data.sh`. It downloads and checks the open data and builds everything.
4. Start it. On macOS, double-click `SG Citywalker.command`. Else run `bash tools/start_all.sh`. It starts the router and the page, then opens the page in the browser (normally http://localhost:5173). See SETUP.md, "Start with one click".

To start the router and the page by hand, see SETUP.md, steps 5 and 6.

## Data and its age

The data is not in this repo. `tools/update_data.sh` downloads it and records the versions in `engine/data_versions.txt`.

| Data | Source | Updates | How |
|---|---|---|---|
| Paths, places, trails, toilets, shelters | OpenStreetMap (Geofabrik) | daily | automatic |
| Hawker centres, MRT exits, HDB blocks and postal codes | data.gov.sg | varies | automatic |
| Heights | NASA SRTM | fixed | automatic, once |
| Covered linkways | LTA DataMall | about every 3 months | by hand |

<!-- lta -->LTA covered linkways: CoveredLinkWay_Sep2026.zip, last updated 2026-12-01.<!-- /lta -->

LTA's terms do not allow copies of its files in other places, and LTA gives no download link for scripts. So each person downloads this file from LTA DataMall. `tools/update_data.sh --lta` updates the line above.

## Credits and licences

- Map data © OpenStreetMap contributors, under the Open Database Licence (ODbL).
- Contains information from NEA Hawker Centres, LTA MRT Station Exit, HDB Existing Building and HDB Property Information, accessed from data.gov.sg (each install records its access date and shows it on the map), which is made available under the terms of the [Singapore Open Data Licence version 1.0](https://data.gov.sg/open-data-licence).
- Covered linkways: LTA DataMall. Not included. Each person downloads it under LTA's own terms.
- Heights: NASA SRTM, public domain.
- Router: GraphHopper 11.1 (Apache 2.0). `engine/addon/src/com/graphhopper/routing/ev/DefaultImportRegistry.java` is a changed copy of a GraphHopper file. See [engine/addon/NOTICE.md](engine/addon/NOTICE.md) and [engine/addon/LICENSE-APACHE-2.0.txt](engine/addon/LICENSE-APACHE-2.0.txt).
- Map: MapLibre GL JS (BSD-3-Clause). Base map tiles: OpenFreeMap, with OpenMapTiles and OpenStreetMap data.
- The code in this repo: MIT. See [LICENSE](LICENSE). The licence covers the code only, not the data or the parts listed above.

## Repo layout

- `app/`: the page (TypeScript, Vite, MapLibre). Details: [app/README.md](app/README.md).
- `engine/addon/`: the covered add-on for GraphHopper and the landmark builder. Details: [engine/addon/README.md](engine/addon/README.md).
- `engine/config_lta.yml`: the router settings.
- `tools/update_data.sh`: download, check and build all data.
- `tools/start_router.sh`: start the router only.
- `tools/start_all.sh` and `SG Citywalker.command`: start the router and the page, then open the browser.
- `tools/data_sources.json`: the exact download links and checksums.
