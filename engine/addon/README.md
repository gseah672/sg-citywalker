# Covered add-on for GraphHopper 11.1

Adds the encoded value `covered` (true when a path has a roof). Rain mode uses it:
`{"priority":[{"if":"!covered","multiply_by":"0.1"}]}`.

## Rule
An edge is covered when:
- OSM says so: `covered=*` other than `no`, `tunnel=building_passage`, or `indoor=yes`; or
- at least 50% of the edge lies under an LTA covered linkway polygon (2 m tolerance, sampled every 2 m).

An OSM tag `covered=no` always wins. Without the LTA file, only the OSM rule is used.

## Files
- `src/com/graphhopper/routing/ev/Covered.java`: the encoded value.
- `src/com/graphhopper/routing/util/parsers/OSMCoveredParser.java`: the tag parser.
- `src/com/graphhopper/routing/ev/DefaultImportRegistry.java`: copy of the GraphHopper 11.1 file (Apache 2.0) with one added case for `covered`. It shadows the class in the jar, because the server has no config hook for own parsers.
- `tools/lta_to_geojson.py`: converts the LTA shapefile (SVY21) to WGS84 GeoJSON. Python standard library only.
- `../config_lta.yml`: server config with `covered` in `graph.encoded_values`. Its `foot.json` and `hike.json` are custom models built into the GraphHopper jar.

## Not in git (download at setup, into `engine/`)
`tools/update_data.sh` downloads and checks them. Exact links and checksums: `tools/data_sources.json`.
- `graphhopper-web-11.1.jar` (GraphHopper releases).
- `malaysia-singapore-brunei-latest.osm.pbf` (Geofabrik). OSM data is under ODbL: credit "© OpenStreetMap contributors".
- LTA `CoveredLinkWay_Sep2026.zip` (LTA DataMall static data), unzipped into `lta/raw/`.

## Build and run (from `engine/`, Java 21 or later)
`tools/update_data.sh` and `tools/start_router.sh` do these steps for you. By hand:
```
python3 -I addon/tools/lta_to_geojson.py lta/raw/CoveredLinkWay_Sep2026 lta/covered_linkway_wgs84.geojson
cd addon && javac -nowarn -d classes -cp ../graphhopper-web-11.1.jar $(find src -name '*.java') && cd ..
java -Xmx6g -Dsg.covered.lta=lta/covered_linkway_wgs84.geojson -cp "addon/classes:graphhopper-web-11.1.jar" com.graphhopper.application.GraphHopperApplication server config_lta.yml
```
The log line "SG covered add-on: loaded 7183 LTA linkway polygons" confirms the LTA file is in use.
