import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApp } from "../src/http/app.js";
import { createMemoryRepository } from "../src/repositories/memory.js";
import { createEventService } from "../src/services/eventService.js";
import { createBookingService } from "../src/services/bookingService.js";
import { createAuthService } from "../src/services/authService.js";
import { charge, refund } from "../src/lib/mockPaymentGateway.js";
import { registerApiRoutes } from "../src/http/apiRoutes.js";
import { registerAuthRoutes } from "../src/http/authRoutes.js";
import { signToken } from "../src/lib/token.js";

const TOKEN_SECRET = "test-secret-at-least-16-chars";

function makeRequest(port) {
  async function request(path, { method = "GET", body, headers = {} } = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port,
          path,
          method,
          headers: { "content-type": "application/json", ...headers },
        },
        (res) => {
          let text = "";
          res.setEncoding("utf8");
          res.on("data", (c) => (text += c));
          res.on("end", () =>
            resolve({ status: res.statusCode, headers: res.headers, text }),
          );
        },
      );
      req.on("error", reject);
      req.end(body ? JSON.stringify(body) : "");
    });
  }

  async function json(path, opts = {}) {
    const res = await request(path, opts);
    const body = res.text ? JSON.parse(res.text) : null;
    return { status: res.status, headers: res.headers, body };
  }

  return { request, json };
}

function authHeaders(userId, role = "attendee") {
  const token = signToken({ userId: String(userId), role });
  return { Authorization: `Bearer ${token}` };
}

describe("Build 7: Authorization & Data Ownership", () => {
  let server;
  let json;
  let port;

  before(async () => {
    process.env.TOKEN_SECRET = TOKEN_SECRET;
    const repository = createMemoryRepository();
    const eventService = createEventService(repository);
    const bookingService = createBookingService(repository, { charge, refund });
    const authService = createAuthService(repository);
    const app = createApp({
      publicDir: "/tmp",
      maxBodyBytes: 1000,
      registerRoutes(router) {
        registerAuthRoutes(router, authService);
        registerApiRoutes(router, eventService, bookingService);
      },
    });
    await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve));
    port = app.address().port;
    json = makeRequest(port).json;
    server = app;
  });

  after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    delete process.env.TOKEN_SECRET;
  });

  /* ─────────── Seed helpers ─────────── */

  async function seedOrganizerEvent(userId, overrides = {}) {
    const res = await json("/api/events", {
      method: "POST",
      headers: authHeaders(userId, "organizer"),
      body: {
        title: "Untitled Event",
        city: "Lagos",
        venue: "Hall",
        startsAt: "2027-01-01T19:00:00Z",
        ...overrides,
      },
    });
    assert.equal(res.status, 201);
    return res.body.event;
  }

  async function seedTier(jsonFn, userId, eventId, overrides = {}) {
    const res = await jsonFn(`/api/events/${eventId}/tiers`, {
      method: "POST",
      headers: authHeaders(userId, "organizer"),
      body: {
        name: "General",
        priceCents: 1000,
        capacity: 5,
        ...overrides,
      },
    });
    assert.equal(res.status, 201);
    return res.body.tier;
  }

  // CHANGED: moved up beside the other helpers (it was dangling at the very end
  // of the file, outside any block). WHY: keeps all helpers in one place.
  async function publishEvent(jsonFn, userId, eventId) {
    const res = await jsonFn(`/api/events/${eventId}/publish`, {
      method: "POST",
      headers: authHeaders(userId, "organizer"),
    });
    assert.equal(res.status, 200);
    return res.body.event;
  }

  /* ─────────── Cross-Organizer Access ─────────── */

  describe("Cross-organizer access (403 FORBIDDEN)", () => {
    let eventA;

    before(async () => {
      eventA = await seedOrganizerEvent("organizer-a", {
        title: "Organizer A Event",
      });
      await seedTier(json, "organizer-a", eventA.id);
      await publishEvent(json, "organizer-a", eventA.id);
    });

    test("organizer B cannot add tiers to organizer A's event", async () => {
      const res = await json(`/api/events/${eventA.id}/tiers`, {
        method: "POST",
        headers: authHeaders("organizer-b", "organizer"),
        body: { name: "VIP", priceCents: 2000, capacity: 3 },
      });
      assert.equal(res.status, 403);
      assert.equal(res.body.error.code, "FORBIDDEN");
    });

    // CHANGED: this test now closes properly. Before, it was missing its closing
    // `});` for the test and describe, which swallowed every block after it.
    test("organizer B cannot publish organizer A's event", async () => {
      const draftEvent = await seedOrganizerEvent("organizer-a", {
        title: "Draft Event by A",
      });
      await seedTier(json, "organizer-a", draftEvent.id);

      const res = await json(`/api/events/${draftEvent.id}/publish`, {
        method: "POST",
        headers: authHeaders("organizer-b", "organizer"),
      });
      assert.equal(res.status, 403);
      assert.equal(res.body.error.code, "FORBIDDEN");
    });

    // CHANGED: moved INSIDE this describe, where `eventA` is declared.
    // WHY: it was outside the describe, causing "ReferenceError: eventA is not defined".
    test("organizer B cannot unpublish organizer A's event", async () => {
      const res = await json(`/api/events/${eventA.id}/unpublish`, {
        method: "POST",
        headers: authHeaders("organizer-b", "organizer"),
      });
      assert.equal(res.status, 403);
      assert.equal(res.body.error.code, "FORBIDDEN");
    });
  });

  /* ─────────── Role Restrictions ─────────── */

  describe("Role restrictions (403 FORBIDDEN)", () => {
    test("staff cannot create events", async () => {
      const res = await json("/api/events", {
        method: "POST",
        headers: authHeaders("staff-user", "staff"),
        body: {
          title: "Staff Event",
          city: "Lagos",
          venue: "Hall",
          startsAt: "2027-02-01T19:00:00Z",
        },
      });
      assert.equal(res.status, 403);
      assert.equal(res.body.error.code, "FORBIDDEN");
    });

    test("attendee cannot create events", async () => {
      const res = await json("/api/events", {
        method: "POST",
        headers: authHeaders("attendee-user", "attendee"),
        body: {
          title: "Attendee Event",
          city: "Lagos",
          venue: "Hall",
          startsAt: "2027-02-01T19:00:00Z",
        },
      });
      assert.equal(res.status, 403);
      assert.equal(res.body.error.code, "FORBIDDEN");
    });

    test("organizer can create events", async () => {
      const res = await json("/api/events", {
        method: "POST",
        headers: authHeaders("organizer-ok", "organizer"),
        body: {
          title: "Organizer OK Event",
          city: "Lagos",
          venue: "Hall",
          startsAt: "2027-02-01T19:00:00Z",
        },
      });
      assert.equal(res.status, 201);
      // CHANGED: this assertion was stranded outside the test; it now lives
      // inside the test it belongs to, where `res` is in scope.
      assert.equal(res.body.event.organizerId, "organizer-ok");
    });
  });

  /* ─────────── Booking Data Ownership ─────────── */

  describe("Booking data ownership", () => {
    let bookingA, bookingB, tierA, tierB;

    before(async () => {
      const eventA = await seedOrganizerEvent("organizer-x", {
        title: "Event A",
      });
      tierA = await seedTier(json, "organizer-x", eventA.id, {
        priceCents: 1000,
        capacity: 5,
      });
      await publishEvent(json, "organizer-x", eventA.id);

      const eventB = await seedOrganizerEvent("organizer-x", {
        title: "Event B",
      });
      tierB = await seedTier(json, "organizer-x", eventB.id, {
        priceCents: 2000,
        capacity: 5,
      });
      await publishEvent(json, "organizer-x", eventB.id);

      const resA = await json("/api/bookings", {
        method: "POST",
        headers: authHeaders("attendee-a"),
        body: { tierId: tierA.id, quantity: 1, customerName: "Attendee A" },
      });
      assert.equal(resA.status, 201);
      bookingA = resA.body.booking;

      const resB = await json("/api/bookings", {
        method: "POST",
        headers: authHeaders("attendee-b"),
        body: { tierId: tierB.id, quantity: 1, customerName: "Attendee B" },
      });
      assert.equal(resB.status, 201);
      bookingB = resB.body.booking;
    });

    test("attendee A cannot access attendee B's booking (pay) → NOT_FOUND", async () => {
      const res = await json(`/api/bookings/${bookingB.reference}/pay`, {
        method: "POST",
        headers: authHeaders("attendee-a"),
        body: {},
      });
      assert.equal(res.status, 404);
      assert.equal(res.body.error.code, "NOT_FOUND");
    });

    // CHANGED: the tests below were stranded after the mine=true describe had
    // already closed. They are now back inside "Booking data ownership", where
    // bookingA / bookingB are in scope.
    test("attendee A cannot cancel attendee B's booking → NOT_FOUND", async () => {
      const res = await json(`/api/bookings/${bookingB.reference}/cancel`, {
        method: "POST",
        headers: authHeaders("attendee-a"),
      });
      assert.equal(res.status, 404);
      assert.equal(res.body.error.code, "NOT_FOUND");
    });

    test("attendee A can access their own booking (pay)", async () => {
      const res = await json(`/api/bookings/${bookingA.reference}/pay`, {
        method: "POST",
        headers: authHeaders("attendee-a"),
        body: {},
      });
      assert.equal(res.status, 200);
      assert.equal(res.body.booking.status, "paid");
    });

    test("GET /api/bookings returns only the authenticated user's bookings", async () => {
      const res = await json("/api/bookings", {
        headers: authHeaders("attendee-a"),
      });
      assert.equal(res.status, 200);
      assert.ok(Array.isArray(res.body.bookings));
      assert.ok(
        res.body.bookings.every((b) => b.userId === "attendee-a"),
        "All bookings belong to attendee-a",
      );
      assert.ok(
        res.body.bookings.some((b) => b.reference === bookingA.reference),
        "Attendee A's booking is in the list",
      );
      assert.ok(
        !res.body.bookings.some((b) => b.reference === bookingB.reference),
        "Attendee B's booking is NOT in the list",
      );
    });

    test("GET /api/bookings returns empty array for user with no bookings", async () => {
      const res = await json("/api/bookings", {
        headers: authHeaders("attendee-empty"),
      });
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.bookings, []);
    });
  });

  /* ─────────── Organizer Event Listing (mine=true) ─────────── */

  describe("GET /api/events?mine=true (organizer's events)", () => {
    before(async () => {
      const draftEvent = await seedOrganizerEvent("organizer-mine", {
        title: "Draft Event",
      });
      await seedTier(json, "organizer-mine", draftEvent.id);

      const pubEvent = await seedOrganizerEvent("organizer-mine", {
        title: "Published Event",
      });
      await seedTier(json, "organizer-mine", pubEvent.id);
      await publishEvent(json, "organizer-mine", pubEvent.id);

      await seedOrganizerEvent("organizer-other", {
        title: "Other Organizer Event",
      });
    });

    test("organizer sees their own draft and published events", async () => {
      const res = await json("/api/events?mine=true", {
        headers: authHeaders("organizer-mine", "organizer"),
      });
      assert.equal(res.status, 200);
      const titles = res.body.events.map((e) => e.title);
      assert.ok(titles.includes("Draft Event"));
      assert.ok(titles.includes("Published Event"));
      assert.ok(!titles.includes("Other Organizer Event"));
    });

    test("non-organizer cannot use mine=true", async () => {
      const res = await json("/api/events?mine=true", {
        headers: authHeaders("attendee-x"),
      });
      assert.equal(res.status, 403);
      assert.equal(res.body.error.code, "FORBIDDEN");
    });

    test("unauthenticated request to mine=true returns 401", async () => {
      const res = await json("/api/events?mine=true", {});
      assert.equal(res.status, 401);
      assert.equal(res.body.error.code, "UNAUTHENTICATED");
    });
  });
});