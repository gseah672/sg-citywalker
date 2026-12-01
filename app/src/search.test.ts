import { test } from "node:test";
import assert from "node:assert/strict";
import { PlaceSearch, kindLabel } from "./search.ts";
import type { Landmarks } from "./landmarks.ts";

// A made-up landmark file: two stations far apart, and one point in each layer.
const lm: Landmarks = {
  source: "test",
  layers: {
    mrt: [[103.845, 1.429, "Yishun"], [103.945, 1.353, "Tampines"]],
    exit: [[103.8452, 1.4292, "Yishun Exit B"], [103.8451, 1.4291, "Yishun Exit A"]],
    bus: [[103.846, 1.430, "Blk 338B (59241)"]],
    toilet: [[103.944, 1.354, "Toilet"], [103.846, 1.428, "Toilet"]],
    water: [[103.944, 1.352, "Drinking water"]],
    food: [[103.846, 1.431, "Koufu"]],
    shelter: [[103.946, 1.354, "Shelter"]],
    supermarket: [[103.846, 1.432, "FairPrice"], [103.946, 1.352, "FairPrice"]],
    voiddeck: [[103.845231, 1.433718, "Blk 338B Yishun Ave 6 void deck"], [103.94, 1.35, "Blk 53 void deck"]],
    pavilion: [[103.847, 1.432, "Blk 337 Yishun Ave 6 pavilion"]],
  },
  places: [[103.85, 1.43, "Yishun Park", "park"], [103.94, 1.355, "Tampines Mall", "mall"]],
};
const s = new PlaceSearch(lm);
const names = (q: string) => s.find(q).map((h) => h.name);

test("D23: an HDB block is found by its number and street, without ' void deck'", () => {
  const hit = s.find("338b yishun")[0];
  assert.equal(hit.name, "Blk 338B Yishun Ave 6");
  assert.equal(hit.kind, "hdb_block");
  assert.deepEqual(hit.at, [103.845231, 1.433718]);
  assert.equal(hit.near, "Yishun");
});

test("D23: long street words find the short form in HDB names, and the other way round", () => {
  assert.equal(names("338b yishun avenue 6")[0], "Blk 338B Yishun Ave 6");
  assert.equal(names("block 338b")[0], "Blk 338B Yishun Ave 6");
  assert.equal(names("yishun ave 6 pavilion")[0], "Blk 337 Yishun Ave 6 pavilion");
  assert.ok(names("yishun pk").includes("Yishun Park")); // "pk" finds "Park"
});

test("D23: a block without a street name is found through its nearest station", () => {
  const hit = s.find("blk 53 tampines")[0];
  assert.equal(hit.name, "Blk 53");
  assert.equal(hit.near, "Tampines");
});

test("D23: chains and generic names are told apart by the nearest station", () => {
  const fp = s.find("fairprice tampines");
  assert.equal(fp.length, 1);
  assert.equal(fp[0].near, "Tampines");
  assert.deepEqual(s.find("toilet yishun").map((h) => h.at), [[103.846, 1.428]]);
});

test("D23: every layer is searchable", () => {
  const kinds = new Set(["Yishun Exit A", "Blk 338B (59241)", "Toilet", "Drinking water", "Koufu", "Shelter", "FairPrice", "Blk 338B Yishun Ave 6", "Blk 337 Yishun Ave 6 pavilion", "Yishun", "Yishun Park"]
    .flatMap((q) => s.find(q, 50).filter((h) => h.name === q).map((h) => h.kind)));
  assert.deepEqual([...kinds].sort(), ["bus", "food", "hdb_block", "mrt", "mrt_exit", "park", "pavilion", "shelter", "supermarket", "toilet", "water"]);
});

test("D23: named places still come before blocks and generic points", () => {
  assert.equal(names("yishun")[0], "Yishun"); // the station: exact name
  assert.equal(names("tampines")[0], "Tampines");
  assert.ok(names("tampines").indexOf("Tampines Mall") < names("tampines").indexOf("Toilet"));
});

test("D23: stations and exits carry no 'near' label; labels read well", () => {
  assert.equal(s.find("yishun exit")[0].near, undefined);
  assert.deepEqual(names("yishun exit"), ["Yishun Exit A", "Yishun Exit B"]); // ties: A to Z
  assert.equal(kindLabel("hdb_block"), "HDB block");
  assert.equal(kindLabel("mrt_exit"), "MRT exit");
  assert.equal(kindLabel("water"), "water point");
  assert.equal(kindLabel("fast_food"), "fast food");
});
