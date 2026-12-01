import com.carrotsearch.hppc.LongArrayList;
import com.carrotsearch.hppc.LongHashSet;
import com.carrotsearch.hppc.LongObjectHashMap;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.graphhopper.reader.ReaderElement;
import com.graphhopper.reader.ReaderNode;
import com.graphhopper.reader.ReaderRelation;
import com.graphhopper.reader.ReaderWay;
import com.graphhopper.reader.osm.OSMInputFile;
import org.locationtech.jts.geom.*;
import org.locationtech.jts.simplify.DouglasPeuckerSimplifier;

import java.io.File;
import java.io.InputStream;
import java.util.*;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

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
// Landmark data (2 December 2026, user decisions C1, D1, P1):
// - Relations: a named multipolygon relation (type=boundary too, for parks and nature reserves only) with a
//   place tag gets a point (the centre of its largest outer ring, or a point inside it); parks, gardens and
//   nature reserves also get that ring as the outline. A way or node place with the same name and kind
//   inside the relation (or within 300 m of its point) is replaced by the relation row.
// - New place kinds: hotel, hospital, school, university, college, sports_centre, stadium, swimming_pool,
//   beach, cinema (pools, sports centres and stadiums with access=private or no are left out).
// - Postal codes: an OSM place with a 6-digit addr:postcode keeps it as the 6th item
//   [lon, lat, name, kind, outline or null, "123456"]; HDB void deck and pavilion rows keep the block's
//   POSTAL_COD as the 4th item [lon, lat, name, "123456"].
// - Trails: "trails": [[lon, lat, name, length in m, [[lon1, lat1, lon2, lat2, ...], ...]], ...].
//   From named route relations (route=hiking, foot or walking) and from named path, footway, track,
//   bridleway or steps ways whose name has a trail word (TRAIL_WORD, not NOT_TRAIL). Ways with the same
//   name less than 1 km apart are one trail. The lines are simplified to about 9 m and put in walking
//   order: the first point of the first line and the last point of the last line are the trail's two
//   ends (the two line ends farthest apart). lon, lat: the point at half the trail's length.
//   A way trail with the name of a route trail within 200 m of it is left out. Trails under 200 m are left out.
public class ExtractLandmarks {

    static final GeometryFactory GF = new GeometryFactory();

    record Item(String layer, String name, String kind, String postcode) {
        Item(String layer, String name, String kind) { this(layer, name, kind, null); }
    }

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
            if (kind != null) out.add(new Item("places", name, kind, postcode(e.getTag("addr:postcode"))));
        }
        return out;
    }

    static String placeKind(ReaderElement e) {
        String[][] rules = {
                {"tourism", "attraction"}, {"tourism", "viewpoint"}, {"tourism", "museum"}, {"tourism", "zoo"},
                {"tourism", "theme_park"}, {"tourism", "gallery"}, {"tourism", "picnic_site"}, {"tourism", "hotel"},
                {"leisure", "park"}, {"leisure", "nature_reserve"}, {"leisure", "garden"}, {"natural", "peak"},
                {"natural", "beach"}, {"leisure", "stadium"}, {"leisure", "sports_centre"}, {"leisure", "swimming_pool"},
                {"amenity", "food_court"}, {"amenity", "marketplace"}, {"amenity", "restaurant"}, {"amenity", "cafe"},
                {"amenity", "fast_food"}, {"amenity", "library"}, {"amenity", "community_centre"},
                {"amenity", "hospital"}, {"amenity", "university"}, {"amenity", "college"}, {"amenity", "school"},
                {"amenity", "cinema"},
                {"amenity", "place_of_worship"}, {"shop", "mall"}, {"historic", null}, {"railway", "station"},
                {"place", "neighbourhood"}, {"place", "suburb"}, {"place", "quarter"}, {"place", "island"},
        };
        for (String[] r : rules) {
            String v = e.getTag(r[0]);
            if (v == null) continue;
            if (r[1] == null || r[1].equals(v)) {
                String kind = r[1] == null ? r[0] : r[1];
                if (CLOSED_KINDS.contains(kind) && e.hasTag("access", "private", "no")) return null;
                return kind;
            }
        }
        return null;
    }

    // Kinds left out when the place is not open to the public (condo pools, school fields).
    static final Set<String> CLOSED_KINDS = Set.of("swimming_pool", "sports_centre", "stadium");

    static final Pattern SIX_DIGITS = Pattern.compile("(?<!\\d)\\d{6}(?!\\d)");

    // A Singapore postal code: the one 6-digit number in addr:postcode ("Singapore 123456" -> "123456"), else null.
    static String postcode(String raw) {
        if (raw == null) return null;
        Matcher m = SIX_DIGITS.matcher(raw);
        if (!m.find()) return null;
        String code = m.group();
        return m.find() ? null : code;
    }

    // --- Trails ---
    static final Set<String> TRAIL_HIGHWAYS = Set.of("path", "footway", "track", "bridleway", "steps");
    static final Pattern TRAIL_WORD = Pattern.compile("(?i)\\b(trail|trek|walk|boardwalk|broadwalk|loop|path|track|ridge|skywalk|canopy)\\b");
    static final Pattern NOT_TRAIL = Pattern.compile("(?i)(sheltered|walkway|former|closed|cycl|biking|mtb|dirtbike|running track|car park|access to|entry to|between|underground)");

    // The trail name of a way, or null: a named path-like way whose name has a trail word.
    static String trailName(ReaderElement e) {
        String name = e.getTag("name");
        String hw = e.getTag("highway");
        if (name == null || hw == null || !TRAIL_HIGHWAYS.contains(hw)) return null;
        return TRAIL_WORD.matcher(name).find() && !NOT_TRAIL.matcher(name).find() ? name : null;
    }

    static boolean isWalkRoute(ReaderElement r) {
        return r.hasTag("type", "route") && r.hasTag("route", "hiking", "foot", "walking") && r.getTag("name") != null;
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

    record Rel(long id, List<Item> items, long[] outer) {}
    record Route(long id, String name, long[] ways) {}

    static OSMInputFile open(File f) throws Exception {
        return new OSMInputFile(f).setWorkerThreads(2).open();
    }

    @SuppressWarnings("unchecked")
    public static void main(String[] args) throws Exception {
        File pbf = new File(args[0]);
        File outDir = new File(args[1]);
        Geometry sg = loadSingapore();
        Envelope env = sg.getEnvelopeInternal();

        Map<String, List<Object[]>> layers = new LinkedHashMap<>();
        for (String l : new String[]{"mrt", "exit", "bus", "toilet", "water", "food", "shelter", "supermarket", "voiddeck", "pavilion", "places"}) layers.put(l, new ArrayList<>());

        // Pass 1: tagged nodes (direct), tagged ways and trail ways (remember their node ids),
        // place multipolygons and walking route relations (remember their member ways).
        LongObjectHashMap<List<Item>> wayItems = new LongObjectHashMap<>();
        LongObjectHashMap<String> trailWays = new LongObjectHashMap<>();
        LongObjectHashMap<long[]> wayNodes = new LongObjectHashMap<>();
        LongHashSet needed = new LongHashSet();
        List<Rel> rels = new ArrayList<>();
        List<Route> routes = new ArrayList<>();
        LongHashSet relWays = new LongHashSet();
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
                    String trail = trailName(w);
                    if (items.isEmpty() && trail == null) continue;
                    LongArrayList ids = w.getNodes();
                    if (!items.isEmpty()) wayItems.put(w.getId(), items);
                    if (trail != null) trailWays.put(w.getId(), trail);
                    wayNodes.put(w.getId(), ids.toArray());
                    for (int i = 0; i < ids.size(); i++) needed.add(ids.get(i));
                } else if (e instanceof ReaderRelation r) {
                    if (isWalkRoute(r)) {
                        LongArrayList ws = new LongArrayList();
                        for (var m : r.getMembers()) if (m.getType() == ReaderElement.Type.WAY) { ws.add(m.getRef()); relWays.add(m.getRef()); }
                        routes.add(new Route(r.getId(), r.getTag("name"), ws.toArray()));
                    }
                    boolean mp = r.hasTag("type", "multipolygon"), boundary = r.hasTag("type", "boundary");
                    if (!mp && !boundary) continue;
                    List<Item> items = new ArrayList<>();
                    for (Item it : classify(r))
                        if (it.layer().equals("places") && (mp || PARK_KINDS.contains(it.kind()))) items.add(it);
                    if (items.isEmpty()) continue;
                    LongArrayList outer = new LongArrayList();
                    for (var m : r.getMembers())
                        if (m.getType() == ReaderElement.Type.WAY && (m.getRole().isEmpty() || m.getRole().equals("outer"))) { outer.add(m.getRef()); relWays.add(m.getRef()); }
                    rels.add(new Rel(r.getId(), items, outer.toArray()));
                }
            }
        }
        // Pass 2: node ids of the relation member ways not kept in pass 1.
        if (!relWays.isEmpty()) {
            try (OSMInputFile in = open(pbf)) {
                ReaderElement e;
                while ((e = in.getNext()) != null) {
                    if (e instanceof ReaderWay w && relWays.contains(w.getId()) && !wayNodes.containsKey(w.getId())) {
                        LongArrayList ids = w.getNodes();
                        wayNodes.put(w.getId(), ids.toArray());
                        for (int i = 0; i < ids.size(); i++) needed.add(ids.get(i));
                    } else if (e instanceof ReaderRelation) break; // ways come before relations
                }
            }
        }
        // Pass 3: coordinates of the nodes the kept ways use.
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
                    rows.get(rows.size() - 1)[4] = ring;
                    outlines++;
                }
            }
            waysKept++;
        }
        int[] relStats = addRelations(rels, wayNodes, coords, sg, layers.get("places"));
        outlines += relStats[1];
        List<Object[]> trails = buildTrails(routes, trailWays, wayNodes, coords, sg);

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
            int codes = 0;
            for (Object[] row : en.getValue()) {
                ArrayNode r = arr.addArray();
                r.add(round((double) row[0])).add(round((double) row[1])).add((String) row[2]);
                String pc = (String) at(row, 5);
                if (pc != null) codes++;
                if (en.getKey().equals("places")) {
                    r.add((String) row[3]);
                    if (at(row, 4) instanceof double[] ring) flat(r.addArray(), ring);
                    else if (pc != null) r.addNull();
                }
                if (pc != null) r.add(pc);
            }
            System.out.println(en.getKey() + ": " + en.getValue().size() + (codes > 0 ? " (postal codes: " + codes + ")" : ""));
        }
        ArrayNode tj = root.putArray("trails");
        for (Object[] t : trails) {
            ArrayNode r = tj.addArray();
            r.add(round((double) t[0])).add(round((double) t[1])).add((String) t[2]).add((int) t[3]);
            ArrayNode ls = r.addArray();
            for (double[] line : (List<double[]>) t[4]) flat(ls.addArray(), line);
        }
        System.out.println("trails: " + trails.size());
        outDir.mkdirs();
        om.writeValue(new File(outDir, "landmarks.json"), root);
        System.out.println("ways kept: " + waysKept + "; relations kept: " + relStats[0] + " (outlines " + relStats[1] + ", way or node places replaced "
                + relStats[2] + "); park outlines: " + outlines + "; written " + new File(outDir, "landmarks.json"));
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
        Map<String, List<Object[]>> byCode = new LinkedHashMap<>(); // code -> [blk, lon, lat, postal code or null]
        for (JsonNode f : new ObjectMapper().readTree(bf).get("features")) {
            JsonNode g = f.get("geometry"), p = f.get("properties");
            JsonNode ring = "MultiPolygon".equals(g.get("type").asText()) ? g.get("coordinates").get(0).get(0) : g.get("coordinates").get(0);
            double sx = 0, sy = 0;
            int n = ring.size() - 1; // last point closes the ring
            for (int i = 0; i < n; i++) { sx += ring.get(i).get(0).asDouble(); sy += ring.get(i).get(1).asDouble(); }
            byCode.computeIfAbsent(p.get("ST_COD").asText(), k -> new ArrayList<>()).add(new Object[]{p.get("BLK_NO").asText(), sx / n, sy / n, postcode(p.path("POSTAL_COD").asText(null))});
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
                String pc = (String) b[3];
                String[] r = st == null ? null : row.get(blk + "|" + st);
                if (r != null) {
                    joined++;
                    String where = "Blk " + blk + " " + titleCase(st);
                    if ("Y".equals(r[iRes])) layers.get("voiddeck").add(new Object[]{lon, lat, where + " void deck", "voiddeck", null, pc});
                    if ("Y".equals(r[iPav])) layers.get("pavilion").add(new Object[]{lon, lat, where + " pavilion", "pavilion", null, pc});
                } else if (rowsByBlk.containsKey(blk) && rowsByBlk.get(blk).stream().allMatch(x -> "Y".equals(x[iRes]))) {
                    fallback++;
                    layers.get("voiddeck").add(new Object[]{lon, lat, "Blk " + blk + " void deck", "voiddeck", null, pc});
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
        layers.get(it.layer()).add(new Object[]{lon, lat, it.name(), it.kind(), null, it.postcode()});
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
    // The kept row takes the postal code of a dropped one when it has none.
    static void dedupe(List<Object[]> rows) {
        rows.sort(Comparator.comparingInt(r -> at(r, 4) != null ? 0 : 1));
        Map<String, Object[]> seen = new HashMap<>();
        rows.removeIf(r -> {
            Object[] kept = seen.putIfAbsent(r[2] + "|" + Math.round((double) r[0] * 3000) + "|" + Math.round((double) r[1] * 3000), r);
            if (kept == null) return false;
            if (at(kept, 5) == null && at(r, 5) != null) kept[5] = r[5];
            return true;
        });
    }

    // Item i of a row, or null when the row is shorter (official rows have 4 items).
    static Object at(Object[] row, int i) {
        return i < row.length ? row[i] : null;
    }

    static void flat(ArrayNode o, double[] pts) {
        for (double v : pts) o.add(Math.round(v * 1e5) / 1e5);
    }

    // --- Relations (D1) ---
    // Returns {relations kept, outlines, way or node places replaced}.
    static int[] addRelations(List<Rel> rels, LongObjectHashMap<long[]> wayNodes, LongObjectHashMap<double[]> coords,
                              Geometry sg, List<Object[]> places) {
        int kept = 0, withOutline = 0, replaced = 0;
        for (Rel rel : rels) {
            List<long[]> parts = new ArrayList<>();
            for (long w : rel.outer()) if (wayNodes.containsKey(w)) parts.add(wayNodes.get(w));
            List<Polygon> polys = new ArrayList<>();
            for (long[] ring : join(parts)) {
                if (ring.length < 4 || ring[0] != ring[ring.length - 1]) continue;
                Coordinate[] cs = coordinates(ring, coords);
                if (cs == null) continue;
                Polygon p = GF.createPolygon(cs);
                if (p.isValid()) polys.add(p);
            }
            if (polys.isEmpty()) continue;
            polys.sort((a, b) -> Double.compare(b.getArea(), a.getArea()));
            Polygon main = polys.get(0);
            Point c = main.getCentroid();
            if (!main.contains(c)) c = main.getInteriorPoint();
            if (!sg.contains(c)) continue;
            Geometry all = GF.createMultiPolygon(polys.toArray(new Polygon[0]));
            double lon = c.getX(), lat = c.getY();
            kept++;
            for (Item it : rel.items()) {
                double[] ring = PARK_KINDS.contains(it.kind()) ? simplifiedRing(main) : null;
                String key = it.name().toLowerCase(Locale.ROOT).trim();
                String[] code = {it.postcode()};
                int before = places.size();
                places.removeIf(r -> {
                    if (!it.kind().equals(r[3]) || !key.equals(((String) r[2]).toLowerCase(Locale.ROOT).trim())) return false;
                    double rx = (double) r[0], ry = (double) r[1];
                    if (!all.contains(GF.createPoint(new Coordinate(rx, ry))) && metres(rx, ry, lon, lat) > 300) return false;
                    if (code[0] == null) code[0] = (String) at(r, 5);
                    return true;
                });
                replaced += before - places.size();
                places.add(new Object[]{lon, lat, it.name(), it.kind(), ring, code[0]});
                if (ring != null) withOutline++;
            }
        }
        return new int[]{kept, withOutline, replaced};
    }

    static Coordinate[] coordinates(long[] ids, LongObjectHashMap<double[]> coords) {
        Coordinate[] cs = new Coordinate[ids.length];
        for (int i = 0; i < ids.length; i++) {
            double[] p = coords.get(ids[i]);
            if (p == null) return null;
            cs[i] = new Coordinate(p[0], p[1]);
        }
        return cs;
    }

    // Joins way node lists that share end nodes into longer lists (rings when they close).
    // Parts with fewer than 2 nodes are skipped (a broken way in the OSM file must not stop the build).
    static List<long[]> join(List<long[]> parts) {
        List<long[]> open = new ArrayList<>(), out = new ArrayList<>();
        for (long[] p : parts) if (p != null && p.length >= 2) open.add(p);
        while (!open.isEmpty()) {
            LongArrayList cur = new LongArrayList();
            cur.add(open.remove(0));
            boolean grown = true;
            while (grown && cur.get(0) != cur.get(cur.size() - 1)) {
                grown = false;
                long first = cur.get(0), last = cur.get(cur.size() - 1);
                for (Iterator<long[]> it = open.iterator(); it.hasNext(); ) {
                    long[] p = it.next();
                    long[] add;
                    boolean atEnd;
                    if (p[0] == last) { add = Arrays.copyOfRange(p, 1, p.length); atEnd = true; }
                    else if (p[p.length - 1] == last) { add = reverse(Arrays.copyOfRange(p, 0, p.length - 1)); atEnd = true; }
                    else if (p[p.length - 1] == first) { add = Arrays.copyOfRange(p, 0, p.length - 1); atEnd = false; }
                    else if (p[0] == first) { add = reverse(Arrays.copyOfRange(p, 1, p.length)); atEnd = false; }
                    else continue;
                    if (atEnd) cur.add(add);
                    else { LongArrayList n = new LongArrayList(); n.add(add); n.addAll(cur); cur = n; }
                    it.remove();
                    grown = true;
                    break;
                }
            }
            out.add(cur.toArray());
        }
        return out;
    }

    static long[] reverse(long[] a) {
        long[] r = new long[a.length];
        for (int i = 0; i < a.length; i++) r[i] = a[a.length - 1 - i];
        return r;
    }

    static double[] simplifiedRing(Polygon p) {
        Geometry g = DouglasPeuckerSimplifier.simplify(p.getExteriorRing().getFactory().createPolygon(p.getExteriorRing().getCoordinates()), 0.00014);
        Coordinate[] out = g.getCoordinates();
        if (out.length < 4) return null;
        double[] flat = new double[2 * (out.length - 1)];
        for (int i = 0; i < out.length - 1; i++) { flat[2 * i] = out[i].x; flat[2 * i + 1] = out[i].y; }
        return flat;
    }

    // --- Trails (C1, data part) ---
    static final double TRAIL_GAP_M = 1000, TRAIL_MIN_M = 200, TRAIL_ROUTE_NEAR_M = 200;

    // Returns rows {lon, lat, name, length m (int), List<double[]> lines in walking order}.
    static List<Object[]> buildTrails(List<Route> routes, LongObjectHashMap<String> trailWays, LongObjectHashMap<long[]> wayNodes,
                                      LongObjectHashMap<double[]> coords, Geometry sg) {
        List<Object[]> out = new ArrayList<>();
        int fromRoutes = 0, fromWays = 0, near = 0, shortOnes = 0;
        for (Route r : routes) {
            List<long[]> parts = new ArrayList<>();
            for (long w : r.ways()) if (wayNodes.containsKey(w)) parts.add(wayNodes.get(w));
            Object[] t = trail(r.name(), lines(join(parts), coords), sg);
            if (t == null) continue;
            if ((int) t[3] < TRAIL_MIN_M) { shortOnes++; continue; }
            out.add(t);
            fromRoutes++;
        }
        int routeCount = out.size();
        Map<String, List<long[]>> byName = new TreeMap<>();
        for (var c : trailWays) byName.computeIfAbsent(c.value, k -> new ArrayList<>()).add(wayNodes.get(c.key));
        for (var en : byName.entrySet()) {
            List<List<Coordinate>> chains = lines(join(en.getValue()), coords);
            // Group the pieces: pieces less than TRAIL_GAP_M apart are one trail.
            int n = chains.size();
            int[] group = new int[n];
            for (int i = 0; i < n; i++) group[i] = i;
            for (int i = 0; i < n; i++)
                for (int j = i + 1; j < n; j++)
                    if (gapM(chains.get(i), chains.get(j)) < TRAIL_GAP_M) {
                        int gi = root(group, i), gj = root(group, j);
                        if (gi != gj) group[gj] = gi;
                    }
            Map<Integer, List<List<Coordinate>>> groups = new TreeMap<>();
            for (int i = 0; i < n; i++) groups.computeIfAbsent(root(group, i), k -> new ArrayList<>()).add(chains.get(i));
            for (List<List<Coordinate>> g : groups.values()) {
                Object[] t = trail(en.getKey(), g, sg);
                if (t == null) continue;
                if ((int) t[3] < TRAIL_MIN_M) { shortOnes++; continue; }
                boolean dup = false;
                for (int k = 0; k < routeCount && !dup; k++) {
                    Object[] rt = out.get(k);
                    if (!normName((String) rt[2]).equals(normName(en.getKey()))) continue;
                    dup = minGapM((List<double[]>) rt[4], (List<double[]>) t[4]) < TRAIL_ROUTE_NEAR_M;
                }
                if (dup) { near++; continue; }
                out.add(t);
                fromWays++;
            }
        }
        System.out.println("trails from route relations: " + fromRoutes + "; from named ways: " + fromWays
                + "; way trails left out (a route trail with that name is near): " + near + "; under " + (int) TRAIL_MIN_M + " m, left out: " + shortOnes);
        return out;
    }

    static int root(int[] g, int i) {
        while (g[i] != i) i = g[i] = g[g[i]];
        return i;
    }

    static String normName(String n) {
        return n.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9]+", " ").trim();
    }

    // Node id lists -> coordinate lists (missing nodes are skipped; lists under 2 points are dropped).
    static List<List<Coordinate>> lines(List<long[]> chains, LongObjectHashMap<double[]> coords) {
        List<List<Coordinate>> out = new ArrayList<>();
        for (long[] ch : chains) {
            List<Coordinate> cs = new ArrayList<>();
            for (long id : ch) {
                double[] p = coords.get(id);
                if (p != null) cs.add(new Coordinate(p[0], p[1]));
            }
            if (cs.size() >= 2) out.add(cs);
        }
        return out;
    }

    static double gapM(List<Coordinate> a, List<Coordinate> b) {
        double best = Double.MAX_VALUE;
        for (Coordinate p : a) for (Coordinate q : b) best = Math.min(best, metres(p.x, p.y, q.x, q.y));
        return best;
    }

    static double minGapM(List<double[]> a, List<double[]> b) {
        double best = Double.MAX_VALUE;
        for (double[] la : a) for (double[] lb : b)
            for (int i = 0; i < la.length; i += 2) for (int j = 0; j < lb.length; j += 2)
                best = Math.min(best, metres(la[i], la[i + 1], lb[j], lb[j + 1]));
        return best;
    }

    static double lengthM(List<Coordinate> cs) {
        double m = 0;
        for (int i = 1; i < cs.size(); i++) m += metres(cs.get(i - 1).x, cs.get(i - 1).y, cs.get(i).x, cs.get(i).y);
        return m;
    }

    // One trail from its pieces: walking order from one end to the other, simplified (about 9 m).
    // Null when the trail's middle point is outside Singapore.
    static Object[] trail(String name, List<List<Coordinate>> pieces, Geometry sg) {
        if (pieces.isEmpty()) return null;
        // The two ends: the two piece ends farthest apart.
        Coordinate a = null;
        double far = -1;
        List<Coordinate> pts = new ArrayList<>();
        for (List<Coordinate> p : pieces) { pts.add(p.get(0)); pts.add(p.get(p.size() - 1)); }
        for (int i = 0; i < pts.size(); i++)
            for (int j = i + 1; j < pts.size(); j++) {
                double d = metres(pts.get(i).x, pts.get(i).y, pts.get(j).x, pts.get(j).y);
                if (d > far) { far = d; a = pts.get(i); }
            }
        // Walking order: start at the piece end a, then always the nearest piece end not yet used.
        List<List<Coordinate>> left = new ArrayList<>(pieces), order = new ArrayList<>();
        Coordinate at = a;
        while (!left.isEmpty()) {
            int bi = 0;
            boolean flip = false;
            double bd = Double.MAX_VALUE;
            for (int i = 0; i < left.size(); i++) {
                List<Coordinate> p = left.get(i);
                double d0 = metres(at.x, at.y, p.get(0).x, p.get(0).y), d1 = metres(at.x, at.y, p.get(p.size() - 1).x, p.get(p.size() - 1).y);
                if (d0 < bd) { bd = d0; bi = i; flip = false; }
                if (d1 < bd) { bd = d1; bi = i; flip = true; }
            }
            List<Coordinate> p = new ArrayList<>(left.remove(bi));
            if (flip) Collections.reverse(p);
            order.add(p);
            at = p.get(p.size() - 1);
        }
        double total = 0;
        for (List<Coordinate> p : order) total += lengthM(p);
        // The point at half the length.
        Coordinate mid = order.get(0).get(0);
        double half = total / 2, run = 0;
        outer:
        for (List<Coordinate> p : order)
            for (int i = 1; i < p.size(); i++) {
                double d = metres(p.get(i - 1).x, p.get(i - 1).y, p.get(i).x, p.get(i).y);
                if (run + d >= half) { mid = p.get(i); break outer; }
                run += d;
            }
        if (!sg.contains(GF.createPoint(mid))) return null;
        List<double[]> lines = new ArrayList<>();
        for (List<Coordinate> p : order) {
            Coordinate[] s = DouglasPeuckerSimplifier.simplify(GF.createLineString(p.toArray(new Coordinate[0])), 0.00008).getCoordinates();
            if (s.length < 2) continue;
            double[] flat = new double[2 * s.length];
            for (int i = 0; i < s.length; i++) { flat[2 * i] = s[i].x; flat[2 * i + 1] = s[i].y; }
            lines.add(flat);
        }
        if (lines.isEmpty()) return null;
        return new Object[]{mid.x, mid.y, name, (int) Math.round(total), lines};
    }

    static double round(double v) {
        return Math.round(v * 1e6) / 1e6;
    }
}
