import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createScanGate } from "../client/src/utils/scanGate.js";

describe("scan gate", () => {
  test("accepts a new code once", () => {
    const gate = createScanGate({ cooldownMs: 3000 });
    assert.equal(gate.accept("A", 0), true);
    assert.equal(gate.accept("A", 100), false);
  });
  test("accepts the same code again after the cooldown", () => {
    const gate = createScanGate({ cooldownMs: 3000 });
    gate.accept("A", 0);
    assert.equal(gate.accept("A", 3000), true);
  });
  test("a different code is accepted straight away", () => {
    const gate = createScanGate({ cooldownMs: 3000 });
    gate.accept("A", 0);
    assert.equal(gate.accept("B", 10), true);
    assert.equal(gate.accept("A", 20), true, "switching back counts as a new scan");
  });
  test("empty values are ignored", () => {
    assert.equal(createScanGate().accept(""), false);
    assert.equal(createScanGate().accept(null), false);
  });
});
