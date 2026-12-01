import { test } from "node:test";
import assert from "node:assert/strict";
import { type LonLat, distanceM, lineLengthM } from "./geo.ts";
import type { Landmarks, PlaceRow } from "./landmarks.ts";
import { DEFAULT_SETTINGS, buildPlan, stretchKey, type PlanRequest, type Via } from "./plan.ts";
import { INSET_M, MIN_THROUGH_M, checkVias, entryExit, findParkDetour, fromKey, inRing, longWaitStop, refitVias } from "./park.ts";
import { buildGpx, checkLines, viaVerb } from "./gpx.ts";
import type { Matrix, Route } from "./router.ts";

// A fake router: straight line, 72 m per minute (as in plan.test.ts). Points in `cut` cannot be reached.
const lon = (km: number) => 103.8 + km * 0.009;
const lat = (km: number) => 1.3 + km * 0.009;
let cut: LonLat[] = [];
async function fakeRoute(points: LonLat[]): Promise<Route> {
  const [a, b] = points;
  if (cut.some((c) => distanceM(c, a) < 1 || distanceM(c, b) < 1)) throw new Error("Router: Cannot find point 0");
  const ln: LonLat[] = Array.from({ length: 51 }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / 50, a[1] + ((b[1] - a[1]) * i) / 50]);
  const d = lineLengthM(ln);
  return { distanceM: d, timeMin: d / 72, line: ln };
}
async function fakeMatrix(points: LonLat[]): Promise<Matrix> {
  const meters = points.map((a) => points.map((b) => distanceM(a, b)));
  return { meters, minutes: meters.map((row) => row.map((m) => m / 72)) };
}

const park = (name: string, offKm: number, kind = "park"): PlaceRow => [lon(1.5), lat(offKm), name, kind];
// A shelter at the middle of the 3.3 km walk (a rest point when rests are every 2 km).
const LM = (places: PlaceRow[]): Landmarks => ({
  source: "test",
  layers: {
    mrt: [[lon(-0.3), 1.3, "West MRT"], [lon(3.3), 1.3, "East MRT"]], exit: [], bus: [],
    toilet: [], water: [], food: [], shelter: [[lon(1.35), 1.3, "Shelter"]], supermarket: [], voiddeck: [], pavilion: [],
  },
  places,
});
// West MRT -> lunch place 3.3 km east: arrive about 09:46, lunch opens 11:30 (wait about 104 min).
const req = (extra: Partial<PlanRequest> = {}, restEveryKm = 0): PlanRequest => ({
  places: [{ id: "L", name: "Lunch place", at: [lon(3), 1.3], slot: "lunch", stayMin: 45 }],
  manualOrder: true, start: { mode: "custom", spot: { name: "West MRT", at: [lon(-0.3), 1.3], kind: "mrt" } }, end: { mode: "suggest" },
  settings: { ...DEFAULT_SETTINGS, startTime: "09:00", restEveryKm }, noRestStretches: [], ...extra,
});
// Extra walk through a park d km off the middle of the 3.3 km line: 2 * sqrt(1.65^2 + d^2) - 3.3 km.
const PARKS = [park("Near", 1), park("Mid", 3), park("Far", 4), park("Too far", 5), park("Peak", 4.2, "peak"), park("Garden", 2, "garden")];

test("park detour: the park that fills the most of (wait - 10 min), never more", async () => {
  cut = [];
  const lm = LM(PARKS);
  const p0 = await buildPlan(req(), lm, fakeRoute, fakeMatrix);
  const i = longWaitStop(p0);
  assert.equal(p0.stops[i].name, "Lunch place");
  const wait = p0.stops[i].time.waitMin;
  assert.ok(wait > 100 && wait < 110);
  const r = await findParkDetour(p0, req(), lm, fakeRoute, "v1");
  // "Too far" (about 100 min) is over the budget; the peak (about 77 min) is not a park.
  assert.equal(r?.via.name, "Far");
  assert.deepEqual(r!.via, { id: "v1", name: "Far", at: [lon(1.5), lat(4)], beforeId: "L", afterKey: fromKey(p0, i) });
  assert.equal(r!.via.afterKey, "start:West MRT@103.79730,1.30000");
  assert.ok(r!.addMin <= wait - 10 && r!.addMin > 70);
  assert.deepEqual(r!.noRest, []);

  // The plan with the via stop: walked through, no stay; the wait drops by the detour.
  const p1 = await buildPlan(req({ vias: [r!.via] }), lm, fakeRoute, fakeMatrix);
  assert.deepEqual(p1.stops.map((s) => s.kind), ["start", "via", "place", "end"]);
  const v = p1.stops[1];
  assert.equal(v.viaId, "v1");
  assert.equal(v.time.arriveMin, v.time.departMin);
  assert.ok(Math.abs(p1.stops[2].time.waitMin - (wait - r!.addMin)) < 0.01);
  assert.equal(p1.stops[2].time.departMin, p0.stops[i].time.departMin); // lunch as before
  const g = buildGpx(p1, "Day", new Date());
  assert.match(g, /<name>V Via: Far<\/name><desc>Pass \d\d:\d\d \(park detour, no stop\)/);
  assert.match(g, /<type>via<\/type>/);

  // About 30 min of wait left: the button shows again while it is over 30 min.
  assert.equal(longWaitStop(p1), p1.stops[2].time.waitMin > 30 ? 2 : -1);
  const r2 = await findParkDetour(p1, req({ vias: [r!.via] }), lm, fakeRoute, "v2");
  if (r2) assert.ok(r2.addMin <= p1.stops[2].time.waitMin - 10);
});

test("park detour: a park the router cannot reach is skipped; none when nothing fits", async () => {
  const lm = LM(PARKS);
  const p0 = await buildPlan(req(), lm, fakeRoute, fakeMatrix);
  cut = [[lon(1.5), lat(4)]];
  try {
    const r = await findParkDetour(p0, req(), lm, fakeRoute, "v1");
    assert.equal(r?.via.name, "Mid"); // the next best (about 49 min)
  } finally {
    cut = [];
  }
  assert.equal(await findParkDetour(p0, req(), LM([park("Too far", 5), park("Peak", 2, "peak")]), fakeRoute, "v1"), null);
  // A park within 150 m of a stop is no detour.
  assert.equal(await findParkDetour(p0, req(), LM([[lon(3.001), 1.3, "Beside lunch", "park"]]), fakeRoute, "v1"), null);
});

test("park detour: rest stays count in the budget; removed rest points stay removed", async () => {
  const lm = LM(PARKS);
  // Rest every 2 km: the 3.3 km walk gets 1 rest point (10 min), so the wait is about 94 min.
  // Through "Far": 2 stretches of 4.3 km, 2 rests each: 74 + 40 - 10 = 104 min, too much.
  // Through "Mid": 2 stretches of 3.4 km, 1 rest each: 49 + 20 - 10 = 59 min.
  const p0 = await buildPlan(req({}, 2), lm, fakeRoute, fakeMatrix);
  assert.deepEqual(p0.stops.map((s) => s.kind), ["start", "rest", "place", "end"]);
  const r = await findParkDetour(p0, req({}, 2), lm, fakeRoute, "v1");
  assert.equal(r?.via.name, "Mid");
  assert.ok(Math.abs(r!.addMin - 59) < 3);
  // The user removed the rest points of the walk: the detour counts none, and its two new
  // stretches are added to the removed list.
  const start = p0.stops[0], lunch = p0.stops[longWaitStop(p0)];
  const key = stretchKey(start, lunch);
  const q = req({ noRestStretches: [key] }, 2);
  const pq = await buildPlan(q, lm, fakeRoute, fakeMatrix);
  const rq = await findParkDetour(pq, q, lm, fakeRoute, "v1");
  assert.equal(rq?.via.name, "Far");
  const via = { name: "Far", at: rq!.via.at };
  assert.deepEqual(rq!.noRest, [stretchKey(start, via), stretchKey(via, lunch)]);
  const p1 = await buildPlan({ ...q, vias: [rq!.via], noRestStretches: [key, ...rq!.noRest] }, lm, fakeRoute, fakeMatrix);
  assert.deepEqual(p1.stops.map((s) => s.kind), ["start", "via", "place", "end"]);
});

test("via stops: in list order before their place; a via of a removed place is left out", async () => {
  const lm = LM([]);
  const vias: Via[] = [
    { id: "a", name: "Park A", at: [lon(1), lat(1)], beforeId: "L" },
    { id: "b", name: "Park B", at: [lon(2), lat(1)], beforeId: "L" },
    { id: "c", name: "Park C", at: [lon(2), lat(2)], beforeId: "gone" },
  ];
  const p = await buildPlan(req({ vias }), lm, fakeRoute, fakeMatrix);
  assert.deepEqual(p.stops.map((s) => s.name), ["West MRT", "Park A", "Park B", "Lunch place", "East MRT"]);
  assert.equal(p.legs.length, 4);
});

// Edge cases.
test("park detour: a wait no park fits does not block a later wait", async () => {
  // Lunch at 3 km east (wait about 104 min), dinner 3.3 km north of it (wait about 269 min).
  // The one park, 4 km east of the lunch-to-dinner line, is too far for the lunch walk.
  const q = req({
    places: [
      { id: "L", name: "Lunch place", at: [lon(3), 1.3], slot: "lunch", stayMin: 45 },
      { id: "D", name: "Dinner place", at: [lon(3), lat(3.3)], slot: "dinner", stayMin: 45 },
    ],
    end: { mode: "custom", spot: { name: "North MRT", at: [lon(3), lat(3.4)], kind: "mrt" } },
  });
  const lm = LM([[lon(7), lat(1.65), "East", "park"]]);
  const p0 = await buildPlan(q, lm, fakeRoute, fakeMatrix);
  assert.deepEqual(p0.stops.map((s) => s.name).slice(1, 3), ["Lunch place", "Dinner place"]);
  assert.ok(p0.stops[1].time.waitMin > 30 && p0.stops[2].time.waitMin > 30);
  const r = await findParkDetour(p0, q, lm, fakeRoute, "v1");
  assert.equal(r?.via.name, "East");
  assert.equal(r!.via.beforeId, "D");
});

test("via stops: a late place names its park detour; 'Pass by' on a via; a skip saves its own detour", async () => {
  const lm = LM([]);
  const far: Via = { id: "v1", name: "Far", at: [lon(1.5), lat(4)], beforeId: "L" };
  // Start 11:30: the lunch place is reached at about 12:16 direct, about 13:40 through the park.
  const late = await buildPlan(req({ vias: [far], settings: { ...DEFAULT_SETTINGS, startTime: "11:30", restEveryKm: 0 } }), lm, fakeRoute, fakeMatrix);
  assert.ok(late.notes.some((n) => /^Lunch place: reached .* A park detour comes before it: remove it \(✕\)/.test(n)));
  // A via before a fixed meal: "Pass by", not "Leave by".
  const two = req({
    vias: [{ ...far, beforeId: "O" }],
    places: [
      { id: "O", name: "Optional place", at: [lon(3), 1.3], slot: "any", stayMin: 20, optional: true },
      { id: "L", name: "Lunch place", at: [lon(6), 1.3], slot: "lunch", stayMin: 45 },
    ],
    end: { mode: "custom", spot: { name: "Far East MRT", at: [lon(6.2), 1.3], kind: "mrt" } },
  });
  const p = await buildPlan(two, lm, fakeRoute, fakeMatrix);
  assert.deepEqual(p.stops.map((s) => s.kind), ["start", "via", "place", "place", "end"]);
  const lines = checkLines(p.stops[1]);
  assert.ok(lines.some((x) => /^Pass by \d\d:\d\d/.test(x)), lines.join(" | "));
  assert.ok(!lines.some((x) => /^Leave by/.test(x)));
  // Skipping the optional place also skips its park detour: start -> lunch direct.
  const skip = p.stops[2].check!.skip!;
  const direct = distanceM(p.stops[0].at, p.stops[3].at);
  assert.ok(Math.abs(skip.saveM - (p.legs[0].distanceM + p.legs[1].distanceM + p.legs[2].distanceM - direct)) < 1);
});

// Walk through the park.
// A square park 1 km wide, its middle 3 km north of the middle of the 3.3 km walk.
const SQUARE = [lon(1), lat(2.5), lon(2), lat(2.5), lon(2), lat(3.5), lon(1), lat(3.5)];
const squarePark: PlaceRow = [lon(1.5), lat(3), "Square Park", "park", SQUARE];

test("walk through the park: enter on the side nearest the stop before, leave nearest the meal", () => {
  const mid: LonLat = [lon(1.5), lat(3)];
  const r = entryExit(mid, SQUARE, [lon(-0.3), 1.3], [lon(3), 1.3]);
  // Corners (1, 2.5) and (2, 2.5) km, each 30 m toward the middle.
  assert.ok(Math.abs(distanceM(r.at, [lon(1), lat(2.5)]) - INSET_M) < 0.5);
  assert.ok(Math.abs(distanceM(r.exitAt!, [lon(2), lat(2.5)]) - INSET_M) < 0.5);
  assert.ok(distanceM(r.at, mid) < distanceM([lon(1), lat(2.5)], mid));
  // Both stops nearest the same corner: the exit is the next nearest corner, not the same one.
  const same = entryExit(mid, SQUARE, [lon(0.9), lat(2.4)], [lon(0.95), lat(2.4)]);
  assert.ok(distanceM(same.at, same.exitAt!) > 500);
  // No outline: the one point.
  assert.deepEqual(entryExit(mid, undefined, [lon(0), 1.3], [lon(3), 1.3]), { at: mid });
});

test("walk through the park: two via stops (enter, leave) in the plan, timeline words and GPX", async () => {
  cut = [];
  const lm = LM([squarePark]);
  const p0 = await buildPlan(req(), lm, fakeRoute, fakeMatrix);
  const wait = p0.stops[longWaitStop(p0)].time.waitMin;
  const r = await findParkDetour(p0, req(), lm, fakeRoute, "v1");
  assert.equal(r?.via.name, "Square Park");
  assert.ok(r!.via.exitAt);
  // Straight-line fake router: the added time is the extra distance at 72 m per minute.
  const pts = [[lon(-0.3), 1.3] as LonLat, r!.via.at, r!.via.exitAt!, [lon(3), 1.3] as LonLat];
  let line = 0;
  for (let k = 1; k < pts.length; k++) line += distanceM(pts[k - 1], pts[k]);
  assert.ok(Math.abs(r!.addMin - (line - distanceM(pts[0], pts[3])) / 72) < 0.5);
  assert.ok(r!.addMin <= wait - 10);

  const p1 = await buildPlan(req({ vias: [r!.via] }), lm, fakeRoute, fakeMatrix);
  assert.deepEqual(p1.stops.map((s) => s.kind), ["start", "via", "via", "place", "end"]);
  assert.deepEqual(p1.stops.slice(1, 3).map((s) => s.viaPart), ["in", "out"]);
  assert.ok(Math.abs(p1.stops[3].time.waitMin - (wait - r!.addMin)) < 0.01);
  assert.equal(viaVerb(p1.stops[1]), "Enter park");
  assert.equal(viaVerb(p1.stops[2]), "Leave park");
  const g = buildGpx(p1, "Day", new Date());
  assert.match(g, /<name>V Enter: Square Park<\/name><desc>Enter park \d\d:\d\d \(park detour, no stop\)/);
  assert.match(g, /<name>V Leave: Square Park<\/name><desc>Leave park \d\d:\d\d \(park detour, no stop\)/);

  // Removed rest points: three new stretches, all kept free of rest points.
  const key = stretchKey(p0.stops[0], p0.stops[1]);
  const q = req({ noRestStretches: [key] }, 2);
  const pq = await buildPlan(q, lm, fakeRoute, fakeMatrix);
  const rq = await findParkDetour(pq, q, lm, fakeRoute, "v1");
  assert.equal(rq!.noRest.length, 3);
  const p2 = await buildPlan({ ...q, vias: [rq!.via], noRestStretches: [key, ...rq!.noRest] }, lm, fakeRoute, fakeMatrix);
  assert.deepEqual(p2.stops.map((s) => s.kind), ["start", "via", "via", "place", "end"]);
});

test("walk through the park: the longest walk inside a park wins; a small park is one point", async () => {
  cut = [];
  // A long park (2 km) just north of the walk, against "Far" (one point), which fills more of the wait.
  const long: PlaceRow = [lon(1.35), lat(0.5), "Long Park", "park", [lon(0.3), lat(0.3), lon(2.4), lat(0.3), lon(2.4), lat(0.7), lon(0.3), lat(0.7)]];
  const lm = LM([park("Far", 4), long]);
  const p0 = await buildPlan(req(), lm, fakeRoute, fakeMatrix);
  const r = await findParkDetour(p0, req(), lm, fakeRoute, "v1");
  assert.equal(r?.via.name, "Long Park");
  assert.ok(r!.insideM > 1900);
  assert.ok(r!.addMin < 30); // less than "Far" (about 74 min): the walk inside counts first
  // A park 100 m wide: entry and exit would be less than MIN_THROUGH_M apart, so one point.
  const mid: LonLat = [lon(1.5), lat(3)];
  const small = [lon(1.45), lat(2.95), lon(1.55), lat(2.95), lon(1.55), lat(3.05), lon(1.45), lat(3.05)];
  assert.ok(distanceM([small[0], small[1]], [small[2], small[3]]) - 2 * INSET_M < MIN_THROUGH_M);
  assert.deepEqual(entryExit(mid, small, [lon(-0.3), 1.3], [lon(3), 1.3]), { at: mid });
});

test("walk through the park: a park already on the walk is not picked again", async () => {
  cut = [];
  const long: PlaceRow = [lon(1.35), lat(0.5), "Long Park", "park", [lon(0.3), lat(0.3), lon(2.4), lat(0.3), lon(2.4), lat(0.7), lon(0.3), lat(0.7)]];
  const lm = LM([long, park("Mid", 3)]);
  const p0 = await buildPlan(req(), lm, fakeRoute, fakeMatrix);
  const r = await findParkDetour(p0, req(), lm, fakeRoute, "v1");
  assert.equal(r?.via.name, "Long Park");
  const q = req({ vias: [r!.via] });
  const p1 = await buildPlan(q, lm, fakeRoute, fakeMatrix);
  const r2 = await findParkDetour(p1, q, lm, fakeRoute, "v2");
  assert.equal(r2?.via.name, "Mid");
  assert.ok(inRing([lon(1), lat(0.5)], long[4]!) && !inRing([lon(1), lat(1)], long[4]!));
  // Another area of the same park (same name, elsewhere in the map data) is not picked either.
  const lm2 = LM([long, [lon(1.35), lat(-0.5), "Long Park", "park", [lon(0.3), lat(-0.3), lon(2.4), lat(-0.3), lon(2.4), lat(-0.7), lon(0.3), lat(-0.7)]], park("Mid", 3)]);
  const r3 = await findParkDetour(await buildPlan(q, lm2, fakeRoute, fakeMatrix), q, lm2, fakeRoute, "v3");
  assert.equal(r3?.via.name, "Mid");
});

// Find again.
test("find again: a new stop before the place removes its park detour and searches again", async () => {
  cut = [];
  const lm = LM(PARKS);
  const build = (r: PlanRequest) => buildPlan(r, lm, fakeRoute, fakeMatrix);
  const L = { id: "L", name: "Lunch place", at: [lon(3), 1.3] as LonLat, slot: "lunch" as const, stayMin: 45 };
  const X = { id: "X", name: "Museum", at: [lon(0.5), lat(-1)] as LonLat, slot: "any" as const, stayMin: 20 };
  // Start -> lunch: one detour ("Far").
  const q0 = req();
  const p0 = await build(q0);
  const r = await findParkDetour(p0, q0, lm, fakeRoute, "v1");
  const q1 = req({ vias: [r!.via] });
  const p1 = await build(q1);
  // The same walk: nothing changes.
  const same = await refitVias(p1, q1, lm, fakeRoute, build, () => "n");
  assert.equal(same.changed, false);
  assert.equal(same.plan, p1);
  // A place before lunch (a new order): the walk into lunch now comes from the museum.
  const q2 = req({ places: [X, L], vias: [r!.via] });
  const p2 = await build(q2);
  const lunch2 = p2.stops.findIndex((x) => x.placeId === "L");
  assert.equal(fromKey(p2, lunch2), "place:X");
  assert.deepEqual(checkVias(p2, q2.vias!).moved.map((m) => m.placeId), ["L"]);
  let searched = 0, n = 0;
  const fit = await refitVias(p2, q2, lm, fakeRoute, build, () => `n${++n}`, () => searched++);
  assert.equal(searched, 1);
  assert.equal(fit.changed, true);
  assert.ok(!fit.vias.some((v) => v.id === "v1"));
  assert.equal(fit.vias.length, 1);
  assert.equal(fit.vias[0].afterKey, "place:X");
  assert.equal(fit.notes.length, 1);
  assert.match(fit.notes[0], /^New order: park detour Far (→ .+|routed again for the new walk)\.$/);
  const lunch = fit.plan.stops.find((x) => x.placeId === "L")!;
  assert.ok(lunch.time.waitMin >= 10 - 0.01);
  assert.equal(fit.plan.stops[fit.plan.stops.indexOf(lunch) - 1].kind, "via");
  // Again with the new keys: nothing moves.
  const again = await refitVias(fit.plan, { ...q2, vias: fit.vias }, lm, fakeRoute, build, () => "m");
  assert.equal(again.changed, false);
});

test("find again: no park fits the new walk; a via saved before the rule takes the current key", async () => {
  cut = [];
  const build = (r: PlanRequest) => buildPlan(r, LM([]), fakeRoute, fakeMatrix);
  const old: Via = { id: "a", name: "Park A", at: [lon(1), lat(1)], beforeId: "L" };
  const q = req({ vias: [old] });
  const p = await build(q);
  const keyed = await refitVias(p, q, LM([]), fakeRoute, build, () => "n");
  assert.equal(keyed.changed, true);
  assert.deepEqual(keyed.notes, []);
  assert.equal(keyed.vias[0].afterKey, "start:West MRT@103.79730,1.30000");
  // A different start: the walk into lunch comes from a new stop; no park in the data.
  const q2 = req({ vias: keyed.vias, start: { mode: "custom", spot: { name: "South MRT", at: [lon(1), lat(-1)], kind: "mrt" } } });
  const p2 = await build(q2);
  const fit = await refitVias(p2, q2, LM([]), fakeRoute, build, () => "n");
  assert.deepEqual(fit.vias, []);
  assert.deepEqual(fit.notes, ["New order: park detour Park A removed (no park fits the new walk)."]);
  assert.deepEqual(fit.plan.stops.map((x) => x.kind), ["start", "place", "end"]);
});
