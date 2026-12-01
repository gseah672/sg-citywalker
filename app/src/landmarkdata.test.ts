// Checks the built landmark file (app/public/data/landmarks.json) when it is present.
// The file is git-ignored (built by engine/addon/tools/ExtractLandmarks.java), so these tests
// are skipped in a checkout without it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import type { Landmarks } from "./landmarks.ts";

const FILE = new URL("../public/data/landmarks.json", import.meta.url);
const have = existsSync(FILE);
const lm: Landmarks = have ? JSON.parse(readFileSync(FILE, "utf8")) : ({} as Landmarks);
const opts = { skip: have ? false : "no app/public/data/landmarks.json" };

test("data: place rows are [lon, lat, name, kind(, outline or null(, 6-digit code))]", opts, () => {
  for (const r of lm.places) {
    assert.ok(r.length >= 4 && r.length <= 6, JSON.stringify(r));
    if (r.length >= 5) assert.ok(r[4] === null ? r.length === 6 : Array.isArray(r[4]), JSON.stringify(r));
    if (r.length === 6) assert.match(r[5]!, /^\d{6}$/);
  }
});

test("data: trails are [lon, lat, name, length m, lines]; Lornie Trail is there", opts, () => {
  assert.ok(lm.trails!.length > 50);
  for (const t of lm.trails!) {
    assert.equal(t.length, 5);
    assert.ok(t[3] >= 200, t[2]);
    assert.ok(t[4].length >= 1 && t[4].every((l) => l.length >= 4 && l.length % 2 === 0), t[2]);
  }
  const lornie = lm.trails!.find((t) => t[2] === "Lornie Trail")!;
  assert.ok(lornie, "Lornie Trail");
  assert.ok(lornie[3] > 1500 && lornie[3] < 3000, String(lornie[3]));
  assert.ok(!lm.trails!.some((t) => /underground|sheltered|walkway/i.test(t[2])));
});

test("data: relations give nature reserves with outlines; new kinds are present", opts, () => {
  const reserves = lm.places.filter((r) => r[3] === "nature_reserve");
  assert.ok(reserves.length >= 5, String(reserves.length));
  const btnr = reserves.find((r) => r[2] === "Bukit Timah Nature Reserve");
  assert.ok(btnr && Array.isArray(btnr[4]));
  const kinds = new Set(lm.places.map((r) => r[3]));
  for (const k of ["hotel", "hospital", "school", "university", "college", "sports_centre", "stadium", "swimming_pool", "beach", "cinema"])
    assert.ok(kinds.has(k), k);
});

test("data: P1 HDB void decks carry the block's postal code", opts, () => {
  const b = lm.layers.voiddeck.find((r) => r[3] === "762338");
  assert.ok(b);
  assert.equal(b![2], "Blk 338B Yishun Ave 6 void deck");
  assert.ok(lm.layers.voiddeck.every((r) => r[3] === undefined || /^\d{6}$/.test(r[3])));
});
