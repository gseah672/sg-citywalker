// Builds the day plan: order, start, end, extra rest points, legs, times and Google Maps links.
import { type LonLat, distanceM } from "./geo.ts";
import { type Landmarks, type Spot, restSpots, servicePoints, suggestStart, suggestTransit } from "./landmarks.ts";
import { findOrder } from "./order.ts";
import { type NearPoint, cutsFor, nearAlong, pickRests, spotKey } from "./rest.ts";
import { type Meal, type Slot, type StopSpec, type StopTime, type Windows, earlierStart, formatHHMM, laterStart, parseHHMM, schedule } from "./schedule.ts";
import { legUrl, transitUrl } from "./gmaps.ts";
import { addMeals } from "./meal.ts";
import { type TrailWalk, findTrail, trailPieces, trailWalk } from "./trail.ts";
import { type BailPoint, DEFAULT_SLOW_PCT, LATE_TOL_MIN, bailOuts, leaveByTimes, slowTimes } from "./contingency.ts";
import type { Matrix, Route, RouteOptions } from "./router.ts";

export interface Place {
  id: string;
  name: string;
  at: LonLat;
  slot: Slot;
  stayMin: number;
  optional?: boolean; // D21: a place to skip when running late
  trail?: boolean; // C1: a named trail from search: walked end to end (trail.ts)
}

export type StartChoice = { mode: "suggest" } | { mode: "custom"; spot: Spot };
export type EndChoice = { mode: "suggest" } | { mode: "same" } | { mode: "custom"; spot: Spot };

// The router's walking speed on normal paths: GraphHopper's foot MEAN_SPEED (5 km/h).
// Its hike profile caps easy trails at 4 km/h, hard trails at 1.5 km/h; steps are 2 km/h.
// The user's speed scales all of these by speedKmh / ROUTER_KMH, so slower paths stay slower.
export const ROUTER_KMH = 5;
export const MIN_KMH = 1;
export const MAX_KMH = 10;

// 5 km/h -> "12:00" (minutes:seconds per km).
export function minPerKm(kmh: number): string {
  const sec = Math.round(3600 / kmh);
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
}

// "12:00", "12" or "12.5" (minutes per km) -> km/h; null if not a pace from 1 to 10 km/h.
export function parseMinPerKm(text: string): number | null {
  const t = text.trim();
  const m = /^(\d{1,2})(?::([0-5]\d))?$/.exec(t);
  const min = m ? Number(m[1]) + Number(m[2] ?? 0) / 60 : /^\d{1,2}\.\d+$/.test(t) ? Number(t) : NaN;
  if (!(min > 0)) return null;
  const kmh = 60 / min;
  return kmh >= MIN_KMH && kmh <= MAX_KMH ? kmh : null;
}

export interface Settings {
  startTime: string; // "HH:MM"
  windows: Windows;
  mealStayMin: number;
  otherStayMin: number;
  restStayMin: number;
  restEveryKm: number;
  speedKmh: number; // walking speed on normal paths (D10 changed); trails and steps scale by the same ratio
  rain: boolean;
  trails: boolean; // D17: prefer mapped walking routes x3
  startMrtOnly: boolean; // true: suggested start is always an MRT exit; false: MRT exit within 1 km, else a bus stop
  slowPct: number; // D21: slow-pace times use this much more walking time (0: none shown)
}

// D19: a suggested earlier start is never before 06:00.
export const EARLIEST_START_MIN = 360;

export const DEFAULT_SETTINGS: Settings = {
  startTime: "09:00",
  windows: { breakfast: { startMin: 420, endMin: 570 }, lunch: { startMin: 690, endMin: 810 }, dinner: { startMin: 1050, endMin: 1170 } },
  mealStayMin: 45,
  otherStayMin: 20,
  restStayMin: 10,
  restEveryKm: 4,
  speedKmh: ROUTER_KMH,
  rain: false,
  trails: true,
  startMrtOnly: true,
  slowPct: DEFAULT_SLOW_PCT,
};

// D24: "meal" is a suggested meal stop (meal.ts): a hawker centre the planner adds, slot = its meal.
export type StopKind = "start" | "place" | "rest" | "via" | "meal" | "end";

// D22 (1 December 2026): a park detour that fills a long wait before a meal (park.ts finds it).
// A "via" stop: walked through, no stay time. It comes right before the place beforeId, after
// any earlier via stops of that place (the list order is the walking order).
// With exitAt (a park with an outline): the walk enters the park at `at` and leaves it at
// exitAt, so it goes through the park; the plan gets two via stops ("in" and "out").
export interface Via {
  id: string;
  name: string;
  at: LonLat;
  exitAt?: LonLat;
  beforeId: string; // id of the place it comes before
  // The stop the walk into that place came from when the via was found (park.ts fromKey). When
  // it changes (a new order, a new start), the park is searched again (park.ts refitVias).
  afterKey?: string;
}

export interface PlanStop {
  kind: StopKind;
  name: string;
  at: LonLat;
  slot: Slot;
  placeId?: string;
  restKind?: string;
  stretchKey?: string; // rest stops: the stretch they belong to (used to remove them)
  optional?: boolean; // D21
  viaId?: string; // D22: via stops (used to remove them)
  viaPart?: "in" | "out"; // D22: enter or leave the park (a via with exitAt); C1: enter or leave the trail
  trail?: boolean; // C1: a via stop of a trail walk (placeId is the trail's place id)
  time: StopTime;
  check?: StopCheck; // D21
}

// D21: backup plans for a faster or slower walk (contingency.ts).
export interface StopCheck {
  slowArriveMin: number; // arrival at the slow pace
  leaveBy: { min: number; name: string; meal: Meal } | null; // latest departure for a later fixed meal
  skip?: { saveMin: number; saveM: number } | null; // optional place: what a skip saves (null: unknown)
}

export interface PlanLeg {
  distanceM: number;
  timeMin: number; // after the pace factor
  line: LonLat[];
  via: LonLat[];
  url: string;
  near: NearPoint[]; // toilets and water points along the leg (D7)
  bail?: BailPoint[]; // D21: MRT exits or bus stops to end the walk early
  climbM?: number | null; // feature 3: climb in m, rounded to 5 (elevation.ts); null outside the height grid
}

export interface Plan {
  stops: PlanStop[]; // stops[i+1] is reached by legs[i]
  legs: PlanLeg[];
  totalM: number;
  walkMin: number;
  lateMin: number;
  orderIds: string[]; // place ids in visiting order
  notes: string[];
  startHintMin: number | null; // D15/D19: a later start (long wait) or an earlier start (late meal)
  transitHint: { from: string; to: string; url: string } | null; // D19: the MRT or bus hint, with a Google Maps link for ride times
  slowPct?: number; // D21
  slowFinishMin?: number; // D21: arrival at the end at the slow pace
  climbM?: number | null; // feature 3: day climb in m (elevation.ts); undefined until the height grid is loaded
}

export interface PlanRequest {
  places: Place[];
  manualOrder: boolean; // true: keep places in the given order
  start: StartChoice;
  end: EndChoice;
  settings: Settings;
  noRestStretches: string[]; // stretch keys where the user removed the extra rest points
  vias?: Via[]; // D22
  noMeals?: Meal[]; // D24: meals whose suggested meal stop the user removed
}

// through (C1): points the leg into this stop goes through (the trail between Enter and Leave).
export type StopDraft = Omit<PlanStop, "time"> & { stayMin: number; through?: LonLat[] };

export type RouteFn = (points: LonLat[], opt: RouteOptions) => Promise<Route>;
export type MatrixFn = (points: LonLat[], opt: RouteOptions) => Promise<Matrix>;

export function stretchKey(a: { name: string; at: LonLat }, b: { name: string; at: LonLat }): string {
  return `${a.name}@${a.at[0].toFixed(4)},${a.at[1].toFixed(4)}>${b.name}@${b.at[0].toFixed(4)},${b.at[1].toFixed(4)}`;
}

// D20: the router's answer when a point is in a part of the walking network that is cut off
// from the rest (seen: Changi Airport Exit B), or is too far from any path.
export function isNoConnection(e: unknown): boolean {
  return /Connection between locations not found|Cannot find point/i.test(String((e as Error)?.message ?? e));
}
const MAX_TRIES = 5;
// D15: a wait longer than this before a meal gets a note and a fix.
export const LONG_WAIT_MIN = 30;

export async function buildPlan(req: PlanRequest, lm: Landmarks, routeFn: RouteFn, matrixFn: MatrixFn): Promise<Plan> {
  const { places, settings: s } = req;
  const pickStart = s.startMrtOnly ? suggestStart : suggestTransit;
  if (places.length === 0) throw new Error("Add at least one place.");
  const opt: RouteOptions = { rain: s.rain, trails: s.trails };
  // D20: the nearest suggested start (toStop) or end (from the stop) that the router can reach.
  // A point it cannot reach is skipped; the next nearest is tried, up to MAX_TRIES points.
  type Pick = (lm: Landmarks, p: LonLat, skip?: (x: Spot) => boolean) => Spot | null;
  const reachable = async (pick: Pick, at: LonLat, toStop: boolean): Promise<{ spot: Spot; route: Route } | null> => {
    const bad = new Set<string>();
    for (let k = 0; k < MAX_TRIES; k++) {
      const spot = pick(lm, at, (x) => bad.has(spotKey(x)));
      if (!spot) return null;
      try {
        return { spot, route: await routeFn(toStop ? [spot.at, at] : [at, spot.at], opt) };
      } catch (e) {
        if (!isNoConnection(e)) throw e;
        bad.add(spotKey(spot));
      }
    }
    return null;
  };
  const noReach = (name: string, what: string) =>
    new Error(`No MRT station or bus stop near ${name} that the router can reach for the ${what}. Pick your own ${what} on the map`);
  const starts = new Map<string, { spot: Spot; route: Route } | null>();
  const startFor = async (p: Place) => {
    if (!starts.has(p.id)) starts.set(p.id, await reachable(pickStart, p.at, true));
    return starts.get(p.id)!;
  };
  const paced = (min: number) => (min * ROUTER_KMH) / s.speedKmh;
  const startMin = parseHHMM(s.startTime);
  const notes: string[] = [];
  const restMin = (m: number) => (s.restEveryKm > 0 ? cutsFor(m, s.restEveryKm * 1000).length * s.restStayMin : 0);

  // 1. Order.
  let ordered = places;
  if (!req.manualOrder && places.length > 1) {
    const pts: LonLat[] = places.map((p) => p.at);
    let startNode: number | undefined, endNode: number | undefined;
    if (req.start.mode === "custom") { startNode = pts.length; pts.push(req.start.spot.at); }
    if (req.end.mode === "custom") { endNode = pts.length; pts.push(req.end.spot.at); }
    // Leg minutes as the timeline will count them: pace factor plus the extra rest points
    // that a leg of this length gets (so a meal is not reached late once rests are added).
    const mx = await matrixFn(pts, opt);
    const minutes = mx.minutes.map((row, a) => row.map((min, b) => paced(min) + restMin(mx.meters[a][b])));
    // Suggested start: the walk from each place's suggested start point, counted when that place is first.
    let startLegMin: number[] | undefined;
    if (req.start.mode !== "custom") {
      startLegMin = await Promise.all(places.map(async (p) => {
        const r = await startFor(p);
        return r ? paced(r.route.timeMin) : 0;
      }));
    }
    const r = findOrder({
      minutes,
      places: places.map((p) => ({ slot: p.slot, stayMin: p.stayMin })),
      startNode,
      endNode,
      returnToFirst: req.end.mode === "same",
      startLegMin,
      startMin,
      windows: s.windows,
    });
    ordered = r.order.map((i) => places[i]);
  }

  // 2. Start and end.
  const first = ordered[0], last = ordered[ordered.length - 1];
  // C1: the walk along each trail stop. It enters at the trail end nearest the stop before
  // (a trail before it: that trail's Leave point). First with a suggested start: see trail.ts.
  const walks = new Map<string, TrailWalk>();
  let prevAt: LonLat | null = req.start.mode === "custom" ? req.start.spot.at : null;
  ordered.forEach((p, k) => {
    const row = p.trail ? findTrail(lm, p) : null;
    if (!row) { prevAt = p.at; return; }
    const pieces = trailPieces(row);
    if (!pieces.length) { prevAt = p.at; return; }
    const after = k + 1 < ordered.length ? ordered[k + 1].at : req.end.mode === "custom" ? req.end.spot.at : null;
    const w = trailWalk(pieces, prevAt, after);
    walks.set(p.id, w);
    prevAt = w.leave;
    if (w.pieces > 1) notes.push(`${p.name}: the map data has the trail in ${w.pieces} pieces that do not join; the route links them by the nearest walking path.`);
  });
  const firstAt = walks.get(first.id)?.enter ?? first.at;
  const lastAt = walks.get(last.id)?.leave ?? last.at;
  const startSpot = req.start.mode === "custom" ? req.start.spot
    : (walks.has(first.id) ? await reachable(pickStart, firstAt, true) : await startFor(first))?.spot;
  if (!startSpot) throw noReach(first.name, "start");
  const endSpot =
    req.end.mode === "custom" ? req.end.spot : req.end.mode === "same" ? startSpot
      : (await reachable(suggestTransit, lastAt, false))?.spot;
  if (!endSpot) throw noReach(last.name, "end");

  type Draft = StopDraft;
  // D22: via stops go right before their place (a via of a removed place is left out).
  const viasBefore = (id: string) => (req.vias ?? []).filter((v) => v.beforeId === id)
    .flatMap((v): Draft[] => {
      const d: Draft = { kind: "via", name: v.name, at: v.at, slot: "any", viaId: v.id, stayMin: 0 };
      return v.exitAt ? [{ ...d, viaPart: "in" }, { ...d, at: v.exitAt, viaPart: "out" }] : [d];
    });
  const main: Draft[] = [
    { kind: "start", name: startSpot.name, at: startSpot.at, slot: "any", restKind: startSpot.kind, stayMin: 0 },
    ...ordered.flatMap((p): Draft[] => {
      const w = walks.get(p.id);
      // C1: a trail is two via stops; the leg into "out" goes through the trail.
      if (w) {
        const d: Draft = { kind: "via", name: p.name, at: w.enter, slot: "any", placeId: p.id, trail: true, viaPart: "in", stayMin: 0 };
        return [...viasBefore(p.id), d, { ...d, at: w.leave, viaPart: "out", through: w.through }];
      }
      return [...viasBefore(p.id),
        { kind: "place", name: p.name, at: p.at, slot: p.slot, placeId: p.id, stayMin: p.stayMin, ...(p.optional ? { optional: true } : {}) }];
    }),
    { kind: "end", name: endSpot.name, at: endSpot.at, slot: "any", restKind: endSpot.kind, stayMin: 0 },
  ];

  // 3. Route each stretch; add extra rest points where a stretch is longer than N km.
  const spots = restSpots(lm);
  const taken = new Set<string>();
  const stops: Draft[] = [main[0]];
  const legs: { route: Route }[] = [];
  const everyM = s.restEveryKm * 1000;
  for (let i = 0; i < main.length - 1; i++) {
    const a = main[i], b = main[i + 1];
    const noPath = (e: unknown) => {
      // D20: name the stretch (for example a place, or a start picked by hand, in a cut-off area).
      throw isNoConnection(e) ? new Error(`The router finds no walking path between ${a.name} and ${b.name}`) : e;
    };
    // C1: the trail walk goes through the points along the trail. If the router cannot reach
    // one of them, the walk goes from Enter to Leave by the router's own path (with a note).
    const r = b.through?.length
      ? await routeFn([a.at, ...b.through, b.at], opt).catch(async (e) => {
        if (!isNoConnection(e)) throw e;
        notes.push(`${b.name}: the router cannot follow the whole trail; the walk goes from its Enter point to its Leave point by the router's own path.`);
        return routeFn([a.at, b.at], opt).catch(noPath);
      })
      : await routeFn([a.at, b.at], opt).catch(noPath);
    const key = stretchKey(a, b);
    // C1: no extra rest points inside a trail walk (a rest point off the trail would leave it).
    if (b.trail && b.viaPart === "out") {
      if (everyM > 0 && r.distanceM > everyM) notes.push(`${b.name}: no extra rest points inside the ${(r.distanceM / 1000).toFixed(1)} km trail walk.`);
    } else if (everyM > 0 && r.distanceM > everyM && !req.noRestStretches.includes(key)) {
      const picks = pickRests(r.line, everyM, spots, taken);
      const rests: Draft[] = [];
      const restLegs: Route[] = [];
      let prev: Draft = a;
      for (const pk of picks) {
        if (!pk.spot) {
          notes.push(`No rest place within 500 m at km ${(pk.cutM / 1000).toFixed(1)} between ${a.name} and ${b.name}.`);
          continue;
        }
        taken.add(spotKey(pk.spot));
        const rest: Draft = {
          kind: "rest", name: pk.spot.name, at: pk.spot.at, slot: "any", restKind: pk.spot.kind,
          stretchKey: key, stayMin: s.restStayMin,
        };
        // D20: a rest point the router cannot reach is left out.
        try {
          restLegs.push(await routeFn([prev.at, rest.at], opt));
        } catch (e) {
          if (!isNoConnection(e)) throw e;
          notes.push(`Rest point ${rest.name} left out: the router cannot reach it.`);
          continue;
        }
        rests.push(rest);
        prev = rest;
      }
      if (rests.length) {
        restLegs.push(await routeFn([prev.at, b.at], opt));
        restLegs.forEach((route, k) => { legs.push({ route }); stops.push(k < rests.length ? rests[k] : b); });
        continue;
      }
    }
    legs.push({ route: r });
    stops.push(b);
  }

  // 3b. D24: a suggested meal stop for a meal window with no place to eat.
  await addMeals(stops, legs, {
    lm, paced, startMin, settings: s, noMeals: req.noMeals ?? [], notes,
    route: (pts) => routeFn(pts, opt).catch((e) => { if (isNoConnection(e)) return null; throw e; }),
  });

  // 4. Times.
  const legMin = legs.map((l) => paced(l.route.timeMin));
  const specs: StopSpec[] = stops.map((d) => ({ slot: d.slot, stayMin: d.stayMin }));
  const times = schedule(startMin, [0, ...legMin], specs, s.windows);
  const lateMin = times.reduce((t, x) => t + x.lateMin, 0);
  const legsIn = [0, ...legMin];
  // Late for a meal (D19, 1 December 2026): a note per stop, then one fix for the first one.
  stops.forEach((d, i) => {
    if (times[i].lateMin <= 0) return;
    // D22: a park detour sized for an earlier plan can make the place late.
    const via = i > 0 && stops[i - 1].kind === "via" && stops[i - 1].viaId ? " A park detour comes before it: remove it (✕) to arrive sooner." : "";
    notes.push(`${d.name}: reached ${dur(times[i].lateMin)} after the ${times[i].meal} window.${via}`);
  });
  const lastLate = times.reduce((k, t, i) => (t.lateMin > 0 ? i : k), -1);
  const earlierMin = lastLate >= 0 ? earlierStart(startMin, legsIn, specs, s.windows, EARLIEST_START_MIN) : null;
  let transitHint: Plan["transitHint"] = null;
  if (lastLate >= 0) {
    const fixes: string[] = [];
    if (earlierMin !== null) {
      const left = schedule(earlierMin, legsIn, specs, s.windows).reduce((t, x) => t + x.lateMin, 0);
      fixes.push(left === 0 ? `start at ${formatHHMM(earlierMin)} to reach every meal in time`
        : `start at ${formatHHMM(earlierMin)} (late time drops to ${dur(left)})`);
    }
    // No transit router: for the longest walk between two places (or the start) up to the last
    // late meal, name the nearest MRT exit or bus stop at both ends.
    // C1: trail via stops count as ends; the walk along the trail itself is never the one replaced.
    const ends = stops.map((d, i) => (d.kind === "rest" || (d.kind === "via" && !d.trail) ? -1 : i)).filter((i) => i >= 0 && i <= lastLate);
    let from = -1, to = -1, longest = 0;
    for (let j = 1; j < ends.length; j++) {
      if (stops[ends[j]].trail && stops[ends[j]].viaPart === "out") continue;
      const m = legMin.slice(ends[j - 1], ends[j]).reduce((t, x) => t + x, 0);
      if (m > longest) { longest = m; from = ends[j - 1]; to = ends[j]; }
    }
    const ta = longest > 30 ? suggestTransit(lm, stops[from].at) : null;
    const tb = ta ? suggestTransit(lm, stops[to].at) : null;
    if (ta && tb && ta.name !== tb.name) {
      transitHint = { from: ta.name, to: tb.name, url: transitUrl(tb.at, ta.at) };
      fixes.push(`take the MRT or bus from ${ta.name} to ${tb.name} instead of the ${dur(longest)} walk from ${stops[from].name} to ${stops[to].name}`);
    }
    fixes.push("drop a place or pick meal places closer together");
    const cap = (x: string) => x[0].toUpperCase() + x.slice(1);
    notes.push(`${cap(fixes.join(", or "))}.`);
  }
  // D15 (changed 1 December 2026): warn about a wait longer than 30 min before a meal, with a fix.
  const laterMin = laterStart(startMin, legsIn, specs, s.windows, LONG_WAIT_MIN);
  const firstLong = times.findIndex((t) => t.waitMin > LONG_WAIT_MIN);
  stops.forEach((d, i) => {
    if (times[i].waitMin > LONG_WAIT_MIN) {
      notes.push(`${d.name}: wait ${dur(times[i].waitMin)} for ${times[i].meal} (opens ${formatHHMM(times[i].arriveMin + times[i].waitMin)}).`);
    }
  });
  if (firstLong >= 0) {
    const name = stops[firstLong].name;
    notes.push(laterMin !== null
      ? `Start at ${formatHHMM(laterMin)} instead, or add places before ${name}.`
      : `Add places before ${name}, or set it to Any time.`);
  }
  // One start button: fixing a late meal comes first. With no earlier start, the D15 later start
  // keeps its button (its note shows too).
  const startHintMin = lastLate >= 0 && earlierMin !== null ? earlierMin : laterMin;
  if (distanceM(startSpot.at, firstAt) > 2000) notes.push(`The start is more than 2 km from ${first.name}.`);

  // D21: backup plans. 1. Slow-pace times, with a note when the slow pace makes a fixed meal late.
  const slowPct = Math.max(0, s.slowPct ?? DEFAULT_SLOW_PCT);
  const slow = slowTimes(startMin, legsIn, specs, s.windows, slowPct);
  if (slowPct > 0) {
    stops.forEach((d, i) => {
      if (d.slot !== "any" && d.slot !== "meal" && times[i].lateMin <= LATE_TOL_MIN && slow[i].lateMin > LATE_TOL_MIN) {
        notes.push(`At the slow pace (+${slowPct} % walking time), ${d.name} is reached ${dur(slow[i].lateMin)} after the ${slow[i].meal} window.`);
      }
    });
  }
  // 2. Leave-by times.
  const leaveBy = leaveByTimes(startMin, legsIn, specs, s.windows);
  // 4. Optional places: what a skip saves. The walk from the stop before to the stop after
  // (not counting rest points), routed direct, against the walk through the place (legs, the
  // stay and wait at the place, rest stays). Rest stays on the direct walk use the same rule.
  const skips = new Map<number, { saveMin: number; saveM: number } | null>();
  for (let i = 0; i < stops.length; i++) {
    if (!stops[i].optional) continue;
    let p = i - 1, q = i + 1;
    // Its own park detours (vias) go with it; the next place's vias are still walked. A trail
    // before it (C1) is still walked: the direct walk starts at its Leave point.
    while (p > 0 && (stops[p].kind === "rest" || (stops[p].kind === "via" && !stops[p].trail))) p--;
    while (q < stops.length - 1 && stops[q].kind === "rest") q++;
    const viaMin = times[q].arriveMin - times[p].departMin;
    const viaM = legs.slice(p, q).reduce((t, l) => t + l.route.distanceM, 0);
    try {
      const r = await routeFn([stops[p].at, stops[q].at], opt);
      // No rest stays on the direct walk when the user removed the rest points of that stretch.
      const directRest = req.noRestStretches.includes(stretchKey(stops[p], stops[q])) ? 0 : restMin(r.distanceM);
      skips.set(i, { saveMin: viaMin - (paced(r.timeMin) + directRest), saveM: viaM - r.distanceM });
    } catch (e) {
      if (!isNoConnection(e)) throw e;
      skips.set(i, null);
    }
  }

  // 5. Legs with Google Maps links. D9 (changed 1 December 2026): plain stop-to-stop links, no
  // via points; the GPX file carries our exact line. Undo: via = viaPoints(l.route.line).
  const services = servicePoints(lm);
  const planLegs: PlanLeg[] = legs.map((l, i) => {
    const via: LonLat[] = [];
    return {
      distanceM: l.route.distanceM,
      timeMin: legMin[i],
      line: l.route.line,
      via,
      url: legUrl(stops[i].at, stops[i + 1].at, via),
      near: nearAlong(l.route.line, services),
      bail: bailOuts(l.route.line, l.route.distanceM, lm), // D21: 3. Bail-out points
    };
  });

  return {
    stops: stops.map(({ stayMin: _s, through: _t, ...d }, i) => {
      const lb = leaveBy[i];
      const check: StopCheck = {
        slowArriveMin: slow[i].arriveMin,
        leaveBy: lb ? { min: lb.min, name: stops[lb.stop].name, meal: lb.meal } : null,
        ...(skips.has(i) ? { skip: skips.get(i)! } : {}),
      };
      return { ...d, time: times[i], check };
    }),
    legs: planLegs,
    totalM: planLegs.reduce((t, l) => t + l.distanceM, 0),
    walkMin: legMin.reduce((t, x) => t + x, 0),
    lateMin,
    orderIds: ordered.map((p) => p.id),
    notes,
    startHintMin,
    transitHint,
    slowPct,
    slowFinishMin: slow[slow.length - 1].arriveMin,
  };
}

function dur(m: number): string {
  const r = Math.round(m);
  return r >= 60 ? `${Math.floor(r / 60)} h ${r % 60} min` : `${r} min`;
}
