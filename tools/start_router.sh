#!/bin/bash
# Starts the router (GraphHopper 11.1 + the covered add-on) at http://localhost:8989.
# Run tools/update_data.sh once before. Stop the router with Ctrl+C.
# Usage (from anywhere in the repo): bash tools/start_router.sh
set -euo pipefail
. "$(dirname "$0")/lib.sh"

find_java || die "No JDK 21 or later found. See SETUP.md, step 1."
[ -f "$JAR" ] && [ -d "$ENG/graph-cache-lta" ] && [ -d "$ENG/addon/classes" ] \
  || die "No route network yet. Run first: bash tools/update_data.sh"
router_running && die "A router already answers at http://localhost:8989."

cd "$ENG"
lta="-Dsg.covered.lta.none=1"
[ -f lta/covered_linkway_wgs84.geojson ] && lta="-Dsg.covered.lta=lta/covered_linkway_wgs84.geojson"
echo "Starting the router. Ready when the log shows \"Started\" (about 10 s). Stop with Ctrl+C."
exec "$JAVA" -Xmx6g "$lta" -cp "addon/classes:graphhopper-web-11.1.jar" \
  com.graphhopper.application.GraphHopperApplication server config_lta.yml
