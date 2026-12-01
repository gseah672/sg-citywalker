import { test } from "node:test";
import assert from "node:assert/strict";
import { EXACT_LIMIT, LATE_PENALTY, evaluate, findOrder, type OrderInput } from "./order.ts";
import type { StopSpec, Windows } from "./schedule.ts";

const W: Windows = { lunch: { startMin: 690, endMin: 810 }, dinner: { startMin: 1050, endMin: 1170 } };

// Points on a line: walking minutes = |a - b| * 10.
function lineInput(pos: number[], places: StopSpec[], extra: Partial<OrderInput> = {}): OrderInput {
  return {
    minutes: pos.map((a) => pos.map((b) => Math.abs(a - b) * 10)),
    places,
    startMin: 540,
    windows: W,
    ...extra,
  };
}

const any = (stayMin = 20): StopSpec => ({ slot: "any", stayMin });

// Brute force over all orders, for checking.
function bruteBest(inp: OrderInput): number {
  const n = inp.places.length;
  let best = Infinity;
  const perm = (cur: number[], left: number[]) => {
    if (!left.length) { best = Math.min(best, evaluate(inp, cur).cost); return; }
    left.forEach((p, i) => perm([...cur, p], [...left.slice(0, i), ...left.slice(i + 1)]));
  };
  perm([], Array.from({ length: n }, (_, i) => i));
  return best;
}

test("places on a line with no meals are visited end to end", () => {
  const inp = lineInput([3, 0, 2, 1], [any(), any(), any(), any()]);
  const r = findOrder(inp);
  assert.equal(r.lateMin, 0);
  // Walk 0..3 once = 30 min walking + 4 x 20 min stays.
  assert.equal(r.finishMin - 540, 30 + 80);
  assert.ok(
    JSON.stringify(r.order) === JSON.stringify([1, 3, 2, 0]) || JSON.stringify(r.order) === JSON.stringify([0, 2, 3, 1]),
    `order ${r.order}`,
  );
});

test("lunch place lands inside the lunch window when it can", () => {
  // Start 09:00. Four 'any' places 60 min apart, one lunch place in the middle.
  const places: StopSpec[] = [any(30), any(30), { slot: "lunch", stayMin: 45 }, any(30), any(30)];
  const inp = lineInput([0, 6, 3, 9, 12], places);
  const r = findOrder(inp);
  const lunchPos = r.order.indexOf(2);
  // Arrival time at the lunch place.
  let t = 540, prev: number | undefined;
  for (const p of r.order.slice(0, lunchPos + 1)) {
    if (prev !== undefined) t += inp.minutes[prev][p];
    if (p !== 2) t += places[p].stayMin;
    prev = p;
  }
  assert.equal(r.lateMin, 0);
  assert.ok(t <= 810, `lunch reached at ${t}`);
});

test("lunch before dinner even when the map order says otherwise", () => {
  const places: StopSpec[] = [{ slot: "dinner", stayMin: 45 }, { slot: "lunch", stayMin: 45 }];
  const r = findOrder(lineInput([0, 5], places));
  assert.deepEqual(r.order, [1, 0]);
  assert.equal(r.lateMin, 0);
});

test("late arrival is penalised, never preferred", () => {
  const places: StopSpec[] = [{ slot: "lunch", stayMin: 45 }, any(600)];
  const inp = lineInput([0, 1], places);
  const good = evaluate(inp, [0, 1]);
  const bad = evaluate(inp, [1, 0]);
  assert.equal(good.lateMin, 0);
  assert.ok(bad.lateMin > 0);
  assert.ok(bad.cost >= LATE_PENALTY);
  assert.deepEqual(findOrder(inp).order, [0, 1]);
});

test("fixed start and end are respected", () => {
  // Places at 1, 5, 9; start at 10, end at 0: best walk is 9, 5, 1.
  const inp = lineInput([1, 5, 9, 10, 0], [any(), any(), any()], { startNode: 3, endNode: 4 });
  assert.deepEqual(findOrder(inp).order, [2, 1, 0]);
});

test("return to the start: round trip cost includes the way back", () => {
  const inp = lineInput([1, 5, 9, 0], [any(), any(), any()], { startNode: 3, returnToFirst: true });
  const r = findOrder(inp);
  assert.equal(r.finishMin - 540, 10 + 40 + 40 + 90 + 60); // 0>1>5>9>0 plus 3 stays
});

test("exact search matches brute force on random cases", () => {
  let seed = 42;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  for (let c = 0; c < 20; c++) {
    const n = 2 + (c % 6);
    const pos = Array.from({ length: n }, () => [rnd() * 10, rnd() * 10]);
    const minutes = pos.map((a) => pos.map((b) => Math.hypot(a[0] - b[0], a[1] - b[1]) * 12));
    const slots = ["any", "lunch", "dinner", "any"] as const;
    const places = pos.map((_, i) => ({ slot: slots[(i + c) % 4], stayMin: 20 + (i % 3) * 15 }));
    const inp: OrderInput = { minutes, places, startMin: 480 + (c % 4) * 60, windows: W };
    assert.ok(Math.abs(findOrder(inp).cost - bruteBest(inp)) < 1e-6, `case ${c}`);
  }
});

test("more places than the exact limit still gives a full valid order quickly", () => {
  const n = EXACT_LIMIT + 3;
  const pos = Array.from({ length: n }, (_, i) => (i * 7) % n);
  const inp = lineInput(pos, pos.map(() => any(10)));
  const t0 = Date.now();
  const r = findOrder(inp);
  assert.ok(Date.now() - t0 < 2000);
  assert.deepEqual([...r.order].sort((a, b) => a - b), Array.from({ length: n }, (_, i) => i));
  assert.equal(r.finishMin - 540, (n - 1) * 10 + n * 10); // straight walk end to end
});

test("exact limit case finishes in time", () => {
  const n = EXACT_LIMIT;
  const pos = Array.from({ length: n }, (_, i) => [Math.cos(i), Math.sin(i * 1.7)]);
  const minutes = pos.map((a) => pos.map((b) => Math.hypot(a[0] - b[0], a[1] - b[1]) * 30));
  const t0 = Date.now();
  findOrder({ minutes, places: pos.map((_, i) => ({ slot: i === 2 ? "lunch" : "any", stayMin: 20 })), startMin: 540, windows: W });
  assert.ok(Date.now() - t0 < 5000, `took ${Date.now() - t0} ms`);
});

test("tie on finish time: the order with less walking wins", () => {
  // Start at 0; place 0 at km 5, place 1 at km 1, dinner place at km 6; back to the start.
  // Dinner fixes the finish, so "5 then 1" (tried first) and "1 then 5" finish at the same time.
  // "1 then 5" walks less (10 + 40 + 10 = 60 vs 50 + 40 + 50 = 140 before dinner).
  const inp = lineInput([5, 1, 6, 0], [any(), any(), { slot: "dinner", stayMin: 45 }], { startNode: 3, returnToFirst: true });
  assert.equal(evaluate(inp, [0, 1, 2]).finishMin, evaluate(inp, [1, 0, 2]).finishMin);
  assert.deepEqual(findOrder(inp).order, [1, 0, 2]);
});

test("suggested start: the walk to the first place counts", () => {
  // Two places; place 0 is far from any MRT (60 min walk), place 1 is close (5 min).
  const inp = lineInput([1, 5], [any(), any()], { startLegMin: [60, 5] });
  const r = findOrder(inp);
  assert.deepEqual(r.order, [1, 0]);
  assert.equal(r.finishMin - 540, 5 + 20 + 40 + 20);
});
