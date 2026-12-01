// Order finder: the best visiting order for the day's places.
// Cost = minutes from the day's start to the finish (walking + waiting + stays)
//      + LATE_PENALTY for every minute a meal stop is reached after its window
//      + WALK_WEIGHT for every walking minute (tie-break: a meal window often fixes the
//        finish, so many orders tie; then the order with less walking wins).
// Up to EXACT_LIMIT places: every order is tried (depth-first, with pruning).
// More places: nearest-first order, then improved by moving single places (local search).
import { type StopSpec, type Windows, fitSlot } from "./schedule.ts";

export const LATE_PENALTY = 1000;
export const EXACT_LIMIT = 9;
export const WALK_WEIGHT = 0.05;

export interface OrderInput {
  // Walking minutes between matrix nodes: minutes[a][b].
  minutes: number[][];
  // The places are matrix nodes 0 .. places.length-1.
  places: StopSpec[];
  // Optional fixed start / end nodes (indices into minutes). Without them the walk starts
  // at the first place (start time = arrival there) and ends at the last place.
  startNode?: number;
  endNode?: number;
  // True: the walk returns to where it began (start node, or the first place when no start node).
  returnToFirst?: boolean;
  // Without a start node: minutes from the suggested start to each place, added when that
  // place is visited first (the walk from the MRT or bus stop).
  startLegMin?: number[];
  startMin: number;
  windows: Windows;
}

export interface OrderResult {
  order: number[]; // place indices in visiting order
  cost: number;
  lateMin: number;
  finishMin: number;
}

export function evaluate(inp: OrderInput, order: number[]): OrderResult {
  let t = inp.startMin;
  let late = 0;
  let walk = 0;
  let prev = inp.startNode;
  for (const p of order) {
    const leg = prev !== undefined ? inp.minutes[prev][p] : (inp.startLegMin?.[p] ?? 0);
    t += leg;
    walk += leg;
    const f = fitSlot(inp.places[p].slot, t, inp.windows);
    late += f.lateMin;
    t += f.waitMin + inp.places[p].stayMin;
    prev = p;
  }
  if (prev !== undefined) {
    const back = inp.returnToFirst ? (inp.startNode ?? order[0]) : inp.endNode;
    if (back !== undefined && back !== prev) { t += inp.minutes[prev][back]; walk += inp.minutes[prev][back]; }
  }
  return { order: [...order], cost: t - inp.startMin + LATE_PENALTY * late + WALK_WEIGHT * walk, lateMin: late, finishMin: t };
}

export function findOrder(inp: OrderInput): OrderResult {
  const n = inp.places.length;
  if (n === 0) return evaluate(inp, []);
  return n <= EXACT_LIMIT ? exact(inp) : heuristic(inp);
}

function exact(inp: OrderInput): OrderResult {
  const n = inp.places.length;
  let best: OrderResult | null = null;
  const used = new Array<boolean>(n).fill(false);
  const order: number[] = [];

  // t = current time, late = late minutes so far, walk = walking minutes so far, prev = last node.
  const dfs = (t: number, late: number, walk: number, prev: number | undefined) => {
    const partial = t - inp.startMin + LATE_PENALTY * late + WALK_WEIGHT * walk;
    if (best && partial >= best.cost) return; // cost never goes down, so prune
    if (order.length === n) {
      const r = evaluate(inp, order);
      if (!best || r.cost < best.cost) best = r;
      return;
    }
    for (let p = 0; p < n; p++) {
      if (used[p]) continue;
      const leg = prev !== undefined ? inp.minutes[prev][p] : (inp.startLegMin?.[p] ?? 0);
      const f = fitSlot(inp.places[p].slot, t + leg, inp.windows);
      const t2 = t + leg + f.waitMin + inp.places[p].stayMin;
      const late2 = late + f.lateMin;
      used[p] = true;
      order.push(p);
      dfs(t2, late2, walk + leg, p);
      order.pop();
      used[p] = false;
    }
  };
  dfs(inp.startMin, 0, 0, inp.startNode);
  return best!;
}

function heuristic(inp: OrderInput): OrderResult {
  const n = inp.places.length;
  // Nearest-first start, with meal places sorted by window start.
  const left = new Set<number>(Array.from({ length: n }, (_, i) => i));
  const order: number[] = [];
  let prev = inp.startNode;
  while (left.size) {
    let pick = -1, bestD = Infinity;
    for (const p of left) {
      const d = prev !== undefined ? inp.minutes[prev][p] : 0;
      if (d < bestD) { bestD = d; pick = p; }
    }
    order.push(pick);
    left.delete(pick);
    prev = pick;
  }
  let best = evaluate(inp, order);
  // Local search: move one place to another position while it helps (capped).
  for (let round = 0; round < 50; round++) {
    let improved = false;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        const cand = [...best.order];
        const [x] = cand.splice(i, 1);
        cand.splice(j, 0, x);
        const r = evaluate(inp, cand);
        if (r.cost < best.cost - 1e-9) { best = r; improved = true; }
      }
    }
    if (!improved) break;
  }
  return best;
}
