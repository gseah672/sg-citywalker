import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS } from "./plan.ts";
import { type State, cleanState } from "./state.ts";

const base: State = {
  places: [], manualOrder: false, start: { mode: "suggest" }, end: { mode: "suggest" },
  settings: structuredClone(DEFAULT_SETTINGS), noRestStretches: [], vias: [], noMeals: [],
  layers: { mrt: true, exit: false, food: true, supermarket: false, toilet: false, water: false, shelter: false, pavilion: false, voiddeck: false, bus: false },
};
const place = { id: "1", name: "Mount Faber", at: [103.82, 1.27], slot: "any", stayMin: 20 };
const good = {
  places: [place, { ...place, id: "2", slot: "lunch", optional: true }], manualOrder: true,
  start: { mode: "custom", spot: { name: "HarbourFront Exit A", at: [103.82, 1.265], kind: "exit" } }, end: { mode: "same" },
  settings: { ...DEFAULT_SETTINGS, startTime: "07:30", speedKmh: 4, rain: true, restEveryKm: 0 },
  noRestStretches: ["a|b"], vias: [{ id: "9", name: "Park", at: [103.81, 1.28], beforeId: "2" }],
  layers: { toilet: true },
};

test("cleanState keeps a good save as it is", () => {
  const s = cleanState(structuredClone(good), base);
  assert.deepEqual(s.places, good.places);
  assert.equal(s.manualOrder, true);
  assert.deepEqual(s.start, good.start);
  assert.deepEqual(s.end, { mode: "same" });
  assert.deepEqual(s.settings, { ...DEFAULT_SETTINGS, startTime: "07:30", speedKmh: 4, rain: true, restEveryKm: 0 });
  assert.deepEqual(s.vias, good.vias);
  assert.deepEqual(s.noRestStretches, ["a|b"]);
  assert.equal(s.layers.toilet, true);
  assert.equal(s.layers.mrt, true);
});

test("cleanState: not an object gives the defaults", () => {
  for (const raw of [null, 5, "x", [], undefined]) assert.deepEqual(cleanState(raw, base), base);
});

test("cleanState drops bad places and vias, keeps the good ones", () => {
  const s = cleanState({
    places: [place, null, { ...place, at: [1] }, { ...place, at: [NaN, 1] }, { ...place, slot: "brunch" }, { ...place, stayMin: -5 }, { ...place, name: 7 }],
    vias: [{ id: "9", name: "Park", at: [103.81, 1.28], beforeId: "1" }, { id: "8", name: "Gone", at: [103.81, 1.28], beforeId: "77" }, { id: "7", name: "Bad", at: "x", beforeId: "1" }],
    noRestStretches: ["ok", 5, null],
  }, base);
  assert.deepEqual(s.places, [place]);
  assert.deepEqual(s.vias.map((v) => v.id), ["9"]);
  assert.deepEqual(s.noRestStretches, ["ok"]);
});

test("cleanState: bad settings fields fall back one by one", () => {
  const s = cleanState({ settings: { startTime: "25:99", speedKmh: 50, mealStayMin: "x", restEveryKm: -1, rain: "yes", slowPct: 30, windows: { lunch: { startMin: 900, endMin: 2000 }, dinner: { startMin: 1100, endMin: 1000 } } } }, base);
  assert.equal(s.settings.startTime, DEFAULT_SETTINGS.startTime);
  assert.equal(s.settings.speedKmh, DEFAULT_SETTINGS.speedKmh);
  assert.equal(s.settings.mealStayMin, DEFAULT_SETTINGS.mealStayMin);
  assert.equal(s.settings.restEveryKm, DEFAULT_SETTINGS.restEveryKm);
  assert.equal(s.settings.rain, false);
  assert.equal(s.settings.slowPct, 30);
  assert.deepEqual(s.settings.windows.lunch, DEFAULT_SETTINGS.windows.lunch);
  assert.deepEqual(s.settings.windows.dinner, { startMin: 1100, endMin: 1000 }); // the page can save this; keep it
  assert.equal(cleanState({ settings: { restEveryKm: 5000, otherStayMin: 2000 } }, base).settings.restEveryKm, 5000);
});

test("cleanState keeps the first place and via of each id (review medium 1)", () => {
  const s = cleanState({
    places: [place, { ...place, name: "Copy" }, { ...place, id: "2" }],
    vias: [{ id: "9", name: "A", at: [103.81, 1.28], beforeId: "1" }, { id: "9", name: "B", at: [103.81, 1.28], beforeId: "2" }],
  }, base);
  assert.deepEqual(s.places.map((p) => [p.id, p.name]), [["1", "Mount Faber"], ["2", "Mount Faber"]]);
  assert.deepEqual(s.vias.map((v) => v.name), ["A"]);
});

test("cleanState: bad start and end become suggest; same is not allowed for the start", () => {
  const s = cleanState({ start: { mode: "same" }, end: { mode: "custom", spot: { name: "x", at: [200, 1], kind: "bus" } } }, base);
  assert.deepEqual(s.start, { mode: "suggest" });
  assert.deepEqual(s.end, { mode: "suggest" });
});

test("cleanState: an old pacePct save becomes km/h (D10)", () => {
  assert.equal(cleanState({ settings: { pacePct: 80 } }, base).settings.speedKmh, 4);
  assert.equal("pacePct" in cleanState({ settings: { pacePct: 80 } }, base).settings, false);
});

test("cleanState never changes the base", () => {
  const copy = structuredClone(base);
  const s = cleanState({}, base);
  s.places.push(place as never);
  s.layers.bus = true;
  assert.deepEqual(base, copy);
});
