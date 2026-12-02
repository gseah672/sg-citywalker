// D24 (1 December 2026, decision E1): automatic meal stops ("Suggested meal").
// Trigger, for each meal (breakfast, lunch, dinner, in that order):
// - the walk (start to end) overlaps the meal window by at least the meal stay (mealStayMin;
//   at least 1 min), so there is time to eat inside the window, and
// - no place of the plan covers the meal: a place with a meal tag that the plan counts as that
//   meal, or a place with a food-place name (isMealPlace) whose visit overlaps the window, and
// - the user did not remove the suggestion for that meal (PlanRequest.noMeals).
// Then the best hawker centre or food court near the walk becomes a "meal" stop with the meal
// stay; the later times move. With no fit, the plan gets a note instead.
// Best:
// - Candidates: hawker centres and food courts (the "food" layer, and places that isHawker()
//   accepts) within MEAL_NEAR_M of the walk line, and rest points at such a place.
// - Each candidate is routed: the walk a -> hawker -> b replaces the leg a -> b. A rest point at
//   a hawker centre becomes the meal stop (no extra walking).
// - Kept only when the walker reaches it before the window closes, with a wait of at most
//   MEAL_MAX_WAIT_MIN for the window to open.
// - Best = the least added time (extra walking plus the wait). Tie: the one nearer the line.
// The search routes the MEAL_ROUTED best candidates by a straight-line estimate.
// Undo: delete this file and the addMeals() call in plan.ts.
import type { LonLat } from "./geo.ts";
import { type Landmarks, type Spot, isHawker, isMealPlace } from "./landmarks.ts";
import { nearAlong, spotKey } from "./rest.ts";
import { type Meal, MEALS, formatHHMM, schedule } from "./schedule.ts";
import type { Settings, StopDraft } from "./plan.ts";
import type { Route } from "./router.ts";

export const MEAL_NEAR_M = 500; // same as the rest-point snap (rest.ts SNAP_MAX_M)
export const MEAL_MAX_WAIT_MIN = 30; // same as LONG_WAIT_MIN (D15): a longer wait is a bad fit
const MEAL_ROUTED = 6; // candidates routed per meal
const EST_SLACK_MIN = 15; // the straight-line estimate may be this far off

export interface MealCtx {
  lm: Landmarks;
  route: (pts: LonLat[]) => Promise<Route | null>; // null: the router cannot reach the point
  paced: (min: number) => number; // router minutes -> the user's minutes
  startMin: number;
  settings: Settings;
  noMeals: Meal[];
  notes: string[];
}

// Hawker centres and food courts of the landmark file.
export function hawkerSpots(lm: Landmarks): Spot[] {
  const out: Spot[] = lm.layers.food.map((r) => ({ name: r[2], at: [r[0], r[1]], kind: "food" }));
  for (const r of lm.places) if (isHawker({ name: r[2], kind: r[3] })) out.push({ name: r[2], at: [r[0], r[1]], kind: r[3] });
  return out;
}

const MEAL_WORD: Record<Meal, string> = { breakfast: "breakfast", lunch: "lunch", dinner: "dinner" };

interface Cand {
  spot: Spot;
  leg: number; // insert after stops[leg]; -1: rest point `rest` becomes the meal
  rest: number;
  offM: number;
  estMin: number; // estimated added time
}

// Adds the suggested meal stops into stops and legs (legs[i] goes from stops[i] to stops[i+1]).
export async function addMeals(stops: StopDraft[], legs: { route: Route }[], c: MealCtx): Promise<void> {
  const s = c.settings;
  const stayMin = s.mealStayMin;
  const mPerMin = (s.speedKmh * 1000) / 60;
  const hawkers = hawkerSpots(c.lm);
  for (const meal of MEALS) {
    if (c.noMeals.includes(meal)) continue;
    const w = s.windows[meal];
    if (!(w.endMin > w.startMin)) continue;
    const legMin = legs.map((l) => c.paced(l.route.timeMin));
    const times = schedule(c.startMin, [0, ...legMin], stops.map((d) => ({ slot: d.slot, stayMin: d.stayMin })), s.windows);
    const walkFrom = times[0].departMin, walkTo = times[times.length - 1].arriveMin;
    const overlap = Math.min(walkTo, w.endMin) - Math.max(walkFrom, w.startMin);
    if (overlap < Math.max(1, stayMin)) continue;
    const covered = stops.some((d, i) => (d.kind === "meal" && d.slot === meal)
      || (d.kind === "place" && ((d.slot !== "any" && times[i].meal === meal)
        || (isMealPlace({ name: d.name, kind: "" }) && times[i].arriveMin < w.endMin && times[i].departMin > w.startMin))));
    if (covered) continue;

    // Candidates by the straight-line estimate.
    const inPlan = new Set(stops.map((d) => spotKey({ name: d.name, at: d.at, kind: "" })));
    const fit = (arrive: number) => arrive <= w.endMin + EST_SLACK_MIN && w.startMin - arrive <= MEAL_MAX_WAIT_MIN + EST_SLACK_MIN;
    const wait = (arrive: number) => Math.max(0, w.startMin - arrive);
    const cands: Cand[] = [];
    stops.forEach((d, j) => {
      if (d.kind === "rest" && d.restKind && isHawker({ name: d.name, kind: d.restKind }) && fit(times[j].arriveMin)) {
        cands.push({ spot: { name: d.name, at: d.at, kind: d.restKind }, leg: -1, rest: j, offM: 0, estMin: wait(times[j].arriveMin) });
      }
    });
    // nearAlong merges points of one kind; the kind here is the spot key, so nothing merges.
    const byKey = new Map(hawkers.filter((h) => !inPlan.has(spotKey(h))).map((h) => [spotKey(h), h]));
    const pool = [...byKey].map(([key, h]) => ({ ...h, kind: key }));
    legs.forEach((l, k) => {
      if (stops[k].kind === "via" && stops[k].viaPart === "in") return; // never cut the walk through a park or along a trail (C1)
      for (const p of nearAlong(l.route.line, pool, MEAL_NEAR_M)) {
        const share = l.route.distanceM > 0 ? p.alongM / l.route.distanceM : 0;
        const arrive = times[k].departMin + legMin[k] * share + p.offM / mPerMin;
        if (!fit(arrive)) continue;
        cands.push({ spot: byKey.get(p.kind)!, leg: k, rest: -1, offM: p.offM, estMin: (2 * p.offM) / mPerMin + wait(arrive) });
      }
    });
    cands.sort((x, y) => x.estMin - y.estMin || x.offM - y.offM);

    // Route the best few; keep the least added time.
    let best: { cand: Cand; addMin: number; r1?: Route; r2?: Route } | null = null;
    for (const cand of cands.slice(0, MEAL_ROUTED)) {
      if (cand.leg < 0) {
        const arrive = times[cand.rest].arriveMin;
        if (arrive > w.endMin || wait(arrive) > MEAL_MAX_WAIT_MIN) continue;
        const addMin = wait(arrive);
        if (!best || addMin < best.addMin || (addMin === best.addMin && cand.offM < best.cand.offM)) best = { cand, addMin };
        continue;
      }
      const k = cand.leg;
      const r1 = await c.route([stops[k].at, cand.spot.at]);
      const r2 = r1 && await c.route([cand.spot.at, stops[k + 1].at]);
      if (!r1 || !r2) continue;
      const arrive = times[k].departMin + c.paced(r1.timeMin);
      if (arrive > w.endMin || wait(arrive) > MEAL_MAX_WAIT_MIN) continue;
      const addMin = c.paced(r1.timeMin) + c.paced(r2.timeMin) - legMin[k] + wait(arrive);
      if (!best || addMin < best.addMin || (addMin === best.addMin && cand.offM < best.cand.offM)) best = { cand, addMin, r1, r2 };
    }

    if (!best) {
      c.notes.push(`No hawker centre or food court within ${MEAL_NEAR_M} m of the walk is reached in the ${MEAL_WORD[meal]} window (${formatHHMM(w.startMin)}–${formatHHMM(w.endMin)}). Add a place to eat for ${MEAL_WORD[meal]}.`);
      continue;
    }
    const b = best.cand;
    const draft: StopDraft = { kind: "meal", name: b.spot.name, at: b.spot.at, slot: meal, restKind: "food", stayMin };
    if (b.leg < 0) {
      stops[b.rest] = draft; // the rest point at the hawker centre is now the meal stop
    } else {
      stops.splice(b.leg + 1, 0, draft);
      legs.splice(b.leg, 1, { route: best.r1! }, { route: best.r2! });
    }
  }
}
