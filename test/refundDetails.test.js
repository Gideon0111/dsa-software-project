import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { calculateRefund, calculateRefundDetails } from "../src/domain/refundPolicy.js";
import { ErrorCode } from "../src/domain/errors.js";

const H = 60 * 60 * 1000, DAY = 24 * H;
const NOW = Date.UTC(2027, 0, 1, 12, 0, 0);
const at = (ms) => new Date(NOW + ms).toISOString();

describe("refundPolicy: percentage comes from the tier", () => {
  test("odd-cent total at 50% reports 50, not the rounded 49", () => {
    const r = calculateRefundDetails({ amountCents: 5001, startsAt: at(3 * DAY), now: NOW });
    assert.deepEqual(r, { refundAmountCents: 2500, percentage: 50 });
  });
  test("tiers report 100 / 50 / 0", () => {
    assert.equal(calculateRefundDetails({ amountCents: 1000, startsAt: at(7 * DAY), now: NOW }).percentage, 100);
    assert.equal(calculateRefundDetails({ amountCents: 1000, startsAt: at(2 * DAY), now: NOW }).percentage, 50);
    assert.equal(calculateRefundDetails({ amountCents: 1000, startsAt: at(2 * DAY - 1), now: NOW }).percentage, 0);
  });
  test("calculateRefund still returns the plain amount", () => {
    assert.equal(calculateRefund({ amountCents: 5001, startsAt: at(3 * DAY), now: NOW }), 2500);
  });
});

describe("refundPolicy: invalid input throws, never falls into a tier", () => {
  const bad = [
    ["garbage startsAt", { amountCents: 5000, startsAt: "garbage", now: NOW }],
    ["empty startsAt", { amountCents: 5000, startsAt: "", now: NOW }],
    ["impossible date", { amountCents: 5000, startsAt: "2026-13-45T00:00:00Z", now: NOW }],
    ["invalid Date object", { amountCents: 5000, startsAt: new Date("nope"), now: NOW }],
    ["garbage now", { amountCents: 5000, startsAt: at(10 * DAY), now: "x" }],
    ["negative amount", { amountCents: -1, startsAt: at(10 * DAY), now: NOW }],
    ["fractional amount", { amountCents: 50.5, startsAt: at(10 * DAY), now: NOW }],
    ["NaN amount", { amountCents: NaN, startsAt: at(10 * DAY), now: NOW }],
  ];
  for (const [name, args] of bad) {
    test(`${name} -> VALIDATION`, () => {
      assert.throws(() => calculateRefundDetails(args), (e) => e.code === ErrorCode.VALIDATION);
    });
  }
  test("valid input still works after the guards", () => {
    assert.equal(calculateRefund({ amountCents: 5000, startsAt: at(10 * DAY), now: NOW }), 5000);
  });
});
