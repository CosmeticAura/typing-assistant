import assert from "node:assert/strict";
import { test } from "node:test";

import { getNearbyTypo, NEIGHBORS } from "../src/lib/typos.ts";

test("letters only slip onto touching letter keys", () => {
  assert.deepEqual(NEIGHBORS.get("a")?.sort(), ["q", "s", "w", "z"]);
  assert.deepEqual(NEIGHBORS.get("g")?.sort(), ["b", "f", "h", "t", "v", "y"]);
  assert.deepEqual(NEIGHBORS.get("m")?.sort(), ["j", "k", "n"]);
  assert.deepEqual(NEIGHBORS.get("q")?.sort(), ["a", "w"]);
  for (const [key, list] of NEIGHBORS) {
    if (/[a-z]/.test(key)) assert.ok(list.every((n) => /[a-z]/.test(n)), `${key} -> ${list}`);
  }
});

test("punctuation sits after M on the bottom row", () => {
  assert.deepEqual(NEIGHBORS.get(",")?.sort(), [".", "k", "l", "m"]);
  assert.ok(!NEIGHBORS.get("z")?.includes(","));
  assert.ok(!NEIGHBORS.get("x")?.includes("."));
});

test("keeps case and skips keys with no typo", () => {
  assert.equal(getNearbyTypo("A", () => 0), (NEIGHBORS.get("a") ?? [])[0].toUpperCase());
  assert.equal(getNearbyTypo("5"), null);
  assert.equal(getNearbyTypo(" "), null);
});
