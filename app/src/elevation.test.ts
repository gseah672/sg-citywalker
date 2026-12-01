import { test } from "node:test";
import assert from "node:assert/strict";
import type { LonLat } from "./geo.ts";
import { type ElevationFile, type Grid, MIN_RISE_M, VOID, addClimb, climbM, climbOf, heightAt, parseGrid } from "./elevation.ts";

// A made-up grid: 10 cells per degree is too coarse, so use 1000 (about 111 m per cell), 21 x 11 cells.
function makeFile(f: (r: number, c: number) => number, cols = 21, rows = 11): ElevationFile {
  const h = new Int16Array(cols * rows);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) h[r * cols + c] = f(r, c);
  const bytes = new Uint8Array(h.buffer);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return { west: 103.8, north: 1.31, perDeg: 1000, cols, rows, data: btoa(bin) };
}
const at = (c: number, r: number): LonLat => [103.8 + c / 1000, 1.31 - r / 1000];

test("parseGrid reads little-endian heights, including negatives", () => {
  const g = parseGrid(makeFile((r, c) => (r === 2 && c === 3 ? -7 : r * 100 + c)));
  assert.equal(g.h[2 * 21 + 3], -7);
  assert.equal(g.h[5 * 21 + 20], 520);
  assert.throws(() => parseGrid({ ...makeFile(() => 0), cols: 22 }), /size/);
});

test("parseGrid refuses bad shapes (damaged file)", () => {
  const ok = makeFile(() => 0);
  assert.throws(() => parseGrid({ ...ok, cols: -21, rows: -11 }), /cols and rows/); // product matches, signs do not
  assert.throws(() => parseGrid({ ...ok, cols: 10.5, rows: 22 }), /cols and rows/);
  assert.throws(() => parseGrid({ ...ok, cols: 1, rows: 231 }), /cols and rows/);
  assert.throws(() => parseGrid({ ...ok, perDeg: 0 }), /perDeg/);
  assert.throws(() => parseGrid({ ...ok, west: NaN }), /finite/);
  assert.throws(() => parseGrid({ ...ok, data: 5 as unknown as string }), /base64/);
});

test("heightAt and climbM give null next to a void cell", () => {
  const g = parseGrid(makeFile((r, c) => (r === 5 && c === 10 ? VOID : 0)));
  assert.equal(heightAt(g, at(10, 5)), null);
  assert.equal(heightAt(g, at(9.5, 4.5)), null);
  assert.equal(heightAt(g, at(2, 2)), 0);
  assert.equal(climbM(g, [at(0, 5), at(20, 5)]), null);
});

test("heightAt: cell values, bilinear between cells, null outside", () => {
  const g = parseGrid(makeFile((r, c) => r * 100 + c));
  const near = (a: number | null, b: number) => assert.ok(a !== null && Math.abs(a - b) < 1e-6, `${a} vs ${b}`);
  near(heightAt(g, at(4, 3)), 304);
  near(heightAt(g, at(4.5, 3.5)), 354.5);
  near(heightAt(g, at(19.9999, 9.9999)), 1019.9899); // next to the south-east corner
  assert.equal(heightAt(g, at(-0.5, 3)), null);
  assert.equal(heightAt(g, at(4, 10.5)), null);
});

test("climbOf: counts rises, ignores wobble below MIN_RISE_M", () => {
  assert.equal(climbOf([0, 10, 20, 15, 30]), 35); // 0→20, then 15→30
  assert.equal(climbOf([5, 5 + MIN_RISE_M - 1, 5, 5 + MIN_RISE_M - 1, 5]), 0);
  assert.equal(climbOf([50, 40, 30]), 0); // downhill only
  assert.equal(climbOf([]), 0);
});

test("climbM: a ramp east gives its full rise; flat gives 0; west (downhill) gives 0", () => {
  const ramp = parseGrid(makeFile((_r, c) => c * 5)); // 5 m per cell, 100 m over 20 cells
  const up = climbM(ramp, [at(0, 5), at(20, 5)])!;
  assert.ok(up > 85 && up <= 100, `up ${up}`); // the smoothing trims a little at the ends
  assert.equal(climbM(ramp, [at(20, 5), at(0, 5)]), 0);
  assert.equal(climbM(parseGrid(makeFile(() => 12)), [at(0, 5), at(20, 5)]), 0);
  assert.equal(climbM(ramp, [at(0, 5), at(25, 5)]), null); // leaves the grid
  assert.equal(climbM(ramp, [at(0, 5)]), null);
});

test("climbM: a hill up and down counts the way up only", () => {
  const hill = parseGrid(makeFile((_r, c) => 60 - Math.abs(c - 10) * 6)); // 0 at the edges, 60 in the middle
  const c = climbM(hill, [at(0, 5), at(20, 5)])!;
  assert.ok(c > 40 && c <= 60, `climb ${c}`);
});

test("addClimb: per leg rounded to 5 m, day total; null when a leg is outside", () => {
  const ramp: Grid = parseGrid(makeFile((_r, c) => c * 5));
  const plan = { legs: [{ line: [at(0, 5), at(10, 5)] }, { line: [at(10, 5), at(20, 5)] }] as { line: LonLat[]; climbM?: number | null }[], climbM: undefined as number | null | undefined };
  addClimb(plan, ramp);
  for (const l of plan.legs) assert.equal(l.climbM! % 5, 0);
  assert.ok(plan.climbM! >= 80 && plan.climbM! <= 100, `day ${plan.climbM}`);
  plan.legs.push({ line: [at(20, 5), at(30, 5)] });
  addClimb(plan, ramp);
  assert.equal(plan.legs[2].climbM, null);
  assert.equal(plan.climbM, null);
});
