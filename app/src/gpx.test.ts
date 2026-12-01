import { test } from "node:test";
import assert from "node:assert/strict";
import { buildGpx, gpxFileName, xmlText } from "./gpx.ts";
import type { Plan, PlanStop } from "./plan.ts";

const t = (arriveMin: number, departMin: number) => ({ arriveMin, departMin, waitMin: 0, lateMin: 0 });
const stop = (kind: PlanStop["kind"], name: string, at: [number, number], a: number, d: number): PlanStop =>
  ({ kind, name, at, slot: "any", time: t(a, d) });

const plan: Plan = {
  stops: [
    stop("start", "Tanah Merah MRT Exit A", [103.946, 1.327], 540, 540),
    stop("place", "Coney Island & <Park>", [103.921, 1.409], 600, 620),
    stop("rest", "Blk 1 Sample Street void deck", [103.85, 1.33], 700, 710),
    stop("end", "Punggol MRT Exit B", [103.902, 1.405], 760, 760),
  ],
  legs: [
    { distanceM: 1, timeMin: 1, line: [[103.946, 1.327], [103.947, 1.328], [103.947, 1.328], [103.921, 1.409]], via: [], url: "", near: [] },
    { distanceM: 1, timeMin: 1, line: [[103.921, 1.409], [103.85, 1.33]], via: [], url: "", near: [] },
    { distanceM: 1, timeMin: 1, line: [[103.85, 1.33], [103.902, 1.405]], via: [], url: "", near: [] },
  ],
  totalM: 3, walkMin: 3, lateMin: 0, orderIds: [], notes: [],
};

test("GPX has every stop as a waypoint and one track for the whole walk, no route part", () => {
  const g = buildGpx(plan, "Day plan", new Date("2026-12-06T01:00:00Z"));
  assert.match(g, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<gpx version="1.1"/);
  assert.equal((g.match(/<wpt /g) ?? []).length, 4);
  assert.equal((g.match(/<trk>/g) ?? []).length, 1);
  assert.equal((g.match(/<trkseg>/g) ?? []).length, 1);
  assert.equal((g.match(/<rte/g) ?? []).length, 0);
  assert.ok(g.includes('<wpt lat="1.327000" lon="103.946000"><name>S Start: Tanah Merah MRT Exit A</name><desc>Leave 09:00</desc>'));
  assert.ok(g.includes("<name>R Rest: Blk 1 Sample Street void deck</name><desc>Arrive 11:40, leave 11:50</desc>"));
  assert.ok(g.includes("<name>E End: Punggol MRT Exit B</name><desc>Arrive 12:40</desc>"));
  assert.ok(g.includes("<trk><name>S Tanah Merah MRT Exit A to E Punggol MRT Exit B</name>"));
  assert.ok(g.trimEnd().endsWith("</gpx>"));
});

test("track points follow all legs in order, lat before lon, repeats and leg joins dropped", () => {
  const g = buildGpx(plan, "Day plan", new Date());
  const pts = [...g.matchAll(/<trkpt lat="([\d.]+)" lon="([\d.]+)"\/>/g)].map((m) => [Number(m[2]), Number(m[1])]);
  assert.deepEqual(pts, [[103.946, 1.327], [103.947, 1.328], [103.921, 1.409], [103.85, 1.33], [103.902, 1.405]]);
});

test("a plan with no legs has no track", () => {
  const g = buildGpx({ ...plan, legs: [] }, "Day plan", new Date());
  assert.equal((g.match(/<trk>/g) ?? []).length, 0);
});

test("place names cannot break the XML", () => {
  assert.equal(xmlText(`a&b<c>"d"'e'\u0001`), "a&amp;b&lt;c&gt;&quot;d&quot;&apos;e&apos;");
  const g = buildGpx(plan, `x</name><evil/>`, new Date());
  assert.ok(!g.includes("<evil/>"));
  assert.equal(xmlText("a￾b￿c\ud800d\udc00e😀"), "abcde😀"); // invalid XML characters dropped, pairs kept
});

test("file name is the local date plus the first place, with unsafe characters removed", () => {
  const when = new Date(2026, 11, 6, 9, 30);
  assert.equal(gpxFileName(plan, when), "2026-12-06 Coney Island Park.gpx");
  const noPlace: Plan = { ...plan, stops: [plan.stops[0], plan.stops[3]] };
  assert.equal(gpxFileName(noPlace, when), "2026-12-06 Tanah Merah MRT Exit A.gpx");
});
