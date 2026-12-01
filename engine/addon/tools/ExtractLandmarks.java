import com.carrotsearch.hppc.LongArrayList;
import com.carrotsearch.hppc.LongHashSet;
import com.carrotsearch.hppc.LongObjectHashMap;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.graphhopper.reader.ReaderElement;
import com.graphhopper.reader.ReaderNode;
import com.graphhopper.reader.ReaderWay;
import com.graphhopper.reader.osm.OSMInputFile;
import org.locationtech.jts.geom.*;
import org.locationtech.jts.simplify.DouglasPeuckerSimplifier;

import java.io.File;
import java.io.InputStream;
import java.util.*;

// SG Citywalker: extract landmark layers from an OpenStreetMap .pbf file.
// Uses only the classes inside graphhopper-web-11.1.jar (no new tools).
//
// Usage (from engine/):
//   javac -d addon/tools/classes -cp graphhopper-web-11.1.jar addon/tools/ExtractLandmarks.java
//   java -cp "addon/tools/classes:graphhopper-web-11.1.jar" ExtractLandmarks <map.osm.pbf> <output folder> [official folder]
//
// Optional official folder (data.gov.sg, Singapore Open Data Licence):
//   hawker_centres.geojson (NEA "Hawker Centres (GEOJSON)") and
//   mrt_station_exits.geojson (LTA "LTA MRT Station Exit (GEOJSON)"),
//   hdb_existing_building.geojson (HDB "HDB Existing Building") and
//   hdb_property_info.csv (HDB "HDB Property Information"): void decks and precinct pavilions.
// With it: MRT/LRT stations = the LTA list (OSM stations not in it are dropped, except
// Sentosa Express); stations missing in OSM are added at the centre of their exits; a new
// "exit" layer holds the exits; hawker centres = the NEA list without "Under Construction";
// OSM food entries within 150 m of an NEA centre are dropped (same centre, other spelling).
//
// Writes <output folder>/landmarks.json:
//   {"source": "...", "layers": {"mrt": [[lon, lat, name], ...], "bus": [...], "toilet": [...],
//    "water": [...], "food": [...], "shelter": [...], "supermarket": [...]}, "places": [[lon, lat, name, kind], ...]}
// Only features inside GraphHopper's Singapore border (countries.geojson, id SG, a coarse 12-point polygon) are kept.
// Ways are reduced to the mean of their node coordinates.
// D22 (1 December 2026): a park, garden or nature reserve mapped as a closed way also keeps
// its outline (simplified to about 15 m) as a 5th item: [lon, lat, name, kind, [lon1, lat1, lon2, lat2, ...]].
public class ExtractLandmarks {

    static final GeometryFactory GF = new GeometryFactory();

    record Item(String layer, String name, String kind) {}

    // Returns the layers this element belongs to (may be several), or an empty list.
    static List<Item> classify(ReaderElement e) {
        List<Item> out = new ArrayList<>();
        String name = e.getTag("name");
        if (name == null) name = e.getTag("name:en");
        String amenity = e.getTag("amenity");
        String railway = e.getTag("railway");
        String station = e.getTag("station");

        boolean isMrt = "station".equals(railway) && ("subway".equals(station) || "light_rail".equals(station)
                || "monorail".equals(station));
        if (isMrt && name != null) out.add(new Item("mrt", name, "monorail".equals(station) ? "monorail" : "station"));
        if (e.hasTag("highway", "bus_stop")) {
            String n = name != null ? name : e.getTag("ref");
            if (n != null) out.add(new Item("bus", n + (e.getTag("ref") != null && name != null ? " (" + e.getTag("ref") + ")" : ""), "bus_stop"));
        }
        if ("toilets".equals(amenity)) out.add(new Item("toilet", name != null ? name : "Toilet", "toilets"));
        if ("drinking_water".equals(amenity)) out.add(new Item("water", name != null ? name : "Drinking water", "drinking_water"));
        if ("shelter".equals(amenity)) out.add(new Item("shelter", name != null ? name : "Shelter", "shelter"));
        if (e.hasTag("shop", "supermarket")) out.add(new Item("supermarket", name != null ? name : "Supermarket", "supermarket"));
        boolean hawkerName = name != null && name.matches("(?i).*(hawker|food centre|food center|market & food|market and food).*");
        if (name != null && ("food_court".equals(amenity) || hawkerName))
            out.add(new Item("food", name, "food_court"));

        // Searchable places (named only).
        if (name != null) {
            String kind = placeKind(e);
            if (kind != null) out.add(new Item("places", name, kind));
        }
        return out;
    }

    static String placeKind(ReaderElement e) {
        String[][] rules = {
                {"tourism", "attraction"}, {"tourism", "viewpoint"}, {"tourism", "museum"}, {"tourism", "zoo"},
                {"tourism", "theme_park"}, {"tourism", "gallery"}, {"tourism", "picnic_site"},
                {"leisure", "park"}, {"leisure", "nature_reserve"}, {"leisure", "garden"}, {"natural", "peak"},
                {"amenity", "food_court"}, {"amenity", "marketplace"}, {"amenity", "restaurant"}, {"amenity", "cafe"},
                {"amenity", "fast_food"}, {"amenity", "library"}, {"amenity", "community_centre"},
                {"amenity", "place_of_worship"}, {"shop", "mall"}, {"historic", null}, {"railway", "station"},
                {"place", "neighbourhood"}, {"place", "suburb"}, {"place", "quarter"}, {"place", "island"},
        };
        for (String[] r : rules) {
            String v = e.getTag(r[0]);
            if (v == null) continue;
            if (r[1] == null || r[1].equals(v)) return r[1] == null ? r[0] : r[1];
        }
        return null;
    }

    // Singapore = GraphHopper's coarse SG polygon minus its MY polygon (trims Johor Bahru near the Causeway).
    static Geometry loadSingapore() throws Exception {
        Geometry sg = null, my = null;
        try (InputStream in = ExtractLandmarks.class.getResourceAsStream("/com/graphhopper/countries/countries.geojson")) {
            JsonNode root = new ObjectMapper().readTree(in);
            for (JsonNode f : root.get("features")) {
                String id = f.get("properties").get("id").asText();
                if (id.equals("SG")) sg = geometry(f.get("geometry"));
                else if (id.equals("MY")) my = geometry(f.get("geometry"));
            }
        }
        if (sg == null) throw new IllegalStateException("Singapore border not found in countries.geojson");
        return my == null ? sg : sg.difference(my);
    }

    static Geometry geometry(JsonNode g) {
        String type = g.get("type").asText();
        JsonNode coords = g.get("coordinates");
        if (type.equals("Polygon")) return polygon(coords);
        Polygon[] ps = new Polygon[coords.size()];
        for (int i = 0; i < coords.size(); i++) ps[i] = polygon(coords.get(i));
        return GF.createMultiPolygon(ps);
    }

    static Polygon polygon(JsonNode rings) {
        LinearRing shell = ring(rings.get(0));
        LinearRing[] holes = new LinearRing[rings.size() - 1];
        for (int i = 1; i < rings.size(); i++) holes[i - 1] = ring(rings.get(i));
        return GF.createPolygon(shell, holes);
    }

    static LinearRing ring(JsonNode r) {
        Coordinate[] c = new Coordinate[r.size()];
        for (int i = 0; i < r.size(); i++) c[i] = new Coordinate(r.get(i).get(0).asDouble(), r.get(i).get(1).asDouble());
        return GF.createLinearRing(c);
    }

    static OSMInputFile open(File f) throws Exception {
        return new OSMInputFile(f).setWorkerThreads(2).open();
    }

    public static void main(String[] args) throws Exception {
        File pbf = new File(args[0]);
        File outDir = new File(args[1]);
        Geometry sg = loadSingapore();
        Envelope env = sg.getEnvelopeInternal();

        Map<String, List<Object[]>> layers = new LinkedHashMap<>();
        for (String l : new String[]{"mrt", "exit", "bus", "toilet", "water", "food", "shelter", "supermarket", "voiddeck", "pavilion", "places"}) layers.put(l, new ArrayList<>());

        // Pass 1: tagged nodes (direct), and tagged ways (remember their node ids).
        LongObjectHashMap<List<Item>> wayItems = new LongObjectHashMap<>();
        LongObjectHashMap<long[]> wayNodes = new LongObjectHashMap<>();
        LongHashSet needed = new LongHashSet();
        try (OSMInputFile in = open(pbf)) {
            ReaderElement e;
            while ((e = in.getNext()) != null) {
                if (!e.hasTags()) continue;
                if (e instanceof ReaderNode n) {
                    if (!env.contains(n.getLon(), n.getLat())) continue;
                    List<Item> items = classify(n);
                    if (items.isEmpty()) continue;
                    if (!sg.contains(GF.createPoint(new Coordinate(n.getLon(), n.getLat())))) continue;
                    for (Item it : items) add(layers, it, n.getLon(), n.getLat());
                } else if (e instanceof ReaderWay w) {
                    List<Item> items = classify(w);
                    if (items.isEmpty()) continue;
                    LongArrayList ids = w.getNodes();
                    wayItems.put(w.getId(), items);
                    wayNodes.put(w.getId(), ids.toArray());
                    for (int i = 0; i < ids.size(); i++) needed.add(ids.get(i));
                }
            }
        }
        // Pass 2: coordinates of the nodes the tagged ways use.
        LongObjectHashMap<double[]> coords = new LongObjectHashMap<>();
        try (OSMInputFile in = open(pbf)) {
            ReaderElement e;
            while ((e = in.getNext()) != null) {
                if (e instanceof ReaderNode n && needed.contains(n.getId()))
                    coords.put(n.getId(), new double[]{n.getLon(), n.getLat()});
                else if (e instanceof ReaderWay) break; // nodes come first in .pbf files
            }
        }
        int waysKept = 0, outlines = 0;
        for (var c : wayItems) {
            long[] ids = wayNodes.get(c.key);
            double sx = 0, sy = 0;
            int k = 0;
            for (long id : ids) {
                double[] p = coords.get(id);
                if (p == null) continue;
                sx += p[0]; sy += p[1]; k++;
            }
            if (k == 0) continue;
            double lon = sx / k, lat = sy / k;
            if (!env.contains(lon, lat) || !sg.contains(GF.createPoint(new Coordinate(lon, lat)))) continue;
            double[] ring = null;
            if (ids.length >= 4 && ids[0] == ids[ids.length - 1] && c.value.stream().anyMatch(it -> PARK_KINDS.contains(it.kind()))) ring = outline(ids, coords);
            for (Item it : c.value) {
                add(layers, it, lon, lat);
                if (ring != null && PARK_KINDS.contains(it.kind())) {
                    List<Object[]> rows = layers.get(it.layer());
                    Object[] r = rows.get(rows.size() - 1);
                    rows.set(rows.size() - 1, new Object[]{r[0], r[1], r[2], r[3], ring});
                    outlines++;
                }
            }
            waysKept++;
        }

        String source = pbf.getName() + " (OpenStreetMap contributors, ODbL)";
        if (args.length > 2) {
            for (List<Object[]> rows : layers.values()) dedupe(rows);
            mergeOfficial(layers, new File(args[2]));
            boolean hdb = mergeHdb(layers, new File(args[2]));
            source += "; NEA Hawker Centres and LTA MRT Station Exit" + (hdb ? "; HDB Existing Building and HDB Property Information" : "")
                    + " (data.gov.sg, Singapore Open Data Licence v1.0)";
        }
        ObjectMapper om = new ObjectMapper();
        ObjectNode root = om.createObjectNode();
        root.put("source", source);
        ObjectNode lj = root.putObject("layers");
        for (var en : layers.entrySet()) {
            ArrayNode arr = en.getKey().equals("places") ? root.putArray("places") : lj.putArray(en.getKey());
            dedupe(en.getValue());
            for (Object[] row : en.getValue()) {
                ArrayNode r = arr.addArray();
                r.add(round((double) row[0])).add(round((double) row[1])).add((String) row[2]);
                if (en.getKey().equals("places")) r.add((String) row[3]);
                if (row.length > 4 && row[4] instanceof double[] ring) {
                    ArrayNode o = r.addArray();
                    for (double v : ring) o.add(Math.round(v * 1e5) / 1e5);
                }
            }
            System.out.println(en.getKey() + ": " + en.getValue().size());
        }
        outDir.mkdirs();
        om.writeValue(new File(outDir, "landmarks.json"), root);
        System.out.println("ways kept: " + waysKept + "; park outlines: " + outlines + "; written " + new File(outDir, "landmarks.json"));
    }

    static String norm(String n) {
        return n.toUpperCase(Locale.ROOT).replace('\u2019', '\'').replaceAll("\\s+(MRT|LRT)\\s+STATION$", "").trim();
    }

    static String titleCase(String upper) {
        StringBuilder b = new StringBuilder();
        for (String w : upper.toLowerCase(Locale.ROOT).split(" ")) {
            if (w.isEmpty()) continue;
            if (b.length() > 0) b.append(' ');
            if (w.matches(".*\\d.*")) { b.append(w.toUpperCase(Locale.ROOT)); continue; } // "1a" -> "1A"
            b.append(Character.toUpperCase(w.charAt(0))).append(w.substring(1));
        }
        return b.toString();
    }

    static double metres(double lon1, double lat1, double lon2, double lat2) {
        double dx = (lon2 - lon1) * 111320 * Math.cos(Math.toRadians((lat1 + lat2) / 2)), dy = (lat2 - lat1) * 110540;
        return Math.sqrt(dx * dx + dy * dy);
    }

    static void mergeOfficial(Map<String, List<Object[]>> layers, File dir) throws Exception {
        ObjectMapper om = new ObjectMapper();
        // --- MRT / LRT stations and exits (LTA) ---
        JsonNode exits = om.readTree(new File(dir, "mrt_station_exits.geojson")).get("features");
        Map<String, List<double[]>> exitsBy = new TreeMap<>();
        Map<String, List<String>> codesBy = new HashMap<>();
        for (JsonNode f : exits) {
            String st = norm(f.get("properties").get("STATION_NA").asText());
            JsonNode c = f.get("geometry").get("coordinates");
            exitsBy.computeIfAbsent(st, k -> new ArrayList<>()).add(new double[]{c.get(0).asDouble(), c.get(1).asDouble()});
            codesBy.computeIfAbsent(st, k -> new ArrayList<>()).add(f.get("properties").get("EXIT_CODE").asText());
        }
        List<Object[]> mrt = layers.get("mrt");
        Map<String, String> display = new HashMap<>(); // LTA key -> OSM spelling
        Set<String> dropped = new TreeSet<>();
        mrt.removeIf(r -> {
            String key = norm((String) r[2]);
            if (exitsBy.containsKey(key)) { display.putIfAbsent(key, (String) r[2]); return false; }
            // Sentosa Express (VivoCity to Beach) is not in the LTA list but runs. Other monorail stops
            // (Changi Airport Skytrain "A" to "F") are inside the airport: dropped.
            double lon = (double) r[0], lat = (double) r[1];
            if ("monorail".equals(r[3]) && lat < 1.27 && lon > 103.80 && lon < 103.85) return false;
            dropped.add((String) r[2]);
            return true;
        });
        List<String> added = new ArrayList<>();
        for (var en : exitsBy.entrySet()) {
            String name = display.getOrDefault(en.getKey(), titleCase(en.getKey()));
            double sx = 0, sy = 0;
            for (double[] p : en.getValue()) { sx += p[0]; sy += p[1]; }
            if (!display.containsKey(en.getKey())) {
                mrt.add(new Object[]{sx / en.getValue().size(), sy / en.getValue().size(), name, "station"});
                added.add(name);
            }
            List<String> codes = codesBy.get(en.getKey());
            for (int i = 0; i < en.getValue().size(); i++) {
                double[] p = en.getValue().get(i);
                layers.get("exit").add(new Object[]{p[0], p[1], name + " " + codes.get(i), "exit"});
            }
        }
        layers.get("places").removeIf(r -> "station".equals(r[3]) && dropped.contains((String) r[2]));
        System.out.println("LTA stations: " + exitsBy.size() + "; exits: " + layers.get("exit").size());
        System.out.println("OSM stations dropped (not in the LTA list): " + dropped.size() + " " + dropped);
        System.out.println("Stations added from LTA exits: " + added.size() + " " + added);

        // --- Hawker centres (NEA) ---
        List<Object[]> nea = new ArrayList<>();
        List<String> building = new ArrayList<>();
        for (JsonNode f : om.readTree(new File(dir, "hawker_centres.geojson")).get("features")) {
            JsonNode p = f.get("properties");
            String name = p.get("NAME").asText().trim();
            JsonNode c = f.get("geometry").get("coordinates");
            if ("Under Construction".equalsIgnoreCase(p.path("STATUS").asText())) { building.add(name); continue; }
            nea.add(new Object[]{c.get(0).asDouble(), c.get(1).asDouble(), name, "hawker"});
        }
        int[] removedFood = {0}, removedPlaces = {0};
        java.util.function.Predicate<Object[]> nearNea = r -> {
            for (Object[] h : nea) if (metres((double) r[0], (double) r[1], (double) h[0], (double) h[1]) <= 150) return true;
            return false;
        };
        layers.get("food").removeIf(r -> nearNea.test(r) && ++removedFood[0] > 0);
        layers.get("places").removeIf(r -> ("food_court".equals(r[3]) || "marketplace".equals(r[3])) && nearNea.test(r) && ++removedPlaces[0] > 0);
        layers.get("food").addAll(nea);
        System.out.println("NEA hawker centres kept: " + nea.size() + "; under construction, left out: " + building.size() + " " + building);
        System.out.println("OSM food entries replaced by NEA (within 150 m): " + removedFood[0] + "; places: " + removedPlaces[0]);
    }

    // --- HDB void decks and precinct pavilions (D7) ---
    // hdb_existing_building.geojson has the block outlines with BLK_NO and a street code (ST_COD), but no
    // street name. hdb_property_info.csv has blk_no, the street name and the flags, but no position.
    // Join: a street code is "sure" when one street name holds at least 80 % of its block numbers and no other
    // street name ties. Sure codes place each street name (median of their blocks). Other codes take, from the
    // street names holding at least 80 % of the best count, the nearest placed one within 2.5 km.
    // A block still not joined counts as residential only when every CSV row with its number is residential.
    // A residential block has a void deck (no official void deck flag exists). Pavilions need a join.
    static boolean mergeHdb(Map<String, List<Object[]>> layers, File dir) throws Exception {
        File bf = new File(dir, "hdb_existing_building.geojson"), cf = new File(dir, "hdb_property_info.csv");
        if (!bf.exists() || !cf.exists()) { System.out.println("HDB files not found: no void decks or pavilions"); return false; }
        List<String> lines = java.nio.file.Files.readAllLines(cf.toPath());
        List<String> head = Arrays.asList(lines.get(0).split(","));
        int iBlk = head.indexOf("blk_no"), iSt = head.indexOf("street"), iRes = head.indexOf("residential"), iPav = head.indexOf("precinct_pavilion");
        Map<String, String[]> row = new HashMap<>();
        Map<String, List<String[]>> rowsByBlk = new HashMap<>();
        Map<String, Set<String>> streetsByBlk = new HashMap<>();
        for (String line : lines.subList(1, lines.size())) {
            if (line.isBlank()) continue;
            String[] r = line.split(",", -1);
            row.put(r[iBlk] + "|" + r[iSt], r);
            rowsByBlk.computeIfAbsent(r[iBlk], k -> new ArrayList<>()).add(r);
            streetsByBlk.computeIfAbsent(r[iBlk], k -> new HashSet<>()).add(r[iSt]);
        }
        Map<String, List<Object[]>> byCode = new LinkedHashMap<>(); // code -> [blk, lon, lat]
        for (JsonNode f : new ObjectMapper().readTree(bf).get("features")) {
            JsonNode g = f.get("geometry"), p = f.get("properties");
            JsonNode ring = "MultiPolygon".equals(g.get("type").asText()) ? g.get("coordinates").get(0).get(0) : g.get("coordinates").get(0);
            double sx = 0, sy = 0;
            int n = ring.size() - 1; // last point closes the ring
            for (int i = 0; i < n; i++) { sx += ring.get(i).get(0).asDouble(); sy += ring.get(i).get(1).asDouble(); }
            byCode.computeIfAbsent(p.get("ST_COD").asText(), k -> new ArrayList<>()).add(new Object[]{p.get("BLK_NO").asText(), sx / n, sy / n});
        }
        Map<String, String> assign = new HashMap<>();
        Map<String, List<Map.Entry<String, Integer>>> tops = new HashMap<>();
        Map<String, double[]> codeMid = new HashMap<>();
        Map<String, List<double[]>> streetPts = new HashMap<>();
        for (var en : byCode.entrySet()) {
            Set<String> blks = new HashSet<>();
            for (Object[] b : en.getValue()) blks.add((String) b[0]);
            Map<String, Integer> score = new HashMap<>();
            for (String b : blks) for (String st : streetsByBlk.getOrDefault(b, Set.of())) score.merge(st, 1, Integer::sum);
            List<Map.Entry<String, Integer>> top = new ArrayList<>(score.entrySet());
            top.sort((a, b) -> b.getValue() - a.getValue());
            List<double[]> pts = new ArrayList<>();
            for (Object[] b : en.getValue()) pts.add(new double[]{(double) b[1], (double) b[2]});
            double[] mid = median(pts);
            tops.put(en.getKey(), top); codeMid.put(en.getKey(), mid);
            if (!top.isEmpty() && top.get(0).getValue() >= 0.8 * blks.size() && (top.size() == 1 || top.get(1).getValue() < top.get(0).getValue())) {
                assign.put(en.getKey(), top.get(0).getKey());
                streetPts.computeIfAbsent(top.get(0).getKey(), k -> new ArrayList<>()).add(mid);
            }
        }
        int sure = assign.size();
        Map<String, double[]> streetAt = new HashMap<>();
        streetPts.forEach((k, v) -> streetAt.put(k, median(v)));
        for (String code : byCode.keySet()) {
            if (assign.containsKey(code) || tops.get(code).isEmpty()) continue;
            int best = tops.get(code).get(0).getValue();
            double[] mid = codeMid.get(code);
            String pick = null;
            double pickD = 2500;
            for (var c : tops.get(code)) {
                if (c.getValue() < 0.8 * best || !streetAt.containsKey(c.getKey())) continue;
                double[] at = streetAt.get(c.getKey());
                double d = metres(mid[0], mid[1], at[0], at[1]);
                if (d < pickD) { pickD = d; pick = c.getKey(); }
            }
            if (pick != null) assign.put(code, pick);
        }
        int joined = 0, fallback = 0, skipped = 0, total = 0;
        for (var en : byCode.entrySet()) {
            String st = assign.get(en.getKey());
            for (Object[] b : en.getValue()) {
                total++;
                String blk = (String) b[0];
                double lon = (double) b[1], lat = (double) b[2];
                String[] r = st == null ? null : row.get(blk + "|" + st);
                if (r != null) {
                    joined++;
                    String where = "Blk " + blk + " " + titleCase(st);
                    if ("Y".equals(r[iRes])) layers.get("voiddeck").add(new Object[]{lon, lat, where + " void deck", "voiddeck"});
                    if ("Y".equals(r[iPav])) layers.get("pavilion").add(new Object[]{lon, lat, where + " pavilion", "pavilion"});
                } else if (rowsByBlk.containsKey(blk) && rowsByBlk.get(blk).stream().allMatch(x -> "Y".equals(x[iRes]))) {
                    fallback++;
                    layers.get("voiddeck").add(new Object[]{lon, lat, "Blk " + blk + " void deck", "voiddeck"});
                } else skipped++;
            }
        }
        System.out.println("HDB blocks: " + total + "; street codes " + byCode.size() + " (sure " + sure + ", by distance " + (assign.size() - sure)
                + "); joined " + joined + "; residential by block number only " + fallback + "; left out " + skipped);
        return true;
    }

    static double[] median(List<double[]> pts) {
        double[] xs = pts.stream().mapToDouble(p -> p[0]).sorted().toArray(), ys = pts.stream().mapToDouble(p -> p[1]).sorted().toArray();
        int m = xs.length / 2;
        return xs.length % 2 == 1 ? new double[]{xs[m], ys[m]} : new double[]{(xs[m - 1] + xs[m]) / 2, (ys[m - 1] + ys[m]) / 2};
    }

    static void add(Map<String, List<Object[]>> layers, Item it, double lon, double lat) {
        layers.get(it.layer()).add(new Object[]{lon, lat, it.name(), it.kind()});
    }

    static final Set<String> PARK_KINDS = Set.of("park", "garden", "nature_reserve");

    // The outline of a closed way, simplified (about 15 m), as lon, lat pairs; null if a node is missing.
    static double[] outline(long[] ids, LongObjectHashMap<double[]> coords) {
        Coordinate[] cs = new Coordinate[ids.length];
        for (int i = 0; i < ids.length; i++) {
            double[] p = coords.get(ids[i]);
            if (p == null) return null;
            cs[i] = new Coordinate(p[0], p[1]);
        }
        Geometry g = DouglasPeuckerSimplifier.simplify(GF.createPolygon(cs), 0.00014);
        Coordinate[] out = g.getCoordinates();
        if (out.length < 4) return null;
        double[] flat = new double[2 * (out.length - 1)]; // the closing point is left out
        for (int i = 0; i < out.length - 1; i++) { flat[2 * i] = out[i].x; flat[2 * i + 1] = out[i].y; }
        return flat;
    }

    // Drop exact duplicates (same name within about 30 m), e.g. a station mapped as node and as way.
    // A row with an outline is kept before one without (stable sort; other rows keep their order).
    static void dedupe(List<Object[]> rows) {
        rows.sort(Comparator.comparingInt(r -> r.length > 4 ? 0 : 1));
        Set<String> seen = new HashSet<>();
        rows.removeIf(r -> !seen.add(r[2] + "|" + Math.round((double) r[0] * 3000) + "|" + Math.round((double) r[1] * 3000)));
    }

    static double round(double v) {
        return Math.round(v * 1e6) / 1e6;
    }
}
