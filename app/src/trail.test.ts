// C1 (route part): a trail picked as a stop is walked end to end (trail.ts), with a fake router.
import { test } from "node:test";
import assert from "node:assert/strict";
import { type LonLat, distanceM, lineLengthM } from "./geo.ts";
import type { Landmarks, TrailRow } from "./landmarks.ts";
import { DEFAULT_SETTINGS, buildPlan, type Place, type PlanRequest } from "./plan.ts";
import { buildGpx } from "./gpx.ts";
import { fromKey } from "./park.ts";
import { type State, cleanState } from "./state.ts";
import { SEARCH_MAX_LINES, THROUGH_MIN_M, findTrail, trailPieces, trailWalk } from "./trail.ts";
import type { Matrix, Route } from "./router.ts";

// Fake router: straight lines through all the points, 72 m per minute. Records each call.
// `cut`: a call with more than 2 points fails as "no connection" (a point off the network).
let calls: LonLat[][] = [];
let cut = false;
async function fakeRoute(points: LonLat[]): Promise<Route> {
  calls.push(points);
  if (cut && points.length > 2) throw new Error("Router: Connection between locations not found");
  const line: LonLat[] = [points[0]];
  for (let k = 1; k < points.length; k++) {
    const [a, b] = [points[k - 1], points[k]];
    for (let i = 1; i <= 10; i++) line.push([a[0] + ((b[0] - a[0]) * i) / 10, a[1] + ((b[1] - a[1]) * i) / 10]);
  }
  const d = lineLengthM(line);
  return { distanceM: d, timeMin: d / 72, line };
}
async function fakeMatrix(points: LonLat[]): Promise<Matrix> {
  const meters = points.map((a) => points.map((b) => distanceM(a, b)));
  return { meters, minutes: meters.map((row) => row.map((m) => m / 72)) };
}

// A made-up map along latitude 1.30 (0.009 deg of longitude is about 1 km).
const lon = (km: number) => 103.8 + km * 0.009;
const at = (km: number, north = 0): LonLat => [lon(km), 1.3 + north * 0.009];
// A trail row: lines given as lists of km points along latitude 1.30 (north offset optional).
const line = (...kms: number[]): number[] => kms.flatMap((k) => [lon(k), 1.3]);
const trail = (name: string, mid: number, lines: number[][]): TrailRow => [lon(mid), 1.3, name, 0, lines];

const map = (trails: TrailRow[], extra: Partial<Landmarks["layers"]> = {}): Landmarks => ({
  source: "test",
  layers: {
    mrt: [[lon(-0.3), 1.3, "West MRT"], [lon(10.4), 1.3, "East MRT"]],
    // Bus stops for suggested ends away from the two MRT stations.
    exit: [], bus: [2, 5, 8, 12].map((k): [number, number, string] => [lon(k), 1.302, `Bus ${k}`]), toilet: [], water: [], food: [], shelter: [], supermarket: [], voiddeck: [], pavilion: [], ...extra,
  },
  places: [],
  trails,
});
const place = (id: string, km: number, name = `P${id}`): Place => ({ id, name, at: at(km), slot: "any", stayMin: 20 });
const trailStop = (id: string, t: TrailRow): Place => ({ id, name: t[2], at: [t[0], t[1]], slot: "any", stayMin: 0, trail: true });

function req(places: Place[], extra: Partial<PlanRequest> = {}, set: Partial<typeof DEFAULT_SETTINGS> = {}): PlanRequest {
  return {
    places, manualOrder: true, start: { mode: "suggest" }, end: { mode: "suggest" },
    settings: { ...DEFAULT_SETTINGS, restEveryKm: 0, ...set }, noRestStretches: [], ...extra,
  };
}

// The trail T: km 3 to km 1 in the file (so it is walked against the file direction from the west).
const T = trail("T Trail", 2, [line(3, 2.5, 2, 1.5, 1)]);

test("C1: trail pieces: joined lines merge, pieces are chained with the shortest gaps", () => {
  // One line.
  assert.equal(trailPieces(T).length, 1);
  // Two lines that join (one reversed in the file): one piece, km 0 to km 2.
  const joined = trailPieces(trail("J", 1, [line(0, 1), line(2, 1)]));
  assert.equal(joined.length, 1);
  assert.equal(joined[0].length, 3);
  // Three pieces in a random order and direction, gaps of 0.2 km: chained 0-1, 1.2-2, 2.2-3.
  const ps = trailPieces(trail("P", 1.5, [line(2.2, 3), line(0, 1), line(2, 1.2)]));
  assert.equal(ps.length, 3);
  const ends = ps.map((l) => [l[0][0], l[l.length - 1][0]].map((x) => Math.round((x - 103.8) / 0.009 * 10) / 10));
  assert.ok(JSON.stringify(ends) === "[[0,1],[1.2,2],[2.2,3]]" || JSON.stringify(ends) === "[[3,2.2],[2,1.2],[1,0]]", JSON.stringify(ends));
});

test("C1: trail walk: enter at the end nearest the stop before; through points in walking order", () => {
  const ps = trailPieces(T);
  const w = trailWalk(ps, at(0), null);
  assert.deepEqual(w.enter, at(1));
  assert.deepEqual(w.leave, at(3));
  // 2 km of trail, a point at least every 300 m: 5 to 6 points, west to east, none at the ends.
  assert.ok(w.through.length >= 5 && w.through.length <= 6, String(w.through.length));
  for (let k = 1; k < w.through.length; k++) assert.ok(w.through[k][0] > w.through[k - 1][0]);
  assert.ok(distanceM(w.through[0], w.enter) >= THROUGH_MIN_M - 1);
  // From the east: the other way round.
  const e = trailWalk(ps, at(5), null);
  assert.deepEqual([e.enter, e.leave], [at(3), at(1)]);
  // No stop before: leave at the end nearest the next stop.
  assert.deepEqual(trailWalk(ps, null, at(-2)).leave, at(1));
  assert.deepEqual(trailWalk(ps, null, at(8)).leave, at(3));
  // Pieces with a gap: each piece end is a through point, so the router walks each piece.
  const g = trailWalk(trailPieces(trail("G", 1.5, [line(0, 1), line(2, 3)])), at(-1), null);
  assert.equal(g.pieces, 2);
  assert.ok(g.through.some((p) => distanceM(p, at(1)) < 1) && g.through.some((p) => distanceM(p, at(2)) < 1));
});

test("C1: findTrail: same name and middle point; else null", () => {
  const lm = map([T, trail("T Trail", 8, [line(7, 9)])]);
  assert.equal(findTrail(lm, { name: "T Trail", at: at(8) })![0], lon(8));
  assert.equal(findTrail(lm, { name: "T Trail", at: at(5) }), null);
  assert.equal(findTrail(lm, { name: "Other", at: at(2) }), null);
  assert.equal(findTrail({ ...lm, trails: undefined }, { name: "T Trail", at: at(2) }), null);
});

test("C1: a trail between two places is two via stops, and the leg between them follows the trail", async () => {
  const lm = map([T]);
  calls = [];
  const p = await buildPlan(req([place("a", 0), trailStop("t", T), place("b", 5)]), lm, fakeRoute, fakeMatrix);
  assert.deepEqual(p.stops.map((s) => s.kind), ["start", "place", "via", "via", "place", "end"]);
  const [inS, outS] = [p.stops[2], p.stops[3]];
  assert.deepEqual([inS.name, inS.viaPart, inS.trail, inS.placeId], ["T Trail", "in", true, "t"]);
  assert.deepEqual([outS.name, outS.viaPart, outS.trail], ["T Trail", "out", true]);
  assert.deepEqual([inS.at, outS.at], [at(1), at(3)]);
  // No stay at either via stop.
  assert.equal(inS.time.arriveMin, inS.time.departMin);
  assert.equal(outS.time.arriveMin, outS.time.departMin);
  // The router got the through points for the trail leg; that leg is about the trail's 2 km.
  const trailCall = calls.find((c) => c.length > 2)!;
  assert.deepEqual([trailCall[0], trailCall[trailCall.length - 1]], [at(1), at(3)]);
  assert.ok(Math.abs(p.legs[2].distanceM - 2000) < 20, String(p.legs[2].distanceM));
  assert.deepEqual(p.orderIds, ["a", "t", "b"]);
  // The stop list as drawn and the GPX file.
  assert.ok(!("through" in outS));
  const g = buildGpx(p, "Day", new Date(0));
  assert.match(g, /<name>V Enter: T Trail<\/name><desc>Enter trail \d\d:\d\d \(trail walk, no stop\)/);
  assert.match(g, /<name>V Leave: T Trail<\/name><desc>Leave trail \d\d:\d\d \(trail walk, no stop\)/);
  // A place after the trail: its walk comes from the trail (park detours search from there).
  assert.equal(fromKey(p, 4), "place:t");
});

test("C1: a trail first or last: start and end at the trail end that makes sense", async () => {
  // Trail km 0.5 to km 9.5 (middle km 5 is nearer West MRT). Next stop at km 0: the walk leaves
  // the trail at km 0.5, so it enters at km 9.5 and starts at East MRT.
  const L = trail("Long Trail", 5, [line(0.5, 5, 9.5)]);
  const lm = map([L]);
  const p1 = await buildPlan(req([trailStop("t", L), place("b", 0)]), lm, fakeRoute, fakeMatrix);
  assert.deepEqual(p1.stops.map((s) => s.name), ["East MRT", "Long Trail", "Long Trail", "Pb", "West MRT"]);
  assert.deepEqual([p1.stops[1].at, p1.stops[2].at], [at(9.5), at(0.5)]);
  // Last: the end is the MRT nearest the Leave point (East MRT, 0.9 km from km 9.5).
  const p2 = await buildPlan(req([place("a", 0), trailStop("t", L)]), lm, fakeRoute, fakeMatrix);
  assert.deepEqual(p2.stops.map((s) => s.name), ["West MRT", "Pa", "Long Trail", "Long Trail", "East MRT"]);
  assert.deepEqual(p2.stops[3].at, at(9.5));
  // The only stop, start and end picked by hand: enter nearest the start, leave at the other end.
  const p3 = await buildPlan(req([trailStop("t", L)], {
    start: { mode: "custom", spot: { name: "Home", at: at(10, 0.1), kind: "point" } },
    end: { mode: "custom", spot: { name: "Work", at: at(0, 0.1), kind: "point" } },
  }), lm, fakeRoute, fakeMatrix);
  assert.deepEqual(p3.stops.map((s) => s.at), [at(10, 0.1), at(9.5), at(0.5), at(0, 0.1)]);
  // Only stop, suggested start and end: walked in the file direction, from the MRT near km 0.5.
  const p4 = await buildPlan(req([trailStop("t", L)]), lm, fakeRoute, fakeMatrix);
  assert.deepEqual(p4.stops.map((s) => s.name), ["West MRT", "Long Trail", "Long Trail", "East MRT"]);
  // Two trails in a row: the second enters at its end nearest the first one's Leave point.
  const U = trail("U Trail", 7, [line(8, 6)]);
  const p5 = await buildPlan(req([place("a", 0), trailStop("t", T), trailStop("u", U)]), map([T, U]), fakeRoute, fakeMatrix);
  assert.deepEqual(p5.stops.slice(2, 6).map((s) => s.at), [at(1), at(3), at(6), at(8)]);
});

test("C1: no extra rest points and no suggested meal inside the trail walk", async () => {
  // Trail km 1 to km 11 (10 km), rest every 4 km, a shelter on the trail at km 4, a hawker
  // beside it at km 8 (the walk is on the trail at lunch time).
  const W = trail("Wide Trail", 6, [line(1, 6, 11)]);
  const lm = map([W], { shelter: [[lon(4), 1.3, "Shelter S"]], food: [[lon(8), 1.302, "Hawker H"]] });
  const p = await buildPlan(req([place("a", 0), trailStop("w", W), place("b", 12)], {}, { restEveryKm: 4 }), lm, fakeRoute, fakeMatrix);
  const i = p.stops.findIndex((s) => s.viaPart === "in");
  assert.equal(p.stops[i + 1].viaPart, "out", p.stops.map((s) => s.name).join(", "));
  assert.ok(p.notes.some((n) => /Wide Trail: no extra rest points inside the 10\.0 km trail walk/.test(n)), p.notes.join(" | "));
});

test("C1: a trail in pieces gets a note; a trail the router cannot follow falls back with a note", async () => {
  const G = trail("Gap Trail", 2, [line(2.5, 4), line(0.5, 2)]);
  const lm = map([G]);
  const p = await buildPlan(req([place("a", 0), trailStop("g", G), place("b", 5)]), lm, fakeRoute, fakeMatrix);
  assert.deepEqual([p.stops[2].at, p.stops[3].at], [at(0.5), at(4)]);
  assert.ok(p.notes.some((n) => /Gap Trail: the map data has the trail in 2 pieces/.test(n)), p.notes.join(" | "));
  cut = true;
  try {
    const q = await buildPlan(req([place("a", 0), trailStop("t", T), place("b", 5)]), map([T]), fakeRoute, fakeMatrix);
    assert.deepEqual(q.stops.map((s) => s.kind), ["start", "place", "via", "via", "place", "end"]);
    assert.ok(q.notes.some((n) => /T Trail: the router cannot follow the whole trail/.test(n)));
  } finally {
    cut = false;
  }
});

test("C1: a trail stop with no trail in the landmark file is a plain place; the save keeps the flag", async () => {
  const p = await buildPlan(req([place("a", 0), trailStop("t", T)]), map([]), fakeRoute, fakeMatrix);
  assert.deepEqual(p.stops.map((s) => s.kind), ["start", "place", "place", "end"]);
  const base = { places: [], manualOrder: false, start: { mode: "suggest" }, end: { mode: "suggest" }, settings: DEFAULT_SETTINGS, noRestStretches: [], vias: [], noMeals: [], layers: {} } as unknown as State;
  const s = cleanState({ places: [trailStop("t", T), { ...trailStop("u", T), trail: "yes" }] }, base);
  assert.deepEqual(s.places.map((x) => [x.id, x.trail]), [["t", true]]);
});

test("C1: a trail with many lines: one greedy pass, fast, no point lost", () => {
  // 600 joined 10 m lines (km 0 to km 6), every second one reversed in the file.
  const n = 600;
  const lines = Array.from({ length: n }, (_, k) => (k % 2 ? line((k + 1) / 100, k / 100) : line(k / 100, (k + 1) / 100)));
  assert.ok(n > SEARCH_MAX_LINES);
  const t0 = performance.now();
  const ps = trailPieces(trail("Many", 3, lines));
  const ms = performance.now() - t0;
  assert.ok(ms < 1000, `${ms} ms`);
  assert.equal(ps.length, 1);
  assert.equal(ps[0].length, n + 1);
  // In a random file order: still fast; every line is in the result; pieces may not join.
  const shuffled = lines.map((l, k) => [l, (k * 7919) % n] as const).sort((a, b) => a[1] - b[1]).map(([l]) => l);
  const t1 = performance.now();
  const qs = trailPieces(trail("Many", 3, shuffled));
  assert.ok(performance.now() - t1 < 1000);
  // 2 points per line; each join of two lines drops one shared point: n + pieces points in all.
  assert.equal(qs.reduce((t, l) => t + l.length, 0), n + qs.length);
});

test("C1: bad trail rows and lines are skipped; the plan still builds", async () => {
  // Bad lines inside a good row: skipped, the good line is the trail.
  const mixed = trail("T Trail", 2, [
    line(3, 2.5, 2, 1.5, 1),
    "x" as unknown as number[],
    [lon(5), NaN, lon(6), 1.3],
    [lon(5), "1.3" as unknown as number, lon(6), 1.3],
    [lon(5), Infinity, lon(6), 1.3],
    [lon(7)],
    null as unknown as number[],
  ]);
  assert.equal(trailPieces(mixed).length, 1);
  assert.deepEqual(trailPieces(trail("X", 0, "bad" as unknown as number[][])), []);
  // Bad rows in the file: skipped by findTrail; a row with no good line: a plain place.
  const badRows = [null, 7, [NaN, 1.3, "T Trail", 0, []], [lon(2), 1.3, "T Trail", 0, "bad"]] as unknown as TrailRow[];
  const lm = map(badRows);
  const p = await buildPlan(req([place("a", 0), trailStop("t", T), place("b", 5)]), lm, fakeRoute, fakeMatrix);
  assert.deepEqual(p.stops.map((s) => s.kind), ["start", "place", "place", "place", "end"]);
  // The good row after the bad ones is still found and walked.
  const q = await buildPlan(req([place("a", 0), trailStop("t", T), place("b", 5)]), map([...badRows, mixed]), fakeRoute, fakeMatrix);
  assert.deepEqual(q.stops.map((s) => s.kind), ["start", "place", "via", "via", "place", "end"]);
  assert.deepEqual([q.stops[2].at, q.stops[3].at], [at(1), at(3)]);
});
