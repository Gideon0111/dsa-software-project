import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { startTestServer, authHeaders, seedPublishedEvent, seedBooking } from "./apiHelpers.js";
import { setNow, resetNow } from "../src/lib/clock.js";

const DAY = 24 * 60 * 60 * 1000;
let server, json;

// A sold-out tier (capacity 1) held by a pending booking for the buyer.
async function soldOutTier(title) {
  const { tier } = await seedPublishedEvent(json, "organizer", {
    title,
    startsAt: new Date(Date.now() + 30 * DAY).toISOString(),
    tier: { priceCents: 25000, capacity: 1 },
  });
  const held = await seedBooking(json, "buyer", tier.id, { quantity: 1 });
  return { tier, reference: held.reference ?? held.booking?.reference };
}

async function joinAs(userId, tierId, name) {
  return json("/api/waitlist", {
    method: "POST",
    headers: authHeaders(userId),
    body: { tierId, name, quantity: 1 },
  });
}

describe("Build 8 follow-ups", () => {
  before(async () => {
    server = await startTestServer();
    json = server.json;
  });
  after(async () => {
    resetNow();
    await server.stop();
  });

  describe("accepting a waitlist offer", () => {
    test("accepting requires the attendee's own name", async () => {
      const { tier, reference } = await soldOutTier("Accept Needs Name");
      await joinAs("wl-a", tier.id, "Alice");
      await json(`/api/bookings/${reference}/cancel`, { method: "POST", headers: authHeaders("buyer") });
      const offers = (await json("/api/waitlist/offers", { headers: authHeaders("wl-a") })).body.offers;
      assert.equal(offers.length, 1);

      const res = await json(`/api/waitlist/offers/${offers[0].id}/accept`, {
        method: "POST",
        headers: authHeaders("wl-a"),
        body: {},
      });
      assert.equal(res.status, 400);
      assert.equal(res.body.error.code, "VALIDATION");
    });

    test("the booking carries the name entered at acceptance, not the waitlist name or a placeholder", async () => {
      const { tier, reference } = await soldOutTier("Accept Uses Own Name");
      await joinAs("wl-b", tier.id, "Bola");
      await json(`/api/bookings/${reference}/cancel`, { method: "POST", headers: authHeaders("buyer") });
      const offer = (await json("/api/waitlist/offers", { headers: authHeaders("wl-b") })).body.offers[0];

      const res = await json(`/api/waitlist/offers/${offer.id}/accept`, {
        method: "POST",
        headers: authHeaders("wl-b"),
        body: { customerName: "Chinedu Obi" },
      });
      assert.equal(res.status, 200);
      assert.equal(res.body.booking.customerName, "Chinedu Obi");
      assert.notEqual(res.body.booking.customerName, "Waitlist attendee");
      assert.equal(res.body.booking.status, "pending");
    });
  });

  describe("declining a waitlist offer", () => {
    test("declining releases the seat to the next person in line", async () => {
      const { tier, reference } = await soldOutTier("Decline Passes On");
      await joinAs("wl-c", tier.id, "Carol");
      await joinAs("wl-d", tier.id, "Dele");
      await json(`/api/bookings/${reference}/cancel`, { method: "POST", headers: authHeaders("buyer") });
      const first = (await json("/api/waitlist/offers", { headers: authHeaders("wl-c") })).body.offers[0];
      assert.ok(first, "first in line receives the offer");

      const res = await json(`/api/waitlist/offers/${first.id}/decline`, { method: "POST", headers: authHeaders("wl-c") });
      assert.equal(res.status, 200);
      assert.equal(res.body.nextOffer.userId, "wl-d");

      const mine = (await json("/api/waitlist/offers", { headers: authHeaders("wl-c") })).body.offers;
      assert.equal(mine.length, 0, "declined offer is no longer active for the decliner");
      const theirs = (await json("/api/waitlist/offers", { headers: authHeaders("wl-d") })).body.offers;
      assert.equal(theirs.length, 1);
    });

    test("only the person holding the offer can decline it", async () => {
      const { tier, reference } = await soldOutTier("Decline Ownership");
      await joinAs("wl-e", tier.id, "Eve");
      await json(`/api/bookings/${reference}/cancel`, { method: "POST", headers: authHeaders("buyer") });
      const offer = (await json("/api/waitlist/offers", { headers: authHeaders("wl-e") })).body.offers[0];
      const res = await json(`/api/waitlist/offers/${offer.id}/decline`, { method: "POST", headers: authHeaders("someone-else") });
      assert.ok(res.status >= 400);
      const stillMine = (await json("/api/waitlist/offers", { headers: authHeaders("wl-e") })).body.offers;
      assert.equal(stillMine.length, 1);
    });
  });

  describe("cancelling an unpaid booking", () => {
    test("a pending booking can be cancelled: quote allows it, seat is released, no refund", async () => {
      const { tier, reference } = await soldOutTier("Pending Cancel");
      const quote = await json(`/api/bookings/${reference}/cancellation-quote`, { headers: authHeaders("buyer") });
      assert.equal(quote.status, 200);
      assert.equal(quote.body.canCancel, true);
      assert.equal(quote.body.refundAmountCents, 0);
      assert.equal(quote.body.status, "pending");

      const res = await json(`/api/bookings/${reference}/cancel`, { method: "POST", headers: authHeaders("buyer") });
      assert.equal(res.status, 200);
      assert.equal(res.body.booking.status, "cancelled");
      assert.equal(res.body.refundAmountCents, 0);
    });
  });

  describe("events that have already started", () => {
    test("tickets cannot be booked after the start time", async () => {
      const startsAt = new Date(Date.now() + 2 * DAY).toISOString();
      const { tier } = await seedPublishedEvent(json, "organizer", {
        title: "Started Before Booking",
        startsAt,
        tier: { priceCents: 5000, capacity: 5 },
      });
      const realNow = Date.now();
      setNow(() => realNow + 3 * DAY);
      try {
        const res = await json("/api/bookings", {
          method: "POST",
          headers: authHeaders("late-buyer"),
          body: { tierId: tier.id, quantity: 1, customerName: "Late" },
        });
        assert.equal(res.status, 409);
        assert.equal(res.body.error.code, "EVENT_STARTED");
      } finally {
        resetNow();
      }
    });

    test("a pending booking cannot be paid after the event has started", async () => {
      const startsAt = new Date(Date.now() + 2 * DAY).toISOString();
      const { tier } = await seedPublishedEvent(json, "organizer", {
        title: "Started Before Payment",
        startsAt,
        tier: { priceCents: 5000, capacity: 5 },
      });
      const booked = await json("/api/bookings", {
        method: "POST",
        headers: authHeaders("slow-payer"),
        body: { tierId: tier.id, quantity: 1, customerName: "Slow" },
      });
      assert.equal(booked.status, 201);
      const realNow = Date.now();
      setNow(() => realNow + 3 * DAY);
      try {
        const res = await json(`/api/bookings/${booked.body.booking.reference}/pay`, {
          method: "POST",
          headers: authHeaders("slow-payer"),
          body: {},
        });
        assert.equal(res.status, 409);
        assert.equal(res.body.error.code, "EVENT_STARTED");
      } finally {
        resetNow();
      }
    });
  });

  describe("creating events", () => {
    const base = { city: "Lagos", venue: "Freedom Park", title: "Night Market" };

    test("an event cannot start in the past", async () => {
      const res = await json("/api/events", {
        method: "POST",
        headers: authHeaders("organizer", "organizer"),
        body: { ...base, title: "Past Market", startsAt: new Date(Date.now() - DAY).toISOString() },
      });
      assert.equal(res.status, 400);
      assert.equal(res.body.error.code, "VALIDATION");
    });

    test("the same title, city, venue and start time is rejected as a duplicate", async () => {
      const startsAt = new Date(Date.now() + 40 * DAY).toISOString();
      const first = await json("/api/events", { method: "POST", headers: authHeaders("organizer", "organizer"), body: { ...base, startsAt } });
      assert.equal(first.status, 201);
      const dup = await json("/api/events", { method: "POST", headers: authHeaders("organizer", "organizer"), body: { ...base, startsAt } });
      assert.equal(dup.status, 409);
      assert.equal(dup.body.error.code, "CONFLICT");
    });

    test("the duplicate check ignores case and surrounding spaces", async () => {
      const startsAt = new Date(Date.now() + 41 * DAY).toISOString();
      await json("/api/events", { method: "POST", headers: authHeaders("organizer", "organizer"), body: { ...base, startsAt } });
      const variant = await json("/api/events", {
        method: "POST",
        headers: authHeaders("organizer", "organizer"),
        body: { title: "  night MARKET ", city: " lagos", venue: "FREEDOM PARK ", startsAt },
      });
      assert.equal(variant.status, 409);
      assert.equal(variant.body.error.code, "CONFLICT");
    });

    test("the same title at a different time is a different event", async () => {
      const res = await json("/api/events", {
        method: "POST",
        headers: authHeaders("organizer", "organizer"),
        body: { ...base, startsAt: new Date(Date.now() + 60 * DAY).toISOString() },
      });
      assert.equal(res.status, 201);
    });
  });
});
