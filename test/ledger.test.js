import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { summarizeLedger } from "../client/src/utils/ledger.js";

const b = (over) => ({ quantity: 1, status: "paid", paidCents: 0, refundedCents: 0, paidAt: null, ...over });

describe("summarizeLedger (staff dashboard)", () => {
  test("0% cancellation keeps the revenue", () => {
    const r = summarizeLedger([b({ status: "cancelled", paidCents: 25000, paidAt: "t" })]);
    assert.deepEqual(r, { revenueCents: 25000, ticketsSold: 1 });
  });
  test("50% refund keeps half the revenue", () => {
    const r = summarizeLedger([b({ status: "refunded", paidCents: 25000, refundedCents: 12500, paidAt: "t" })]);
    assert.deepEqual(r, { revenueCents: 12500, ticketsSold: 1 });
  });
  test("100% refund keeps no revenue and no seat", () => {
    const r = summarizeLedger([b({ status: "refunded", paidCents: 25000, refundedCents: 25000, paidAt: "t" })]);
    assert.deepEqual(r, { revenueCents: 0, ticketsSold: 0 });
  });
  test("pending (never charged) counts for nothing", () => {
    assert.deepEqual(summarizeLedger([b({ status: "pending", quantity: 3 })]), { revenueCents: 0, ticketsSold: 0 });
  });
  test("free paid ticket counts as sold with zero revenue", () => {
    assert.deepEqual(summarizeLedger([b({ quantity: 2, paidCents: 0, paidAt: "t" })]), { revenueCents: 0, ticketsSold: 2 });
  });
  test("pre-migration cancelled booking with no charge record is excluded", () => {
    assert.deepEqual(summarizeLedger([b({ status: "cancelled" })]), { revenueCents: 0, ticketsSold: 0 });
  });
  test("totals across mixed bookings", () => {
    const r = summarizeLedger([
      b({ quantity: 1, paidCents: 25000, paidAt: "t" }),                                  // kept
      b({ quantity: 2, status: "refunded", paidCents: 50000, refundedCents: 25000, paidAt: "t" }), // half
      b({ quantity: 1, status: "refunded", paidCents: 25000, refundedCents: 25000, paidAt: "t" }), // full
      b({ quantity: 4, status: "pending" }),
    ]);
    assert.deepEqual(r, { revenueCents: 50000, ticketsSold: 3 });
  });
});
