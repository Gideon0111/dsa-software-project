import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createSqliteRepository } from "../src/repositories/sqlite.js";
import { createEventService } from "../src/services/eventService.js";
import { createBookingService } from "../src/services/bookingService.js";
import { createAuthService } from "../src/services/authService.js";
import { createCheckinService } from "../src/services/checkinService.js";
import { charge, refund } from "../src/lib/mockPaymentGateway.js";

const SECRET = "sqlite-ticket-secret-0123456789";
process.env.TOKEN_SECRET ??= "sqlite-login-secret-0123456789";
const DAY = 24 * 60 * 60 * 1000;

describe("Build 9: check-in on SQLite (the real database)", () => {
  test("two simultaneous scans of one ticket: exactly one admitted, and the database records one check-in", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "checkin-"));
    try {
      const dbPath = path.join(dir, "t.sqlite");
      const repo = createSqliteRepository(dbPath);
      const events = createEventService(repo);
      const auth = createAuthService(repo);
      const bookings = createBookingService(repo, { charge, refund });
      const checkin = createCheckinService(repo, { secret: SECRET });

      const org = (await auth.signup({ email: "org@example.com", password: "Sm0ke-Test-Pass!1", role: "organizer" })).user;
      const buyer = (await auth.signup({ email: "buyer@example.com", password: "Sm0ke-Test-Pass!1", role: "attendee" })).user;
      const event = await events.createEvent({
        title: "Concurrent Gate", city: "Lagos", venue: "Hall",
        startsAt: new Date(Date.now() + 30 * DAY).toISOString(), organizerId: org.id,
      });
      const tier = await events.addTier(event.id, { name: "General", priceCents: 5000, capacity: 5 }, org.id);
      await events.publishEvent(event.id, org.id);
      const booking = await bookings.bookTickets({ tierId: tier.id, quantity: 1, customerName: "Ada", userId: buyer.id });
      await bookings.payBooking(booking.reference, buyer.id);
      const { token } = await checkin.issueTicketToken(booking.reference, buyer.id);

      const results = await Promise.allSettled([
        checkin.checkIn({ token, eventId: event.id }),
        checkin.checkIn({ token, eventId: event.id }),
      ]);
      const admitted = results.filter((r) => r.status === "fulfilled").length;
      const refused = results.filter((r) => r.status === "rejected" && r.reason.code === "DUPLICATE_SCAN").length;
      assert.equal(admitted, 1, JSON.stringify(results.map((r) => r.status)));
      assert.equal(refused, 1);

      const db = new DatabaseSync(dbPath, { readOnly: true });
      const row = db.prepare("SELECT status, checked_in_at FROM bookings WHERE reference = ?").get(booking.reference);
      db.close();
      assert.equal(row.status, "checked_in");
      assert.ok(row.checked_in_at);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
