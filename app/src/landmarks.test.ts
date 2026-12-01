import { test } from "node:test";
import assert from "node:assert/strict";
import { isHawker, isMealPlace } from "./landmarks.ts";

test("hawker centres and food courts count as hawkers (D14: they start as Lunch)", () => {
  assert.equal(isHawker({ name: "Koufu", kind: "food" }), true); // food layer
  assert.equal(isHawker({ name: "Food court", kind: "food_court" }), true);
  assert.equal(isHawker({ name: "Hong Lim Food Centre", kind: "restaurant" }), true); // by name
  assert.equal(isHawker({ name: "Lorong 4 Blk 93 Market and Hawker Centre", kind: "restaurant" }), true);
  assert.equal(isHawker({ name: "Ghim Moh Market & Food Centre", kind: "marketplace" }), true);
  assert.equal(isHawker({ name: "Keat Hong Wet Market", kind: "marketplace" }), false);
  assert.equal(isHawker({ name: "Coney Island", kind: "park" }), false);
  assert.equal(isHawker({ name: "Toast Box", kind: "cafe" }), false);
});

test("places to eat get the Meal tag (D19): hawkers, restaurants, cafes, fast food", () => {
  assert.equal(isMealPlace({ name: "Koufu", kind: "food" }), true);
  assert.equal(isMealPlace({ name: "Toast Box", kind: "cafe" }), true);
  assert.equal(isMealPlace({ name: "Some Bistro", kind: "restaurant" }), true);
  assert.equal(isMealPlace({ name: "McDonald's", kind: "fast_food" }), true);
  assert.equal(isMealPlace({ name: "Keat Hong Wet Market", kind: "marketplace" }), false);
  assert.equal(isMealPlace({ name: "Coney Island", kind: "park" }), false);
});
