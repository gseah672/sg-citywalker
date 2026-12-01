#!/bin/bash
# Downloads, checks and builds all data for SG Citywalker: the router network, the landmark
# file and the height grid. Use it for the first setup, then about once a month.
# It builds everything in engine/.update first. Only when every step and the tests pass does it
# swap the new data in. The data it replaces goes to engine/.previous (one copy).
#
# Usage (from anywhere in the repo):
#   bash tools/update_data.sh                      first setup, or a monthly update
#   bash tools/update_data.sh --lta PATH/TO.zip    also take a new LTA covered linkway file
#   bash tools/update_data.sh --no-download        rebuild from the files already in engine/
#
# Needs: a JDK 21 or later, Node 22.12 or later with npm, Python 3, curl, unzip, perl.
# About 3 GB free disk and 8 GB memory. Takes about 5 to 15 minutes. Stop the router first.
set -Eeuo pipefail
. "$(dirname "$0")/lib.sh"

STAGE="$ENG/.update"
PREV="$ENG/.previous"
LTA_ZIP=""
NO_DL=""
while [ $# -gt 0 ]; do
  case "$1" in
    --lta) [ $# -ge 2 ] || die "--lta needs a file"; LTA_ZIP=$2; shift 2 ;;
    --no-download) NO_DL=1; shift ;;
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
    *) die "Unknown option: $1 (try --help)" ;;
  esac
done
if [ -n "$LTA_ZIP" ]; then
  [ -f "$LTA_ZIP" ] || die "LTA file not found: $LTA_ZIP"
  case "$LTA_ZIP" in *.zip) ;; *) die "The LTA file must be the .zip from LTA DataMall" ;; esac
  LTA_ZIP=$(cd "$(dirname "$LTA_ZIP")" && pwd)/$(basename "$LTA_ZIP")
fi

trap 'echo; echo "STOPPED. The old data is unchanged. Work files: engine/.update"' ERR

# Only one update at a time (a scheduled run and a run by hand would delete each other's work files).
LOCK="$ENG/.update.lock"
if ! mkdir "$LOCK" 2>/dev/null; then
  # A lock left by a crash, a kill or a reboot: its process is gone, so remove it.
  old=$(cat "$LOCK/pid" 2>/dev/null || true)
  case "$old" in ''|*[!0-9]*) die "Another update is running. If none is, delete the folder engine/.update.lock and try again." ;; esac
  kill -0 "$old" 2>/dev/null && die "Another update is running (process $old)."
  echo "Removing a lock left by an update that stopped (process $old)."
  rm -rf "$LOCK"; mkdir "$LOCK" || die "Could not make the lock engine/.update.lock."
fi
echo $$ > "$LOCK/pid"
trap 'rm -rf "$LOCK"' EXIT

# Reads one value from tools/data_sources.json (keys joined with dots).
jget() { node -e 'let v=require(process.argv[1]); for (const k of process.argv[2].split(".")) v=v[k]; console.log(v)' "$SRC" "$1"; }
# fetch URL FILE [MAX_SIZE]: https only (also after a redirect), at most MAX_SIZE (default 100M).
fetch() { limit 1800 curl -fsSL --proto '=https' --proto-redir '=https' --max-filesize "${3:-100M}" --retry 3 --retry-delay 5 -o "$2" "$1"; }

say "1/9 Check the tools"
find_java || die "No JDK 21 or later found. See SETUP.md, step 1."
echo "Java: $JAVA"
command -v node >/dev/null && command -v npm >/dev/null || die "Node and npm not found. See SETUP.md, step 1."
node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=12)?0:1)' \
  || die "Node $(node -v) is too old. Install Node 22.12 or later."
for t in python3 curl unzip perl; do command -v "$t" >/dev/null || die "$t not found. See SETUP.md, step 1."; done
router_running && die "The router is running. Stop it first (Ctrl+C in its window)."
free_kb=$(df -Pk "$ENG" | awk 'NR==2{print $4}')
[ "$free_kb" -gt 3000000 ] || die "Less than 3 GB free disk."

rm -rf "$STAGE"; mkdir -p "$STAGE/dl" "$STAGE/official" "$STAGE/data" "$STAGE/lta"

say "2/9 GraphHopper 11.1 (47 MB, only when missing)"
want=$(jget graphhopper.sha256)
if [ -f "$JAR" ] && [ "$(sha256of "$JAR")" = "$want" ]; then
  echo "Present, checksum OK."
else
  fetch "$(jget graphhopper.url)" "$STAGE/dl/gh.jar"
  [ "$(sha256of "$STAGE/dl/gh.jar")" = "$want" ] || die "GraphHopper jar: checksum does not match. Not used."
  mv "$STAGE/dl/gh.jar" "$JAR"; echo "Downloaded, checksum OK."
fi

say "3/9 Height tiles (1 MB, only when missing)"
mkdir -p "$ENG/elevation"
node -e 'for (const t of require(process.argv[1]).srtm.tiles) console.log(t.name, t.url, t.sha256)' "$SRC" > "$STAGE/tiles.txt"
while read -r name url want; do
  f="$ENG/elevation/$name"
  if ! [ -f "$f" ] || [ "$(sha256of "$f")" != "$want" ]; then
    fetch "$url" "$STAGE/dl/$name"
    [ "$(sha256of "$STAGE/dl/$name")" = "$want" ] || die "$name: checksum does not match. Not used."
    mv "$STAGE/dl/$name" "$f"
  fi
  unzip -o -q "$f" -d "$ENG/elevation"
  hgt="$ENG/elevation/${name%.zip}"
  [ "$(wc -c < "$hgt" | tr -d ' ')" = 2884802 ] || die "${name%.zip}: wrong size"
  echo "$name: checksum OK."
done < "$STAGE/tiles.txt"

say "4/9 OpenStreetMap file (about 250 MB)"
if [ -n "$NO_DL" ]; then
  [ -f "$ENG/malaysia-singapore-brunei-latest.osm.pbf" ] && [ -d "$ENG/official" ] || die "--no-download needs the files of an earlier run."
  cp "$ENG/malaysia-singapore-brunei-latest.osm.pbf" "$STAGE/dl/osm.pbf"
  rm -rf "$STAGE/official"; cp -Rp "$ENG/official" "$STAGE/official"
  dated="kept from before"; echo "Using the files already in engine/ (no download)."
else
dated=$(limit 60 curl -fsSIL --proto '=https' --proto-redir '=https' -o /dev/null -w '%{url_effective}' "$(jget osm.url)")
case "$dated" in https://download.geofabrik.de/*.osm.pbf) ;; *) die "Unexpected download address: $dated" ;; esac
echo "File: $(basename "$dated")"
fetch "$dated.md5" "$STAGE/dl/osm.md5"
fetch "$dated" "$STAGE/dl/osm.pbf" 1000M
[ "$(md5of "$STAGE/dl/osm.pbf")" = "$(cut -d' ' -f1 "$STAGE/dl/osm.md5")" ] || die "OSM file: checksum does not match."
[ "$(wc -c < "$STAGE/dl/osm.pbf" | tr -d ' ')" -gt 100000000 ] || die "OSM file is too small."
echo "Checksum OK."

say "5/9 Official files from data.gov.sg (4 files, about 60 MB, 1 call per 12 s)"
node -e 'const o=require(process.argv[1]).official; for (const f of o.files) console.log(f.id, f.name)' "$SRC" > "$STAGE/official.txt"
api=$(jget official.api)
while read -r id name; do
  url=""
  for try in 1 2 3 4 5 6; do
    sleep 12
    reply=$(limit 60 curl -fsS --proto '=https' "${api/\{id\}/$id}" || true)
    url=$(printf '%s' "$reply" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const u=JSON.parse(s).data?.url;if(typeof u==="string"&&u.startsWith("https://"))console.log(u)}catch{}})')
    [ -n "$url" ] && break
    echo "$name: not ready (try $try of 6), waiting."
  done
  [ -n "$url" ] || die "$name: data.gov.sg gave no file link."
  # Only data.gov.sg hosts, or its 2 file buckets on S3 (checked on the parsed URL, not as text).
  node -e '
    const u=new URL(process.argv[1]), h=u.hostname, b=u.pathname.split("/")[1];
    const ok = u.protocol==="https:" && !u.username && !u.password && (u.port===""||u.port==="443") && (
      h==="data.gov.sg" || h.endsWith(".data.gov.sg") ||
      (h==="s3.ap-southeast-1.amazonaws.com" && ["blobs.data.gov.sg","table-downloads-ingest.data.gov.sg"].includes(b)));
    process.exit(ok?0:1)' "$url" 2>/dev/null || die "$name: unexpected file address from data.gov.sg: ${url%%\?*}"
  # No redirects here: a redirect could lead to another host. If one comes, the file check below fails.
  limit 1800 curl -fsS --proto '=https' --max-filesize 200M --retry 3 --retry-delay 5 -o "$STAGE/official/$name" "$url"
  node -e '
    const fs=require("fs"), [p,n]=process.argv.slice(1), s=fs.readFileSync(p,"utf8");
    const ok = n.endsWith(".csv") ? s.split("\n").length > 1000 : (JSON.parse(s).features||[]).length > 50;
    if (!ok) { console.error(n+": looks empty or broken"); process.exit(1); }' "$STAGE/official/$name" "$name" \
    || die "$name: the file failed the check."
  echo "$name: OK."
done < "$STAGE/official.txt"
fi

say "6/9 LTA covered linkways"
LTA_GEO="$ENG/lta/covered_linkway_wgs84.geojson"
if [ -n "$LTA_ZIP" ]; then
  mkdir -p "$STAGE/lta/raw"
  unzip -q "$LTA_ZIP" -d "$STAGE/lta/raw"
  shp=$(find "$STAGE/lta/raw" -name 'CoveredLinkWay.shp' | head -1)
  [ -n "$shp" ] || die "No CoveredLinkWay.shp in $LTA_ZIP"
  limit 300 python3 -I "$ENG/addon/tools/lta_to_geojson.py" "$(dirname "$shp")" "$STAGE/lta/covered_linkway_wgs84.geojson"
  LTA_GEO="$STAGE/lta/covered_linkway_wgs84.geojson"
elif [ -f "$LTA_GEO" ]; then
  echo "No new LTA file given. Using the one in engine/lta/."
else
  LTA_GEO=""
  warn "No LTA file. Rain mode will know only the roofs in OpenStreetMap. See SETUP.md, step 3."
fi

say "7/9 Build the add-on, the landmark file and the height grid"
find "$ENG/addon/src" -name '*.java' | sed 's/.*/"&"/' > "$STAGE/addon_src.txt"
"$JAVAC" -nowarn -d "$STAGE/classes_addon" -cp "$JAR" @"$STAGE/addon_src.txt"
"$JAVAC" -d "$STAGE/classes_tools" -cp "$JAR" "$ENG/addon/tools/ExtractLandmarks.java"
limit 900 "$JAVA" -Xmx3g -cp "$STAGE/classes_tools:$JAR" ExtractLandmarks "$STAGE/dl/osm.pbf" "$STAGE/data" "$STAGE/official"
[ "$(wc -c < "$STAGE/data/landmarks.json" | tr -d ' ')" -gt 1000000 ] || die "landmarks.json is too small."
(cd "$ROOT/app" && limit 120 node scripts/build-elevation.mjs ../engine/elevation "$STAGE/data")
# The access date of the data.gov.sg files, for the credit on the map (Singapore Open Data Licence).
node -e '
  const fs=require("fs"), [dir,out]=process.argv.slice(1);
  const d=fs.statSync(dir+"/hdb_property_info.csv").mtime.toISOString().slice(0,10);
  fs.writeFileSync(out, JSON.stringify({ officialAccessed: d })+"\n");' "$STAGE/official" "$STAGE/data/sources.json"

say "8/9 Build the route network (about 2 minutes, 6 GB memory)"
sed -e "s|^  datareader.file: .*|  datareader.file: $STAGE/dl/osm.pbf|" \
    -e "s|^  graph.location: .*|  graph.location: $STAGE/graph-cache-lta|" "$ENG/config_lta.yml" > "$STAGE/config.yml"
lta_opt="-Dsg.covered.lta.none=1"; [ -n "$LTA_GEO" ] && lta_opt="-Dsg.covered.lta=$LTA_GEO"
(cd "$STAGE" && limit 1800 "$JAVA" -Xmx6g "$lta_opt" -cp "$STAGE/classes_addon:$JAR" \
  com.graphhopper.application.GraphHopperApplication import "$STAGE/config.yml" > "$STAGE/import.log" 2>&1) \
  || { tail -20 "$STAGE/import.log"; die "The route network did not build. Log: engine/.update/import.log"; }
[ -d "$STAGE/graph-cache-lta" ] || die "The route network did not build. Log: engine/.update/import.log"
grep -h 'LTA linkway polygons' "$STAGE/import.log" || true

say "9/9 Tests, then swap the new data in"
(cd "$ROOT/app" && { [ -d node_modules ] || limit 600 npm ci --no-audit --no-fund; } && limit 300 npm test > "$STAGE/tests.log" 2>&1) \
  || { tail -30 "$STAGE/tests.log"; die "Tests failed. Log: engine/.update/tests.log"; }
grep -E '(pass|fail) [0-9]+$' "$STAGE/tests.log" || true

# Swap in. Each target moves to engine/.previous first. If a move fails, every target done so far
# goes back, so the data is never half old and half new.
trap - ERR
rm -rf "$PREV.old"; [ -d "$PREV" ] && mv "$PREV" "$PREV.old"
mkdir -p "$PREV" "$ROOT/app/public/data" "$ENG/lta"
DONE=""
swap() {
  if [ -e "$2" ]; then mv "$2" "$PREV/$3" || return 1; fi
  if ! mv "$1" "$2"; then [ -e "$PREV/$3" ] && mv "$PREV/$3" "$2"; return 1; fi
  DONE="$DONE$2|$3
"
}
rollback() {
  printf '%s' "$DONE" | while IFS='|' read -r t n; do
    [ -n "$t" ] || continue
    rm -rf "$t"; if [ -e "$PREV/$n" ]; then mv "$PREV/$n" "$t"; fi
  done
  # engine/.previous is empty now, unless a move back failed too: then it holds old data. Keep it.
  if rmdir "$PREV" 2>/dev/null; then
    if [ -d "$PREV.old" ]; then mv "$PREV.old" "$PREV"; fi
    die "A file could not be moved into place. The old data is back. Work files: engine/.update"
  fi
  die "A file could not be moved into place, and some old data could not go back. It is in engine/.previous (the backup before it is in engine/.previous.old). Move it back by hand."
}
set +e
{
  swap "$STAGE/dl/osm.pbf" "$ENG/malaysia-singapore-brunei-latest.osm.pbf" osm.pbf &&
  swap "$STAGE/official" "$ENG/official" official &&
  swap "$STAGE/graph-cache-lta" "$ENG/graph-cache-lta" graph-cache-lta &&
  swap "$STAGE/classes_addon" "$ENG/addon/classes" classes_addon &&
  swap "$STAGE/classes_tools" "$ENG/addon/tools/classes" classes_tools &&
  swap "$STAGE/data/landmarks.json" "$ROOT/app/public/data/landmarks.json" landmarks.json &&
  swap "$STAGE/data/elevation.json" "$ROOT/app/public/data/elevation.json" elevation.json &&
  swap "$STAGE/data/sources.json" "$ROOT/app/public/data/sources.json" sources.json &&
  if [ -n "$LTA_ZIP" ]; then
    swap "$STAGE/lta/covered_linkway_wgs84.geojson" "$ENG/lta/covered_linkway_wgs84.geojson" covered_linkway_wgs84.geojson &&
    swap "$STAGE/lta/raw" "$ENG/lta/raw" lta_raw
  fi
} || rollback
set -e
rm -rf "$PREV.old"
if [ -n "$LTA_ZIP" ]; then
  [ "$LTA_ZIP" -ef "$ENG/lta/$(basename "$LTA_ZIP")" ] || cp "$LTA_ZIP" "$ENG/lta/"
  # Record the new LTA release and today's date (README line and tools/data_sources.json).
  node -e '
    const fs=require("fs"), [src,readme,zip,sha]=process.argv.slice(1), today=new Date().toISOString().slice(0,10);
    const j=JSON.parse(fs.readFileSync(src,"utf8")); j.lta.file=zip; j.lta.sha256=sha; j.lta.lastUpdated=today;
    fs.writeFileSync(src, JSON.stringify(j,null,2)+"\n");
    const line=`LTA covered linkways: ${zip}, last updated ${today}.`;
    const r=fs.readFileSync(readme,"utf8").replace(/(<!-- lta -->).*(<!-- \/lta -->)/, (m, a, b) => a + line + b);
    fs.writeFileSync(readme, r);' "$SRC" "$ROOT/README.md" "$(basename "$LTA_ZIP")" "$(sha256of "$LTA_ZIP")"
  echo "Recorded $(basename "$LTA_ZIP") in README.md and tools/data_sources.json."
fi
{
  echo "Data built: $(date -u +%Y-%m-%dT%H:%MZ)"
  echo "OpenStreetMap: $(basename "$dated")"
  echo "data.gov.sg files: $( [ -n "$NO_DL" ] && echo "kept from before" || date -u +"downloaded %Y-%m-%d")"
  echo "LTA covered linkways: $( [ -n "$LTA_ZIP" ] && basename "$LTA_ZIP" || { [ -n "$LTA_GEO" ] && echo "kept from before" || echo none; })"
} > "$ENG/data_versions.txt"
rm -rf "$STAGE"

say "Done"
cat "$ENG/data_versions.txt"
echo "The data it replaced is in engine/.previous (delete it when the new data works)."
last=$(jget lta.lastUpdated)
age=$(node -e 'console.log(Math.floor((Date.now()-Date.parse(process.argv[1]))/864e5))' "$last")
if [ "$age" -gt 100 ]; then
  echo "Reminder: the LTA file was last updated $age days ago ($last). LTA updates it about every 3 months. See SETUP.md, step 3."
fi
echo "Next: double-click SG Citywalker.command (macOS), or run: bash tools/start_all.sh"
