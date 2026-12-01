import { test } from "node:test";
import assert from "node:assert/strict";
import { type LonLat, distanceM, lineLengthM } from "./geo.ts";
import type { Landmarks } from "./landmarks.ts";
import { bailOuts, leaveByTimes, slowTimes } from "./contingency.ts";
import { DEFAULT_SETTINGS, buildPlan, type Place } from "./plan.ts";
import { buildGpx, checkLines } from "./gpx.ts";
import type { Matrix, Route } from "./router.ts";

const W = DEFAULT_SETTINGS.windows; // lunch 11:30-13:30 (690-810)
const lon = (km: number) => 103.8 + km * 0.009;

test("slow pace adds N % to walking time only", () => {
  const t = slowTimes(540, [0, 60, 30], [{ slot: "any", stayMin: 0 }, { slot: "any", stayMin: 20 }, { slot: "any", stayMin: 0 }], W, 20);
  assert.equal(t[1].arriveMin, 540 + 72);
  assert.equal(t[2].arriveMin, 540 + 72 + 20 + 36);
});

test("leave-by: latest departure that still reaches a later fixed meal in its window", () => {
  const stops = [{ slot: "any" as const, stayMin: 0 }, { slot: "any" as const, stayMin: 20 }, { slot: "lunch" as const, stayMin: 45 }];
  // Start 10:00, A at 10:30-10:50, Lunch reached 11:50 (in the window, ends 13:30).
  const lb = leaveByTimes(600, [0, 30, 60], stops, W);
  assert.deepEqual(lb[0], { min: 810 - 60 - 20 - 30, stop: 2, meal: "lunch" }); // 11:40
  assert.deepEqual(lb[1], { min: 810 - 60, stop: 2, meal: "lunch" }); // 12:30
  assert.equal(lb[2], null); // nothing after the last stop
  // A "meal" stop has no deadline.
  assert.deepEqual(leaveByTimes(600, [0, 30, 60], [stops[0], stops[1], { slot: "meal", stayMin: 45 }], W), [null, null, null]);
  // A meal the plan already reaches late gives no leave-by time.
  assert.deepEqual(leaveByTimes(600, [0, 30, 300], stops, W), [null, null, null]);
});

test("leave-by: a wait before an earlier meal absorbs a late start", () => {
  // Lunch at 11:00 waits 30 min; dinner (17:30-19:30) after a 300 min walk.
  const stops = [{ slot: "any" as const, stayMin: 0 }, { slot: "lunch" as const, stayMin: 45 }, { slot: "dinner" as const, stayMin: 45 }];
  const lb = leaveByTimes(600, [0, 60, 300], stops, W);
  // From lunch: leave by 19:30 - 300 min = 14:30.
  assert.deepEqual(lb[1], { min: 870, stop: 2, meal: "dinner" });
  // From the start, lunch sets it (d + 60 <= 13:30, so 12:30); dinner alone allows 12:45.
  assert.deepEqual(lb[0], { min: 750, stop: 1, meal: "lunch" });
  // Without lunch's own limit (a wide window), the 30 min wait absorbs a late start: the
  // dinner limit is 12:45, not 14:30 - 45 - 60 + 30.
  const wide = { ...W, lunch: { startMin: 690, endMin: 900 } };
  assert.deepEqual(leaveByTimes(600, [0, 60, 300], stops, wide)[0], { min: 765, stop: 2, meal: "dinner" });
});

test("leave-by: never before the shown departure; a meal under 0.5 min late still counts", () => {
  const stops = [{ slot: "any" as const, stayMin: 0 }, { slot: "any" as const, stayMin: 0 }, { slot: "lunch" as const, stayMin: 45 }];
  // A departs 10:00.6 (shown 10:01); lunch reached 810.4 (0.4 min late: shown on time).
  // Leaving at 10:01 is 0.8 min late, so the scan's last good minute is 10:00; the shown 10:01 is kept.
  const lb = leaveByTimes(600, [0, 0.6, 209.8], stops, W);
  assert.deepEqual(lb[1], { min: 601, stop: 2, meal: "lunch" });
});

const LM: Landmarks = {
  source: "test",
  layers: {
    mrt: [[lon(9), 1.3, "Far MRT"]],
    exit: [[lon(1), 1.302, "Alpha Exit 1"], [lon(1.1), 1.301, "Alpha Exit 2"], [lon(4), 1.31, "Beta Exit 1"]],
    bus: [[lon(1.2), 1.3005, "Bus 1"], [lon(2.5), 1.301, "Bus 2"], [lon(3.8), 1.3, "Bus 3"], [lon(4.5), 1.3, "Bus 4"], [lon(2), 1.31, "Far Bus"]],
    toilet: [], water: [], food: [], shelter: [], supermarket: [], voiddeck: [], pavilion: [],
  },
  places: [],
};
const line = (a: number, b: number): LonLat[] => Array.from({ length: 51 }, (_, i) => [lon(a + ((b - a) * i) / 50), 1.3]);

test("bail-out: nearest exit of each MRT station within 800 m, none on a short leg", () => {
  const l = line(0, 5);
  const b = bailOuts(l, lineLengthM(l), LM);
  assert.deepEqual(b.map((p) => p.name), ["Alpha Exit 2"]); // Beta is about 1.1 km off
  assert.equal(b[0].kind, "mrt");
  assert.ok(Math.abs(b[0].alongM - 1100) < 30 && b[0].offM < 130);
  const short = line(0.5, 1.3);
  assert.deepEqual(bailOuts(short, lineLengthM(short), LM), []);
});

test("bail-out: no other exit of the station at the leg's own end", () => {
  const lm = { ...LM, layers: { ...LM.layers, exit: [...LM.layers.exit, [lon(1.5), 1.3005, "Alpha Exit 3"] as [number, number, string]] } };
  const l = line(1, 5); // starts at Alpha Exit 1; Alpha Exit 3 is about 450 m along
  // No Alpha exit; Beta is about 1.1 km off, so the bus stops are used.
  assert.deepEqual(bailOuts(l, lineLengthM(l), lm).map((p) => p.name), ["Bus 2", "Bus 3"]);
});

test("bail-out: with no MRT near, bus stops near 1/4, 1/2 and 3/4 of the leg", () => {
  const noMrt = { ...LM, layers: { ...LM.layers, exit: [], mrt: [] } };
  const l = line(0, 5);
  assert.deepEqual(bailOuts(l, lineLengthM(l), noMrt).map((p) => p.name), ["Bus 1", "Bus 2", "Bus 3"]);
});

// Plan-level: a fake router (straight line, 72 m per minute), as in plan.test.ts.
async function fakeRoute(points: LonLat[]): Promise<Route> {
  const [a, b] = points;
  const ln: LonLat[] = Array.from({ length: 51 }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / 50, a[1] + ((b[1] - a[1]) * i) / 50]);
  const d = lineLengthM(ln);
  return { distanceM: d, timeMin: d / 72, line: ln };
}
async function fakeMatrix(points: LonLat[]): Promise<Matrix> {
  const meters = points.map((a) => points.map((b) => distanceM(a, b)));
  return { meters, minutes: meters.map((row) => row.map((m) => m / 72)) };
}
const PLM: Landmarks = { ...LM, layers: { ...LM.layers, mrt: [[lon(-0.3), 1.3, "West MRT"], [lon(6.3), 1.3, "East MRT"]] } };
const P = (id: string, km: number, extra: Partial<Place> = {}): Place => ({ id, name: `P${id}`, at: [lon(km), 1.3], slot: "any", stayMin: 20, ...extra });

test("plan: an optional place shows what a skip saves; slow-pace times; GPX notes and bail-out points", async () => {
  const places = [P("A", 1), P("B", 3, { optional: true, at: [lon(3), 1.309] }), P("C", 5, { slot: "lunch", stayMin: 45 })];
  const plan = await buildPlan({
    places, manualOrder: true, start: { mode: "suggest" }, end: { mode: "suggest" },
    settings: { ...DEFAULT_SETTINGS, startTime: "09:00", restEveryKm: 0 }, noRestStretches: [],
  }, PLM, fakeRoute, fakeMatrix);
  const b = plan.stops[2];
  assert.equal(b.name, "PB");
  assert.equal(b.optional, true);
  // Via B: two legs of about 2.2 km (1 km off the line) plus the 20 min stay; direct: 4 km.
  const viaM = distanceM(places[0].at, places[1].at) + distanceM(places[1].at, places[2].at);
  const directM = distanceM(places[0].at, places[2].at);
  assert.ok(Math.abs(b.check!.skip!.saveM - (viaM - directM)) < 20);
  assert.ok(Math.abs(b.check!.skip!.saveMin - ((viaM - directM) / 72 + 20)) < 1);
  // Slow pace: 20 % more walking time, so a later arrival at A.
  const a = plan.stops[1];
  assert.ok(a.check!.slowArriveMin > a.time.arriveMin);
  // A start 100 m away: the slow time rounds to the same minute, so no slow line.
  assert.ok(!checkLines(a, 20).some((x) => x.startsWith("Slow pace")));
  assert.equal(plan.slowPct, 20);
  // Leave-by at A: lunch window ends 13:30.
  assert.equal(a.check!.leaveBy?.name, "PC");
  assert.equal(a.check!.leaveBy?.meal, "lunch");
  assert.equal(plan.stops[0].check!.leaveBy?.name, "PC");
  // Lines and GPX.
  assert.ok(checkLines(b, 20).some((x) => /^Optional: a skip saves \d+ min$/.test(x)));
  const g = buildGpx(plan, "Day", new Date());
  assert.match(g, /<name>2 PB<\/name><desc>Arrive \d\d:\d\d, leave \d\d:\d\d\. Slow pace: arrive \d\d:\d\d\. Leave by \d\d:\d\d \((\d+ h )?\d+ min spare\) for Lunch at PC\. Optional: a skip saves \d+ min<\/desc>/);
  // Bail-out: Beta (about 550 m off) on the PB to PC leg. Alpha is next to PA (the start exit and
  // Exit 1 at km 0.0 of the PA to PB leg): the stop is the way out there.
  const bails = [...g.matchAll(/<name>Bail out: ([^<]*)<\/name><desc>([^<]*)<\/desc><type>bailout<\/type>/g)].map((m) => `${m[1]}: ${m[2]}`);
  const endAt = plan.stops[plan.stops.length - 1].at;
  const url = `https://www.google.com/maps/dir/?api=1&amp;destination=${endAt[1].toFixed(6)},${endAt[0].toFixed(6)}&amp;travelmode=transit`;
  assert.deepEqual(bails, [`Beta Exit 1: MRT, about 550 m off the path at km 0.8 of leg 3. Train or bus from where you are to ${plan.stops[plan.stops.length - 1].name}: ${url}`]);
});

test("plan: slow pace 0 shows no slow times", async () => {
  const plan = await buildPlan({
    places: [P("A", 1)], manualOrder: true, start: { mode: "suggest" }, end: { mode: "suggest" },
    settings: { ...DEFAULT_SETTINGS, slowPct: 0 }, noRestStretches: [],
  }, PLM, fakeRoute, fakeMatrix);
  assert.deepEqual(checkLines(plan.stops[1], plan.slowPct), []);
});
