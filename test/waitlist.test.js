import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  startTestServer,
  authHeaders,
  seedPublishedEvent,
  seedBooking,
} from "./apiHelpers.js";

let server;
let json;

describe("S11: Waitlist registration", () => {
  before(async () => {
    server = await startTestServer();
    json = server.json;
  });

  after(async () => {
    await server.stop();
  });

  describe("POST /api/waitlist", () => {
    test("adds attendee to waitlist for sold-out tier", async () => {
      const { event, tier } = await seedPublishedEvent(json, "organizer", {
        title: "Sold Out Event",
        startsAt: "2027-06-01T19:00:00Z",
        tier: { priceCents: 5000, capacity: 1 },
      });
      // Fill the tier
      await seedBooking(json, "buyer-1", tier.id, { quantity: 1 });

      const res = await json("/api/waitlist", {
        method: "POST",
        headers: authHeaders("attendee-1"),
        body: { tierId: tier.id, name: "Alice", quantity: 1 },
      });
      assert.equal(res.status, 201);
      assert.equal(res.body.entry.tierId, tier.id);
      assert.equal(res.body.entry.userId, "attendee-1");
      assert.equal(res.body.entry.name, "Alice");
      assert.equal(res.body.entry.quantity, 1);
    });

    test("rejects waitlist when tier still has seats (NOT_SOLD_OUT)", async () => {
      const { event, tier } = await seedPublishedEvent(json, "organizer", {
        title: "Available Event",
        startsAt: "2027-06-02T19:00:00Z",
        tier: { priceCents: 5000, capacity: 5 },
      });

      const res = await json("/api/waitlist", {
        method: "POST",
        headers: authHeaders("attendee-1"),
        body: { tierId: tier.id, name: "Alice", quantity: 1 },
      });
      assert.equal(res.status, 409);
      assert.equal(res.body.error.code, "NOT_SOLD_OUT");
    });

    test("rejects duplicate waitlist entry (ALREADY_ON_WAITLIST)", async () => {
      const { event, tier } = await seedPublishedEvent(json, "organizer", {
        title: "Dup Waitlist Event",
        startsAt: "2027-06-03T19:00:00Z",
        tier: { priceCents: 5000, capacity: 1 },
      });
      await seedBooking(json, "buyer-1", tier.id, { quantity: 1 });

      await json("/api/waitlist", {
        method: "POST",
        headers: authHeaders("attendee-1"),
        body: { tierId: tier.id, name: "Alice", quantity: 1 },
      });
      const res = await json("/api/waitlist", {
        method: "POST",
        headers: authHeaders("attendee-1"),
        body: { tierId: tier.id, name: "Alice", quantity: 1 },
      });
      assert.equal(res.status, 409);
      assert.equal(res.body.error.code, "ALREADY_ON_WAITLIST");
    });

    test("rejects invalid quantity with VALIDATION", async () => {
      const { event, tier } = await seedPublishedEvent(json, "organizer", {
        title: "Invalid Qty Event",
        startsAt: "2027-06-04T19:00:00Z",
        tier: { priceCents: 5000, capacity: 1 },
      });
      await seedBooking(json, "buyer-1", tier.id, { quantity: 1 });

      const res = await json("/api/waitlist", {
        method: "POST",
        headers: authHeaders("attendee-1"),
        body: { tierId: tier.id, name: "Alice", quantity: 0 },
      });
      assert.equal(res.status, 400);
      assert.equal(res.body.error.code, "VALIDATION");
    });

    test("requires authentication", async () => {
      const { tier } = await seedPublishedEvent(json, "organizer", {
        title: "Auth Waitlist Event",
        startsAt: "2027-06-05T19:00:00Z",
        tier: { priceCents: 5000, capacity: 1 },
      });

      const res = await json("/api/waitlist", {
        method: "POST",
        body: { tierId: tier.id, name: "Alice", quantity: 1 },
      });
      assert.equal(res.status, 401);
      assert.equal(res.body.error.code, "UNAUTHENTICATED");
    });

    test("FIFO ordering: entries returned in join order", async () => {
      const { event, tier } = await seedPublishedEvent(json, "organizer", {
        title: "FIFO Event",
        startsAt: "2027-06-06T19:00:00Z",
        tier: { priceCents: 5000, capacity: 1 },
      });
      await seedBooking(json, "buyer-1", tier.id, { quantity: 1 });

      await json("/api/waitlist", {
        method: "POST",
        headers: authHeaders("attendee-a"),
        body: { tierId: tier.id, name: "First", quantity: 1 },
      });
      await json("/api/waitlist", {
        method: "POST",
        headers: authHeaders("attendee-b"),
        body: { tierId: tier.id, name: "Second", quantity: 1 },
      });
      await json("/api/waitlist", {
        method: "POST",
        headers: authHeaders("attendee-c"),
        body: { tierId: tier.id, name: "Third", quantity: 1 },
      });

      // Free one seat, then ask the service to create the next offer.
      // The first attendee must receive it, and the remaining queue must stay ordered.
      await server.repository.releaseSeats(tier.id, 1);
      const created = await server.waitlistService.createOfferForNext(tier.id);
      assert.equal(created.nextInLine.name, "First");
      assert.equal(created.offer.userId, "attendee-a");
      const remaining = await server.repository.getWaitlistEntries(tier.id);
      assert.deepEqual(remaining.map((entry) => entry.name), ["Second", "Third"]);

      // The offer reserves the newly released seat, so a second offer cannot be created.
      const secondAttempt = await server.waitlistService.createOfferForNext(tier.id);
      assert.equal(secondAttempt, null);
    });
  });
});