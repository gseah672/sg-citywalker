// D21 (1 December 2026): backup plans for a walk that is faster or slower than planned.
// All of it is worked out before the walk: on the walk there is only OsmAnd and the GPX file.
// 1. Slow-pace times: the same plan with N % more walking time (waits and stays unchanged).
// 2. Leave-by times: the latest time to leave a stop and still reach every later fixed meal
//    (Breakfast, Lunch or Dinner tag) in its window, at the planned pace.
// 3. Bail-out points: MRT exits (else bus stops) near each leg, to end the walk early.
// (4. Optional places: the time saved by a skip is worked out in plan.ts; it needs the router.)
import type { LonLat } from "./geo.ts";
import type { Landmarks, Row } from "./landmarks.ts";
import { nearAlong } from "./rest.ts";
import { type Meal, type StopSpec, type StopTime, type Windows, MEALS, schedule } from "./schedule.ts";

export const DEFAULT_SLOW_PCT = 20;
// Lateness up to this is "on time", as in the timeline (it rounds to whole minutes).
export const LATE_TOL_MIN = 0.5;

// 1. The plan's times with walking time scaled by (100 + slowPct) %.
export function slowTimes(startMin: number, legsMin: number[], stops: StopSpec[], w: Windows, slowPct: number): StopTime[] {
  const f = 1 + slowPct / 100;
  return schedule(startMin, legsMin.map((m) => m * f), stops, w);
}

export interface LeaveBy {
  min: number; // latest departure (whole minutes)
  stop: number; // index of the fixed meal stop that sets it
  meal: Meal;
}

const isFixedMeal = (s: StopSpec): s is StopSpec & { slot: Meal } => (MEALS as string[]).includes(s.slot);

// 2. For each stop: the latest departure (1 min steps, up to maxMin after the planned one) at
// which no later fixed meal is late, at the planned pace. Every minute from the planned
// departure up to the result works too. Only fixed meals that the plan reaches in time count;
// a "meal" stop has no deadline. null: no such meal after this stop, or no limit within maxMin.
// The end stop always gets null.
export function leaveByTimes(startMin: number, legsMin: number[], stops: StopSpec[], w: Windows, maxMin = 720): (LeaveBy | null)[] {
  const plan = schedule(startMin, legsMin, stops, w);
  return stops.map((_, i) => {
    const targets = stops.map((s, j) => j).filter((j) => j > i && isFixedMeal(stops[j]) && plan[j].lateMin <= LATE_TOL_MIN);
    if (!targets.length) return null;
    const from = Math.floor(plan[i].departMin);
    for (let d = from; d <= from + maxMin; d++) {
      const rest = schedule(d, legsMin.slice(i + 1), stops.slice(i + 1), w);
      const j = targets.find((j) => rest[j - i - 1].lateMin > LATE_TOL_MIN);
      if (j !== undefined) {
        // Leaving at d makes stop j late; d - 1 is the last good minute. Never before the
        // departure the timeline shows (rounded): that one is within LATE_TOL_MIN.
        return d > from ? { min: Math.max(d - 1, Math.round(plan[i].departMin)), stop: j, meal: stops[j].slot as Meal } : null;
      }
    }
    return null;
  });
}

// 3. Bail-out points along a leg.
export const BAIL_MIN_LEG_M = 1500; // a shorter leg needs none: the next stop is close (about 20 min)
export const BAIL_MRT_M = 800; // MRT exit at most this far from the path (straight line)
export const BAIL_BUS_M = 300; // bus stop at most this far from the path
export const BAIL_MAX = 3;
export const BAIL_END_M = 300; // a point this close (along the path) to either end of the leg: the stop is the exit

export interface BailPoint {
  name: string;
  kind: "mrt" | "bus";
  at: LonLat;
  alongM: number; // distance along the leg of the nearest path point
  offM: number; // straight-line distance from the path
}

// MRT/LRT exits, plus stations with no exit in the LTA list (as in suggestStart).
function mrtRows(lm: Landmarks): Row[] {
  const exits = lm.layers.exit ?? [];
  const withExits = new Set(exits.map((r) => station(r[2])));
  return [...exits, ...lm.layers.mrt.filter((r) => !withExits.has(station(r[2])))];
}

const station = (name: string) => name.replace(/ Exit \S+$/, "");

// Up to BAIL_MAX MRT stations within BAIL_MRT_M of the path (the nearest exit of each, the
// nearest stations first), in walking order. With no MRT: up to BAIL_MAX bus stops within
// BAIL_BUS_M, the ones nearest to 1/4, 1/2 and 3/4 of the leg.
export function bailOuts(line: LonLat[], lengthM: number, lm: Landmarks): BailPoint[] {
  if (lengthM < BAIL_MIN_LEG_M || line.length < 2) return [];
  // Near either end of the leg, the stop there is the way out (it can be the start exit itself).
  const atEnd = (p: { alongM: number }) => p.alongM < BAIL_END_M || p.alongM > lengthM - BAIL_END_M;
  // kind = the point's own name, so nearAlong merges nothing; then the nearest exit per station.
  const mrt = nearAlong(line, mrtRows(lm).map((r) => ({ name: r[2], at: [r[0], r[1]] as LonLat, kind: r[2] })), BAIL_MRT_M);
  // A station with an exit at either end is that stop's own station: none of its exits.
  const endStations = new Set(mrt.filter(atEnd).map((p) => station(p.name)));
  const best = new Map<string, BailPoint>();
  for (const p of mrt) {
    if (endStations.has(station(p.name))) continue;
    const b = best.get(station(p.name));
    if (!b || p.offM < b.offM) best.set(station(p.name), { name: p.name, kind: "mrt", at: p.at, alongM: p.alongM, offM: p.offM });
  }
  if (best.size) {
    return [...best.values()].sort((a, b) => a.offM - b.offM).slice(0, BAIL_MAX).sort((a, b) => a.alongM - b.alongM);
  }
  const bus = nearAlong(line, lm.layers.bus.map((r) => ({ name: r[2], at: [r[0], r[1]] as LonLat, kind: "bus" })), BAIL_BUS_M)
    .filter((p) => !atEnd(p));
  if (!bus.length) return [];
  const len = Math.max(lengthM, ...bus.map((p) => p.alongM));
  const out: BailPoint[] = [];
  for (const q of [0.25, 0.5, 0.75]) {
    const p = bus.reduce((a, b) => (Math.abs(b.alongM - q * len) < Math.abs(a.alongM - q * len) ? b : a));
    if (!out.some((o) => o.name === p.name && o.alongM === p.alongM)) {
      out.push({ name: p.name, kind: "bus", at: p.at, alongM: p.alongM, offM: p.offM });
    }
  }
  return out.sort((a, b) => a.alongM - b.alongM);
}
