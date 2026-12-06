import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSqliteRepository } from "../src/repositories/sqlite.js";
import { createMemoryRepository } from "../src/repositories/memory.js";
import { createEventService } from "../src/services/eventService.js";
import { createBookingService } from "../src/services/bookingService.js";
import { createWaitlistService } from "../src/services/waitlistService.js";
import { createMaintenanceJob } from "../src/jobs/maintenance.js";
import { charge, refund } from "../src/lib/mockPaymentGateway.js";
import { BookingState } from "../src/domain/bookingStateMachine.js";
import { ErrorCode } from "../src/domain/errors.js";
import { setNow, resetNow } from "../src/lib/clock.js";

async function makeSqlite(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "build8-atomic-"));
  const dbPath = path.join(directory, "test.sqlite");
  const repository = createSqliteRepository(dbPath);
  t.after(() => {
    repository.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const organizer = await repository.createUser({ email: "organizer@example.test", passwordHash: "test-hash", role: "organizer" });
  const attendee = await repository.createUser({ email: "attendee@example.test", passwordHash: "test-hash", role: "attendee" });
  const secondAttendee = await repository.createUser({ email: "second@example.test", passwordHash: "test-hash", role: "attendee" });
  const event = await repository.createEvent({ title: "Atomic Event", city: "Lagos", venue: "Hall", startsAt: new Date(Date.now() + 86400000).toISOString(), organizerId: organizer.id });
  const tier = await repository.createTier(event.id, { name: "General", priceCents: 5000, capacity: 3 });
  return { repository, organizer, attendee, secondAttendee, event, tier };
}

async function makeMemory() {
  const repository = createMemoryRepository();
  const eventService = createEventService(repository);
  const waitlistService = createWaitlistService(repository);
  const bookingService = createBookingService(repository, { charge, refund }, { waitlistService });
  const event = await repository.createEvent({ title: "Atomic Event", city: "Lagos", venue: "Hall", startsAt: new Date(Date.now() + 86400000).toISOString(), organizerId: "organizer" });
  const tier = await repository.createTier(event.id, { name: "General", priceCents: 5000, capacity: 3 });
  await eventService.publishEvent(event.id, "organizer");
  return { repository, eventService, bookingService, waitlistService, event, tier };
}

describe("Build 8 atomic repository integrity", () => {
  test("SQLite atomically transitions an expired booking and releases seats once", async (t) => {
    const { repository, attendee, event, tier } = await makeSqlite(t);
    const booking = await repository.createBooking({ reference: "EXPIRY-ONE", eventId: event.id, tierId: tier.id, userId: attendee.id, customerName: "Attendee", quantity: 2, totalCents: 10000 });
    const attempts = await Promise.allSettled([
      repository.transitionBookingAndReleaseSeats(booking.reference, { status: BookingState.CANCELLED, cancelledAt: new Date().toISOString() }, BookingState.PENDING),
      repository.transitionBookingAndReleaseSeats(booking.reference, { status: BookingState.CANCELLED, cancelledAt: new Date().toISOString() }, BookingState.PENDING),
    ]);
    assert.equal(attempts.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal((await repository.getBooking(booking.reference)).status, BookingState.CANCELLED);
    assert.equal((await repository.getTier(tier.id)).sold, 0);
  });

  test("SQLite payment claim wins safely against expiry and paid bookings retain inventory", async (t) => {
    const { repository, attendee, event, tier } = await makeSqlite(t);
    const booking = await repository.createBooking({ reference: "PAY-RACE-1", eventId: event.id, tierId: tier.id, userId: attendee.id, customerName: "Attendee", quantity: 1, totalCents: 5000 });
    await repository.claimBookingForPayment(booking.reference, Date.now(), 10 * 60 * 1000);
    await assert.rejects(
      repository.transitionBookingAndReleaseSeats(booking.reference, { status: BookingState.CANCELLED, cancelledAt: new Date().toISOString() }, BookingState.PENDING),
      (error) => error.code === ErrorCode.INVALID_TRANSITION,
    );
    const paid = await repository.completePaymentAttempt(booking.reference, true);
    assert.equal(paid.status, BookingState.PAID);
    assert.equal((await repository.getTier(tier.id)).sold, 1);
  });

  test("SQLite offer creation reserves inventory and removes the FIFO entry atomically", async (t) => {
    const { repository, attendee, secondAttendee, event, tier } = await makeSqlite(t);
    const fullBooking = await repository.createBooking({ reference: "FULL-TIER", eventId: event.id, tierId: tier.id, userId: attendee.id, customerName: "Buyer", quantity: 3, totalCents: 15000 });
    await repository.createWaitlistEntry({ tierId: tier.id, userId: attendee.id, name: "First", quantity: 1 });
    await repository.createWaitlistEntry({ tierId: tier.id, userId: secondAttendee.id, name: "Second", quantity: 1 });
    await repository.releaseSeats(tier.id, 1);

    const [first, concurrent] = await Promise.all([
      repository.offerNextWaitlistEntry(tier.id, new Date(Date.now() + 600000).toISOString()),
      repository.offerNextWaitlistEntry(tier.id, new Date(Date.now() + 600000).toISOString()),
    ]);
    const created = first || concurrent;
    assert.ok(created);
    assert.equal(Boolean(first) + Boolean(concurrent), 1);
    assert.equal(created.nextInLine.name, "First");
    assert.equal(await repository.getActiveOfferSeats(tier.id), 1);
    assert.deepEqual((await repository.getWaitlistEntries(tier.id)).map((entry) => entry.name), ["Second"]);
    await assert.rejects(
      repository.createBooking({ reference: "CANNOT-STEAL-OFFER", eventId: event.id, tierId: tier.id, userId: secondAttendee.id, customerName: "Other buyer", quantity: 1, totalCents: 5000 }),
      (error) => error.code === ErrorCode.SOLD_OUT,
    );

    const acceptanceArgs = {
      offerId: created.offer.id,
      reference: "WAITLIST-BOOKING",
      customerName: "Waitlist attendee",
      now: Date.now(),
    };
    const acceptances = await Promise.all([
      repository.acceptWaitlistOfferAndCreateBooking(acceptanceArgs),
      repository.acceptWaitlistOfferAndCreateBooking(acceptanceArgs),
    ]);
    const accepted = acceptances.find(Boolean);
    assert.ok(accepted);
    assert.equal(acceptances.filter(Boolean).length, 1);
    assert.equal(accepted.offer.status, "accepted");
    assert.equal(accepted.booking.userId, attendee.id);
    assert.equal((await repository.getTier(tier.id)).sold, 3);
    assert.equal(await repository.getActiveOfferSeats(tier.id), 0);
    assert.equal((await repository.getBooking("WAITLIST-BOOKING")).status, BookingState.PENDING);
    assert.equal((await repository.getBooking(fullBooking.reference)).status, BookingState.PENDING);
  });

  test("SQLite only expires an offer once and only after its deadline", async (t) => {
    const { repository, attendee, event, tier } = await makeSqlite(t);
    await repository.createBooking({ reference: "EXPIRING-FULL", eventId: event.id, tierId: tier.id, userId: attendee.id, customerName: "Buyer", quantity: 3, totalCents: 15000 });
    await repository.createWaitlistEntry({ tierId: tier.id, userId: attendee.id, name: "First", quantity: 1 });
    await repository.releaseSeats(tier.id, 1);
    const offer = await repository.offerNextWaitlistEntry(tier.id, new Date(Date.now() + 1000).toISOString());
    assert.equal(await repository.expireWaitlistOffer(offer.offer.id, Date.now()), null);
    const expired = await repository.expireWaitlistOffer(offer.offer.id, Date.now() + 2000);
    assert.equal(expired.status, "expired");
    assert.equal(await repository.expireWaitlistOffer(offer.offer.id, Date.now() + 3000), null);
  });

  test("concurrent paid cancellations refund once and release inventory once", async () => {
    const repository = createMemoryRepository();
    const eventService = createEventService(repository);
    const refundKeys = new Map();
    let actualRefunds = 0;
    const gateway = {
      charge,
      async refund(amountCents, { idempotencyKey }) {
        if (!refundKeys.has(idempotencyKey)) {
          actualRefunds += 1;
          refundKeys.set(idempotencyKey, Promise.resolve({ ok: true, amountCents }));
        }
        return refundKeys.get(idempotencyKey);
      },
    };
    const bookingService = createBookingService(repository, gateway);
    const event = await repository.createEvent({
      title: "Refund Race", city: "Lagos", venue: "Hall",
      startsAt: new Date(Date.now() + 10 * 86400000).toISOString(), organizerId: "organizer",
    });
    const tier = await repository.createTier(event.id, { name: "General", priceCents: 10000, capacity: 2 });
    await eventService.publishEvent(event.id, "organizer");
    const booking = await bookingService.bookTickets({ tierId: tier.id, quantity: 1, customerName: "Attendee", userId: "attendee" });
    await bookingService.payBooking(booking.reference, "attendee");

    const results = await Promise.allSettled([
      bookingService.cancelBooking(booking.reference, "attendee"),
      bookingService.cancelBooking(booking.reference, "attendee"),
    ]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(results.filter((result) => result.status === "rejected").length, 1);
    assert.equal(actualRefunds, 1);
    assert.equal((await repository.getBooking(booking.reference)).status, BookingState.REFUNDED);
    assert.equal((await repository.getTier(tier.id)).sold, 0);
  });

  test("expired waitlist offer passes the reserved seat to the next attendee; old owner cannot accept", async () => {
    resetNow();
    const { repository, bookingService, waitlistService, tier } = await makeMemory();
    const full = await bookingService.bookTickets({ tierId: tier.id, quantity: 3, customerName: "Buyer", userId: "buyer" });
    await waitlistService.joinWaitlist({ tierId: tier.id, userId: "attendee-a", name: "First", quantity: 1 });
    await waitlistService.joinWaitlist({ tierId: tier.id, userId: "attendee-b", name: "Second", quantity: 1 });
    await repository.releaseSeats(tier.id, 1);

    const baseNow = Date.now();
    setNow(() => baseNow);
    const firstOffer = await waitlistService.createOfferForNext(tier.id);
    assert.equal(firstOffer.offer.userId, "attendee-a");
    await assert.rejects(
      waitlistService.acceptOffer(firstOffer.offer.id, "attacker", { customerName: "Attacker" }),
      (error) => error.code === ErrorCode.NOT_FOUND,
    );

    setNow(() => baseNow + 11 * 60 * 1000);
    const expired = await waitlistService.expireOffers(tier.id);
    assert.equal(expired.length, 1);
    const secondOffers = await waitlistService.getMyOffers("attendee-b");
    assert.equal(secondOffers.length, 1);
    assert.equal(secondOffers[0].userId, "attendee-b");
    await assert.rejects(
      waitlistService.acceptOffer(firstOffer.offer.id, "attendee-a", { customerName: "Attendee A" }),
      (error) => error.code === ErrorCode.OFFER_EXPIRED,
    );

    const accepted = await waitlistService.acceptOffer(secondOffers[0].id, "attendee-b", { customerName: "Attendee B" });
    assert.equal(accepted.offer.status, "accepted");
    assert.equal(accepted.booking.userId, "attendee-b");
    assert.equal((await repository.getTier(tier.id)).sold, 3);
    assert.equal((await repository.getBooking(full.reference)).status, BookingState.PENDING);
    resetNow();
  });

  test("cancelling a booking immediately creates an offer for the FIFO waitlist head", async () => {
    const repository = createMemoryRepository();
    const eventService = createEventService(repository);
    const waitlistService = createWaitlistService(repository);
    const bookingService = createBookingService(repository, { charge, refund }, { waitlistService });
    const event = await repository.createEvent({
      title: "Cancellation Waitlist", city: "Lagos", venue: "Hall",
      startsAt: new Date(Date.now() + 10 * 86400000).toISOString(), organizerId: "organizer",
    });
    const tier = await repository.createTier(event.id, { name: "General", priceCents: 10000, capacity: 1 });
    await eventService.publishEvent(event.id, "organizer");
    const booking = await bookingService.bookTickets({ tierId: tier.id, quantity: 1, customerName: "Buyer", userId: "buyer" });
    await bookingService.payBooking(booking.reference, "buyer");
    await waitlistService.joinWaitlist({ tierId: tier.id, userId: "attendee-a", name: "First", quantity: 1 });

    const result = await bookingService.cancelBooking(booking.reference, "buyer");
    assert.equal(result.booking.status, BookingState.REFUNDED);
    assert.equal(result.nextOffer.userId, "attendee-a");
    assert.equal(await repository.getActiveOfferSeats(tier.id), 1);
    assert.deepEqual(await repository.getWaitlistEntries(tier.id), []);
  });

  test("memory repository uses the same atomic expiry transition", async () => {
    resetNow();
    const { repository, bookingService, waitlistService, tier } = await makeMemory();
    const booking = await bookingService.bookTickets({ tierId: tier.id, quantity: 2, customerName: "Attendee", userId: "attendee" });
    const maintenance = createMaintenanceJob({ repository, waitlistService, holdMinutes: 1 });
    setNow(() => Date.parse(booking.createdAt) + 61000);
    const [first, second] = await Promise.all([maintenance.run(), maintenance.run()]);
    assert.equal(first.cancelledBookings + second.cancelledBookings, 1);
    assert.equal((await repository.getBooking(booking.reference)).status, BookingState.CANCELLED);
    assert.equal((await repository.getTier(tier.id)).sold, 0);
    resetNow();
  });
});
