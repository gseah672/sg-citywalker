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

# Landmark builder

`tools/ExtractLandmarks.java` builds `app/public/data/landmarks.json` from the OSM file and the official files in `official/` (LTA exits and stations, NEA hawker centres, HDB blocks). `tools/update_data.sh` runs it. By hand: see `app/README.md`, step 1. It reads the OSM file 3 times (pass 1: tagged elements and relations; pass 2: the member ways of relations; pass 3: node coordinates).

## Row formats
- `layers.<name>`: `[lon, lat, name]`. HDB void decks and pavilions add the block's 6-digit postal code (`POSTAL_COD`): `[lon, lat, name, "762338"]`.
- `places`: `[lon, lat, name, kind]`, then optionally the outline and the postal code: `[lon, lat, name, kind, [lon1, lat1, ...]]`, `[lon, lat, name, kind, null, "189560"]` or `[lon, lat, name, kind, [lon1, lat1, ...], "718925"]`. Only parks, gardens and nature reserves have an outline (simplified to about 15 m).
- `trails`: `[lon, lat, name, length in m, [[lon1, lat1, lon2, lat2, ...], ...]]`. The lines are in walking order. The first point of the first line and the last point of the last line are the trail's two ends. `lon, lat` is the point at half the length.

## Place kinds
`placeKind()` holds the list; the first match wins. Since 2 December 2026 it also has hotel, hospital, school, university, college, sports centre, stadium, swimming pool, beach and cinema. Swimming pools, sports centres and stadiums with `access=private` or `access=no` are left out.

## Relations (D1)
A named multipolygon relation with a place kind gets one row. A `type=boundary` relation counts only for parks, gardens and nature reserves. The outer member ways are joined into rings. The point is the centre of the largest ring (or a point inside it, when the centre is outside). Parks, gardens and nature reserves keep the largest ring as the outline. A way or node place with the same name and kind inside the relation, or less than 300 m from its point, is replaced by the relation row (it gives its postal code when the relation has none).

## Trails (C1, data part)
- From named route relations with `route=hiking`, `foot` or `walking`.
- From named ways with `highway=path`, `footway`, `track`, `bridleway` or `steps` whose name has a trail word (trail, trek, walk, boardwalk, broadwalk, loop, path, track, ridge, skywalk, canopy). Names with sheltered, walkway, former, closed, cycl, biking, mtb, dirtbike, running track, car park, access to, entry to, between or underground are left out. Park connector names have no trail word, so park connectors are not trails.
- Ways with the same name less than 1 km apart are one trail. A way trail with the name of a route trail less than 200 m away is left out. Trails under 200 m are left out.
- Lines are simplified to about 9 m.

## Postal codes (P1)
A code is the one 6-digit number in `addr:postcode` or `POSTAL_COD`. A value with no 6-digit number, or with two, is ignored.
