"""Convert the LTA Covered Linkway shapefile (SVY21) to WGS84 GeoJSON for the covered add-on.

Usage: python3 -I lta_to_geojson.py <folder with CoveredLinkWay.shp> <output.geojson>
Uses only the Python standard library. SVY21 values are from the shapefile's .prj:
transverse Mercator on the WGS84 ellipsoid, lat0 1.3666667, lon0 103.8333333, k0 1,
false easting 28001.642, false northing 38744.572.
"""
import json, math, struct, sys

A = 6378137.0
F = 1 / 298.257223563
E2 = 2 * F - F * F
K0 = 1.0
LAT0 = math.radians(1.366666666666667)
LON0 = math.radians(103.8333333333333)
FE, FN = 28001.642, 38744.572


def read_shp(path):
    """Return a list of polygons; each polygon is a list of rings of (x, y)."""
    b = open(path, "rb").read()
    pos, polys = 100, []
    while pos < len(b):
        _, clen = struct.unpack(">ii", b[pos:pos + 8])
        rec = b[pos + 8:pos + 8 + clen * 2]
        pos += 8 + clen * 2
        shape_type = struct.unpack("<i", rec[:4])[0]
        if shape_type == 0:
            continue
        assert shape_type in (5, 15, 25), shape_type
        nparts, npts = struct.unpack("<ii", rec[36:44])
        parts = list(struct.unpack(f"<{nparts}i", rec[44:44 + 4 * nparts]))
        o = 44 + 4 * nparts
        pts = [struct.unpack("<2d", rec[o + 16 * i:o + 16 * i + 16]) for i in range(npts)]
        polys.append([pts[s:e] for s, e in zip(parts, parts[1:] + [npts])])
    return polys


def _m(p):
    e4, e6 = E2 * E2, E2 * E2 * E2
    return A * ((1 - E2 / 4 - 3 * e4 / 64 - 5 * e6 / 256) * p
                - (3 * E2 / 8 + 3 * e4 / 32 + 45 * e6 / 1024) * math.sin(2 * p)
                + (15 * e4 / 256 + 45 * e6 / 1024) * math.sin(4 * p)
                - (35 * e6 / 3072) * math.sin(6 * p))


M0 = _m(LAT0)


def to_svy(lon, lat):
    """WGS84 lon/lat to SVY21 x/y (metres)."""
    p, l = math.radians(lat), math.radians(lon)
    ep2 = E2 / (1 - E2)
    n = A / math.sqrt(1 - E2 * math.sin(p) ** 2)
    t = math.tan(p) ** 2
    c = ep2 * math.cos(p) ** 2
    a = (l - LON0) * math.cos(p)
    x = K0 * n * (a + (1 - t + c) * a ** 3 / 6 + (5 - 18 * t + t * t + 72 * c - 58 * ep2) * a ** 5 / 120)
    y = K0 * (_m(p) - M0 + n * math.tan(p) * (a * a / 2 + (5 - t + 9 * c + 4 * c * c) * a ** 4 / 24
                                             + (61 - 58 * t + t * t + 600 * c - 330 * ep2) * a ** 6 / 720))
    return x + FE, y + FN


def to_wgs(x, y):
    """SVY21 x/y to WGS84 lon/lat, by Newton steps on to_svy."""
    lon, lat = 103.83 + (x - FE) / 111320, 1.3667 + (y - FN) / 110574
    for _ in range(6):
        X, Y = to_svy(lon, lat)
        lon += (x - X) / (111320 * math.cos(math.radians(lat)))
        lat += (y - Y) / 110574
    return lon, lat


def main(src_dir, out_path):
    polys = read_shp(src_dir.rstrip("/") + "/CoveredLinkWay.shp")
    feats = []
    for i, rings in enumerate(polys):
        coords = [[[round(v, 7) for v in to_wgs(x, y)] for x, y in r] for r in rings]
        feats.append({"type": "Feature", "id": f"lta_{i}", "properties": {},
                      "geometry": {"type": "Polygon", "coordinates": coords}})
    with open(out_path, "w") as f:
        json.dump({"type": "FeatureCollection", "features": feats}, f)
    x, y = polys[0][0][0]
    X, Y = to_svy(*to_wgs(x, y))
    print(len(feats), "polygons written; round-trip error m:", round(math.hypot(X - x, Y - y), 4))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
