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

// Landmark data (2 December 2026): trails, new place kinds, postal codes (P1).
const lm2: Landmarks = {
  ...lm,
  layers: { ...lm.layers, voiddeck: [[103.845231, 1.433718, "Blk 338B Yishun Ave 6 void deck", "762338"], [103.94, 1.35, "Blk 53 void deck"]] },
  places: [
    ...lm.places,
    [103.85, 1.30, "Fairmont", "hotel", null, "189560"],
    [103.96, 1.31, "Changi Beach", "beach"],
    [103.78, 1.35, "Bukit Timah Nature Reserve", "nature_reserve", [103.77, 1.34, 103.79, 1.34, 103.78, 1.36]],
    [103.94, 1.354, "Tampines Secondary School", "school", null, "529176"],
  ],
  trails: [[103.825, 1.342, "Lornie Trail", 2071, [[103.8295, 1.3427, 103.825, 1.342, 103.8205, 1.3419]]]],
};
const s2 = new PlaceSearch(lm2);

test("trails: a trail is found by name with kind 'trail' at its middle point", () => {
  const hit = s2.find("lornie")[0];
  assert.equal(hit.name, "Lornie Trail");
  assert.equal(hit.kind, "trail");
  assert.deepEqual(hit.at, [103.825, 1.342]);
  assert.equal(kindLabel("trail"), "trail");
});

test("trails: a landmark file without trails still loads", () => {
  assert.equal(new PlaceSearch(lm).find("lornie").length, 0);
});

test("new place kinds: hotel, beach and nature reserve are found and ranked", () => {
  assert.equal(s2.find("fairmont")[0].kind, "hotel");
  assert.equal(s2.find("changi beach")[0].kind, "beach");
  assert.equal(s2.find("bukit timah")[0].kind, "nature_reserve");
  assert.equal(kindLabel("swimming_pool"), "swimming pool");
  assert.equal(kindLabel("sports_centre"), "sports centre");
  // A school ranks below a mall when both match only by area.
  const t2 = s2.find("tampines").map((h) => h.kind);
  assert.ok(t2.indexOf("mall") < t2.indexOf("school"));
});

test("P1: a 6-digit query finds an HDB block by its postal code, first", () => {
  const hits = s2.find("762338");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].name, "Blk 338B Yishun Ave 6");
  assert.equal(hits[0].kind, "hdb_block");
  assert.equal(hits[0].postcode, "762338");
});

test("P1: an OSM place is found by its addr:postcode; a part of a code finds nothing", () => {
  assert.equal(s2.find("189560")[0].name, "Fairmont");
  assert.equal(s2.find("189560")[0].postcode, "189560");
  assert.equal(s2.find("18956").length, 0);
  // A name search still shows the code.
  assert.equal(s2.find("fairmont")[0].postcode, "189560");
  // No code: no postcode on the hit.
  assert.equal(s2.find("changi beach")[0].postcode, undefined);
});
