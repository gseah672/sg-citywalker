import { test } from "node:test";
import assert from "node:assert/strict";
import { dropIndex, moveItem, shiftFor } from "./reorder.ts";

test("moveItem moves one place and keeps the others in order", () => {
  const a = ["A", "B", "C", "D"];
  assert.deepEqual(moveItem(a, 0, 2), ["B", "C", "A", "D"]);
  assert.deepEqual(moveItem(a, 3, 0), ["D", "A", "B", "C"]);
  assert.deepEqual(moveItem(a, 1, 1), a);
  assert.deepEqual(moveItem(a, 1, 99), ["A", "C", "D", "B"]); // clamped to the end
  assert.deepEqual(moveItem(a, 9, 0), a); // bad index: no change
  assert.deepEqual(a, ["A", "B", "C", "D"]); // input not changed
});

test("dropIndex counts the other rows above the dragged row's middle", () => {
  const mids = [25, 75, 125, 175]; // rows 50 px high
  assert.equal(dropIndex(mids, 0, 25), 0); // not moved
  assert.equal(dropIndex(mids, 0, 80), 1); // past row 1's middle
  assert.equal(dropIndex(mids, 0, 70), 0); // not yet past it
  assert.equal(dropIndex(mids, 0, 999), 3); // below the list
  assert.equal(dropIndex(mids, 3, -50), 0); // above the list
  assert.equal(dropIndex(mids, 2, 100), 2); // up, but not past row 1's middle (75)
  assert.equal(dropIndex(mids, 2, 70), 1); // up past row 1's middle
});

test("shiftFor opens a gap at the drop place", () => {
  // drag row 0 down to 2: rows 1 and 2 slide up
  assert.deepEqual([0, 1, 2, 3].map((j) => shiftFor(j, 0, 2, 50)), [0, -50, -50, 0]);
  // drag row 3 up to 1: rows 1 and 2 slide down
  assert.deepEqual([0, 1, 2, 3].map((j) => shiftFor(j, 3, 1, 50)), [0, 50, 50, 0]);
  // not moved: nothing slides
  assert.deepEqual([0, 1, 2].map((j) => shiftFor(j, 1, 1, 50)), [0, 0, 0]);
});
