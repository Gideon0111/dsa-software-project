import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { calculateRefund, ERROR_EVENT_STARTED } from "../src/domain/refundPolicy.js";
import { ErrorCode } from "../src/domain/errors.js";

const DAY = 24 * 60 * 60 * 1000;
// One fixed instant for both the event time and 'now', so a millisecond tick
// between two Date.now() calls cannot move a boundary test across a tier.
const FIXED_NOW = Date.now();

function daysFromNow(days) {
  return new Date(Date.now() + days * DAY).toISOString();
}

function daysAgo(days) {
  return new Date(Date.now() - days * DAY).toISOString();
}

describe("refundPolicy.calculateRefund", () => {
  test("7 days or more before event: 100% refund", () => {
    const now = Date.now();
    const result = calculateRefund({
      amountCents: 10000,
      startsAt: daysFromNow(7),
      now,
    });
    assert.equal(result, 10000);
  });

  test("exactly 7 days: 100% (boundary belongs to better tier)", () => {
    const result = calculateRefund({
      amountCents: 10000,
      startsAt: new Date(FIXED_NOW + 7 * DAY).toISOString(),
      now: FIXED_NOW,
  });
    assert.equal(result, 10000);
  });

  test("6 days 23 hours: 50% (just under 7 days)", () => {
    const result = calculateRefund({
      amountCents: 10000,
      startsAt: new Date(Date.now() + (6 * 24 + 23) * 60 * 60 * 1000).toISOString(),
      now: Date.now(),
    });
    assert.equal(result, 5000);
  });

  test("exactly 2 days: 50% (boundary belongs to better tier)", () => {
    const result = calculateRefund({
      amountCents: 10000,
      startsAt: new Date(FIXED_NOW + 2 * DAY).toISOString(),
      now: FIXED_NOW,
  });
    assert.equal(result, 5000);
  });

  test("1 day 23 hours: 0% (just under 2 days)", () => {
    const result = calculateRefund({
      amountCents: 10000,
      startsAt: new Date(Date.now() + (1 * 24 + 23) * 60 * 60 * 1000).toISOString(),
      now: Date.now(),
    });
    assert.equal(result, 0);
  });

  test("less than 2 days: 0% refund", () => {
    const result = calculateRefund({
      amountCents: 10000,
      startsAt: new Date(FIXED_NOW + 1 * DAY).toISOString(),
      now: FIXED_NOW,
  });
    assert.equal(result, 0);
  });

  test("event started: throws EVENT_STARTED", () => {
    assert.throws(
      () => calculateRefund({
        amountCents: 10000,
        startsAt: daysAgo(1),
        now: Date.now(),
      }),
      (err) => err.code === ErrorCode.EVENT_STARTED
    );
  });

  test("EVENT_STARTED is the actual error code, not in details", () => {
    try {
      calculateRefund({
        amountCents: 10000,
        startsAt: daysAgo(1),
        now: Date.now(),
      });
      assert.fail("Should have thrown");
    } catch (err) {
      assert.equal(err.code, ErrorCode.EVENT_STARTED);
      assert.equal(err.details.code, undefined);
    }
  });

  test("uses Math.floor for whole cents", () => {
    const result = calculateRefund({
      amountCents: 1001,
      startsAt: new Date(FIXED_NOW + 7 * DAY).toISOString(),
      now: FIXED_NOW,
  });
    assert.equal(result, 1001); // 100% of 1001

    const result2 = calculateRefund({
      amountCents: 1001,
      startsAt: new Date(FIXED_NOW + 3 * DAY).toISOString(),
      now: FIXED_NOW,
  });
    assert.equal(result2, Math.floor(1001 * 0.5)); // 500
  });

  test("accepts string dates for startsAt", () => {
    const now = Date.now();
    const result = calculateRefund({
      amountCents: 5000,
      startsAt: daysFromNow(10),
      now,
    });
    assert.equal(result, 5000);
  });

  test("zero amount returns zero", () => {
    const result = calculateRefund({
      amountCents: 0,
      startsAt: new Date(FIXED_NOW + 10 * DAY).toISOString(),
      now: FIXED_NOW,
  });
    assert.equal(result, 0);
  });
});

describe("exports", () => {
  test("ERROR_EVENT_STARTED is exported for reference", () => {
    assert.equal(ERROR_EVENT_STARTED, "EVENT_STARTED");
  });
});