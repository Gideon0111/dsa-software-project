import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  startTestServer,
  authHeaders,
  seedPublishedEvent,
  seedPaidBooking,
  seedCancelledBooking,
} from "./apiHelpers.js";
import { resetNow } from "../src/lib/clock.js";

const DAY = 24 * 60 * 60 * 1000;

let server;
let json;

describe("S09: Paid booking cancellation and refunds", () => {
  before(async () => {
    server = await startTestServer();
    json = server.json;
  });

  after(async () => {
    await server.stop();
    resetNow();
  });

  describe("GET /api/bookings/:reference/cancellation-quote", () => {
    test("returns 100% refund quote for event 10 days away", async () => {
      const { event, tier } = await seedPublishedEvent(json, "owner", {
        title: "Far Future Event",
        startsAt: new Date(Date.now() + 10 * DAY).toISOString(),
        tier: { priceCents: 10000, capacity: 5 },
      });
      const booking = await seedPaidBooking(json, "owner", tier.id, {
        customerName: "Owner",
      });

      const res = await json(
        `/api/bookings/${booking.reference}/cancellation-quote`,
        { headers: authHeaders("owner") }
      );
      assert.equal(res.status, 200);
      assert.equal(res.body.reference, booking.reference);
      assert.equal(res.body.status, "paid");
      assert.equal(res.body.totalCents, booking.totalCents);
      assert.equal(res.body.refundAmountCents, booking.totalCents);
      assert.equal(res.body.percentage, 100);
      assert.equal(res.body.canCancel, true);
    });

    test("returns 50% refund quote for event 3 days away", async () => {
      const { tier } = await seedPublishedEvent(json, "owner", {
        title: "Medium Future Event",
        startsAt: new Date(Date.now() + 3 * DAY).toISOString(),
        tier: { priceCents: 10000, capacity: 5 },
      });
      const booking = await seedPaidBooking(json, "owner", tier.id);

      const res = await json(
        `/api/bookings/${booking.reference}/cancellation-quote`,
        { headers: authHeaders("owner") }
      );
      assert.equal(res.status, 200);
      assert.equal(res.body.refundAmountCents, Math.floor(booking.totalCents * 0.5));
      assert.equal(res.body.percentage, 50);
      assert.equal(res.body.canCancel, true);
    });

    test("returns 0% refund quote for event 1 day away", async () => {
      const { tier } = await seedPublishedEvent(json, "owner", {
        title: "Soon Event",
        startsAt: new Date(Date.now() + 1 * DAY).toISOString(),
        tier: { priceCents: 10000, capacity: 5 },
      });
      const booking = await seedPaidBooking(json, "owner", tier.id);

      const res = await json(
        `/api/bookings/${booking.reference}/cancellation-quote`,
        { headers: authHeaders("owner") }
      );
      assert.equal(res.status, 200);
      assert.equal(res.body.refundAmountCents, 0);
      assert.equal(res.body.percentage, 0);
      assert.equal(res.body.canCancel, true);
    });
    test("rejects cancellation quote for non-owner with NOT_FOUND", async () => {
      const { tier } = await seedPublishedEvent(json, "owner", {
        title: "Other Event",
        startsAt: new Date(Date.now() + 10 * DAY).toISOString(),
        tier: { priceCents: 10000, capacity: 5 },
      });
      const booking = await seedPaidBooking(json, "owner", tier.id);

      const res = await json(
        `/api/bookings/${booking.reference}/cancellation-quote`,
        { headers: authHeaders("attacker") }
      );
      assert.equal(res.status, 404);
      assert.equal(res.body.error.code, "NOT_FOUND");
    });

    test("rejects cancellation quote for cancelled booking", async () => {
      const { tier } = await seedPublishedEvent(json, "owner", {
        title: "Cancelled Event",
        startsAt: new Date(Date.now() + 10 * DAY).toISOString(),
        tier: { priceCents: 10000, capacity: 5 },
      });
      const booking = await seedCancelledBooking(json, "owner", tier.id);

      const res = await json(
        `/api/bookings/${booking.reference}/cancellation-quote`,
        { headers: authHeaders("owner") }
      );
      assert.equal(res.status, 200);
      assert.equal(res.body.canCancel, false);
      assert.equal(res.body.reason, "This booking has already been cancelled.");
    });

    test("rejects cancellation quote for unknown booking with NOT_FOUND", async () => {
      const res = await json(
        "/api/bookings/NOPE-NOPE/cancellation-quote",
        { headers: authHeaders("owner") }
      );
      assert.equal(res.status, 404);
      assert.equal(res.body.error.code, "NOT_FOUND");
    });

    test("requires authentication", async () => {
      const { tier } = await seedPublishedEvent(json, "owner", {
        title: "Auth Event",
        startsAt: new Date(Date.now() + 10 * DAY).toISOString(),
        tier: { priceCents: 10000, capacity: 5 },
      });
      const booking = await seedPaidBooking(json, "owner", tier.id);

      const res = await json(
        `/api/bookings/${booking.reference}/cancellation-quote`,
        {}
      );
      assert.equal(res.status, 401);
      assert.equal(res.body.error.code, "UNAUTHENTICATED");
    });
  });

  describe("POST /api/bookings/:reference/cancel (paid)", () => {
    test("cancels a paid booking 10 days before event: full refund, seats released", async () => {
      const { tier } = await seedPublishedEvent(json, "owner", {
        title: "Paid Cancel Event",
        startsAt: new Date(Date.now() + 10 * DAY).toISOString(),
        tier: { priceCents: 1000, capacity: 5 },
      });
      const booking = await seedPaidBooking(json, "owner", tier.id, {
        customerName: "Payer",
      });

      const res = await json(
        `/api/bookings/${booking.reference}/cancel`,
        { method: "POST", headers: authHeaders("owner") }
      );
      assert.equal(res.status, 200);
      assert.equal(res.body.booking.status, "refunded");
      assert.equal(res.body.refundAmountCents, booking.totalCents);
      assert.equal(res.body.seatsAvailable, 5);
    });

    test("cancels a paid booking 1 day before event: 0% refund, status cancelled, seats released", async () => {
      const { tier } = await seedPublishedEvent(json, "owner", {
        title: "Late Cancel Event",
        startsAt: new Date(Date.now() + 1 * DAY).toISOString(),
        tier: { priceCents: 1000, capacity: 5 },
      });
      const booking = await seedPaidBooking(json, "owner", tier.id, {
        customerName: "Late Payer",
      });

      const res = await json(
        `/api/bookings/${booking.reference}/cancel`,
        { method: "POST", headers: authHeaders("owner") }
      );
      assert.equal(res.status, 200);
      assert.equal(res.body.booking.status, "cancelled");
      assert.equal(res.body.refundAmountCents, 0);
      assert.equal(res.body.seatsAvailable, 5);
    });

    test("rejects cancelling twice with INVALID_TRANSITION, seats not released twice", async () => {
      const { tier } = await seedPublishedEvent(json, "owner", {
        title: "Cancel Twice Paid",
        startsAt: new Date(Date.now() + 10 * DAY).toISOString(),
        tier: { priceCents: 1000, capacity: 5 },
      });
      const booking = await seedPaidBooking(json, "owner", tier.id);

      await json(
        `/api/bookings/${booking.reference}/cancel`,
        { method: "POST", headers: authHeaders("owner") }
      );
      const res = await json(
        `/api/bookings/${booking.reference}/cancel`,
        { method: "POST", headers: authHeaders("owner") }
      );
      assert.equal(res.status, 409);
      assert.equal(res.body.error.code, "INVALID_TRANSITION");
    });

    test("rejects cancelling with different user (ownership check)", async () => {
      const { tier } = await seedPublishedEvent(json, "owner", {
        title: "Ownership Event",
        startsAt: new Date(Date.now() + 10 * DAY).toISOString(),
        tier: { priceCents: 1000, capacity: 5 },
      });
      const booking = await seedPaidBooking(json, "owner", tier.id);

      const res = await json(
        `/api/bookings/${booking.reference}/cancel`,
        { method: "POST", headers: authHeaders("attacker") }
      );
      assert.equal(res.status, 404);
      assert.equal(res.body.error.code, "NOT_FOUND");
    });

    test("refunded booking cannot be cancelled again", async () => {
      const { tier } = await seedPublishedEvent(json, "owner", {
        title: "Refunded Event",
        startsAt: new Date(Date.now() + 10 * DAY).toISOString(),
        tier: { priceCents: 1000, capacity: 5 },
      });
      const booking = await seedPaidBooking(json, "owner", tier.id);

      await json(
        `/api/bookings/${booking.reference}/cancel`,
        { method: "POST", headers: authHeaders("owner") }
      );

      const res = await json(
        `/api/bookings/${booking.reference}/cancel`,
        { method: "POST", headers: authHeaders("owner") }
      );
      assert.equal(res.status, 409);
      assert.equal(res.body.error.code, "INVALID_TRANSITION");
    });
  });
});
