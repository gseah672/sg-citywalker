package com.graphhopper.routing.util.parsers;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.graphhopper.reader.ReaderWay;
import com.graphhopper.routing.ev.BooleanEncodedValue;
import com.graphhopper.routing.ev.EdgeIntAccess;
import com.graphhopper.storage.IntsRef;
import com.graphhopper.util.PointList;
import org.locationtech.jts.geom.*;
import org.locationtech.jts.geom.prep.PreparedGeometry;
import org.locationtech.jts.geom.prep.PreparedGeometryFactory;
import org.locationtech.jts.index.strtree.STRtree;

import java.io.File;
import java.util.List;

// SG Citywalker add-on.
// An edge is covered when:
//  (1) OSM says so: covered=* other than "no", tunnel=building_passage, or indoor=yes; or
//  (2) at least half of the edge lies under an LTA covered linkway polygon (2 m tolerance).
// The LTA file (GeoJSON, WGS84 polygons) is given with -Dsg.covered.lta=<path>. Without it, only (1) is used.
public class OSMCoveredParser implements TagParser {
    private static final double TOLERANCE_DEG = 2.0 / 111320.0; // about 2 m
    private static final double STEP_M = 2.0;
    private static final GeometryFactory GF = new GeometryFactory();
    private static STRtree ltaIndex;
    private static boolean ltaLoaded;

    private final BooleanEncodedValue coveredEnc;

    public OSMCoveredParser(BooleanEncodedValue coveredEnc) {
        this.coveredEnc = coveredEnc;
        loadLta();
    }

    private static synchronized void loadLta() {
        if (ltaLoaded) return;
        ltaLoaded = true;
        String path = System.getProperty("sg.covered.lta");
        if (path == null || path.isEmpty()) return;
        try {
            JsonNode root = new ObjectMapper().readTree(new File(path));
            STRtree tree = new STRtree();
            int n = 0;
            for (JsonNode f : root.get("features")) {
                JsonNode rings = f.get("geometry").get("coordinates");
                LinearRing shell = ring(rings.get(0));
                LinearRing[] holes = new LinearRing[rings.size() - 1];
                for (int i = 1; i < rings.size(); i++) holes[i - 1] = ring(rings.get(i));
                Geometry g = GF.createPolygon(shell, holes).buffer(TOLERANCE_DEG);
                tree.insert(g.getEnvelopeInternal(), PreparedGeometryFactory.prepare(g));
                n++;
            }
            tree.build();
            ltaIndex = tree;
            System.err.println("SG covered add-on: loaded " + n + " LTA linkway polygons from " + path);
        } catch (Exception e) {
            throw new IllegalStateException("SG covered add-on: cannot read LTA file " + path, e);
        }
    }

    private static LinearRing ring(JsonNode coords) {
        Coordinate[] c = new Coordinate[coords.size()];
        for (int i = 0; i < coords.size(); i++)
            c[i] = new Coordinate(coords.get(i).get(0).asDouble(), coords.get(i).get(1).asDouble());
        return GF.createLinearRing(c);
    }

    private static boolean underLta(Coordinate c) {
        Point p = GF.createPoint(c);
        @SuppressWarnings("unchecked")
        List<PreparedGeometry> hits = ltaIndex.query(new Envelope(c));
        for (PreparedGeometry g : hits)
            if (g.contains(p)) return true;
        return false;
    }

    // Share of the edge length that lies under an LTA polygon (samples every 2 m).
    static double ltaShare(PointList pl) {
        if (ltaIndex == null || pl == null || pl.size() < 2) return 0;
        double total = 0, under = 0;
        for (int i = 0; i < pl.size() - 1; i++) {
            double lat1 = pl.getLat(i), lon1 = pl.getLon(i), lat2 = pl.getLat(i + 1), lon2 = pl.getLon(i + 1);
            double dx = (lon2 - lon1) * 111320 * Math.cos(Math.toRadians(lat1)), dy = (lat2 - lat1) * 110574;
            double len = Math.hypot(dx, dy);
            int n = Math.max(1, (int) Math.ceil(len / STEP_M));
            for (int k = 0; k < n; k++) {
                double t = (k + 0.5) / n;
                if (underLta(new Coordinate(lon1 + (lon2 - lon1) * t, lat1 + (lat2 - lat1) * t))) under += len / n;
            }
            total += len;
        }
        return total > 0 ? under / total : 0;
    }

    @Override
    public void handleWayTags(int edgeId, EdgeIntAccess edgeIntAccess, ReaderWay way, IntsRef relationFlags) {
        String covered = way.getTag("covered");
        boolean isCovered = (covered != null && !covered.equals("no"))
                || way.hasTag("tunnel", "building_passage")
                || way.hasTag("indoor", "yes");
        if (!isCovered && ltaIndex != null && !"no".equals(covered)) {
            Object pl = way.getTag("point_list", null);
            if (pl instanceof PointList && ltaShare((PointList) pl) >= 0.5) isCovered = true;
        }
        if (isCovered)
            coveredEnc.setBool(false, edgeId, edgeIntAccess, true);
    }
}
