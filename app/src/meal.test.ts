// D24: automatic meal stops (meal.ts), with the fake router of plan.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { type LonLat, distanceM, lineLengthM } from "./geo.ts";
import type { Landmarks } from "./landmarks.ts";
import { DEFAULT_SETTINGS, buildPlan, type Place, type PlanRequest } from "./plan.ts";
import { buildGpx } from "./gpx.ts";
import { type State, cleanState, withNoMeal } from "./state.ts";
import type { Matrix, Route } from "./router.ts";

// Fake router: straight line, 72 m per minute.
async function fakeRoute(points: LonLat[]): Promise<Route> {
  const [a, b] = points;
  const line: LonLat[] = Array.from({ length: 51 }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / 50, a[1] + ((b[1] - a[1]) * i) / 50]);
  const d = lineLengthM(line);
  return { distanceM: d, timeMin: d / 72, line };
}
async function fakeMatrix(points: LonLat[]): Promise<Matrix> {
  const meters = points.map((a) => points.map((b) => distanceM(a, b)));
  return { meters, minutes: meters.map((row) => row.map((m) => m / 72)) };
}

// A made-up walk along latitude 1.30 (0.009 deg of longitude is about 1 km).
const lon = (km: number) => 103.8 + km * 0.009;
const map = (food: [number, number, string][]): Landmarks => ({
  source: "test",
  layers: {
    mrt: [[lon(-0.3), 1.3, "West MRT"], [lon(12.3), 1.3, "East MRT"]],
    exit: [], bus: [], toilet: [], water: [], food, shelter: [], supermarket: [], voiddeck: [], pavilion: [],
  },
  places: [],
});
// Hawker H is about 220 m off the line at km 8; Far Hawker is about 1.1 km off the line.
const H: [number, number, string] = [lon(8), 1.302, "Hawker H"];
const FAR: [number, number, string] = [lon(5), 1.31, "Far Hawker"];
const LM = map([H, FAR]);

const place = (id: string, km: number, slot: Place["slot"] = "any", name = `P${id}`): Place => ({
  id, name, at: [lon(km), 1.3], slot, stayMin: slot === "any" ? 20 : 45,
});
// No extra rest points (restEveryKm 0), start 09:00: the walk is under way from 09:00 to about 12:35.
function req(places: Place[], extra: Partial<PlanRequest> = {}, set: Partial<typeof DEFAULT_SETTINGS> = {}): PlanRequest {
  return {
    places, manualOrder: true, start: { mode: "suggest" }, end: { mode: "suggest" },
    settings: { ...DEFAULT_SETTINGS, restEveryKm: 0, ...set }, noRestStretches: [], ...extra,
  };
}
const plan = (r: PlanRequest, lm = LM) => buildPlan(r, lm, fakeRoute, fakeMatrix);
const WALK = [place("a", 0), place("b", 12)];

test("D24: a walk under way at lunch with no place to eat gets a suggested lunch", async () => {
  const p = await plan(req(WALK));
  const meals = p.stops.filter((s) => s.kind === "meal");
  assert.equal(meals.length, 1);
  const m = meals[0];
  assert.equal(m.name, "Hawker H");
  assert.equal(m.slot, "lunch");
  assert.equal(m.time.meal, "lunch");
  // Reached inside the window (a short wait at most), with the normal meal stay.
  const eat = m.time.arriveMin + m.time.waitMin;
  assert.ok(eat >= 690 && eat <= 810, `lunch at ${eat}`);
  assert.ok(m.time.waitMin <= 30);
  assert.equal(Math.round(m.time.departMin - eat), DEFAULT_SETTINGS.mealStayMin);
  // The meal stop sits between Pa and Pb; one leg more; the later times move.
  assert.deepEqual(p.stops.map((s) => s.name), ["West MRT", "Pa", "Hawker H", "Pb", "East MRT"]);
  assert.equal(p.legs.length, p.stops.length - 1);
  const without = await plan(req(WALK, { noMeals: ["lunch"] }));
  const pb = (x: typeof p) => x.stops.find((s) => s.placeId === "b")!.time.arriveMin;
  assert.ok(pb(p) - pb(without) >= DEFAULT_SETTINGS.mealStayMin, "Pb moves later by at least the meal stay");
  assert.equal(p.notes.filter((n) => /hawker/i.test(n)).length, 0);
  // No breakfast (the walk starts 09:00, the window closes 09:30: no time to eat) and no dinner.
  assert.ok(!p.notes.some((n) => /breakfast|dinner/.test(n)));
  // The GPX file names it too.
  assert.match(buildGpx(p, "t", new Date(0)), /M Suggested meal: Hawker H/);
});

test("D24: nothing is added when a place to eat covers the window", async () => {
  // A place with the lunch tag.
  const p1 = await plan(req([place("a", 0), place("l", 6, "lunch"), place("b", 12)]));
  assert.equal(p1.stops.filter((s) => s.kind === "meal").length, 0);
  // A "meal" place that the plan counts as lunch.
  const p2 = await plan(req([place("a", 0), place("l", 8, "meal"), place("b", 12)]));
  assert.equal(p2.stops.find((s) => s.placeId === "l")!.time.meal, "lunch");
  assert.equal(p2.stops.filter((s) => s.kind === "meal").length, 0);
  // A food place by name (isMealPlace), tagged Any time, visited during the window.
  const p3 = await plan(req([place("a", 0), place("f", 10, "any", "Maxwell Food Centre"), place("b", 12)]));
  const f = p3.stops.find((s) => s.placeId === "f")!;
  assert.ok(f.time.departMin > 690, "visit overlaps the lunch window");
  assert.equal(p3.stops.filter((s) => s.kind === "meal").length, 0);
  // A walk that ends before there is time to eat in the window: no suggestion, no note.
  const midMrt: Landmarks = { ...LM, layers: { ...LM.layers, mrt: [...LM.layers.mrt, [lon(8.3), 1.3, "Mid MRT"]] } };
  const p4 = await plan(req([place("a", 0), place("b", 8)]), midMrt);
  assert.ok(p4.stops[p4.stops.length - 1].time.arriveMin < 690 + 45);
  assert.equal(p4.stops.filter((s) => s.kind === "meal").length, 0);
  assert.equal(p4.notes.length, 0);
});

test("D24: a removed suggestion stays removed for that meal", async () => {
  const p = await plan(req(WALK, { noMeals: ["lunch"] }));
  assert.equal(p.stops.filter((s) => s.kind === "meal").length, 0);
  assert.equal(p.notes.length, 0); // no "no hawker" note either
  // Another meal is still suggested: a later start puts dinner inside the walk.
  const late = await plan(req(WALK, { noMeals: ["lunch"] }, { startTime: "15:00" }));
  assert.deepEqual(late.stops.filter((s) => s.kind === "meal").map((s) => s.slot), ["dinner"]);
});

test("D24: no hawker centre that fits gives a note instead of a stop", async () => {
  // Only a hawker centre 1.1 km off the walk.
  const p = await plan(req(WALK), map([FAR]));
  assert.equal(p.stops.filter((s) => s.kind === "meal").length, 0);
  assert.ok(p.notes.some((n) => /No hawker centre or food court within 500 m of the walk is reached in the lunch window \(11:30–13:30\)/.test(n)), p.notes.join(" | "));
  // A hawker centre on the line, but reached long before the window opens (wait over 30 min).
  const early = await plan(req(WALK), map([[lon(1), 1.3, "Early Hawker"]]));
  assert.equal(early.stops.filter((s) => s.kind === "meal").length, 0);
  assert.ok(early.notes.some((n) => /lunch window/.test(n)));
});

test("D24: a rest point at a hawker centre in the window becomes the meal stop", async () => {
  // Rest every 6 km: one cut at km 6 of the 12 km stretch, at Hawker R. Start 10:00: reached about 11:47.
  const p = await plan(req(WALK, {}, { restEveryKm: 6, startTime: "10:00" }), map([[lon(6), 1.3, "Hawker R"]]));
  const names = p.stops.map((s) => `${s.kind}:${s.name}`);
  assert.deepEqual(names, ["start:West MRT", "place:Pa", "meal:Hawker R", "place:Pb", "end:East MRT"]);
  assert.equal(p.legs.length, 4);
  const m = p.stops[2];
  assert.equal(Math.round(m.time.departMin - m.time.arriveMin - m.time.waitMin), DEFAULT_SETTINGS.mealStayMin);
});

test("D24: old saved state (no noMeals) still loads; bad items are dropped", () => {
  const base: State = {
    places: [], manualOrder: false, start: { mode: "suggest" }, end: { mode: "suggest" },
    settings: structuredClone(DEFAULT_SETTINGS), noRestStretches: [], vias: [], noMeals: [],
    layers: { mrt: true, exit: false, food: true, supermarket: false, toilet: false, water: false, shelter: false, pavilion: false, voiddeck: false, bus: false },
  };
  const old = { places: [{ id: "1", name: "Mount Faber", at: [103.82, 1.27], slot: "any", stayMin: 20 }], vias: [], noRestStretches: [] };
  const s = cleanState(old, base);
  assert.deepEqual(s.noMeals, []);
  assert.equal(s.places.length, 1);
  assert.deepEqual(cleanState({ noMeals: ["lunch", "brunch", 5, "lunch", "dinner"] }, base).noMeals, ["lunch", "dinner"]);
  assert.deepEqual(cleanState({ noMeals: "lunch" }, base).noMeals, []);
});

test("D24: removing the same suggested meal twice (double-click on ✕) keeps one entry", () => {
  const once = withNoMeal([], "lunch");
  assert.deepEqual(once, ["lunch"]);
  assert.deepEqual(withNoMeal(once, "lunch"), ["lunch"]);
  assert.deepEqual(withNoMeal(once, "dinner"), ["lunch", "dinner"]);
});
