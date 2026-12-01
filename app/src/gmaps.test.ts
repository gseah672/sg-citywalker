import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_VIA, legUrl, viaPoints } from "./gmaps.ts";
import type { LonLat } from "./geo.ts";

test("link has origin, destination, walking mode and via points in lat,lon order", () => {
  const url = legUrl([103.822, 1.2653], [103.7916, 1.2836], [[103.81, 1.27], [103.8, 1.28]]);
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, "https://www.google.com/maps/dir/");
  assert.equal(u.searchParams.get("api"), "1");
  assert.equal(u.searchParams.get("origin"), "1.265300,103.822000");
  assert.equal(u.searchParams.get("destination"), "1.283600,103.791600");
  assert.equal(u.searchParams.get("travelmode"), "walking");
  assert.equal(u.searchParams.get("waypoints"), "1.270000,103.810000|1.280000,103.800000");
  // Pipes and commas are URL-encoded in the raw link.
  assert.ok(url.includes("%7C") && url.includes("%2C"));
});

test("no waypoints parameter when there are no via points", () => {
  const u = new URL(legUrl([103.8, 1.3], [103.81, 1.31], []));
  assert.equal(u.searchParams.has("waypoints"), false);
});

test("straight route needs no via points", () => {
  const line: LonLat[] = Array.from({ length: 20 }, (_, i) => [103.8 + i * 0.001, 1.3]);
  assert.deepEqual(viaPoints(line), []);
});

test("an L-shaped route gets its corner as the via point", () => {
  const line: LonLat[] = [];
  for (let i = 0; i <= 10; i++) line.push([103.8 + i * 0.001, 1.3]);
  for (let i = 1; i <= 10; i++) line.push([103.81, 1.3 + i * 0.001]);
  const v = viaPoints(line);
  assert.ok(v.length >= 1);
  assert.deepEqual(v[0], [103.81, 1.3]);
});

test("at most 3 via points, in route order", () => {
  // Zig-zag with many corners, each about 1 km apart.
  const line: LonLat[] = [];
  for (let i = 0; i <= 12; i++) line.push([103.8 + i * 0.01, 1.3 + (i % 2) * 0.01]);
  const v = viaPoints(line);
  assert.equal(v.length, MAX_VIA);
  const idx = v.map((p) => line.findIndex((q) => q[0] === p[0] && q[1] === p[1]));
  assert.deepEqual(idx, [...idx].sort((a, b) => a - b));
});
