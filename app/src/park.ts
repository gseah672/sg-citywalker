// D22 (1 December 2026): fill a long wait before a meal with a park detour (D19 step 3).
// The walk reaches a meal place more than LONG_WAIT_MIN early (the D15 note). One click on
// "Fill the wait with a park" adds one park as a via stop (no stay time) on the walk into that
// place. The detour adds at most (wait - WAIT_MARGIN_MIN) of walking; of the parks routed, the
// one that adds the most without going over is kept.
// Search: every park, garden and nature reserve in the landmark places; a first sort by the
// straight-line detour; then the router (with the user's settings) for a few at a time.
// Walk through the park: for a park with an
// outline, the walk enters at the outline point nearest the stop before and leaves at the
// outline point nearest the meal place (both moved INSET_M toward the park's middle, so the
// router finds a path inside the park rather than the street outside). A park with no outline
// (a single point in the map data), or with entry and exit less than MIN_THROUGH_M apart, is
// one via point, as before.
// Pick: the park with the longest walk inside it (entry to exit, routed) that fits the budget;
// on a tie (one-point parks), the one that fills the most of the wait.
import { type LonLat, distanceM } from "./geo.ts";
import type { Landmarks } from "./landmarks.ts";
import { cutsFor } from "./rest.ts";
import { LONG_WAIT_MIN, ROUTER_KMH, type Plan, type PlanRequest, type RouteFn, type Via, isNoConnection, stretchKey } from "./plan.ts";
import type { RouteOptions } from "./router.ts";

export const PARK_KINDS = ["park", "garden", "nature_reserve"];
export const WAIT_MARGIN_MIN = 10; // the wait left after the detour, at least
export const ROUTE_FACTOR = 1.3; // walking route / straight line, used for the first sort only
export const NEAR_STOP_M = 150; // a park this close to a stop of the plan is not a detour
export const INSET_M = 30; // entry and exit points: this far inside the outline
export const MIN_THROUGH_M = 150; // entry and exit closer than this: one via point
const BATCH = 8; // parks routed per round
const ROUNDS = 3;
const PARALLEL = 4;

export interface ParkDetour {
  via: Via;
  addMin: number; // walking time (and rest stays) the detour adds
  addM: number;
  insideM: number; // the walk from entry to exit (0 for a one-point park)
  waitMin: number; // the wait it fills
  noRest: string[]; // stretch keys to add to noRestStretches (the walk had its rest points removed)
}

// Indexes of the places reached more than LONG_WAIT_MIN early, in walk order.
export function longWaitStops(plan: Plan): number[] {
  return plan.stops.flatMap((s, i) => (i > 0 && s.kind === "place" && !!s.placeId && s.time.waitMin > LONG_WAIT_MIN ? [i] : []));
}
export function longWaitStop(plan: Plan): number {
  return longWaitStops(plan)[0] ?? -1;
}

// The first long wait (in walk order) that a park fills; a wait no park fits does not block a
// later one.
export async function findParkDetour(plan: Plan, req: PlanRequest, lm: Landmarks, routeFn: RouteFn, id: string): Promise<ParkDetour | null> {
  for (const i of longWaitStops(plan)) {
    const r = await detourBefore(plan, i, req, lm, routeFn, id);
    if (r) return r;
  }
  return null;
}

async function detourBefore(plan: Plan, i: number, req: PlanRequest, lm: Landmarks, routeFn: RouteFn, id: string): Promise<ParkDetour | null> {
  const b = plan.stops[i];
  // The walk into b starts at the stop before it that is not a rest point (rest points are
  // planned again on the new stretches).
  let a = i - 1;
  while (a > 0 && plan.stops[a].kind === "rest") a--;
  const A = plan.stops[a];
  const s = req.settings;
  const opt: RouteOptions = { rain: s.rain, trails: s.trails };
  const budget = b.time.waitMin - WAIT_MARGIN_MIN;
  const nowMin = b.time.arriveMin - A.time.departMin; // walking and rest stays, as planned now
  const nowM = plan.legs.slice(a, i).reduce((t, l) => t + l.distanceM, 0);
  // Removed rest points stay removed on the two new stretches.
  const noRestNow = req.noRestStretches.includes(stretchKey(A, b));
  const restMin = (m: number) => (noRestNow || s.restEveryKm <= 0 ? 0 : cutsFor(m, s.restEveryKm * 1000).length * s.restStayMin);
  const paced = (min: number) => (min * ROUTER_KMH) / s.speedKmh;
  const mPerMin = (s.speedKmh * 1000) / 60;

  const direct = distanceM(A.at, b.at);
  const viaNames = new Set(plan.stops.filter((x) => x.kind === "via").map((x) => x.name));
  const cands = lm.places
    .filter((r) => PARK_KINDS.includes(r[3]))
    // A park with a stop of the plan in it (or near its point) is already on the walk; so is a
    // park with the name of a park detour in the plan (one park can be several areas in the map data).
    .filter((r) => !viaNames.has(r[2]))
    .filter((r) => plan.stops.every((x) => distanceM(x.at, [r[0], r[1]]) > NEAR_STOP_M && !(r[4] && inRing(x.at, r[4]))))
    .map((r) => {
      const { at, exitAt } = entryExit([r[0], r[1]], r[4] ?? undefined, A.at, b.at);
      const pts = exitAt ? [A.at, at, exitAt, b.at] : [A.at, at, b.at];
      let line = 0;
      for (let k = 1; k < pts.length; k++) line += distanceM(pts[k - 1], pts[k]);
      return { name: r[2], at, exitAt, pts, extraM: line - direct, throughM: exitAt ? distanceM(at, exitAt) : 0 };
    })
    // The straight-line detour is about the least the walk can add.
    .filter((c) => c.extraM / mPerMin <= budget)
    // The longest walk inside the park first; then nearest to a detour that fills about 85 % of
    // the wait (the route is longer than the line).
    .map((c) => ({ ...c, off: Math.abs((c.extraM * ROUTE_FACTOR) / mPerMin - 0.85 * budget) }))
    .sort((x, y) => y.throughM - x.throughM || x.off - y.off);

  let best: ParkDetour | null = null;
  for (let round = 0; round < ROUNDS && !best; round++) {
    const batch = cands.slice(round * BATCH, (round + 1) * BATCH);
    if (!batch.length) break;
    const results: (ParkDetour | null)[] = new Array(batch.length).fill(null);
    let next = 0;
    const worker = async () => {
      while (next < batch.length) {
        const k = next++;
        const c = batch[k];
        try {
          const rs = await Promise.all(c.pts.slice(1).map((q, n) => routeFn([c.pts[n], q], opt)));
          const addMin = rs.reduce((tm, r) => tm + paced(r.timeMin) + restMin(r.distanceM), 0) - nowMin;
          if (addMin > 0 && addMin <= budget) {
            // The stops as buildPlan names them (for the stretch keys).
            const named = [A, ...c.pts.slice(1, -1).map((at) => ({ name: c.name, at })), b];
            results[k] = {
              insideM: c.exitAt ? rs[1].distanceM : 0,
              via: { id, name: c.name, at: c.at, ...(c.exitAt ? { exitAt: c.exitAt } : {}), beforeId: b.placeId!, afterKey: fromKey(plan, i) },
              addMin, addM: rs.reduce((m, r) => m + r.distanceM, 0) - nowM, waitMin: b.time.waitMin,
              noRest: noRestNow ? named.slice(1).map((x, n) => stretchKey(named[n], x)) : [],
            };
          }
        } catch (e) {
          if (!isNoConnection(e)) throw e; // a park the router cannot reach is skipped
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, batch.length) }, worker));
    for (const r of results) if (r && (!best || r.insideM > best.insideM || (r.insideM === best.insideM && r.addMin > best.addMin))) best = r;
  }
  return best;
}

// The stop the walk into stops[i] comes from, with rest points, park detours and suggested
// meal stops (D24) left out: a place (by id; C1: a trail counts as its place) or the start spot.
export function fromKey(plan: Plan, i: number): string {
  let a = i - 1;
  while (a > 0 && (plan.stops[a].kind === "rest" || (plan.stops[a].kind === "via" && !plan.stops[a].trail) || plan.stops[a].kind === "meal")) a--;
  const s = plan.stops[a];
  return s.placeId ? `place:${s.placeId}` : `start:${s.name}@${s.at[0].toFixed(5)},${s.at[1].toFixed(5)}`;
}

// Find again. After a plan build, each park detour
// is checked: when the walk into its place now comes from a different stop (a new order, a new
// start), the detours of that place are removed and the park search runs again for the new walk,
// once for each removed detour (while the wait is over LONG_WAIT_MIN). A via saved before this
// rule (no afterKey) takes the current stop as its key.
export function checkVias(plan: Plan, vias: Via[]): { vias: Via[]; moved: { placeId: string; vias: Via[] }[] } {
  const keyOf = new Map<string, string>();
  plan.stops.forEach((s, i) => { if (s.kind === "place" && s.placeId) keyOf.set(s.placeId, fromKey(plan, i)); });
  const keyed = vias.map((v) => (v.afterKey || !keyOf.has(v.beforeId) ? v : { ...v, afterKey: keyOf.get(v.beforeId) }));
  const moved = plan.orderIds
    .map((placeId) => ({ placeId, vias: keyed.filter((v) => v.beforeId === placeId) }))
    .filter((m) => m.vias.some((v) => v.afterKey !== keyOf.get(m.placeId)));
  return { vias: keyed, moved };
}

export interface Refit {
  changed: boolean; // vias or keys changed: save them
  plan: Plan; // the plan with the new vias
  vias: Via[];
  noRest: string[]; // stretch keys to add to noRestStretches
  notes: string[]; // for the status line
}

export async function refitVias(
  plan: Plan, req: PlanRequest, lm: Landmarks, routeFn: RouteFn,
  build: (r: PlanRequest) => Promise<Plan>, newId: () => string, onSearch?: () => void,
): Promise<Refit> {
  const old = req.vias ?? [];
  const { vias, moved } = checkVias(plan, old);
  let cur = vias, p = plan;
  const noRest: string[] = [], notes: string[] = [];
  if (moved.length) onSearch?.();
  const reqNow = (): PlanRequest => ({ ...req, vias: cur, noRestStretches: [...req.noRestStretches, ...noRest] });
  for (const m of moved) {
    cur = cur.filter((v) => v.beforeId !== m.placeId);
    p = await build(reqNow());
    const found: string[] = [];
    for (let k = 0; k < m.vias.length; k++) {
      const i = p.stops.findIndex((s) => s.kind === "place" && s.placeId === m.placeId);
      if (i < 0 || p.stops[i].time.waitMin <= LONG_WAIT_MIN) break;
      const r = await detourBefore(p, i, reqNow(), lm, routeFn, newId());
      if (!r) break;
      cur = [...cur, r.via];
      noRest.push(...r.noRest);
      found.push(r.via.name);
      p = await build(reqNow());
    }
    const was = [...new Set(m.vias.map((v) => v.name))].join(", ");
    const now = [...new Set(found)].join(", ");
    notes.push(!found.length ? `New order: park detour ${was} removed (no park fits the new walk).`
      : now === was ? `New order: park detour ${was} routed again for the new walk.`
      : `New order: park detour ${was} → ${now}.`);
  }
  const changed = moved.length > 0 || vias.some((v, k) => v !== old[k]);
  return { changed, plan: p, vias: cur, noRest, notes };
}

// The entry point (nearest the stop before, `from`) and the exit point (nearest the next stop,
// `to`) on a park outline, each moved INSET_M toward the park's middle. The two are never the
// same outline point. With no outline, or entry and exit less than MIN_THROUGH_M apart: the
// park's one point and no exit.
export function entryExit(mid: LonLat, ring: number[] | undefined, from: LonLat, to: LonLat): { at: LonLat; exitAt?: LonLat } {
  if (!ring || ring.length < 6) return { at: mid };
  const pts: LonLat[] = [];
  for (let k = 0; k + 1 < ring.length; k += 2) pts.push([ring[k], ring[k + 1]]);
  const nearest = (p: LonLat, skip = -1) => pts.reduce((bk, q, k) => (k !== skip && (bk < 0 || distanceM(q, p) < distanceM(pts[bk], p)) ? k : bk), -1);
  const i = nearest(from);
  let j = nearest(to);
  if (j === i) j = nearest(to, i);
  if (j < 0) return { at: mid };
  const at = inset(pts[i], mid), exitAt = inset(pts[j], mid);
  return distanceM(at, exitAt) < MIN_THROUGH_M ? { at: mid } : { at, exitAt };
}

function inset(p: LonLat, mid: LonLat): LonLat {
  const d = distanceM(p, mid);
  const f = d <= INSET_M ? 1 : INSET_M / d;
  return [p[0] + (mid[0] - p[0]) * f, p[1] + (mid[1] - p[1]) * f];
}

// Is p inside the outline [lon1, lat1, lon2, lat2, ...]? (ray casting)
export function inRing(p: LonLat, ring: number[]): boolean {
  let inside = false;
  const n = ring.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const [xi, yi, xj, yj] = [ring[2 * i], ring[2 * i + 1], ring[2 * j], ring[2 * j + 1]];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
