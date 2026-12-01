import { test } from "node:test";
import assert from "node:assert/strict";
import { routeBody } from "./router.ts";

test("routeBody (D17): the trail rule follows the setting; rain adds its own rule", () => {
  const pts: [number, number][] = [[103.8, 1.3], [103.81, 1.3]];
  const rules = (rain: boolean, trails: boolean) => routeBody(pts, { rain, trails }).custom_model.priority.map((r) => r.if);
  assert.deepEqual(rules(false, true), ["foot_network != MISSING"]);
  assert.deepEqual(rules(true, true), ["foot_network != MISSING", "!covered"]);
  assert.deepEqual(rules(false, false), []);
  assert.deepEqual(rules(true, false), ["!covered"]);
});
