package com.graphhopper.routing.ev;

// SG Citywalker add-on: true when the path has a roof. Set by OSMCoveredParser (OSM tags or LTA linkway polygons).
public class Covered {
    public static final String KEY = "covered";

    public static BooleanEncodedValue create() {
        return new SimpleBooleanEncodedValue(KEY, false);
    }
}
