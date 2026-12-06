import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createMemoryRepository } from "../src/repositories/memory.js";
import { createEventService } from "../src/services/eventService.js";
import { createBookingService } from "../src/services/bookingService.js";
import { createWaitlistService } from "../src/services/waitlistService.js";
import { createMaintenanceJob } from "../src/jobs/maintenance.js";
import { charge, refund } from "../src/lib/mockPaymentGateway.js";
import { BookingState } from "../src/domain/bookingStateMachine.js";
import { setNow, resetNow, clock } from "../src/lib/clock.js";

const DAY = 24 * 60 * 60 * 1000;
const HOLD_MINUTES = 10;

function makeServices() {
  const repository = createMemoryRepository();
  const eventService = createEventService(repository);
  const waitlistService = createWaitlistService(repository);
  const bookingService = createBookingService(repository, { charge, refund }, { waitlistService });
  const maintenance = createMaintenanceJob({
    repository,
    waitlistService,
    holdMinutes: HOLD_MINUTES,
  });
  return { repository, eventService, bookingService, waitlistService, maintenance };
}

describe("S10: Unpaid booking expiry", () => {
  beforeEach(() => {
    resetNow();
  });

  afterEach(() => {
    resetNow();
  });

  test("expires pending bookings older than hold duration and releases seats", async () => {
    const { repository, eventService, bookingService, maintenance } = makeServices();

    // Create an event and tier
    const event = await repository.createEvent({
      title: "Expiry Event",
      city: "Lagos",
      venue: "Hall",
      startsAt: new Date(Date.now() + 30 * DAY).toISOString(),
      organizerId: "organizer-1",
    });
    const tier = await repository.createTier(event.id, {
      name: "General",
      priceCents: 5000,
      capacity: 3,
    });
    await eventService.publishEvent(event.id, "organizer-1");

    // Create a pending booking
    const booking = await bookingService.bookTickets({
      tierId: tier.id,
      quantity: 1,
      customerName: "Attendee",
      userId: "user-1",
    });
    assert.equal(booking.status, BookingState.PENDING);

    // Advance the controllable clock beyond this booking's hold deadline.
    const expiredAt = Date.parse(booking.createdAt) + (HOLD_MINUTES + 1) * 60 * 1000;
    setNow(() => expiredAt);

    const result = await maintenance.run();
    assert.equal(result.cancelledBookings, 1);

    const expiredBooking = await repository.getBooking(booking.reference);
    assert.equal(expiredBooking.status, BookingState.CANCELLED);

    const updatedTier = await repository.getTier(tier.id);
    assert.equal(updatedTier.sold, 0);
  });

  test("payment is rejected with BOOKING_EXPIRED once the hold deadline has passed", async () => {
    const { repository, eventService, bookingService, maintenance } = makeServices();
    const event = await repository.createEvent({
      title: "Expired Payment", city: "Lagos", venue: "Hall",
      startsAt: new Date(Date.now() + 30 * DAY).toISOString(), organizerId: "organizer-1",
    });
    const tier = await repository.createTier(event.id, { name: "General", priceCents: 5000, capacity: 1 });
    await eventService.publishEvent(event.id, "organizer-1");
    const booking = await bookingService.bookTickets({ tierId: tier.id, quantity: 1, customerName: "Attendee", userId: "user-1" });
    setNow(() => Date.parse(booking.createdAt) + (HOLD_MINUTES + 1) * 60 * 1000);

    await assert.rejects(
      bookingService.payBooking(booking.reference, "user-1"),
      (error) => error.code === "BOOKING_EXPIRED",
    );
    const result = await maintenance.run();
    assert.equal(result.cancelledBookings, 1);
    assert.equal((await repository.getTier(tier.id)).sold, 0);
  });

  test("paid bookings remain untouched by maintenance", async () => {
    const { repository, eventService, bookingService, maintenance } = makeServices();

    const event = await repository.createEvent({
      title: "Paid Event",
      city: "Lagos",
      venue: "Hall",
      startsAt: new Date(Date.now() + 30 * DAY).toISOString(),
      organizerId: "organizer-1",
    });
    const tier = await repository.createTier(event.id, {
      name: "General",
      priceCents: 5000,
      capacity: 3,
    });
    await eventService.publishEvent(event.id, "organizer-1");

    const booking = await bookingService.bookTickets({
      tierId: tier.id,
      quantity: 1,
      customerName: "Attendee",
      userId: "user-1",
    });
    await bookingService.payBooking(booking.reference, "user-1");

    // Verify it's paid
    const fetched = await repository.getBooking(booking.reference);
    assert.equal(fetched.status, BookingState.PAID);

    // Run maintenance - should not affect paid booking
    const result = await maintenance.run();
    assert.equal(result.cancelledBookings, 0);

    const stillPaid = await repository.getBooking(booking.reference);
    assert.equal(stillPaid.status, BookingState.PAID);
  });

  test("concurrent maintenance runs cancel and release a pending booking only once", async () => {
    const { repository, eventService, bookingService, maintenance } = makeServices();
    const event = await repository.createEvent({
      title: "Concurrent Expiry", city: "Lagos", venue: "Hall",
      startsAt: new Date(Date.now() + 30 * DAY).toISOString(), organizerId: "organizer-1",
    });
    const tier = await repository.createTier(event.id, { name: "General", priceCents: 5000, capacity: 2 });
    await eventService.publishEvent(event.id, "organizer-1");
    const booking = await bookingService.bookTickets({ tierId: tier.id, quantity: 1, customerName: "Attendee", userId: "user-1" });
    setNow(() => Date.parse(booking.createdAt) + (HOLD_MINUTES + 1) * 60 * 1000);

    const results = await Promise.all([maintenance.run(), maintenance.run()]);
    assert.equal(results.reduce((sum, result) => sum + result.cancelledBookings, 0), 1);
    assert.equal((await repository.getBooking(booking.reference)).status, BookingState.CANCELLED);
    assert.equal((await repository.getTier(tier.id)).sold, 0);
  });

  test("payment claim prevents maintenance expiring a booking during gateway processing", async () => {
    const repository = createMemoryRepository();
    const eventService = createEventService(repository);
    const waitlistService = createWaitlistService(repository);
    const started = {};
    started.promise = new Promise((resolve) => { started.resolve = resolve; });
    const gate = {};
    gate.promise = new Promise((resolve) => { gate.resolve = resolve; });
    const bookingService = createBookingService(repository, {
      async charge(amountCents) { started.resolve(); await gate.promise; return { ok: true, amountCents }; },
      refund,
    }, { waitlistService });
    const maintenance = createMaintenanceJob({ repository, waitlistService, holdMinutes: HOLD_MINUTES });
    const event = await repository.createEvent({
      title: "Payment Race", city: "Lagos", venue: "Hall",
      startsAt: new Date(Date.now() + 30 * DAY).toISOString(), organizerId: "organizer-1",
    });
    const tier = await repository.createTier(event.id, { name: "General", priceCents: 5000, capacity: 2 });
    await eventService.publishEvent(event.id, "organizer-1");
    const booking = await bookingService.bookTickets({ tierId: tier.id, quantity: 1, customerName: "Attendee", userId: "user-1" });

    const payment = bookingService.payBooking(booking.reference, "user-1");
    await started.promise;
    setNow(() => Date.parse(booking.createdAt) + (HOLD_MINUTES + 1) * 60 * 1000);
    const maintenanceResult = await maintenance.run();
    assert.equal(maintenanceResult.cancelledBookings, 0);
    gate.resolve();
    const paid = await payment;
    assert.equal(paid.status, BookingState.PAID);
    assert.equal((await repository.getTier(tier.id)).sold, 1);
  });

  test("maintenance can run repeatedly without errors", async () => {
    const { maintenance } = makeServices();

    const result1 = await maintenance.run();
    assert.equal(result1.cancelledBookings, 0);

    const result2 = await maintenance.run();
    assert.equal(result2.cancelledBookings, 0);
  });

  test("clock is injectable for deterministic tests", () => {
    const fixed = 1_700_000_000_000;
    setNow(() => fixed);
    assert.equal(clock.now(), fixed);
    resetNow();
    assert.equal(typeof clock.now(), "number");
    assert.ok(clock.now() > fixed);
  });
});