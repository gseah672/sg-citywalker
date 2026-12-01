import { test } from "node:test";
import assert from "node:assert/strict";
import { type LonLat, distanceM, lineLengthM } from "./geo.ts";
import { type Landmarks, restSpots, suggestStart, suggestTransit } from "./landmarks.ts";
import { DEFAULT_SETTINGS, buildPlan, minPerKm, parseMinPerKm, stretchKey, type Place, type PlanRequest } from "./plan.ts";
import { cutsFor, pickRests } from "./rest.ts";
import { earlierStart, fitSlot, formatHHMM, laterStart, parseHHMM, schedule } from "./schedule.ts";
import type { Matrix, Route } from "./router.ts";

// Fake router: straight line, 1.2 m per second walking (72 m per minute).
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

// A small made-up map along latitude 1.30 (0.009 deg of longitude is about 1 km).
const lon = (km: number) => 103.8 + km * 0.009;
const LM: Landmarks = {
  source: "test",
  layers: {
    mrt: [[lon(-0.3), 1.3, "West MRT"], [lon(10.4), 1.3, "East MRT"]],
    exit: [],
    bus: [[lon(5), 1.302, "Mid Bus Stop"]],
    // Toilet T1 sits right at the km 2.5 cut, but toilets are not rest places (D7).
    toilet: [[lon(2.5), 1.3002, "Toilet T1"], [lon(2.55), 1.3003, "Toilet T2"]],
    water: [[lon(1.2), 1.3004, "Water W"], [lon(1.2), 1.305, "Far Water"]],
    food: [[lon(7.6), 1.3, "Food Centre B"]],
    shelter: [[lon(2.6), 1.3005, "Shelter A"]],
    supermarket: [],
    voiddeck: [],
    pavilion: [],
  },
  places: [],
};
const place = (id: string, km: number, slot: Place["slot"] = "any"): Place => ({
  id, name: `P${id}`, at: [lon(km), 1.3], slot, stayMin: slot === "any" ? 20 : 45,
});

function req(places: Place[], extra: Partial<PlanRequest> = {}): PlanRequest {
  return {
    places, manualOrder: false, start: { mode: "suggest" }, end: { mode: "suggest" },
    settings: { ...DEFAULT_SETTINGS, restEveryKm: 4 }, noRestStretches: [], ...extra,
  };
}

test("schedule: waits for the lunch window, flags late dinner", () => {
  const w = DEFAULT_SETTINGS.windows;
  const t = schedule(600, [0, 30, 500], [{ slot: "any", stayMin: 0 }, { slot: "lunch", stayMin: 45 }, { slot: "dinner", stayMin: 45 }], w);
  assert.equal(t[1].arriveMin, 630);
  assert.equal(t[1].waitMin, 60); // lunch opens 11:30
  assert.equal(t[1].departMin, 690 + 45);
  assert.equal(t[2].arriveMin, 735 + 500);
  assert.equal(t[2].lateMin, 735 + 500 - 1170);
  assert.equal(formatHHMM(parseHHMM("07:05")), "07:05");
});

test("rest cuts: none at or under N km, equal parts above", () => {
  assert.deepEqual(cutsFor(4000, 4000), []);
  assert.deepEqual(cutsFor(9000, 4000), [3000, 6000]);
});

test("rest pick snaps to the nearest rest place within 500 m, else none", () => {
  const line: LonLat[] = [[lon(0), 1.3], [lon(9), 1.3]];
  const spots = [{ name: "T", at: [lon(3.2), 1.3] as LonLat, kind: "shelter" }];
  const picks = pickRests(line, 4000, spots);
  assert.equal(picks.length, 2);
  assert.equal(picks[0].spot?.name, "T");
  assert.equal(picks[1].spot, null); // nothing near km 6
});

test("rest pick prefers food, then void deck or shelter, then bus stop; never a toilet", () => {
  const line: LonLat[] = [[lon(0), 1.3], [lon(7), 1.3]]; // one cut, at km 3.5
  const at = (km: number) => [lon(km), 1.3] as LonLat;
  const pick = (spots: { name: string; at: LonLat; kind: string }[]) => pickRests(line, 4000, spots)[0].spot?.name ?? null;
  // A bus stop 20 m nearer than a void deck still loses (bonus 100 vs 50).
  assert.equal(pick([{ name: "Bus", at: at(3.5), kind: "bus" }, { name: "Void", at: at(3.53), kind: "voiddeck" }]), "Void");
  assert.equal(pick([{ name: "Void", at: at(3.5), kind: "voiddeck" }, { name: "Food", at: at(3.53), kind: "food" }]), "Food");
  // restSpots leaves toilets and water points out.
  const kinds = new Set(restSpots(LM).map((s) => s.kind));
  assert.ok(!kinds.has("toilet") && !kinds.has("water") && kinds.has("bus") && kinds.has("shelter"));
});

test("plan: order, start/end at MRT, rest point on the long stretch, links per leg", async () => {
  // Places at km 0, 10 and 5 (given out of order). Stretches of 5 km > 4 km get a rest point.
  const plan = await buildPlan(req([place("a", 0), place("b", 10), place("c", 5)]), LM, fakeRoute, fakeMatrix);
  const names = plan.stops.map((s) => s.name);
  assert.equal(names[0], "West MRT");
  assert.equal(names[names.length - 1], "East MRT");
  assert.deepEqual(plan.orderIds, ["a", "c", "b"]);
  // Rest points at about km 2.5 (Shelter A, not the nearer toilet) and km 7.5 (Food Centre B).
  assert.deepEqual(names, ["West MRT", "Pa", "Shelter A", "Pc", "Food Centre B", "Pb", "East MRT"]);
  // Leg Pa -> Shelter A lists the water point at km 1.2 and one toilet (T1 and T2 merge); Far Water is 500 m off.
  const near = plan.legs[1].near.map((p) => `${p.kind}:${p.name}:${(p.alongM / 1000).toFixed(1)}`);
  assert.deepEqual(near, ["water:Water W:1.2", "toilet:Toilet T1:2.5"]);
  assert.equal(plan.stops[2].kind, "rest");
  assert.equal(plan.legs.length, plan.stops.length - 1);
  for (const l of plan.legs) assert.ok(l.url.startsWith("https://www.google.com/maps/dir/?api=1"));
  // Times run forward and include stays.
  for (let i = 1; i < plan.stops.length; i++) assert.ok(plan.stops[i].time.arriveMin >= plan.stops[i - 1].time.departMin);
  assert.equal(plan.stops[0].time.arriveMin, parseHHMM("09:00"));
});

test("plan: removing the rest points of a stretch keeps that stretch whole", async () => {
  const r1 = await buildPlan(req([place("a", 0), place("c", 5)]), LM, fakeRoute, fakeMatrix);
  const rest = r1.stops.find((s) => s.kind === "rest")!;
  assert.ok(rest.stretchKey);
  const r2 = await buildPlan(req([place("a", 0), place("c", 5)], { noRestStretches: [rest.stretchKey!] }), LM, fakeRoute, fakeMatrix);
  assert.equal(r2.stops.filter((s) => s.kind === "rest").length, 0);
  assert.equal(stretchKey(r2.stops[1], r2.stops[2]), rest.stretchKey);
});

test("plan: end 'same as start' returns to the start; manual order is kept", async () => {
  const p = await buildPlan(
    req([place("b", 10), place("a", 0)], { manualOrder: true, end: { mode: "same" } }),
    LM, fakeRoute, fakeMatrix,
  );
  assert.deepEqual(p.orderIds, ["b", "a"]);
  assert.equal(p.stops[0].name, "East MRT");
  assert.equal(p.stops[p.stops.length - 1].name, "East MRT");
});

test("plan: lunch place is reached in the lunch window", async () => {
  const places = [place("a", 0), place("l", 5, "lunch"), place("b", 10)];
  const p = await buildPlan(req(places), LM, fakeRoute, fakeMatrix);
  const lunch = p.stops.find((s) => s.placeId === "l")!;
  const start = lunch.time.arriveMin + lunch.time.waitMin;
  assert.ok(start >= 690 && start <= 810, `lunch at ${formatHHMM(start)}`);
  assert.equal(p.lateMin, 0);
});

test("plan: far start still uses the nearest MRT; far end uses a bus stop", async () => {
  const p = await buildPlan(req([place("m", 5)]), LM, fakeRoute, fakeMatrix);
  assert.equal(p.stops[0].name, "West MRT");
  assert.equal(p.stops[p.stops.length - 1].name, "Mid Bus Stop");
});

test("start suggestion: nearest MRT exit first, then a station with no exit, then a bus stop", () => {
  const lm: Landmarks = {
    ...LM,
    layers: { ...LM.layers, exit: [[lon(-0.2), 1.3, "West MRT Exit A"], [lon(-0.4), 1.3, "West MRT Exit B"]] },
  };
  assert.equal(suggestTransit(lm, [lon(0), 1.3])?.name, "West MRT Exit A");
  assert.equal(suggestTransit(lm, [lon(0), 1.3])?.kind, "mrt");
  // East MRT has no exit in the list: the station itself.
  assert.equal(suggestTransit(lm, [lon(10), 1.3])?.name, "East MRT");
  // Nothing within 1 km: the nearest bus stop.
  assert.equal(suggestTransit(lm, [lon(5), 1.3])?.name, "Mid Bus Stop");
});

test("start suggestion: always the nearest MRT exit, at any distance", () => {
  const lm: Landmarks = {
    ...LM,
    layers: { ...LM.layers, exit: [[lon(-0.2), 1.3, "West MRT Exit A"]] },
  };
  // 5 km from both stations: still MRT, never the bus stop 0.2 km away.
  assert.equal(suggestStart(lm, [lon(4.9), 1.3])?.name, "West MRT Exit A");
  // East MRT has no exit in the list: the station itself counts.
  assert.equal(suggestStart(lm, [lon(10), 1.3])?.name, "East MRT");
  // West MRT has an exit: the station point itself is not used.
  assert.equal(suggestStart(lm, [lon(-0.3), 1.3])?.name, "West MRT Exit A");
});

test("plan: start option off: far start uses a bus stop", async () => {
  const p = await buildPlan(
    req([place("m", 5)], { settings: { ...DEFAULT_SETTINGS, startMrtOnly: false } }),
    LM, fakeRoute, fakeMatrix,
  );
  assert.equal(p.stops[0].name, "Mid Bus Stop");
});

test("walking speed: km/h and min/km are the same setting", () => {
  assert.equal(DEFAULT_SETTINGS.speedKmh, 5);
  assert.equal(minPerKm(5), "12:00");
  assert.equal(minPerKm(4), "15:00");
  assert.equal(minPerKm(4.5), "13:20");
  assert.equal(parseMinPerKm("12:00"), 5);
  assert.equal(parseMinPerKm("15"), 4);
  assert.equal(parseMinPerKm("12.5"), 4.8);
  assert.ok(Math.abs(parseMinPerKm("13:20")! - 4.5) < 1e-9);
  for (const bad of ["", "abc", "0", "12:60", "5:00", "61", "-12", "12:5"]) assert.equal(parseMinPerKm(bad), null, bad);
});

test("plan: half the walking speed doubles the walking time, stays unchanged", async () => {
  const places = [place("a", 0), place("b", 3)];
  const normal = await buildPlan(req(places), LM, fakeRoute, fakeMatrix);
  const slow = await buildPlan(req(places, { settings: { ...DEFAULT_SETTINGS, restEveryKm: 4, speedKmh: 2.5 } }), LM, fakeRoute, fakeMatrix);
  assert.ok(Math.abs(slow.walkMin - 2 * normal.walkMin) < 1e-6);
  assert.equal(slow.totalM, normal.totalM);
  const stay = (p: typeof normal) => p.stops[1].time.departMin - p.stops[1].time.arriveMin;
  assert.equal(stay(slow), stay(normal));
});

test("later start (D15): removes a long wait before a meal", () => {
  const w = DEFAULT_SETTINGS.windows; // lunch 11:30-13:30, dinner 17:30-19:30
  // 09:00 start, 30 min walk, dinner place: wait 7 h 30 min. Start at 17:00 instead.
  assert.equal(laterStart(540, [30], [{ slot: "dinner", stayMin: 45 }], w), 1020);
  // A wait of 20 min is not long: no change.
  assert.equal(laterStart(540, [130], [{ slot: "lunch", stayMin: 45 }], w), null);
  // Rounded down to 5 min: wait 47 min gives 45 min later.
  assert.equal(laterStart(540, [103], [{ slot: "lunch", stayMin: 45 }], w), 585);
});

test("later start (D15): never makes an earlier meal late", () => {
  const w = DEFAULT_SETTINGS.windows;
  // Lunch reached 13:00 (window ends 13:30), then dinner at 14:15: wait 3 h 15 min.
  const stops = [{ slot: "lunch" as const, stayMin: 45 }, { slot: "dinner" as const, stayMin: 45 }];
  const s = laterStart(540, [240, 30], stops, w)!;
  assert.equal(s, 570); // only 30 min later: lunch is then reached at 13:30
  assert.equal(schedule(s, [240, 30], stops, w).reduce((t, x) => t + x.lateMin, 0), 0);
  // Lunch reached right at 13:30: no later start helps.
  assert.equal(laterStart(540, [270, 30], stops, w), null);
});

test("plan (D15): a long wait before dinner gives a note and a later start", async () => {
  const p = await buildPlan(req([place("d", 0, "dinner")]), LM, fakeRoute, fakeMatrix);
  const d = p.stops.find((s) => s.placeId === "d")!;
  assert.ok(d.time.waitMin > 30);
  assert.ok(p.notes.some((n) => n.startsWith("Pd: wait ") && n.includes("for dinner (opens 17:30)")), p.notes.join(" | "));
  assert.ok(p.startHintMin !== null);
  assert.ok(p.notes.some((n) => n === `Start at ${formatHHMM(p.startHintMin!)} instead, or add places before Pd.`), p.notes.join(" | "));
  // With the later start, the wait is under 5 min.
  const p2 = await buildPlan(req([place("d", 0, "dinner")], { settings: { ...DEFAULT_SETTINGS, restEveryKm: 4, startTime: formatHHMM(p.startHintMin!) } }), LM, fakeRoute, fakeMatrix);
  assert.ok(p2.stops.find((s) => s.placeId === "d")!.time.waitMin < 5);
  assert.equal(p2.startHintMin, null);
  assert.ok(!p2.notes.some((n) => n.includes("wait")));
});

test("Meal tag (D19): the window it is reached in, else the nearest one", () => {
  const w = DEFAULT_SETTINGS.windows; // breakfast 07:00-09:30, lunch 11:30-13:30, dinner 17:30-19:30
  assert.deepEqual(fitSlot("meal", 480, w), { meal: "breakfast", waitMin: 0, lateMin: 0 }); // 08:00
  assert.deepEqual(fitSlot("meal", 720, w), { meal: "lunch", waitMin: 0, lateMin: 0 }); // 12:00
  assert.deepEqual(fitSlot("meal", 1080, w), { meal: "dinner", waitMin: 0, lateMin: 0 }); // 18:00
  assert.deepEqual(fitSlot("meal", 840, w), { meal: "lunch", waitMin: 0, lateMin: 30 }); // 14:00: late lunch, not a 3 h 30 min wait
  assert.deepEqual(fitSlot("meal", 990, w), { meal: "dinner", waitMin: 60, lateMin: 0 }); // 16:30: wait for dinner
  assert.deepEqual(fitSlot("meal", 930, w), { meal: "dinner", waitMin: 120, lateMin: 0 }); // 15:30: a tie waits
  assert.deepEqual(fitSlot("meal", 1200, w), { meal: "dinner", waitMin: 0, lateMin: 30 }); // 20:00
  assert.deepEqual(fitSlot("breakfast", 600, w), { meal: "breakfast", waitMin: 0, lateMin: 30 });
  assert.deepEqual(fitSlot("any", 600, w), { meal: null, waitMin: 0, lateMin: 0 });
});

test("plan (D19): a Meal place at 12:00 counts as lunch, no wait", async () => {
  const p = await buildPlan(req([place("m", 0, "meal")], { settings: { ...DEFAULT_SETTINGS, restEveryKm: 4, startTime: "11:55" } }), LM, fakeRoute, fakeMatrix);
  const m = p.stops.find((s) => s.placeId === "m")!;
  assert.equal(m.time.meal, "lunch");
  assert.ok(m.time.waitMin < 1);
  assert.deepEqual(p.notes, []);
});

test("earlier start (D19): makes the first late meal on time", () => {
  const w = DEFAULT_SETTINGS.windows;
  // 12:00 start, 500 min walk: dinner reached 20:20, 50 min late. Start at 11:10 instead.
  assert.equal(earlierStart(720, [500], [{ slot: "dinner", stayMin: 45 }], w), 670);
  // On time: nothing to do.
  assert.equal(earlierStart(540, [30], [{ slot: "lunch", stayMin: 45 }], w), null);
  // Never before 06:00: a 12 h walk to breakfast cannot be fixed; 06:00 is the least late.
  assert.equal(earlierStart(420, [720], [{ slot: "breakfast", stayMin: 45 }], w), 360);
  assert.equal(earlierStart(360, [720], [{ slot: "breakfast", stayMin: 45 }], w), null);
  // Every meal, not only the first late one: breakfast 6 min late, dinner 111 min late
  // (seen on screen with Clementi, Whampoa, Changi Village and a 09:30 start).
  const day = [{ slot: "meal" as const, stayMin: 45 }, { slot: "meal" as const, stayMin: 45 }, { slot: "meal" as const, stayMin: 45 }];
  const legs = [6, 261, 354];
  const s = earlierStart(570, legs, day, w)!;
  assert.equal(schedule(s, legs, day, w).reduce((t, x) => t + x.lateMin, 0), 0);
  assert.equal(schedule(s + 5, legs, day, w).reduce((t, x) => t + x.lateMin, 0) > 0, true); // the latest such start
});

test("plan (D19): a late dinner gives a note and a fix with an earlier start", async () => {
  // Place a at km 0, then the dinner place at km 10 (about 2 h 20 min away). Start 18:00: dinner after 19:30.
  const places = [place("a", 0), place("d", 10, "dinner")];
  const p = await buildPlan(req(places, { manualOrder: true, settings: { ...DEFAULT_SETTINGS, restEveryKm: 99, startTime: "18:00" } }), LM, fakeRoute, fakeMatrix);
  const d = p.stops.find((s) => s.placeId === "d")!;
  assert.ok(d.time.lateMin > 0);
  assert.ok(p.notes.some((n) => n.startsWith("Pd: reached ") && n.endsWith("after the dinner window.")), p.notes.join(" | "));
  assert.ok(p.startHintMin !== null && p.startHintMin < 1080);
  assert.ok(p.notes.some((n) => n.startsWith(`Start at ${formatHHMM(p.startHintMin!)} to reach every meal in time, or `) && n.endsWith("drop a place or pick meal places closer together.")), p.notes.join(" | "));
  const p2 = await buildPlan(req(places, { manualOrder: true, settings: { ...DEFAULT_SETTINGS, restEveryKm: 99, startTime: formatHHMM(p.startHintMin!) } }), LM, fakeRoute, fakeMatrix);
  assert.equal(p2.lateMin, 0);
  assert.equal(p2.transitHint, null); // no late meal: no MRT or bus hint
});

test("plan (D19): a long late leg names an MRT or bus stop at both ends", async () => {
  // Manual order: lunch place at km 0, then dinner place at km 10 that is reached late.
  const places = [place("a", 0, "lunch"), place("d", 10, "dinner")];
  const p = await buildPlan(req(places, { manualOrder: true, settings: { ...DEFAULT_SETTINGS, restEveryKm: 99, startTime: "11:30", windows: { ...DEFAULT_SETTINGS.windows, dinner: { startMin: 720, endMin: 780 } } } }), LM, fakeRoute, fakeMatrix);
  assert.ok(p.notes.some((n) => /take the MRT or bus from West MRT to East MRT instead of the 2 h \d+ min walk from Pa to Pd/.test(n)), p.notes.join(" | "));
  // The Google Maps link for ride times: from the West MRT stop to the East MRT stop, by transit.
  const w = LM.layers.mrt.find((r) => r[2] === "West MRT")!, e = LM.layers.mrt.find((r) => r[2] === "East MRT")!;
  const f = (r: (typeof LM.layers.mrt)[number]) => `${r[1].toFixed(6)},${r[0].toFixed(6)}`;
  assert.deepEqual(p.transitHint, { from: "West MRT", to: "East MRT",
    url: `https://www.google.com/maps/dir/?api=1&origin=${f(w)}&destination=${f(e)}&travelmode=transit` });
});

test("plan (D19): a late meal with no earlier start keeps the later-start button", async () => {
  // Start 06:00 (the earliest suggested start), so no earlier start exists. The lunch place waits
  // until 11:30, then the dinner place (window 12:00–13:00) is reached late.
  const places = [place("a", 0, "lunch"), place("d", 10, "dinner")];
  const p = await buildPlan(req(places, { manualOrder: true, settings: { ...DEFAULT_SETTINGS, restEveryKm: 99, startTime: "06:00", windows: { ...DEFAULT_SETTINGS.windows, dinner: { startMin: 720, endMin: 780 } } } }), LM, fakeRoute, fakeMatrix);
  assert.ok(p.lateMin > 0);
  assert.ok(p.startHintMin !== null && p.startHintMin > 360, String(p.startHintMin));
  assert.ok(p.notes.includes(`Start at ${formatHHMM(p.startHintMin!)} instead, or add places before Pa.`), p.notes.join(" | "));
});

// D20: a fake router that cannot reach some points (like Changi Airport Exit B).
const NO_PATH = "Router: Connection between locations not found";
const failAt = (bad: LonLat[], msg = NO_PATH) => async (points: LonLat[]): Promise<Route> => {
  if (points.some((p) => bad.some((b) => distanceM(p, b) < 1))) throw new Error(msg);
  return fakeRoute(points);
};
const failMatrix = (bad: LonLat[]) => async (points: LonLat[]): Promise<Matrix> => {
  if (points.some((p) => bad.some((b) => distanceM(p, b) < 1))) throw new Error(NO_PATH);
  return fakeMatrix(points);
};
const BAD: LonLat = [lon(0.1), 1.3];
const LM2: Landmarks = { ...LM, layers: { ...LM.layers, exit: [[BAD[0], BAD[1], "Near Exit B"], [lon(0.2), 1.3, "Near Exit A"]] } };

test("plan (D20): a start or end the router cannot reach is skipped for the next nearest", async () => {
  const p = await buildPlan(req([place("a", 0)]), LM2, failAt([BAD]), failMatrix([BAD]));
  assert.equal(p.stops[0].name, "Near Exit A");
  assert.equal(p.stops[p.stops.length - 1].name, "Near Exit A");
  // The order finder (two places, suggested start) uses the same rule.
  const p2 = await buildPlan(req([place("a", 0), place("b", 0.2)]), LM2, failAt([BAD]), failMatrix([BAD]));
  assert.equal(p2.stops[0].name, "Near Exit A");
  // The start-only-at-MRT setting (suggestStart) too.
  const p3 = await buildPlan(req([place("a", 0)], { settings: { ...DEFAULT_SETTINGS, restEveryKm: 4, startMrtOnly: true } }), LM2, failAt([BAD]), failMatrix([BAD]));
  assert.equal(p3.stops[0].name, "Near Exit A");
});

test("plan (D20): other router errors still stop the plan; no reachable start gives a clear error", async () => {
  await assert.rejects(buildPlan(req([place("a", 0)]), LM2, failAt([BAD], "Router: boom"), fakeMatrix), /boom/);
  const a = place("a", 0);
  await assert.rejects(buildPlan(req([a]), LM2, failAt([a.at]), fakeMatrix), /No MRT station or bus stop near Pa that the router can reach for the start/);
  // A custom end the router cannot reach: the error names the stretch.
  const end = { name: "My end", at: [lon(3), 1.31] as LonLat, kind: "point" };
  await assert.rejects(buildPlan(req([a], { end: { mode: "custom", spot: end } }), LM2, failAt([end.at]), fakeMatrix), /The router finds no walking path between Pa and My end/);
});

test("plan (D20): a rest point the router cannot reach is left out with a note", async () => {
  const places = [place("a", 0), place("b", 6)];
  const opts = { manualOrder: true };
  const p = await buildPlan(req(places, opts), LM, fakeRoute, fakeMatrix);
  const rest = p.stops.find((s) => s.kind === "rest");
  assert.ok(rest, "the normal plan has a rest point");
  const p2 = await buildPlan(req(places, opts), LM, failAt([rest!.at]), fakeMatrix);
  assert.ok(!p2.stops.some((s) => s.kind === "rest" && s.name === rest!.name));
  assert.ok(p2.notes.includes(`Rest point ${rest!.name} left out: the router cannot reach it.`), p2.notes.join(" | "));
  assert.equal(p2.legs.length, p2.stops.length - 1);
});
